use crate::{domain::Result, security};
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::Path,
    time::{Duration, Instant, SystemTime},
};
use uuid::Uuid;

const FILE: &str = "idle-lock.json";
const INVALID_MINUTES: &str =
    "NEXORA_INVALID_DATA:Introduce un número entero entre 1 y 120 minutos.";
pub(super) const READ_ERROR: &str =
    "No se pudo leer el ajuste de bloqueo automático. Se aplican 5 minutos por seguridad. Guarda el ajuste para sustituirlo.";

#[derive(Clone, Copy, PartialEq, Eq, Debug, Deserialize, Serialize)]
pub(super) struct Preference {
    pub enabled: bool,
    pub minutes: u16,
}

impl Default for Preference {
    fn default() -> Self {
        Self {
            enabled: false,
            minutes: 5,
        }
    }
}

impl Preference {
    pub(super) fn load(directory: &Path) -> Result<Self> {
        match fs::read(directory.join(FILE)) {
            Ok(bytes) => {
                let value: Self = serde_json::from_slice(&bytes).map_err(|_| READ_ERROR)?;
                value.validate()
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::default()),
            Err(_) => Err(READ_ERROR.into()),
        }
    }

    fn validate(self) -> Result<Self> {
        if !(1..=120).contains(&self.minutes) {
            return Err(INVALID_MINUTES.into());
        }
        Ok(self)
    }

    pub(super) fn save(self, directory: &Path) -> Result<()> {
        self.validate()?;
        let bytes = serde_json::to_vec(&self).map_err(|error| error.to_string())?;
        security::replace(directory, &directory.join(FILE), &bytes)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Moment {
    monotonic: Instant,
    wall: SystemTime,
}

impl Moment {
    pub(super) fn now() -> Self {
        Self {
            monotonic: Instant::now(),
            wall: SystemTime::now(),
        }
    }
}

#[derive(Default)]
pub(super) struct Timer(Option<(Uuid, Moment)>);

impl Timer {
    pub(super) fn arm(&mut self, session: Option<Uuid>, now: Moment) {
        self.0 = session.map(|id| (id, now));
    }

    pub(super) fn resume(&mut self, previous: Option<Uuid>, session: Uuid, now: Moment) {
        let last = self
            .0
            .filter(|(active, _)| Some(*active) == previous)
            .map_or(now, |(_, last)| last);
        self.arm(Some(session), last);
    }

    pub(super) fn expired(&self, session: Uuid, now: Moment, preference: Preference) -> bool {
        self.0.is_some_and(|(active, last)| {
            let duration = Duration::from_secs(u64::from(preference.minutes) * 60);
            preference.enabled
                && active == session
                && (now.monotonic.saturating_duration_since(last.monotonic) >= duration
                    || now
                        .wall
                        .duration_since(last.wall)
                        .is_ok_and(|elapsed| elapsed >= duration))
        })
    }

    pub(super) fn activity(&mut self, session: Uuid, now: Moment, preference: Preference) {
        if self.0.is_some_and(|(active, _)| active == session)
            && !self.expired(session, now, preference)
        {
            self.arm(Some(session), now);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preference_defaults_validates_and_survives_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        assert_eq!(Preference::load(path).unwrap(), Preference::default());
        for minutes in [1, 120] {
            let value = Preference {
                enabled: true,
                minutes,
            };
            value.save(path).unwrap();
            assert_eq!(Preference::load(path).unwrap(), value);
        }
        for minutes in [0, 121] {
            assert!(Preference {
                enabled: false,
                minutes
            }
            .save(path)
            .is_err());
            assert_eq!(Preference::load(path).unwrap().minutes, 120);
        }
        let disabled = Preference {
            enabled: false,
            minutes: 42,
        };
        disabled.save(path).unwrap();
        assert_eq!(Preference::load(path).unwrap(), disabled);
        fs::write(path.join(FILE), b"{").unwrap();
        assert!(Preference::load(path).is_err());
    }

    #[test]
    fn active_input_resets_the_session_but_late_or_foreign_input_does_not() {
        let start = Moment::now();
        let tick = |monotonic, wall| Moment {
            monotonic: start.monotonic + Duration::from_secs(monotonic),
            wall: start.wall + Duration::from_secs(wall),
        };
        let mut timer = Timer::default();
        let preference = Preference {
            enabled: true,
            minutes: 1,
        };
        let session = Uuid::new_v4();
        let next = Uuid::new_v4();
        timer.arm(Some(session), start);
        assert!(!timer.expired(session, tick(59, 59), preference));
        timer.activity(session, tick(59, 59), preference);
        assert!(!timer.expired(session, tick(60, 60), preference));
        timer.activity(next, tick(100, 100), preference);
        assert!(timer.expired(session, tick(119, 119), preference));
        timer.activity(session, tick(119, 119), preference);
        assert!(timer.expired(session, tick(120, 120), preference));
        timer.resume(Some(session), next, tick(120, 120));
        assert!(!timer.expired(session, tick(180, 180), preference));
        assert!(timer.expired(next, tick(120, 120), preference));
        timer.resume(None, next, tick(120, 120));
        assert!(!timer.expired(next, tick(120, 120), preference));
        assert!(timer.expired(next, tick(121, 180), preference));
        assert!(timer.expired(next, tick(180, 100), preference));
        assert!(!timer.expired(next, tick(180, 180), Preference::default()));
        timer.arm(None, tick(180, 180));
        assert!(!timer.expired(next, tick(181, 181), preference));
    }
}
