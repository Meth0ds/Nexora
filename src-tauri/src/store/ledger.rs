mod pending;
pub use pending::PendingAllocationsPage;
pub(super) mod selection;
use super::{err, Store, StoreTransaction, ENTRY_DATE_RANGE, ENTRY_IDS};
use crate::domain::{
    amount, date, validate_query, BookView, Day, Entry, EntryView, Query, Result, ViewAccumulator,
    ViewOptions,
};
use chrono::Datelike;
pub use selection::{LedgerSelection, SelectionChange, SelectionPage};
use serde::{Deserialize, Serialize};
use sqlx::AssertSqlSafe;
use std::sync::Arc;
use uuid::Uuid;
use zeroize::Zeroize;

const PAGE_SIZE: usize = 200;
const PAGE_DAYS: i64 = 93;
const READ_BATCH: i64 = 2048;
const STALE: &str =
    "NEXORA_LEDGER_STALE:El libro o la consulta han cambiado. Actualiza el registro.";

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd, sqlx::FromRow)]
struct JournalKey {
    date: String,
    position: i64,
    id: String,
}

impl From<&Entry> for JournalKey {
    fn from(entry: &Entry) -> Self {
        Self {
            date: entry.date.clone(),
            position: entry.position,
            id: entry.id.clone(),
        }
    }
}

struct Anchor {
    key: JournalKey,
    balance_before: i64,
    ordinal: usize,
    last_date: String,
    page: usize,
}

struct PageWindow {
    from: String,
    to: String,
    ordinal: usize,
    anchor: Option<usize>,
}

fn calendar_pages(
    anchors: &mut [Anchor],
    days: &[Day],
    show_empty: bool,
    movement_count: usize,
) -> Vec<PageWindow> {
    let mut pages = Vec::with_capacity(anchors.len());
    let mut covered = 0;
    let dates = days
        .iter()
        .rev()
        .map(|day| day.date.as_str())
        .collect::<Vec<_>>();
    for (index, anchor) in anchors.iter_mut().enumerate() {
        let start = dates.partition_point(|date| *date < anchor.key.date.as_str());
        let end = dates.partition_point(|date| *date <= anchor.last_date.as_str());
        if show_empty && covered < start {
            append_empty_pages(&mut pages, &dates[covered..start], anchor.ordinal);
        }
        anchor.page = pages.len();
        pages.push(PageWindow {
            from: anchor.key.date.clone(),
            to: anchor.last_date.clone(),
            ordinal: anchor.ordinal,
            anchor: Some(index),
        });
        covered = covered.max(end);
    }
    if show_empty {
        append_empty_pages(&mut pages, &dates[covered..], movement_count);
    }
    pages
}

fn append_empty_pages(pages: &mut Vec<PageWindow>, dates: &[&str], ordinal: usize) {
    for block in dates.chunks(PAGE_DAYS as usize) {
        pages.push(PageWindow {
            from: block[0].into(),
            to: block[block.len() - 1].into(),
            ordinal,
            anchor: None,
        });
    }
}

pub(super) struct LedgerIndex {
    id: Uuid,
    revision: (i64, i64),
    query: Query,
    anchors: Vec<Anchor>,
    pages: Vec<PageWindow>,
    newest: bool,
}

// Keep SQL and running balances chronological. Pack whole days together,
// isolating the chunks of a long day so their manual order never flips.
fn pack_days(anchors: Vec<Anchor>, count: usize) -> Result<Vec<Anchor>> {
    let mut packed: Vec<Anchor> = Vec::new();
    let mut source = anchors.into_iter().peekable();
    let mut split = false;
    let mut previous_split = false;
    while let Some(anchor) = source.next() {
        let next = source.peek();
        let end = next.map_or(count, |a| a.ordinal);
        let continues = next.is_some_and(|a| a.key.date == anchor.key.date);
        let isolated = split || continues;
        let can_merge = !isolated && !previous_split;
        previous_split = isolated;
        if can_merge {
            if let Some(last) = packed.last_mut() {
                if end - last.ordinal <= PAGE_SIZE
                    && last.last_date != anchor.key.date
                    && (date(&anchor.key.date)? - date(&last.key.date)?).num_days() < PAGE_DAYS
                {
                    last.last_date = anchor.last_date;
                    continue;
                }
            }
        }
        split = continues;
        packed.push(anchor);
    }
    Ok(packed)
}

fn newest_windows(pages: &mut [PageWindow], anchors: &mut [Anchor], count: usize) {
    // Stable sort preserves chunk order within the same day.
    pages.sort_by(|a, b| b.to.cmp(&a.to));
    let mut start = 0;
    for (number, window) in pages.iter_mut().enumerate() {
        window.ordinal = start;
        if let Some(i) = window.anchor {
            anchors[i].page = number;
            start += anchors.get(i + 1).map_or(count, |a| a.ordinal) - anchors[i].ordinal;
        }
    }
}

impl LedgerIndex {
    fn page(&self, page: usize, entries: Vec<EntryView>, focus_id: Option<String>) -> LedgerPage {
        let window = self.pages.get(page);
        LedgerPage {
            cursor: LedgerCursor {
                view: self.id,
                page,
            },
            start: window.map_or(0, |window| window.ordinal),
            entries,
            contains_latest: self.anchors.last().is_some_and(|a| a.page == page),
            contains_earliest: self.anchors.first().is_some_and(|a| a.page == page),
            has_previous: page > 0,
            has_next: page + 1 < self.pages.len(),
            from: window.map(|window| window.from.clone()),
            to: window.map(|window| window.to.clone()),
            focus_id,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct LedgerCursor {
    view: Uuid,
    page: usize,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum LedgerTarget {
    Start,
    First,
    Last,
    Date { date: String },
    Movement { id: String },
    Previous { cursor: LedgerCursor },
    Next { cursor: LedgerCursor },
}

#[derive(Serialize)]
pub struct LedgerPage {
    pub cursor: LedgerCursor,
    pub start: usize,
    pub entries: Vec<EntryView>,
    pub contains_latest: bool,
    pub contains_earliest: bool,
    pub has_previous: bool,
    pub has_next: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focus_id: Option<String>,
}

#[derive(Serialize)]
pub struct LedgerOpen {
    pub view: Uuid,
    pub summary: BookView,
    pub page: LedgerPage,
    pub movement_count: usize,
}

#[derive(Serialize)]
pub struct LedgerDaySelection {
    pub ids: Vec<String>,
}

impl Store {
    pub async fn open_ledger(&mut self, query: Query) -> Result<LedgerOpen> {
        self.open_ordered_ledger(query, false).await
    }

    pub async fn open_ordered_ledger(&mut self, query: Query, newest: bool) -> Result<LedgerOpen> {
        self.open_ledger_checked(query, newest, || Ok(())).await
    }

    pub(crate) async fn open_ledger_checked(
        &mut self,
        query: Query,
        newest: bool,
        mut check: impl FnMut() -> Result<()>,
    ) -> Result<LedgerOpen> {
        validate_query(&query)?;
        check()?;
        let mut read = StoreTransaction::begin_with_access(self, false).await?;
        let mut query = query;
        read.resolve_category(&mut query).await?;
        let settings = read.settings().await?;
        let revision = read.read_revision().await?;
        let boxes = read.boxes().await?;
        let opening = settings
            .as_ref()
            .map(|settings| amount(&settings.opening_cents, true))
            .transpose()?
            .unwrap_or(0);
        let prior = read
            .opening_for_query(opening, &query.from, Some(revision))
            .await?;
        let mut view = ViewAccumulator::new(
            settings.as_ref(),
            &boxes,
            &query,
            ViewOptions {
                initial_balance: Some(prior),
                collect_suggestions: false,
            },
        )?;
        let mut first = None::<String>;
        let mut last = None::<String>;
        let mut anchors: Vec<Anchor> = Vec::new();
        let mut page_end_date = None;
        let mut page_len = 0;
        let mut first_page = Vec::with_capacity(PAGE_SIZE);
        let mut movement_count = 0;
        let from = (!query.from.is_empty()).then_some(query.from.as_str());
        let to = (!query.to.is_empty()).then_some(query.to.as_str());
        let mut scanned = 0;
        read.visit_entries_projected(
            ENTRY_DATE_RANGE,
            from,
            to,
            None,
            !query.text.trim().is_empty(),
            |entry| {
                if scanned % 512 == 0 {
                    check()?;
                }
                scanned += 1;
                if first.is_none() {
                    first = Some(entry.date.clone());
                }
                if last.as_deref() != Some(entry.date.as_str()) {
                    last = Some(entry.date.clone());
                }
                let balance_before = view.balance();
                if let Some(mut matched) = view.push(entry)? {
                    if page_len == PAGE_SIZE
                        || (newest
                            && anchors
                                .last()
                                .is_some_and(|a| a.key.date != matched.entry.date))
                        || page_end_date
                            .as_ref()
                            .is_none_or(|end: &String| matched.entry.date > *end)
                    {
                        page_end_date = date(&matched.entry.date)?
                            .checked_add_days(chrono::Days::new(PAGE_DAYS as u64 - 1))
                            .filter(|end| end.year_ce().1 <= 9999)
                            .map(|end| end.to_string())
                            .or_else(|| Some("9999-12-31".into()));
                        anchors.push(Anchor {
                            key: (&matched.entry).into(),
                            balance_before,
                            ordinal: movement_count,
                            last_date: matched.entry.date.clone(),
                            page: 0,
                        });
                        page_len = 0;
                    } else if let Some(anchor) = anchors.last_mut() {
                        if anchor.last_date != matched.entry.date {
                            anchor.last_date.clone_from(&matched.entry.date);
                        }
                    }
                    matched.entry.notes.zeroize();
                    if (newest && movement_count < PAGE_SIZE) || (!newest && anchors.len() == 1) {
                        first_page.push(matched.into_view());
                    }
                    movement_count += 1;
                    page_len += 1;
                }
                Ok(())
            },
        )
        .await?;
        let mut summary = view.finish(
            settings,
            first.as_deref(),
            last.as_deref(),
            Vec::new(),
            read.last_backup.clone(),
            read.backup_error.clone(),
        )?;
        read.add_view_metadata(&mut summary, revision).await?;
        if newest {
            anchors = pack_days(anchors, movement_count)?;
        }
        let mut pages = calendar_pages(
            &mut anchors,
            &summary.days,
            query.show_empty,
            movement_count,
        );
        check()?;
        read.commit().await?;
        if self.read_revision().await? != revision {
            return Err(STALE.into());
        }
        let id = Uuid::new_v4();
        if !newest && pages.first().is_some_and(|page| page.anchor.is_none()) {
            first_page.clear();
        }
        if newest {
            newest_windows(&mut pages, &mut anchors, movement_count);
        }
        let reload = newest && pages.len() > 1 && pages[0].anchor.is_some();
        if newest {
            if pages.len() > 1 {
                first_page.clear();
            } else {
                first_page.sort_by(|a, b| b.entry.date.cmp(&a.entry.date));
            }
        }
        let index = Arc::new(LedgerIndex {
            newest,
            id,
            revision,
            query,
            anchors,
            pages,
        });
        let page = index.page(0, first_page, None);
        self.ledger.push_front(index);
        // A superseded opening can finish just before a replacement fails.
        // Leave the last confirmed cursor usable until the next successful read.
        self.ledger.retain(|index| index.revision == revision);
        self.ledger.truncate(3);
        let page = if reload {
            self.ledger_page_checked(id, LedgerTarget::Start, check)
                .await?
        } else {
            page
        };
        Ok(LedgerOpen {
            view: id,
            summary,
            movement_count,
            page,
        })
    }

    pub async fn ledger_page(&mut self, view: Uuid, target: LedgerTarget) -> Result<LedgerPage> {
        self.ledger_page_checked(view, target, || Ok(())).await
    }

    pub(crate) async fn ledger_page_checked(
        &mut self,
        view: Uuid,
        target: LedgerTarget,
        mut check: impl FnMut() -> Result<()>,
    ) -> Result<LedgerPage> {
        check()?;
        let index = self
            .ledger
            .iter()
            .find(|index| index.id == view)
            .cloned()
            .ok_or(STALE)?;
        let mut read = StoreTransaction::begin_with_access(self, false).await?;
        let settings = read.settings().await?;
        if index.revision != read.read_revision().await? {
            read.commit().await?;
            return Err(STALE.into());
        }
        let page_count = index.pages.len();
        let mut focus_id = None;
        let mut focus_date = None;
        let first = matches!(target, LedgerTarget::First);
        let last = matches!(target, LedgerTarget::Last);
        let page = match target {
            LedgerTarget::Start => 0,
            LedgerTarget::First => index.anchors.first().map_or(0, |anchor| anchor.page),
            LedgerTarget::Last => index
                .anchors
                .last()
                .map_or(page_count.saturating_sub(1), |anchor| anchor.page),
            LedgerTarget::Previous { cursor } | LedgerTarget::Next { cursor }
                if cursor.view != view || cursor.page >= page_count =>
            {
                return Err(STALE.into())
            }
            LedgerTarget::Previous { cursor } => cursor.page.saturating_sub(1),
            LedgerTarget::Next { cursor } => (cursor.page + 1).min(page_count - 1),
            LedgerTarget::Date { date: day } => {
                date(&day)?;
                let offset = if index.newest {
                    index.pages.partition_point(|window| window.from > day)
                } else {
                    index.pages.partition_point(|window| window.to < day)
                };
                focus_date = Some(day);
                offset.min(page_count.saturating_sub(1))
            }
            LedgerTarget::Movement { id } => {
                let key = sqlx::query_as::<_, JournalKey>(
                    "SELECT date,position,id FROM journal_entries WHERE id=?",
                )
                .bind(&id)
                .fetch_optional(&mut read.conn)
                .await
                .map_err(err)?
                .ok_or("El movimiento ya no está en el libro.")?;
                focus_id = Some(id);
                let position = index.anchors.partition_point(|anchor| anchor.key <= key);
                index
                    .anchors
                    .get(position.saturating_sub(1))
                    .map_or(0, |anchor| anchor.page)
            }
        };
        let mut entries = Vec::with_capacity(PAGE_SIZE);
        if let Some(anchor_index) = index.pages.get(page).and_then(|window| window.anchor) {
            let anchor = &index.anchors[anchor_index];
            let boxes = read.boxes().await?;
            let mut accumulator = ViewAccumulator::new(
                settings.as_ref(),
                &boxes,
                &index.query,
                ViewOptions {
                    initial_balance: Some(anchor.balance_before),
                    collect_suggestions: false,
                },
            )?;
            let next = index
                .anchors
                .get(anchor_index + 1)
                .map(|anchor| &anchor.key);
            read.visit_journal_batches(
                &index.query,
                Some(&anchor.key),
                next,
                !index.query.text.trim().is_empty(),
                |batch| {
                    check()?;
                    for entry in batch {
                        if let Some(mut matched) = accumulator.push(entry)? {
                            matched.entry.notes.zeroize();
                            entries.push(matched.into_view());
                        }
                    }
                    Ok(())
                },
            )
            .await?;
        }
        if focus_id
            .as_ref()
            .is_some_and(|id| !entries.iter().any(|row| row.entry.id == *id))
        {
            return Err(
                "NEXORA_LEDGER_OUTSIDE_QUERY:El movimiento no está incluido en la consulta.".into(),
            );
        }
        if index.newest {
            if first || last {
                focus_id = (if first {
                    entries.first()
                } else {
                    entries.last()
                })
                .map(|row| row.entry.id.clone());
            }
            entries.sort_by(|a, b| b.entry.date.cmp(&a.entry.date));
        }
        if let Some(day) = focus_date {
            focus_id = entries
                .iter()
                .find(|row| {
                    if index.newest {
                        row.entry.date <= day
                    } else {
                        row.entry.date >= day
                    }
                })
                .or_else(|| entries.last())
                .map(|row| row.entry.id.clone());
        }
        check()?;
        read.commit().await?;
        if self.read_revision().await? != index.revision {
            return Err(STALE.into());
        }
        Ok(index.page(page, entries, focus_id))
    }

    pub async fn ledger_entry(&mut self, id: &str) -> Result<Entry> {
        self.entry_by_id(id)
            .await?
            .ok_or_else(|| "El movimiento ya no está en el libro.".into())
    }

    pub async fn ledger_day_selection(
        &mut self,
        view: Uuid,
        day: String,
    ) -> Result<LedgerDaySelection> {
        date(&day)?;
        let index = self
            .ledger
            .iter()
            .find(|index| index.id == view)
            .cloned()
            .ok_or(STALE)?;
        let mut read = StoreTransaction::begin_with_access(self, false).await?;
        let settings = read.settings().await?;
        if read.read_revision().await? != index.revision {
            read.commit().await?;
            return Err(STALE.into());
        }
        let mut ids = Vec::new();
        if (index.query.from.is_empty() || day >= index.query.from)
            && (index.query.to.is_empty() || day <= index.query.to)
        {
            let query = Query {
                from: day.clone(),
                to: day,
                show_empty: false,
                ..index.query.clone()
            };
            let boxes = read.boxes().await?;
            let opening = settings
                .as_ref()
                .map(|settings| amount(&settings.opening_cents, true))
                .transpose()?
                .unwrap_or(0);
            let prior = read
                .opening_for_query(opening, &query.from, Some(index.revision))
                .await?;
            let mut accumulator = ViewAccumulator::new(
                settings.as_ref(),
                &boxes,
                &query,
                ViewOptions {
                    initial_balance: Some(prior),
                    collect_suggestions: false,
                },
            )?;
            read.visit_journal_batches(
                &query,
                None,
                None,
                !query.text.trim().is_empty(),
                |batch| {
                    for entry in batch {
                        if let Some(row) = accumulator.push(entry)? {
                            ids.push(row.entry.id);
                        }
                    }
                    Ok(())
                },
            )
            .await?;
        }
        read.commit().await?;
        if self.read_revision().await? != index.revision {
            return Err(STALE.into());
        }
        Ok(LedgerDaySelection { ids })
    }

    pub async fn mutate_and_open_ledger(
        &mut self,
        action: super::Action,
        query: Query,
    ) -> Result<LedgerOpen> {
        self.mutate_and_open_ordered_ledger(action, query, false)
            .await
    }

    pub async fn mutate_and_open_ordered_ledger(
        &mut self,
        action: super::Action,
        query: Query,
        newest: bool,
    ) -> Result<LedgerOpen> {
        let saved = self.commit_ledger_action(action, &query).await?;
        let mut book = self
            .open_ordered_ledger(query, newest)
            .await
            .map_err(super::mutation::after_commit)?;
        self.describe_ledger_action(saved, &book.page.entries, &mut book.summary)
            .await;
        Ok(book)
    }

    async fn visit_journal_batches(
        &mut self,
        query: &Query,
        start: Option<&JournalKey>,
        end: Option<&JournalKey>,
        include_notes: bool,
        mut visit: impl FnMut(Vec<Entry>) -> Result<()>,
    ) -> Result<()> {
        let to = if query.to.is_empty() {
            "9999-12-31"
        } else {
            query.to.as_str()
        };
        let mut after = start.cloned().unwrap_or_else(|| JournalKey {
            date: query.from.clone(),
            position: i64::MIN,
            id: String::new(),
        });
        let mut inclusive = true;
        loop {
            let cmp = if inclusive { ">=" } else { ">" };
            let upper = if end.is_some() {
                "AND (date,position,id) < (?6,?7,?8)"
            } else {
                ""
            };
            let mut sql = sqlx::query_as::<_, JournalKey>(AssertSqlSafe(format!(
                "SELECT date,position,id FROM journal_entries
                 WHERE (date,position,id) {cmp} (?1,?2,?3) AND date <= ?4 {upper}
                 ORDER BY date,position,id LIMIT ?5"
            )))
            .bind(&after.date)
            .bind(after.position)
            .bind(&after.id)
            .bind(to)
            .bind(READ_BATCH);
            if let Some(end) = end {
                sql = sql.bind(&end.date).bind(end.position).bind(&end.id);
            }
            let keys = sql.fetch_all(&mut self.conn).await.map_err(err)?;
            let Some(last) = keys.last() else {
                return Ok(());
            };
            let ids = serde_json::to_string(&keys.iter().map(|key| &key.id).collect::<Vec<_>>())
                .map_err(err)?;
            let mut entries = Vec::with_capacity(keys.len());
            self.visit_entries_projected(
                ENTRY_IDS,
                None,
                None,
                Some(&ids),
                include_notes,
                |entry| {
                    entries.push(entry);
                    Ok(())
                },
            )
            .await?;
            visit(entries)?;
            if keys.len() < READ_BATCH as usize {
                return Ok(());
            }
            after = last.clone();
            inclusive = false;
        }
    }
}
