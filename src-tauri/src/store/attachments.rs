use super::{err, Store};
use crate::domain::Result;
use serde::Serialize;
use sha2::{Digest, Sha256};
use sqlx::Row;
use std::{io::Cursor, path::Path};
use uuid::Uuid;
use zeroize::Zeroizing;

const FILE_LIMIT: u64 = 10 * 1024 * 1024;
const MAX_PIXELS: u64 = 16_000_000;

#[derive(Serialize, sqlx::FromRow)]
pub struct AttachmentInfo {
    name: String,
    mime: String,
    size: i64,
    id: String,
}

fn inspect_file(data: &[u8]) -> Result<&'static str> {
    if data.starts_with(b"%PDF-") {
        let document = lopdf::Document::load_mem(data)
            .map_err(|_| "El PDF está dañado o no se puede abrir.")?;
        if document.is_encrypted() || document.get_pages().is_empty() {
            return Err("Selecciona un PDF con páginas que se pueda abrir sin contraseña.".into());
        }
        return Ok("application/pdf");
    }
    let format = image::guess_format(data).map_err(|_| "Selecciona un PDF, PNG o JPEG válido.")?;
    let mime = match format {
        image::ImageFormat::Png => "image/png",
        image::ImageFormat::Jpeg => "image/jpeg",
        _ => return Err("Selecciona un PDF, PNG o JPEG.".into()),
    };
    let (width, height) = image::ImageReader::with_format(Cursor::new(data), format)
        .into_dimensions()
        .map_err(|_| "No se pudo leer la imagen.")?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err("La imagen supera el límite de 16 megapíxeles.".into());
    }
    let mut reader = image::ImageReader::with_format(Cursor::new(data), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(width);
    limits.max_image_height = Some(height);
    limits.max_alloc = Some(160 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map_err(|_| "La imagen está dañada.")?;
    Ok(mime)
}

impl Store {
    pub async fn movement_attachments(&mut self, entry: &str) -> Result<Vec<AttachmentInfo>> {
        sqlx::query_as(
            "SELECT id,name,mime,size FROM movement_attachments WHERE entry_id=? ORDER BY name,id",
        )
        .bind(entry)
        .fetch_all(&mut self.conn)
        .await
        .map_err(err)
    }

    pub async fn attachment_content(&mut self, id: Uuid) -> Result<(String, Zeroizing<Vec<u8>>)> {
        let row = sqlx::query("SELECT mime,content FROM movement_attachments WHERE id=?")
            .bind(id.to_string())
            .fetch_optional(&mut self.conn)
            .await
            .map_err(err)?
            .ok_or("El comprobante ya no está disponible.")?;
        Ok((row.get("mime"), Zeroizing::new(row.get("content"))))
    }

    async fn attachment_day(&mut self, entry: &str) -> Result<()> {
        let day: String =
            sqlx::query_scalar("SELECT date FROM journal_entries WHERE id=? AND voided=0")
                .bind(entry)
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?
                .ok_or("El movimiento no está disponible para cambios.")?;
        self.ensure_day_open(&day).await
    }

    pub(super) async fn add_attachment(&mut self, entry: String, path: String) -> Result<String> {
        use tokio::io::AsyncReadExt;
        self.attachment_day(&entry).await?;
        let path = Path::new(&path);
        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .filter(|value| !value.chars().any(char::is_control))
            .ok_or("El nombre del archivo no es válido.")?
            .to_owned();
        let file = tokio::fs::File::open(path).await.map_err(err)?;
        if !file.metadata().await.map_err(err)?.is_file() {
            return Err("Selecciona un archivo.".into());
        }
        let mut bytes = Zeroizing::new(Vec::new());
        file.take(FILE_LIMIT + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(err)?;
        if bytes.len() as u64 > FILE_LIMIT {
            return Err("El comprobante supera 10 MiB.".into());
        }
        let (bytes, mime) = tokio::task::spawn_blocking(move || {
            let mime = inspect_file(&bytes)?;
            Ok::<_, String>((bytes, mime))
        })
        .await
        .map_err(err)??;
        let digest = format!("{:x}", Sha256::digest(&*bytes));
        if let Some(existing) = sqlx::query_scalar::<_, String>(
            "SELECT id FROM movement_attachments WHERE entry_id=? AND digest=?",
        )
        .bind(&entry)
        .bind(&digest)
        .fetch_optional(&mut self.conn)
        .await
        .map_err(err)?
        {
            return Ok(existing);
        }
        let id = Uuid::new_v4().to_string();
        sqlx::query("INSERT INTO movement_attachments(id,entry_id,name,mime,size,digest,content) VALUES(?,?,?,?,?,?,?)")
            .bind(&id).bind(&entry).bind(&name).bind(mime).bind(bytes.len() as i64)
            .bind(&digest).bind(bytes.as_slice()).execute(&mut self.conn).await.map_err(err)?;
        self.audit(
            Some(&entry),
            "comprobante añadido",
            None,
            Some(serde_json::json!({"id":id,"name":name,"digest":digest}).to_string()),
        )
        .await?;
        Ok(id)
    }

    pub(super) async fn remove_attachment(&mut self, id: Uuid) -> Result<String> {
        let id = id.to_string();
        let entry: String =
            sqlx::query_scalar("SELECT entry_id FROM movement_attachments WHERE id=?")
                .bind(&id)
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?
                .ok_or("El comprobante ya se retiró.")?;
        self.attachment_day(&entry).await?;
        let row = sqlx::query("DELETE FROM movement_attachments WHERE id=? RETURNING name,digest")
            .bind(&id)
            .fetch_one(&mut self.conn)
            .await
            .map_err(err)?;
        self.audit(Some(&entry), "comprobante retirado", Some(serde_json::json!({"id":id,"name":row.get::<String,_>("name"),"digest":row.get::<String,_>("digest")}).to_string()), None).await?;
        Ok(id)
    }
}
