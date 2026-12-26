use super::{err, invalid_book_data, BookSuggestions, Store, ENTRY_DATE_RANGE};
use crate::domain::*;
use futures_util::TryStreamExt;
use sqlx::{AssertSqlSafe, Row};
use std::collections::HashSet;

impl Store {
    pub async fn settings(&mut self) -> Result<Option<Settings>> {
        let value: Option<String> = sqlx::query_scalar("SELECT value FROM settings WHERE id=1")
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?;
        value
            .map(|s| serde_json::from_str(&s).map_err(invalid_book_data))
            .transpose()
    }
    pub async fn boxes(&mut self) -> Result<Vec<CashBox>> {
        Ok(
            sqlx::query("SELECT id,name,active FROM cash_boxes ORDER BY (id GLOB '*[^0-9]*'), CAST(id AS INTEGER), rowid")
                .fetch_all(&mut self.conn)
                .await
                .map_err(err)?
                .iter()
                .map(|r| CashBox {
                    id: r.get("id"),
                    name: r.get("name"),
                    active: r.get("active"),
                })
                .collect(),
        )
    }
    pub async fn entries(&mut self) -> Result<Vec<Entry>> {
        self.read_entries(None, None).await
    }
    pub(super) async fn entry_by_id(&mut self, id: &str) -> Result<Option<Entry>> {
        let mut entry = None;
        self.visit_entries_matching(
            "e.id=?3 AND e.date>=?1 AND e.date<=?2",
            None,
            None,
            Some(id),
            |row| {
                entry = Some(row);
                Ok(())
            },
        )
        .await?;
        Ok(entry)
    }

    // Explicit range predicates allow SQLite to use journal_date_position.
    pub(super) async fn read_entries(
        &mut self,
        from: Option<&str>,
        to: Option<&str>,
    ) -> Result<Vec<Entry>> {
        self.read_entries_matching(ENTRY_DATE_RANGE, from, to, None)
            .await
    }

    pub(super) async fn read_entries_matching(
        &mut self,
        predicate: &'static str,
        from: Option<&str>,
        to: Option<&str>,
        parameter: Option<&str>,
    ) -> Result<Vec<Entry>> {
        let mut entries = Vec::new();
        self.visit_entries_matching(predicate, from, to, parameter, |entry| {
            entries.push(entry);
            Ok(())
        })
        .await?;
        Ok(entries)
    }

    pub(super) async fn visit_entries_matching(
        &mut self,
        predicate: &'static str,
        from: Option<&str>,
        to: Option<&str>,
        parameter: Option<&str>,
        visit: impl FnMut(Entry) -> Result<()>,
    ) -> Result<()> {
        self.visit_entries_projected(predicate, from, to, parameter, true, visit)
            .await
    }

    pub(super) async fn visit_entries_projected(
        &mut self,
        predicate: &'static str,
        from: Option<&str>,
        to: Option<&str>,
        parameter: Option<&str>,
        include_notes: bool,
        mut visit: impl FnMut(Entry) -> Result<()>,
    ) -> Result<()> {
        let (from, to) = (from.unwrap_or(""), to.unwrap_or("9999-12-31"));
        let notes = if include_notes { "e.notes" } else { "''" };
        let mut rows = sqlx::query(AssertSqlSafe(format!(
            "SELECT e.id,e.date,e.position,e.kind,e.concept,e.cents,e.category,
                    {notes} AS notes,e.allocated,e.voided,e.version,e.created_at,e.updated_at,
                    (SELECT json_group_array(box_id) FROM (
                        SELECT m.box_id FROM entry_box_members m
                        JOIN cash_boxes b ON b.id=m.box_id WHERE m.entry_id=e.id
                        ORDER BY (b.id GLOB '*[^0-9]*'), CAST(b.id AS INTEGER), b.rowid
                    )) AS boxes,
                    (SELECT json_group_array(json_array(box_id, cents)) FROM (
                        SELECT a.box_id, CAST(a.cents AS TEXT) AS cents FROM entry_allocations a
                        JOIN cash_boxes b ON b.id=a.box_id WHERE a.entry_id=e.id
                        ORDER BY (b.id GLOB '*[^0-9]*'), CAST(b.id AS INTEGER), b.rowid
                    )) AS allocations
             FROM journal_entries e WHERE {predicate} ORDER BY e.date,e.position,e.id"
        )))
        .bind(from)
        .bind(to)
        .bind(parameter)
        .fetch(&mut self.conn);
        while let Some(row) = rows.try_next().await.map_err(err)? {
            let id: String = row.get("id");
            let kind: String = row.get("kind");
            let boxes: &str = row.get("boxes");
            let allocations: &str = row.get("allocations");
            visit(Entry {
                boxes: serde_json::from_str(boxes).map_err(err)?,
                allocations: serde_json::from_str::<Vec<(String, String)>>(allocations)
                    .map_err(err)?
                    .into_iter()
                    .map(|(box_id, cents)| Allocation { box_id, cents })
                    .collect(),
                id,
                date: row.get("date"),
                position: row.get("position"),
                kind: serde_json::from_value(serde_json::Value::String(kind)).map_err(err)?,
                concept: row.get("concept"),
                cents: row.get::<i64, _>("cents").to_string(),
                category: row.get("category"),
                notes: row.get("notes"),
                allocated: row.get("allocated"),
                voided: row.get("voided"),
                version: row.get("version"),
                created_at: row.get("created_at"),
                updated_at: row.get("updated_at"),
            })?;
        }
        Ok(())
    }
    pub(super) async fn fund_balance(
        &mut self,
        mut balance: i64,
        date: &str,
        inclusive: bool,
    ) -> Result<i64> {
        // The ledger needs the balance before its first day. A cash count also
        // includes all movements on the day being counted.
        let bound = if inclusive { "date<=?" } else { "date<?" };
        let subtotal = sqlx::query_scalar::<_, Option<i64>>(AssertSqlSafe(format!(
            "SELECT SUM(CASE WHEN kind IN ('expense','other_outgoing','adjustment_negative') \
             THEN -cents ELSE cents END) FROM journal_entries WHERE {bound} AND voided=0"
        )))
        .bind(date)
        .fetch_one(&mut self.conn)
        .await;
        const OVERFLOW: &str = "saldo: Se ha superado el límite de cálculo del libro.";
        match subtotal {
            Ok(value) => balance
                .checked_add(value.unwrap_or(0))
                .ok_or_else(|| OVERFLOW.into()),
            Err(error) if error.to_string().contains("integer overflow") => {
                // A signed subtotal can overflow before adding the opening balance.
                let mut rows = sqlx::query(AssertSqlSafe(format!(
                    "SELECT cents,kind FROM journal_entries WHERE {bound} AND voided=0 \
                     ORDER BY date,position,id"
                )))
                .bind(date)
                .fetch(&mut self.conn);
                while let Some(row) = rows.try_next().await.map_err(err)? {
                    let kind: Kind =
                        serde_json::from_value(serde_json::Value::String(row.get("kind")))
                            .map_err(err)?;
                    balance = balance
                        .checked_add(row.get::<i64, _>("cents") * kind.sign())
                        .ok_or(OVERFLOW)?;
                }
                Ok(balance)
            }
            Err(error) => Err(err(error)),
        }
    }

    pub async fn view(&mut self, q: Query) -> Result<BookView> {
        let revision = self.read_revision().await?;
        let mut view = self.query_view_at(q, Some(revision)).await?;
        self.add_view_metadata(&mut view, revision).await?;
        Ok(view)
    }

    pub(super) async fn add_view_metadata(
        &mut self,
        view: &mut BookView,
        revision: (i64, i64),
    ) -> Result<()> {
        view.backup_status_warning = self.backup_status_warning.clone();
        view.backup_health = self.backup_health();
        view.book_id = Some(Self::book_identity(&mut self.conn).await?);
        view.alerts = self.book_alerts().await?;
        let today = chrono::Local::now().date_naive().to_string();
        if !view.alerts.minimum.is_empty() {
            if let Some(settings) = &view.settings {
                let opening = amount(&settings.opening_cents, true)?;
                view.below_minimum = today >= settings.opening_date
                    && self.fund_balance(opening, &today, true).await?
                        < amount(&view.alerts.minimum, true)?;
            }
        }
        if !view.alerts.closing_time.is_empty() {
            view.last_closed_day = sqlx::query_scalar(
                "SELECT date FROM day_closures WHERE date=? AND status='closed'",
            )
            .bind(&today)
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?;
        }
        view.closed_days = sqlx::query_as::<_, (String, String)>(
            "SELECT date,status FROM day_closures WHERE status<>'open' AND date>=? AND date<=?",
        )
        .bind(&view.query.from)
        .bind(if view.query.to.is_empty() {
            "9999-12-31"
        } else {
            &view.query.to
        })
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)?
        .into_iter()
        .collect();
        view.category_settings = self.category_settings().await?;
        let suggestions = self.book_suggestions(revision).await?;
        view.category_counts
            .clone_from(&suggestions.category_counts);
        view.categories.clone_from(&suggestions.categories);
        view.concepts.clone_from(&suggestions.concepts);
        Ok(())
    }

    pub(super) async fn read_revision(&mut self) -> Result<(i64, i64)> {
        // Preserve invalidation by other connections and all local writes except
        // committed report and budget metadata, including their audit trails.
        sqlx::query_as("SELECT data_version, total_changes() - ? FROM pragma_data_version")
            .bind(self.report_preference_changes)
            .fetch_one(&mut self.conn)
            .await
            .map_err(err)
    }

    pub(super) async fn book_suggestions(
        &mut self,
        revision: (i64, i64),
    ) -> Result<&BookSuggestions> {
        if self.suggestions.revision != Some(revision) {
            let counts = sqlx::query_as::<_, (String, i64)>(
                "SELECT category, SUM(voided=0) FROM journal_entries WHERE category<>'' GROUP BY category ORDER BY category",
            )
            .fetch_all(&mut self.conn)
            .await
            .map_err(err)?;
            let concepts = self.book_concepts().await?;
            self.suggestions = BookSuggestions {
                revision: Some(revision),
                categories: counts.iter().map(|(name, _)| name.clone()).collect(),
                category_counts: counts.into_iter().collect(),
                concepts,
            };
        }
        Ok(&self.suggestions)
    }

    async fn book_concepts(&mut self) -> Result<Vec<String>> {
        const LIMIT: usize = 200;
        const PAGE: usize = 512;
        // Most lists can be filled from the head of the existing date index.
        // Bound the walk so a book with few distinct concepts uses the SQL fallback.
        let mut cursor = None::<(String, i64, String)>;
        let mut seen = HashSet::with_capacity(LIMIT);
        let mut distinct = Vec::with_capacity(LIMIT);
        for _ in 0..8 {
            let rows = if let Some((date, position, id)) = &cursor {
                sqlx::query_as::<_, (String, i64, String, String)>(
                    "SELECT date,position,id,concept FROM journal_entries
                     WHERE (date,position,id)<(?,?,?)
                     ORDER BY date DESC,position DESC,id DESC LIMIT ?",
                )
                .bind(date)
                .bind(position)
                .bind(id)
                .bind(PAGE as i64)
                .fetch_all(&mut self.conn)
                .await
            } else {
                sqlx::query_as::<_, (String, i64, String, String)>(
                    "SELECT date,position,id,concept FROM journal_entries
                     ORDER BY date DESC,position DESC,id DESC LIMIT ?",
                )
                .bind(PAGE as i64)
                .fetch_all(&mut self.conn)
                .await
            }
            .map_err(err)?;
            let count = rows.len();
            cursor = rows
                .last()
                .map(|(date, position, id, _)| (date.clone(), *position, id.clone()));
            for (_, _, _, concept) in rows {
                if seen.insert(concept.clone()) {
                    distinct.push(concept);
                    if distinct.len() == LIMIT {
                        return Ok(distinct);
                    }
                }
            }
            if count < PAGE {
                return Ok(distinct);
            }
        }
        // The ISO date and the signed position's hexadecimal sort key have
        // fixed widths. Appending the ID preserves the index's tie-breaking.
        // The CASE flips the sign bit without overflowing SQLite integers.
        sqlx::query_scalar(
            "SELECT concept FROM journal_entries GROUP BY concept
             ORDER BY MAX(date || printf('%016x', CASE WHEN position < 0
                THEN position + 9223372036854775807 + 1
                ELSE position - 9223372036854775807 - 1 END) || id COLLATE BINARY) DESC
             LIMIT ?",
        )
        .bind(LIMIT as i64)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)
    }

    pub(super) async fn query_view(&mut self, q: Query) -> Result<BookView> {
        self.query_view_at(q, None).await
    }

    pub(super) async fn query_view_at(
        &mut self,
        q: Query,
        revision: Option<(i64, i64)>,
    ) -> Result<BookView> {
        validate_query(&q)?;
        let mut q = q;
        self.resolve_category(&mut q).await?;
        let settings = self.settings().await?;
        let boxes = self.boxes().await?;
        let opening = settings
            .as_ref()
            .map(|s| amount(&s.opening_cents, true))
            .transpose()?
            .unwrap_or(0);
        let prior = self.opening_for_query(opening, &q.from, revision).await?;
        let entries = self
            .read_entries(
                (!q.from.is_empty()).then_some(q.from.as_str()),
                (!q.to.is_empty()).then_some(q.to.as_str()),
            )
            .await?;
        let mut view = build_view_with_metadata(
            settings,
            boxes,
            entries,
            q,
            self.last_backup.clone(),
            self.backup_error.clone(),
            ViewOptions {
                initial_balance: Some(prior),
                collect_suggestions: false,
            },
        )?;
        view.backup_status_warning = self.backup_status_warning.clone();
        view.backup_health = self.backup_health();
        Ok(view)
    }

    pub(super) async fn opening_for_query(
        &mut self,
        initial: i64,
        from: &str,
        revision: Option<(i64, i64)>,
    ) -> Result<i64> {
        if from.is_empty() {
            return Ok(initial);
        }
        let Some(revision) = revision else {
            return self.fund_balance(initial, from, false).await;
        };
        let cache = &mut self.opening_cache;
        if cache.revision != Some(revision) {
            cache.values.clear();
            cache.revision = Some(revision);
        }
        if let Some(index) = cache
            .values
            .iter()
            .position(|((date, amount), _)| date == from && *amount == initial)
        {
            let entry = cache
                .values
                .remove(index)
                .expect("cache position was found");
            let balance = entry.1;
            cache.values.push_front(entry);
            return Ok(balance);
        }
        let balance = self.fund_balance(initial, from, false).await?;
        self.opening_cache
            .values
            .push_front(((from.into(), initial), balance));
        self.opening_cache.values.truncate(24);
        Ok(balance)
    }
}
