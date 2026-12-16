use super::{err, ReportKind, ReportPreferences, Store, StoreTransaction};
use crate::domain::{amount, date, Result};
use chrono::Months;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BudgetLimit {
    pub category: String,
    pub cents: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReportPreset {
    pub name: String,
    pub options: ReportPreferences,
    pub corrected: bool,
    pub hide_balance: bool,
    pub hide_provenance: bool,
}

#[derive(Serialize)]
pub struct MonthlyBudget {
    pub revision: i64,
    pub items: Vec<BudgetLimit>,
    pub original_spent: BTreeMap<String, String>,
    pub spent: BTreeMap<String, String>,
}

#[derive(Serialize)]
pub struct NamedReports {
    pub revision: i64,
    pub items: Vec<ReportPreset>,
}

const PROFILES: &str = "profiles";

fn month_range(month: &str) -> Result<(String, String)> {
    let start = date(&format!("{month}-01"))?;
    let end = start
        .checked_add_months(Months::new(1))
        .and_then(|next| next.pred_opt())
        .ok_or("Mes no válido.")?;
    Ok((start.to_string(), end.to_string()))
}

fn validate_profiles(items: &[ReportPreset]) -> Result<()> {
    let mut names = HashSet::new();
    if items.len() > 100 {
        return Err("Se admiten hasta 100 perfiles de informe.".into());
    }
    for profile in items {
        let name = &profile.name;
        if name.trim().is_empty()
            || name.trim() != name
            || name.chars().count() > 80
            || name.chars().any(char::is_control)
            || !names.insert(name.to_lowercase())
        {
            return Err("Usa nombres de perfil únicos de hasta 80 caracteres.".into());
        }
        let options = &profile.options;
        options.kind.parse::<ReportKind>()?;
        if !matches!(options.paper.as_str(), "A4" | "A3") {
            return Err("Selecciona A4 o A3.".into());
        }
    }
    Ok(())
}

fn validate_limits(items: &[BudgetLimit]) -> Result<()> {
    if items.len() > 1000 {
        return Err("Se admiten hasta 1000 categorías por mes.".into());
    }
    let mut names = HashSet::new();
    for item in items {
        if item.category.trim() != item.category
            || item.category.chars().count() > 200
            || !names.insert(&item.category)
        {
            return Err("Comprueba los nombres de las categorías y evita repetirlas.".into());
        }
        amount(&item.cents, true)?;
    }
    Ok(())
}

impl Store {
    async fn collection<T: DeserializeOwned>(&mut self, scope: &str) -> Result<(i64, Vec<T>)> {
        let row: Option<(i64, String)> =
            sqlx::query_as("SELECT revision,payload FROM report_collections WHERE scope=?")
                .bind(scope)
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?;
        match row {
            Some((revision, json)) => Ok((revision, serde_json::from_str(&json).map_err(err)?)),
            None => Ok((0, vec![])),
        }
    }

    pub(super) async fn validate_report_collections(&mut self) -> Result<()> {
        let scopes: Vec<String> = sqlx::query_scalar("SELECT scope FROM report_collections")
            .fetch_all(&mut self.conn)
            .await
            .map_err(err)?;
        for scope in scopes {
            if scope == PROFILES {
                self.named_reports().await?;
            } else {
                month_range(&scope)?;
                validate_limits(&self.collection(&scope).await?.1)?;
            }
        }
        Ok(())
    }

    pub async fn named_reports(&mut self) -> Result<NamedReports> {
        let (revision, items) = self.collection(PROFILES).await?;
        validate_profiles(&items)?;
        Ok(NamedReports { revision, items })
    }

    pub async fn monthly_budget(&mut self, month: &str) -> Result<MonthlyBudget> {
        let range = month_range(month)?;
        let mut read = StoreTransaction::begin_with_access(self, false).await?;
        let (revision, items) = read.collection::<BudgetLimit>(month).await?;
        validate_limits(&items)?;
        let settings = read.category_settings().await?;
        // A category merger must preserve the sum of both existing limits.
        let mut limits = BTreeMap::<String, i128>::new();
        for row in items {
            *limits
                .entry(settings.preferred(&row.category).to_owned())
                .or_default() += i128::from(amount(&row.cents, true)?);
        }
        let items = limits
            .into_iter()
            .map(|(category, limit)| BudgetLimit {
                category,
                cents: limit.to_string(),
            })
            .collect();
        // Both views share one snapshot and one pass over the original month.
        let projections = read.projections(true).await?;
        let mut original = BTreeMap::<String, i128>::new();
        let mut corrected = BTreeMap::<String, i128>::new();
        read.visit_entries_projected(
            super::ENTRY_DATE_RANGE,
            Some(&range.0),
            Some(&range.1),
            None,
            false,
            |mut entry| {
                if entry.voided || entry.kind.sign() >= 0 || entry.kind.is_adjustment() {
                    return Ok(());
                }
                let name = settings.preferred(&entry.category).to_owned();
                *original.entry(name.clone()).or_default() +=
                    i128::from(amount(&entry.cents, true)?);
                if projections.project(&mut entry)? {
                    *corrected.entry(name).or_default() += i128::from(amount(&entry.cents, true)?);
                }
                Ok(())
            },
        )
        .await?;
        let encode = |values: BTreeMap<String, i128>| {
            values
                .into_iter()
                .map(|(key, value)| (key, value.to_string()))
                .collect()
        };
        read.commit().await?;
        Ok(MonthlyBudget {
            revision,
            items,
            spent: encode(corrected),
            original_spent: encode(original),
        })
    }

    pub(super) async fn save_monthly_budget(
        &mut self,
        month: &str,
        revision: i64,
        items: Vec<BudgetLimit>,
    ) -> Result<String> {
        month_range(month)?;
        validate_limits(&items)?;
        let settings = self.category_settings().await?;
        if items
            .iter()
            .any(|row| settings.preferred(&row.category) != row.category)
        {
            return Err(
                "NEXORA_CONFLICT:Las categorías han cambiado. Revisa los límites del mes.".into(),
            );
        }
        self.write_collection(month, revision, &items, "presupuesto mensual")
            .await
    }

    pub(super) async fn save_named_reports(
        &mut self,
        revision: i64,
        items: Vec<ReportPreset>,
    ) -> Result<String> {
        validate_profiles(&items)?;
        self.write_collection(PROFILES, revision, &items, "perfiles de informe")
            .await
    }

    async fn write_collection<T: Serialize>(
        &mut self,
        scope: &str,
        revision: i64,
        items: &[T],
        label: &str,
    ) -> Result<String> {
        self.settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let previous: Option<(i64, String)> =
            sqlx::query_as("SELECT revision,payload FROM report_collections WHERE scope=?")
                .bind(scope)
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?;
        if previous.as_ref().map_or(0, |row| row.0) != revision {
            return Err("NEXORA_CONFLICT:Los datos han cambiado. Vuelve a abrir la sección antes de guardar.".into());
        }
        let value = serde_json::to_string(items).map_err(err)?;
        let next = revision.checked_add(1).ok_or("Revisión no válida.")?;
        sqlx::query("INSERT INTO report_collections(scope,revision,payload) VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET revision=excluded.revision,payload=excluded.payload")
            .bind(scope).bind(next).bind(&value).execute(&mut self.conn).await.map_err(err)?;
        self.audit(
            None,
            &format!("{label} · {scope}"),
            previous.map(|row| row.1),
            Some(value),
        )
        .await?;
        Ok(next.to_string())
    }
}
