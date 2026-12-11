use crate::domain::Result;
use std::{collections::VecDeque, sync::Mutex};
use uuid::Uuid;

pub(super) const CANCELLED: &str = "NEXORA_JOB_CANCELLED:Se canceló la operación.";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum JobKind {
    Ledger,
    Report,
}

#[derive(Default)]
pub(super) struct BookJobs {
    state: Mutex<JobState>,
}

#[derive(Default)]
struct JobState {
    ledger: Option<(Uuid, Uuid)>,
    report: Option<(Uuid, Uuid)>,
    cancelled: VecDeque<(Uuid, Uuid)>,
}

pub(super) struct BookJob<'a> {
    jobs: &'a BookJobs,
    key: (Uuid, Uuid),
    kind: JobKind,
}

impl BookJobs {
    pub(super) fn start(&self, session: Uuid, request: Uuid, kind: JobKind) -> Result<BookJob<'_>> {
        let mut state = self.state.lock().map_err(|_| CANCELLED)?;
        let key = (session, request);
        if let Some(index) = state.cancelled.iter().position(|old| *old == key) {
            state.cancelled.remove(index);
            return Err(CANCELLED.into());
        }
        *state.slot(kind) = Some(key);
        Ok(BookJob {
            jobs: self,
            key,
            kind,
        })
    }

    pub(super) fn cancel(&self, session: Uuid, request: Uuid) -> Result<()> {
        let mut state = self.state.lock().map_err(|_| CANCELLED)?;
        let key = (session, request);
        if state.ledger == Some(key) {
            state.ledger = None;
        } else if state.report == Some(key) {
            state.report = None;
        } else if !state.cancelled.contains(&key) {
            state.cancelled.push_front(key);
            state.cancelled.truncate(32);
        }
        Ok(())
    }
}

impl JobState {
    fn slot(&mut self, kind: JobKind) -> &mut Option<(Uuid, Uuid)> {
        match kind {
            JobKind::Ledger => &mut self.ledger,
            JobKind::Report => &mut self.report,
        }
    }
}

impl BookJob<'_> {
    pub(super) fn check(&self) -> Result<()> {
        let mut state = self.jobs.state.lock().map_err(|_| CANCELLED)?;
        if *state.slot(self.kind) == Some(self.key) {
            Ok(())
        } else {
            Err(CANCELLED.into())
        }
    }
}

impl Drop for BookJob<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.jobs.state.lock() {
            let slot = state.slot(self.kind);
            if *slot == Some(self.key) {
                *slot = None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn cancellation_before_admission_does_not_clear_a_newer_job() {
        let session = Uuid::new_v4();
        let jobs = BookJobs::default();
        let old = Uuid::new_v4();
        let future = Uuid::new_v4();
        let active = jobs.start(session, old, JobKind::Ledger).unwrap();
        jobs.cancel(session, future).unwrap();
        assert!(jobs.start(session, future, JobKind::Ledger).is_err());
        assert!(active.check().is_ok());
        let next = jobs
            .start(session, Uuid::new_v4(), JobKind::Ledger)
            .unwrap();
        assert!(active.check().is_err());
        drop(active);
        assert!(next.check().is_ok());
    }
}
