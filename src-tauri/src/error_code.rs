//! Error codes shared by storage, commands and the interface.
//!
//! Errors travel through the store as text. This is the only place that knows
//! how a code is written into that text and read back from it.
use std::fmt::Display;

const MARK: &str = "NEXORA_";

macro_rules! codes {
    ($($variant:ident => $name:literal),+ $(,)?) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        pub(crate) enum ErrorCode { $($variant),+ }

        impl ErrorCode {
            #[cfg(test)]
            pub(crate) const ALL: &'static [Self] = &[$(Self::$variant),+];

            /// The name the interface receives.
            pub(crate) const fn name(self) -> &'static str {
                match self { $(Self::$variant => $name),+ }
            }

            fn from_name(name: &str) -> Option<Self> {
                match name { $($name => Some(Self::$variant),)+ _ => None }
            }
        }
    };
}

codes! {
    WriteCommitted => "WRITE_COMMITTED",
    Conflict => "CONFLICT",
    LedgerStale => "LEDGER_STALE",
    LedgerOutsideQuery => "LEDGER_OUTSIDE_QUERY",
    JobCancelled => "JOB_CANCELLED",
    BackupPending => "BACKUP_PENDING",
    InvalidData => "INVALID_DATA",
    UpdateInProgress => "UPDATE_IN_PROGRESS",
    BookLocked => "BOOK_LOCKED",
    DayCredential => "DAY_CREDENTIAL",
    DayThrottled => "DAY_THROTTLED",
    DayClosed => "DAY_CLOSED",
    OtherBook => "OTHER_BOOK",
    CatalogRecovery => "CATALOG_RECOVERY",
    SecurityBusy => "SECURITY_BUSY",
    BadCredential => "BAD_CREDENTIAL",
    CredentialRequired => "CREDENTIAL_REQUIRED",
    SecurityFormat => "SECURITY_FORMAT",
    SecurityDamaged => "SECURITY_DAMAGED",
    SecurityIo => "SECURITY_IO",
    SecurityCancelled => "SECURITY_CANCELLED",
    LegacyBackupChanged => "LEGACY_BACKUP_CHANGED",
    LicenseRequired => "LICENSE_REQUIRED",
    LicenseConfig => "LICENSE_CONFIG",
    LicenseNetwork => "LICENSE_NETWORK",
    LicenseDevice => "LICENSE_DEVICE",
    LicenseStorage => "LICENSE_STORAGE",
    LicenseResponse => "LICENSE_RESPONSE",
    LicenseCode => "LICENSE_CODE",
    LicenseUnlinked => "LICENSE_UNLINKED",
    LicenseApproval => "LICENSE_APPROVAL",
    LicenseExpired => "LICENSE_EXPIRED",
    LicenseSeats => "LICENSE_SEATS",
    LicenseBusy => "LICENSE_BUSY",
}

impl ErrorCode {
    /// Attach this code to a message for the user.
    pub(crate) fn message(self, message: impl Display) -> String {
        format!("{MARK}{}:{message}", self.name())
    }

    /// Split an error into its code and the message for the user.
    pub(crate) fn split(error: &str) -> Option<(Self, &str)> {
        let (name, message) = error.strip_prefix(MARK)?.split_once(':')?;
        Some((Self::from_name(name)?, message))
    }

    pub(crate) fn is(self, error: &str) -> bool {
        Self::split(error).is_some_and(|(code, _)| code == self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::Path};

    #[test]
    fn every_code_survives_the_trip_through_text() {
        for &code in ErrorCode::ALL {
            let error = code.message("Detalle: con dos puntos");
            assert_eq!(
                ErrorCode::split(&error),
                Some((code, "Detalle: con dos puntos"))
            );
            assert!(code.is(&error));
        }
        assert_eq!(ErrorCode::split("Disco desconectado"), None);
        assert_eq!(ErrorCode::split("NEXORA_INEXISTENTE:Texto"), None);
    }

    fn check(directory: &Path, unknown: &mut Vec<String>) {
        for item in fs::read_dir(directory).unwrap().flatten() {
            let path = item.path();
            if path.is_dir() {
                check(&path, unknown);
                continue;
            }
            if path.extension().is_none_or(|value| value != "rs") || path.ends_with("error_code.rs")
            {
                continue;
            }
            let source = fs::read_to_string(&path).unwrap();
            for literal in source.split(&format!("\"{MARK}")).skip(1) {
                let name: String = literal
                    .chars()
                    .take_while(|c| c.is_ascii_uppercase() || *c == '_')
                    .collect();
                // Environment variables share the mark but have no separator.
                if literal[name.len()..].starts_with(':') && ErrorCode::from_name(&name).is_none() {
                    unknown.push(format!("{}: {MARK}{name}", path.display()));
                }
            }
        }
    }

    #[test]
    fn no_source_file_uses_a_code_that_does_not_exist() {
        let mut unknown = Vec::new();
        check(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
            &mut unknown,
        );
        assert!(unknown.is_empty(), "{unknown:#?}");
    }
}
