use super::{add, amount, CashBox, Entry, Kind, Query, Result, MAX_CENTS};
use std::collections::{HashMap, HashSet};

pub(crate) struct QueryMatcher<'a> {
    q: &'a Query,
    pub(super) box_names: HashMap<&'a str, &'a str>,
    pub(super) selected_boxes: HashSet<&'a str>,
    min: i64,
    max: i64,
    amount_filtered: bool,
    search: String,
}

impl<'a> QueryMatcher<'a> {
    pub(crate) fn new(q: &'a Query, boxes: &'a [CashBox]) -> Result<Self> {
        let min = if q.min_cents.is_empty() {
            0
        } else {
            amount(&q.min_cents, true)?
        };
        let max = if q.max_cents.is_empty() {
            MAX_CENTS
        } else {
            amount(&q.max_cents, true)?
        };
        if min > max {
            return Err("importe: El mínimo supera al máximo.".into());
        }
        let amount_filtered = !q.min_cents.is_empty() || !q.max_cents.is_empty();
        Ok(Self {
            q,
            box_names: boxes
                .iter()
                .map(|b| (b.id.as_str(), b.name.as_str()))
                .collect(),
            selected_boxes: q.boxes.iter().map(String::as_str).collect(),
            min,
            max,
            amount_filtered,
            search: q.text.trim().to_lowercase(),
        })
    }

    // The outer Option is membership. A pending box amount can match while
    // its contribution to the chosen boxes is still unknown.
    pub(crate) fn attributed(&self, e: &Entry, cents: i64) -> Result<Option<Option<i64>>> {
        let Self {
            q,
            box_names,
            selected_boxes,
            min,
            max,
            amount_filtered,
            search,
        } = self;
        let names = if search.is_empty() {
            String::new()
        } else {
            e.boxes
                .iter()
                .filter_map(|id| box_names.get(id.as_str()).copied())
                .collect::<Vec<_>>()
                .join(" ")
        };
        if (!q.from.is_empty() && e.date < q.from)
            || (!q.to.is_empty() && e.date > q.to)
            || (e.voided && !q.include_voided)
            || !match q.kind.as_str() {
                "" => true,
                "income" => e.kind.sign() > 0 && !e.kind.is_adjustment(),
                "outgoing" => e.kind.sign() < 0 && !e.kind.is_adjustment(),
                "adjustments" => e.kind.is_adjustment(),
                "ordinary" => !e.kind.is_adjustment(),
                value => e.kind.as_str() == value,
            }
            || (q.without_category && !e.category.is_empty())
            || (!q.category.is_empty()
                && e.category != q.category
                && !q.category_members.contains(&e.category))
            || (!search.is_empty()
                && !format!("{} {} {} {}", e.concept, e.notes, e.category, names)
                    .to_lowercase()
                    .contains(search.as_str()))
        {
            return Ok(None);
        }
        let mut attributed = Some(cents);
        if !q.boxes.is_empty() {
            if !(e.kind == Kind::Collection || e.kind.is_outgoing())
                || !e.boxes.iter().any(|b| selected_boxes.contains(b.as_str()))
            {
                return Ok(None);
            }
            if e.allocated {
                let mut sum = 0;
                for a in &e.allocations {
                    if selected_boxes.contains(a.box_id.as_str()) {
                        sum = add(sum, amount(&a.cents, false)?)?;
                    }
                }
                attributed = Some(sum);
            } else if !e.boxes.iter().all(|b| selected_boxes.contains(b.as_str())) {
                attributed = None;
            }
        }
        // A box query presents the amount attributed to its selected boxes.
        // Undistributed amounts cannot satisfy an explicit numeric range.
        if *amount_filtered && attributed.is_none_or(|value| value < *min || value > *max) {
            return Ok(None);
        }
        // A comparison detail shows one allocation from the movements that
        // already matched the original filters, including their amount range.
        if !q.attributed_box.is_empty() {
            let Some(allocation) = e.allocations.iter().find(|allocation| {
                e.kind == Kind::Collection && e.allocated && allocation.box_id == q.attributed_box
            }) else {
                return Ok(None);
            };
            attributed = Some(amount(&allocation.cents, false)?);
        }
        Ok(Some(attributed))
    }
}
