use super::{err, invalid_book_data, Store};
use crate::domain::{amount, Query, Result};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CategorySettings {
    pub revision: i64,
    pub items: Vec<Category>,
    pub rules: Vec<CategoryRule>,
    pub limit_cents: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Category {
    pub name: String,
    pub aliases: Vec<String>,
    pub parent: String,
    pub color: String,
    pub icon: String,
    pub archived: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CategoryRule {
    pub contains: String,
    pub category: String,
}

impl CategorySettings {
    fn validate(&self) -> Result<()> {
        if self.revision < 0 || self.items.len() > 10000 || self.rules.len() > 1000 {
            return Err("La configuración de categorías excede los límites del libro.".into());
        }
        if !self.limit_cents.is_empty() {
            amount(&self.limit_cents, false)?;
        }
        let mut names = HashSet::new();
        let mut parents = HashMap::new();
        for item in &self.items {
            for name in std::iter::once(&item.name).chain(&item.aliases) {
                if name.trim() != name
                    || name.is_empty()
                    || name.chars().count() > 100
                    || !names.insert(name)
                {
                    return Err(
                        "Cada nombre o equivalencia debe ser único y tener de 1 a 100 caracteres."
                            .into(),
                    );
                }
            }
            if item.color.len() != 7
                || !item.color.starts_with('#')
                || !item.color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
                || item.icon.is_empty()
                || item.icon.chars().count() > 12
                || item.icon.chars().any(char::is_control)
            {
                return Err("Elige un color y un icono válidos.".into());
            }
            parents.insert(&item.name, &item.parent);
        }
        for item in &self.items {
            if !item.parent.is_empty() && !parents.get(&item.parent).is_some_and(|p| p.is_empty()) {
                return Err("Una subcategoría debe depender de una categoría principal.".into());
            }
        }
        let mut patterns = HashSet::new();
        for rule in &self.rules {
            if rule.contains.trim().is_empty()
                || rule.contains.chars().count() > 150
                || !patterns.insert(rule.contains.trim().to_lowercase())
                || !self
                    .items
                    .iter()
                    .any(|c| !c.archived && c.name == rule.category)
            {
                return Err("Cada regla necesita un texto distinto y una categoría activa.".into());
            }
        }
        Ok(())
    }

    pub fn preferred<'a>(&'a self, name: &'a str) -> &'a str {
        self.items
            .iter()
            .find(|item| item.aliases.iter().any(|a| a == name))
            .map_or(name, |item| item.name.as_str())
    }

    pub fn members(&self, name: &str) -> HashSet<String> {
        let group = self.preferred(name);
        let mut members = HashSet::from([group.to_owned()]);
        for item in &self.items {
            if item.name == group || (!group.is_empty() && item.parent == group) {
                members.insert(item.name.clone());
                members.extend(item.aliases.iter().cloned());
            }
        }
        members
    }
}

impl Store {
    pub async fn category_settings(&mut self) -> Result<CategorySettings> {
        let raw: Option<String> =
            sqlx::query_scalar("SELECT value FROM category_settings WHERE id=1")
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?;
        let Some(raw) = raw else {
            return Ok(CategorySettings::default());
        };
        let settings: CategorySettings = serde_json::from_str(&raw).map_err(invalid_book_data)?;
        settings.validate().map_err(invalid_book_data)?;
        Ok(settings)
    }

    pub(super) async fn save_category_settings(
        &mut self,
        mut settings: CategorySettings,
    ) -> Result<String> {
        self.settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let old = self.category_settings().await?;
        if settings.revision != old.revision {
            return Err("NEXORA_CONFLICT:Las categorías han cambiado. Actualiza el libro y revisa los cambios.".into());
        }
        settings.validate()?;
        // Never allow an imported client payload to discard or reuse a historic name.
        for item in &old.items {
            let group = settings.preferred(&item.name);
            if !settings.items.iter().any(|target| {
                target.name == group && item.aliases.iter().all(|a| settings.preferred(a) == group)
            }) {
                return Err(
                    "Archiva o fusiona las categorías conservando sus equivalencias.".into(),
                );
            }
        }
        settings.revision = settings
            .revision
            .checked_add(1)
            .ok_or("Revisión inválida.")?;
        let value = serde_json::to_string(&settings).map_err(err)?;
        sqlx::query("INSERT INTO category_settings(id,value) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value")
            .bind(&value).execute(&mut self.conn).await.map_err(err)?;
        self.audit(
            None,
            "categorías y reglas",
            Some(serde_json::to_string(&old).map_err(err)?),
            Some(value),
        )
        .await?;
        Ok("category_settings".into())
    }

    pub(super) async fn resolve_category(&mut self, query: &mut Query) -> Result<()> {
        query.category_members.clear();
        if query.category_group && !query.category.is_empty() {
            query.category_members = self.category_settings().await?.members(&query.category);
        }
        Ok(())
    }
}

#[derive(Deserialize)]
pub struct DuplicateCandidate {
    pub id: String,
    pub date: String,
    pub kind: crate::domain::Kind,
    pub cents: String,
    pub concept: String,
}

impl Store {
    pub async fn possible_duplicate(&mut self, candidate: DuplicateCandidate) -> Result<bool> {
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM journal_entries WHERE date=? AND kind=? AND cents=? AND concept=? AND voided=0 AND id<>?)")
            .bind(candidate.date)
            .bind(candidate.kind.as_str())
            .bind(amount(&candidate.cents, false)?)
            .bind(candidate.concept.trim())
            .bind(candidate.id)
            .fetch_one(&mut self.conn).await.map_err(err)
    }
}
