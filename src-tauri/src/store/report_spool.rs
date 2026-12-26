use super::{err, ReportKind, Store};
use crate::{
    domain::{BookView, EntryView, Query, Result},
    security::{self, Key},
};
use chacha20poly1305::{
    aead::{AeadInPlace, KeyInit},
    XChaCha20Poly1305,
};
use serde::Serialize;
use tempfile::TempDir;
use uuid::Uuid;
use zeroize::Zeroizing;

const ROWS_PER_BLOCK: usize = 500;
const MISSING: &str = "El informe ya no está disponible. Vuelve a prepararlo.";

#[derive(Serialize)]
pub struct PreparedReportPages {
    pub id: Uuid,
    pub summary: BookView,
    pub chunks: usize,
    pub count: usize,
    pub first_date: Option<String>,
    pub last_date: Option<String>,
}

pub(super) struct ReportSpool {
    id: Uuid,
    directory: TempDir,
    key: Key,
    chunks: usize,
    #[cfg(feature = "desktop")]
    export: Option<(Uuid, crate::exports::stream::StreamExport)>,
}

impl ReportSpool {
    fn new() -> Result<Self> {
        Ok(Self {
            id: Uuid::new_v4(),
            directory: tempfile::Builder::new()
                .prefix("nexora-report-")
                .tempdir()
                .map_err(err)?,
            key: security::random()?,
            chunks: 0,
            #[cfg(feature = "desktop")]
            export: None,
        })
    }

    fn write(&mut self, entries: &[EntryView]) -> Result<()> {
        let nonce = security::random::<24>()?;
        let mut data = Zeroizing::new(serde_json::to_vec(entries).map_err(err)?);
        let tag = XChaCha20Poly1305::new((&*self.key).into())
            .encrypt_in_place_detached((&*nonce).into(), &self.chunks.to_le_bytes(), &mut data)
            .map_err(|_| "No se pudo preparar el bloque del informe.")?;
        use std::io::Write;
        let mut file =
            std::fs::File::create_new(self.directory.path().join(self.chunks.to_string()))
                .map_err(err)?;
        file.write_all(&*nonce)
            .and_then(|_| file.write_all(&tag))
            .and_then(|_| file.write_all(&data))
            .map_err(err)?;
        self.chunks += 1;
        Ok(())
    }

    fn read(&self, chunk: usize) -> Result<Vec<EntryView>> {
        if chunk >= self.chunks {
            return Err(MISSING.into());
        }
        let bytes = Zeroizing::new(
            std::fs::read(self.directory.path().join(chunk.to_string())).map_err(err)?,
        );
        if bytes.len() < 40 {
            return Err(MISSING.into());
        }
        let mut data = Zeroizing::new(bytes[40..].to_vec());
        XChaCha20Poly1305::new((&*self.key).into())
            .decrypt_in_place_detached(
                (&bytes[..24]).into(),
                &chunk.to_le_bytes(),
                &mut data,
                (&bytes[24..40]).into(),
            )
            .map_err(|_| MISSING)?;
        serde_json::from_slice(&data).map_err(err)
    }
}

struct ReportBlocks {
    spool: ReportSpool,
    buffer: Vec<EntryView>,
    first_date: Option<String>,
    last_date: Option<String>,
    count: usize,
}

impl ReportBlocks {
    fn new() -> Result<Self> {
        Ok(Self {
            spool: ReportSpool::new()?,
            buffer: Vec::with_capacity(ROWS_PER_BLOCK),
            first_date: None,
            last_date: None,
            count: 0,
        })
    }

    fn push(&mut self, row: EntryView) -> Result<()> {
        if self.first_date.is_none() {
            self.first_date = Some(row.entry.date.clone());
        }
        if self.last_date.as_deref() != Some(&row.entry.date) {
            self.last_date = Some(row.entry.date.clone());
        }
        self.count += 1;
        self.buffer.push(row);
        if self.buffer.len() == ROWS_PER_BLOCK {
            self.spool.write(&self.buffer)?;
            self.buffer.clear();
        }
        Ok(())
    }

    fn publish(mut self, store: &mut Store, summary: BookView) -> Result<PreparedReportPages> {
        if !self.buffer.is_empty() {
            self.spool.write(&self.buffer)?;
        }
        let report = PreparedReportPages {
            id: self.spool.id,
            summary,
            count: self.count,
            chunks: self.spool.chunks,
            first_date: self.first_date,
            last_date: self.last_date,
        };
        store.report_spool = Some(self.spool);
        Ok(report)
    }
}

impl Store {
    pub async fn prepare_selection_report_pages(
        &mut self,
        query: Query,
        kind: ReportKind,
        include_notes: bool,
        selection: Uuid,
        mut check: impl FnMut() -> Result<()>,
    ) -> Result<PreparedReportPages> {
        check()?;
        let revision = self.read_revision().await?;
        self.selection.check_report(selection, revision)?;
        let mut blocks = ReportBlocks::new()?;
        let summary = self
            .visit_selected_report(query, kind, include_notes, &mut check, |row| {
                blocks.push(row)
            })
            .await?;
        if self.read_revision().await? != revision {
            return Err(
                "El libro ha cambiado. Revisa la selección antes de preparar el informe.".into(),
            );
        }
        check()?;
        blocks.publish(self, summary)
    }

    pub async fn prepare_report_pages(
        &mut self,
        query: Query,
        kind: ReportKind,
        include_notes: bool,
        mut check: impl FnMut() -> Result<()>,
    ) -> Result<PreparedReportPages> {
        check()?;
        let mut blocks = ReportBlocks::new()?;
        let summary = self
            .visit_report_period(
                query,
                kind,
                include_notes,
                false,
                &mut check,
                Some(|row| blocks.push(row)),
            )
            .await?;
        check()?;
        blocks.publish(self, summary)
    }

    pub fn report_page(&self, id: Uuid, chunk: usize) -> Result<Vec<EntryView>> {
        self.report_spool
            .as_ref()
            .filter(|spool| spool.id == id)
            .ok_or(MISSING)?
            .read(chunk)
    }

    pub fn release_report_pages(&mut self, id: Uuid) {
        if self
            .report_spool
            .as_ref()
            .is_some_and(|spool| spool.id == id)
        {
            self.report_spool.take();
        }
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn begin_stream_export(
        &mut self,
        id: Uuid,
        path: std::path::PathBuf,
        format: &str,
    ) -> Result<Uuid> {
        let spool = self
            .report_spool
            .as_mut()
            .filter(|spool| spool.id == id)
            .ok_or(MISSING)?;
        if spool.export.is_some() {
            return Err("Ya hay una exportación en preparación.".into());
        }
        let token = Uuid::new_v4();
        spool.export = Some((
            token,
            crate::exports::stream::StreamExport::new(path, format)?,
        ));
        Ok(token)
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn stream_export(
        &mut self,
        token: Uuid,
    ) -> Result<&mut crate::exports::stream::StreamExport> {
        self.report_spool
            .as_mut()
            .and_then(|spool| spool.export.as_mut())
            .filter(|(id, _)| *id == token)
            .map(|(_, export)| export)
            .ok_or_else(|| "La exportación ya no está disponible.".into())
    }

    #[cfg(feature = "desktop")]
    pub(crate) fn end_stream_export(
        &mut self,
        token: Uuid,
    ) -> Result<crate::exports::stream::StreamExport> {
        let spool = self
            .report_spool
            .as_mut()
            .filter(|spool| spool.export.as_ref().is_some_and(|(id, _)| *id == token))
            .ok_or("La exportación ya no está disponible.")?;
        Ok(spool.export.take().expect("export token was checked").1)
    }
}
