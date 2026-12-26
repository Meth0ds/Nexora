use crate::{domain::Result, security::random};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use lopdf::{
    dictionary,
    encryption::{
        crypt_filters::{Aes256CryptFilter, CryptFilter},
        EncryptionState, EncryptionVersion, Permissions,
    },
    Document, Object,
};
use std::{collections::BTreeMap, sync::Arc};
use zeroize::Zeroizing;

const PASSWORD_LENGTH: std::ops::RangeInclusive<usize> = 15..=127;
const PASSWORD_ERROR: &str =
    "Usa de 15 a 127 caracteres, con letras de la A a la Z, números, espacios o símbolos ASCII.";
const PDF_ERROR: &str =
    "No se ha podido cifrar este PDF. Vuelve a preparar el informe e inténtalo.";

pub(crate) fn protected_pdf_request(
    payload: &[u8],
) -> Result<(Zeroizing<String>, Zeroizing<Vec<u8>>)> {
    let (&length, contents) = payload.split_first().ok_or(PDF_ERROR)?;
    let (password, pdf) = contents
        .split_at_checked(length as usize)
        .ok_or(PDF_ERROR)?;
    let password = std::str::from_utf8(password).map_err(|_| PASSWORD_ERROR)?;
    validate_password(password)?;
    if !pdf.starts_with(b"%PDF-") {
        return Err(PDF_ERROR.into());
    }
    Ok((
        Zeroizing::new(password.to_owned()),
        Zeroizing::new(pdf.to_vec()),
    ))
}

fn validate_password(password: &str) -> Result<()> {
    // macOS PDFKit cannot open standard AES-256 PDFs with non-ASCII passwords.
    if !PASSWORD_LENGTH.contains(&password.len())
        || !password.bytes().all(|byte| (b' '..=b'~').contains(&byte))
        || password.trim().is_empty()
    {
        return Err(PASSWORD_ERROR.into());
    }
    Ok(())
}

pub(crate) fn encrypt_report(bytes: &[u8], password: &str) -> Result<Vec<u8>> {
    validate_password(password)?;
    let mut document = Document::load_mem(bytes).map_err(|_| PDF_ERROR)?;
    if document.is_encrypted() {
        return Err(PDF_ERROR.into());
    }
    document.version = "1.7".to_owned();
    document.catalog_mut().map_err(|_| PDF_ERROR)?.set(
        "Extensions",
        dictionary! {
            "ADBE" => dictionary! { "BaseVersion" => Object::Name(b"1.7".to_vec()), "ExtensionLevel" => 8 },
        },
    );

    let key = random::<32>()?;
    let owner_entropy = random::<32>()?;
    let owner = Zeroizing::new(URL_SAFE_NO_PAD.encode(owner_entropy.as_slice()));
    let crypt_filter = Arc::new(Aes256CryptFilter) as Arc<dyn CryptFilter>;
    let state = EncryptionState::try_from(EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: BTreeMap::from([(b"StdCF".to_vec(), crypt_filter)]),
        file_encryption_key: &*key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: &owner,
        user_password: password,
        permissions: Permissions::all(),
    })
    .map_err(|_| PDF_ERROR)?;
    document.encrypt(&state).map_err(|_| PDF_ERROR)?;
    let mut result = Vec::new();
    document.save_to(&mut result).map_err(|_| PDF_ERROR)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{
        content::{Content, Operation},
        Stream,
    };

    const PASSWORD: &str = "Frase segura para Nexora 42";
    const MARKER: &str = "Movimiento ficticio Nexora";

    fn sample() -> Vec<u8> {
        let mut document = Document::with_version("1.7");
        let pages_id = document.new_object_id();
        let font = document.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        });
        let mut pages = Vec::new();
        for index in 1..=2 {
            let stream = Content {
                operations: vec![
                    Operation::new("BT", vec![]),
                    Operation::new("Tf", vec![Object::Name(b"F1".to_vec()), 18.into()]),
                    Operation::new("Td", vec![40.into(), 700.into()]),
                    Operation::new(
                        "Tj",
                        vec![Object::string_literal(format!("{MARKER} {index}"))],
                    ),
                    Operation::new("ET", vec![]),
                ],
            };
            let content =
                document.add_object(Stream::new(dictionary! {}, stream.encode().unwrap()));
            let page = document.add_object(dictionary! {
                "Type" => "Page", "Parent" => pages_id, "Contents" => content,
            });
            pages.push(Object::Reference(page));
        }
        document.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Count" => 2,
                "Kids" => pages,
                "MediaBox" => vec![0.into(), 0.into(), 595.into(), 842.into()],
                "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
            }),
        );
        let root = document.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        let info = document.add_object(
            dictionary! { "Title" => Object::string_literal("Nexora ficticio privado") },
        );
        document.trailer.set("Root", root);
        document.trailer.set("Info", info);
        let mut result = Vec::new();
        document.save_to(&mut result).unwrap();
        result
    }

    #[test]
    fn encrypted_pdf_demands_the_password_and_preserves_every_page() {
        let bytes = sample();
        let encrypted = encrypt_report(&bytes, PASSWORD).unwrap();
        // A caller can use Poppler or another viewer against the same sample.
        if let Some(directory) = std::env::var_os("NEXORA_TEST_PDF_DIRECTORY") {
            let directory = std::path::PathBuf::from(directory);
            std::fs::write(directory.join("original.pdf"), &bytes).unwrap();
            std::fs::write(directory.join("protegido.pdf"), &encrypted).unwrap();
        }
        for marker in [MARKER, "Nexora ficticio privado", PASSWORD] {
            assert!(!encrypted
                .windows(marker.len())
                .any(|part| part == marker.as_bytes()));
        }
        let locked = Document::load_mem(&encrypted).unwrap();
        let spec = locked.get_encrypted().unwrap();
        assert_eq!(spec.get(b"R").unwrap().as_i64().unwrap(), 6);
        assert!(spec.get(b"EncryptMetadata").unwrap().as_bool().unwrap());
        for invalid in ["", "otra contrasena equivocada"] {
            assert!(Document::load_mem_with_options(
                &encrypted,
                lopdf::LoadOptions::with_password(invalid)
            )
            .is_err());
        }
        let document = Document::load_mem_with_options(
            &encrypted,
            lopdf::LoadOptions::with_password(PASSWORD),
        )
        .unwrap();
        let original = Document::load_mem(&bytes).unwrap();
        assert_eq!(original.get_pages().len(), 2, "páginas del original");
        for (page, id) in document.get_pages() {
            assert_eq!(
                document.get_page_content(id),
                original.get_page_content(original.get_pages()[&page]),
            );
        }
        assert_eq!(document.get_pages().len(), 2);
    }

    #[test]
    fn rejects_invalid_credentials_and_malformed_requests_before_saving() {
        assert!(validate_password("Contraseña con tilde").is_err());
        assert!(validate_password("Contrasen\u{303}a con tilde").is_err());
        assert!(validate_password(&"a".repeat(14)).is_err());
        assert!(validate_password(&"a".repeat(128)).is_err());
        assert!(validate_password(&" ".repeat(20)).is_err());
        assert!(validate_password("abc abc abc abc\nabc").is_err());
        assert!(validate_password(&"a".repeat(15)).is_ok());
        assert!(validate_password(&"a".repeat(127)).is_ok());
        assert!(protected_pdf_request(&[50, 0, 0]).is_err());
        assert!(protected_pdf_request(&[3, 0xff, 0xff, 0xff]).is_err());
        assert!(encrypt_report(b"%PDF-1.7 sin objetos", PASSWORD).is_err());
        assert!(encrypt_report(&sample(), "").is_err());

        let mut input = vec![PASSWORD.len() as u8];
        input.extend_from_slice(PASSWORD.as_bytes());
        input.extend_from_slice(b"%PDF-prueba");
        let (password, bytes) = protected_pdf_request(&input).unwrap();
        assert_eq!(password.as_str(), PASSWORD);
        assert_eq!(bytes.as_slice(), b"%PDF-prueba");
    }
}
