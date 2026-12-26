use super::{Action, Store};
use crate::domain::{validate_query, BookView, EntryView, Query, Result};
use crate::error_code::ErrorCode;

pub(super) struct MutationReceipt {
    id: String,
    date: Option<String>,
}

pub(super) fn after_commit(error: String) -> String {
    ErrorCode::WriteCommitted.message(error)
}

impl Store {
    pub(super) async fn commit_ledger_action(
        &mut self,
        action: Action,
        query: &Query,
    ) -> Result<MutationReceipt> {
        validate_query(query)?;
        let date = match &action {
            Action::SaveEntry { entry, .. } | Action::SaveEntryWithAttachments { entry, .. } => {
                Some(entry.date.clone())
            }
            _ => None,
        };
        Ok(MutationReceipt {
            id: self.mutate(action).await?,
            date,
        })
    }

    pub(super) async fn describe_ledger_action(
        &mut self,
        receipt: MutationReceipt,
        page: &[EntryView],
        summary: &mut BookView,
    ) {
        let MutationReceipt { id, date } = receipt;
        if let Some(date) = date {
            let balance_for = |rows: &[EntryView]| {
                rows.iter()
                    .find(|row| row.entry.id == id)
                    .map(|row| row.balance_cents.clone())
            };
            let mut balance = balance_for(page).or_else(|| balance_for(&summary.entries));
            if balance.is_none() {
                let day = Query {
                    from: date.clone(),
                    to: date,
                    ..Default::default()
                };
                if let Ok(view) = self.query_view(day).await {
                    balance = balance_for(&view.entries);
                }
            }
            summary.saved_balance_cents = balance;
        }
        summary.saved_id = Some(id);
    }

    pub async fn mutate_and_view(&mut self, action: Action, query: Query) -> Result<BookView> {
        let saved = self.commit_ledger_action(action, &query).await?;
        let mut view = self.view(query).await.map_err(after_commit)?;
        self.describe_ledger_action(saved, &[], &mut view).await;
        Ok(view)
    }
}
