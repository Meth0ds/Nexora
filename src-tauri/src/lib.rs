#[cfg(feature = "commercial-licenses")]
pub mod commercial;
pub mod domain;
pub mod exports;
mod security;
/// Stable IPC error shape, independent of translated messages.
#[derive(Debug, serde::Serialize)]
pub struct CommandError {
    pub code: &'static str,
    pub message: String,
    pub committed: bool,
}
pub type CommandResult<T> = std::result::Result<T, CommandError>;
impl From<String> for CommandError {
    fn from(value: String) -> Self {
        for (prefix, code, committed) in [
            ("NEXORA_WRITE_COMMITTED:", "WRITE_COMMITTED", true),
            ("NEXORA_CONFLICT:", "CONFLICT", false),
            ("NEXORA_LEDGER_STALE:", "LEDGER_STALE", false),
            ("NEXORA_LEDGER_OUTSIDE_QUERY:", "LEDGER_OUTSIDE_QUERY", false),
            ("NEXORA_JOB_CANCELLED:", "JOB_CANCELLED", false),
            ("NEXORA_BACKUP_PENDING:", "BACKUP_PENDING", false),
            ("NEXORA_INVALID_DATA:", "INVALID_DATA", false),
            ("NEXORA_UPDATE_IN_PROGRESS:", "UPDATE_IN_PROGRESS", false),
            ("NEXORA_BOOK_LOCKED:", "BOOK_LOCKED", false),
            ("NEXORA_DAY_CREDENTIAL:", "DAY_CREDENTIAL", false),
            ("NEXORA_DAY_THROTTLED:", "DAY_THROTTLED", false),
            ("NEXORA_DAY_CLOSED:", "DAY_CLOSED", false),
            ("NEXORA_OTHER_BOOK:", "OTHER_BOOK", false),
            ("NEXORA_CATALOG_RECOVERY:", "CATALOG_RECOVERY", false),
            ("NEXORA_SECURITY_BUSY:", "SECURITY_BUSY", false),
            ("NEXORA_BAD_CREDENTIAL:", "BAD_CREDENTIAL", false),
            ("NEXORA_CREDENTIAL_REQUIRED:", "CREDENTIAL_REQUIRED", false),
            ("NEXORA_SECURITY_FORMAT:", "SECURITY_FORMAT", false),
            ("NEXORA_SECURITY_DAMAGED:", "SECURITY_DAMAGED", false),
            ("NEXORA_SECURITY_IO:", "SECURITY_IO", false),
            ("NEXORA_SECURITY_CANCELLED:", "SECURITY_CANCELLED", false),
            ("NEXORA_LEGACY_BACKUP_CHANGED:", "LEGACY_BACKUP_CHANGED", false),
            ("NEXORA_LICENSE_REQUIRED:", "LICENSE_REQUIRED", false),
            ("NEXORA_LICENSE_CONFIG:", "LICENSE_CONFIG", false),
            ("NEXORA_LICENSE_NETWORK:", "LICENSE_NETWORK", false),
            ("NEXORA_LICENSE_DEVICE:", "LICENSE_DEVICE", false),
            ("NEXORA_LICENSE_STORAGE:", "LICENSE_STORAGE", false),
            ("NEXORA_LICENSE_RESPONSE:", "LICENSE_RESPONSE", false),
            ("NEXORA_LICENSE_CODE:", "LICENSE_CODE", false),
            ("NEXORA_LICENSE_UNLINKED:", "LICENSE_UNLINKED", false),
            ("NEXORA_LICENSE_APPROVAL:", "LICENSE_APPROVAL", false),
            ("NEXORA_LICENSE_EXPIRED:", "LICENSE_EXPIRED", false),
            ("NEXORA_LICENSE_SEATS:", "LICENSE_SEATS", false),
            ("NEXORA_LICENSE_BUSY:", "LICENSE_BUSY", false),
        ] {
            if let Some(message) = value.strip_prefix(prefix) {
                return Self {
                    code,
                    message: message.into(),
                    committed,
                };
            }
        }
        Self {
            code: "OPERATION_FAILED",
            message: value,
            committed: false,
        }
    }
}
#[cfg(feature = "desktop")]
mod printing;
pub mod store;

#[cfg(feature = "desktop")]
mod desktop;
#[cfg(feature = "desktop")]
pub use desktop::run;

#[cfg(test)]
mod command_error_tests {
    use super::*;
    #[test]
    fn command_error_codes_do_not_depend_on_translated_message_text() {
        let committed = CommandError::from("NEXORA_WRITE_COMMITTED:Lectura fallida".to_owned());
        assert_eq!(
            serde_json::to_value(committed).unwrap(),
            serde_json::json!({"code":"WRITE_COMMITTED","message":"Lectura fallida","committed":true})
        );
        let conflict = CommandError::from("NEXORA_CONFLICT:Actualiza".to_owned());
        assert_eq!(conflict.code, "CONFLICT");
        assert!(!conflict.committed);
        let ordinary = CommandError::from("Disco desconectado".to_owned());
        assert_eq!(ordinary.code, "OPERATION_FAILED");
    }
}
