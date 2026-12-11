use super::validate_export_format;
use crate::{domain::Result, security};
use serde::Deserialize;
use std::{
    fs::File,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

const MAX_ROWS: usize = 1_048_576;
const MAX_COLUMNS: usize = 64;
const STYLES: &str = r##"<?xml version="1.0" encoding="UTF-8"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00 &quot;€&quot;;[Red]-#,##0.00 &quot;€&quot;"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF073B58"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="top"/></xf>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>"##;

fn io_error(error: impl std::fmt::Display) -> String {
    format!("No se ha guardado el archivo: {error}")
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(crate) enum Cell {
    Text(String),
    Number(f64),
}

#[derive(Deserialize)]
pub(crate) struct SheetPlan {
    name: String,
    widths: Vec<f64>,
    // Header row is the last row of the preamble when filters are enabled.
    preamble: Vec<Vec<Cell>>,
    filters: bool,
}

struct Sheet {
    name: String,
    row: usize,
    columns: usize,
    header: usize,
}

pub(crate) struct Workbook {
    zip: ZipWriter<BufWriter<File>>,
    sheets: Vec<String>,
    active: Option<Sheet>,
}

impl Workbook {
    fn new(file: File) -> Self {
        Self {
            zip: ZipWriter::new(BufWriter::new(file)),
            sheets: Vec::new(),
            active: None,
        }
    }

    fn file(&mut self, name: &str) -> Result<()> {
        self.zip
            .start_file(
                name,
                SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
            )
            .map_err(io_error)
    }

    fn write_sheet(&mut self, plan: SheetPlan) -> Result<()> {
        self.end_sheet()?;
        if plan.name.is_empty()
            || plan.name.chars().count() > 31
            || plan.name.contains(['[', ']', ':', '*', '?', '/', '\\'])
            || self
                .sheets
                .iter()
                .any(|name| name.eq_ignore_ascii_case(&plan.name))
            || self.sheets.len() >= 64
            || plan.widths.is_empty()
            || plan.widths.len() > MAX_COLUMNS
            || plan.preamble.len() > 24
            || plan
                .widths
                .iter()
                .any(|width| !(1.0..=255.0).contains(width))
        {
            return Err("La hoja del informe contiene una configuración inválida.".into());
        }
        let header = if plan.filters { plan.preamble.len() } else { 0 };
        self.file(&format!("xl/worksheets/sheet{}.xml", self.sheets.len() + 1))?;
        write!(self.zip, r#"<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">"#).map_err(io_error)?;
        if header > 0 {
            write!(self.zip, r#"<sheetViews><sheetView workbookViewId="0"><pane ySplit="{header}" topLeftCell="A{}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>"#, header + 1).map_err(io_error)?;
        }
        self.zip.write_all(b"<cols>").map_err(io_error)?;
        for (index, width) in plan.widths.iter().enumerate() {
            write!(
                self.zip,
                r#"<col min="{i}" max="{i}" width="{width}" customWidth="1"/>"#,
                i = index + 1
            )
            .map_err(io_error)?;
        }
        self.zip
            .write_all(b"</cols><sheetData>")
            .map_err(io_error)?;
        self.active = Some(Sheet {
            name: plan.name,
            row: 0,
            columns: plan.widths.len(),
            header,
        });
        self.write_rows(plan.preamble)
    }

    fn write_rows(&mut self, rows: Vec<Vec<Cell>>) -> Result<()> {
        let sheet = self
            .active
            .as_mut()
            .ok_or("Falta abrir una hoja del informe.")?;
        if sheet.row.saturating_add(rows.len()) > MAX_ROWS {
            return Err("La hoja ha alcanzado el límite de filas de Excel.".into());
        }
        for row in rows {
            if row.len() > sheet.columns {
                return Err("Una fila del informe tiene más columnas de las previstas.".into());
            }
            sheet.row += 1;
            let number = sheet.row;
            let header = number == sheet.header;
            write!(
                self.zip,
                r#"<row r="{number}"{}>"#,
                if header {
                    r#" ht="30" customHeight="1""#
                } else {
                    ""
                }
            )
            .map_err(io_error)?;
            for (index, cell) in row.into_iter().enumerate() {
                let col = column(index);
                match cell {
                    Cell::Number(value) if value.is_finite() => {
                        write!(self.zip, r#"<c r="{col}{number}" s="1"><v>{value}</v></c>"#)
                            .map_err(io_error)?;
                    }
                    Cell::Number(_) => {
                        return Err("El informe contiene un importe inválido.".into())
                    }
                    Cell::Text(text) => {
                        let style = if header { 2 } else { 0 };
                        write!(self.zip, r#"<c r="{col}{number}" s="{style}" t="inlineStr"><is><t xml:space="preserve">"#).map_err(io_error)?;
                        xml_text(&mut self.zip, &text)?;
                        self.zip.write_all(b"</t></is></c>").map_err(io_error)?;
                    }
                }
            }
            self.zip.write_all(b"</row>").map_err(io_error)?;
        }
        Ok(())
    }

    fn end_sheet(&mut self) -> Result<()> {
        let Some(sheet) = self.active.take() else {
            return Ok(());
        };
        self.zip.write_all(b"</sheetData>").map_err(io_error)?;
        if sheet.header > 0 {
            write!(
                self.zip,
                r#"<autoFilter ref="A{}:{}{}"/>"#,
                sheet.header,
                column(sheet.columns - 1),
                sheet.row.max(sheet.header)
            )
            .map_err(io_error)?;
        }
        self.zip.write_all(b"</worksheet>").map_err(io_error)?;
        self.sheets.push(sheet.name);
        Ok(())
    }

    fn finish(mut self) -> Result<()> {
        self.end_sheet()?;
        if self.sheets.is_empty() {
            return Err("El informe no contiene hojas.".into());
        }
        self.file("xl/styles.xml")?;
        self.zip.write_all(STYLES.as_bytes()).map_err(io_error)?;
        self.file("_rels/.rels")?;
        self.zip.write_all(br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#).map_err(io_error)?;
        self.file("xl/workbook.xml")?;
        self.zip.write_all(br#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>"#).map_err(io_error)?;
        for (index, name) in self.sheets.iter().enumerate() {
            let number = index + 1;
            write!(self.zip, r#"<sheet name=""#).map_err(io_error)?;
            xml_text(&mut self.zip, name)?;
            write!(self.zip, r#"" sheetId="{number}" r:id="rId{number}"/>"#).map_err(io_error)?;
        }
        self.zip
            .write_all(b"</sheets></workbook>")
            .map_err(io_error)?;
        self.file("xl/_rels/workbook.xml.rels")?;
        self.zip.write_all(br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">"#).map_err(io_error)?;
        for number in 1..=self.sheets.len() {
            write!(self.zip, r#"<Relationship Id="rId{number}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{number}.xml"/>"#).map_err(io_error)?;
        }
        write!(self.zip, r#"<Relationship Id="rId{}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#, self.sheets.len()+1).map_err(io_error)?;
        self.file("[Content_Types].xml")?;
        self.zip.write_all(br#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>"#).map_err(io_error)?;
        for number in 1..=self.sheets.len() {
            write!(self.zip, r#"<Override PartName="/xl/worksheets/sheet{number}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>"#).map_err(io_error)?;
        }
        self.zip.write_all(b"</Types>").map_err(io_error)?;
        self.zip
            .finish()
            .map_err(io_error)?
            .flush()
            .map_err(io_error)
    }
}

fn column(mut index: usize) -> String {
    let mut letters = Vec::new();
    loop {
        letters.push((b'A' + (index % 26) as u8) as char);
        if index < 26 {
            break;
        }
        index = index / 26 - 1;
    }
    letters.into_iter().rev().collect()
}

fn xml_text(writer: &mut impl Write, value: &str) -> Result<()> {
    use std::fmt::Write as _;
    let mut length = 0;
    let mut escaped = String::with_capacity(value.len());
    for (index, ch) in value.char_indices() {
        length += ch.len_utf16();
        if length > 32_767 {
            return Err("Una celda supera el límite de texto de Excel.".into());
        }
        let replacement = match ch {
            '&' => "&amp;",
            '<' => "&lt;",
            '>' => "&gt;",
            '"' => "&quot;",
            '\'' => "&apos;",
            '\r' => "&#13;",
            '_' if value
                .as_bytes()
                .get(index + 1..index + 7)
                .is_some_and(|tail| {
                    matches!(tail[0], b'x' | b'X')
                        && tail[1..5].iter().all(u8::is_ascii_hexdigit)
                        && tail[5] == b'_'
                }) =>
            {
                "_x005F_"
            }
            '\u{0}'..='\u{8}'
            | '\u{B}'..='\u{C}'
            | '\u{E}'..='\u{1F}'
            | '\u{FFFE}'
            | '\u{FFFF}' => {
                let _ = write!(escaped, "_x{:04X}_", ch as u32);
                continue;
            }
            _ => {
                escaped.push(ch);
                continue;
            }
        };
        escaped.push_str(replacement);
    }
    writer.write_all(escaped.as_bytes()).map_err(io_error)
}

pub(crate) struct StreamExport {
    target: PathBuf,
    temporary: NamedTempFile,
    writer: Output,
}

enum Output {
    Csv(BufWriter<File>),
    Xlsx(Box<Workbook>),
}

impl StreamExport {
    pub(crate) fn new(target: PathBuf, format: &str) -> Result<Self> {
        validate_export_format(&target, format)?;
        let parent = target
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        let temporary = tempfile::Builder::new()
            .prefix(".nexora-export-")
            .tempfile_in(parent)
            .map_err(io_error)?;
        let file = temporary.reopen().map_err(io_error)?;
        let writer = match format {
            "csv" => Output::Csv(BufWriter::new(file)),
            "xlsx" => Output::Xlsx(Box::new(Workbook::new(file))),
            _ => return Err("Elige CSV o Excel para esta exportación.".into()),
        };
        Ok(Self {
            target,
            temporary,
            writer,
        })
    }

    pub(crate) fn csv(&mut self, bytes: &[u8]) -> Result<()> {
        let Output::Csv(file) = &mut self.writer else {
            return Err("El archivo no es CSV.".into());
        };
        file.write_all(bytes).map_err(io_error)
    }
    pub(crate) fn sheet(&mut self, plan: SheetPlan) -> Result<()> {
        let Output::Xlsx(workbook) = &mut self.writer else {
            return Err("El archivo no es Excel.".into());
        };
        workbook.write_sheet(plan)
    }
    pub(crate) fn rows(&mut self, rows: Vec<Vec<Cell>>) -> Result<()> {
        let Output::Xlsx(workbook) = &mut self.writer else {
            return Err("El archivo no es Excel.".into());
        };
        workbook.write_rows(rows)
    }
    pub(crate) fn finish(self) -> Result<()> {
        match self.writer {
            Output::Csv(mut writer) => writer.flush().map_err(io_error)?,
            Output::Xlsx(workbook) => workbook.finish()?,
        }
        security::sync_file_durable(self.temporary.as_file()).map_err(io_error)?;
        self.temporary.persist(&self.target).map_err(io_error)?;
        let parent = self
            .target
            .parent()
            .filter(|path| !path.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        security::sync_directory(parent).map_err(io_error)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use calamine::{open_workbook, Data, Reader, Xlsx};

    #[test]
    fn streamed_xlsx_keeps_exact_money_literal_text_and_existing_destination() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("Informe.xlsx");
        std::fs::write(&path, "Informe anterior").unwrap();
        let plan = || SheetPlan {
            name: "Movimientos".into(),
            widths: vec![30.0, 25.0, 28.0],
            preamble: vec![vec![
                Cell::Text("Concepto".into()),
                Cell::Text("Céntimos".into()),
                Cell::Text("Euros".into()),
            ]],
            filters: true,
        };
        let rows = || {
            vec![vec![
                Cell::Text("=1+1 · Peña & <AJ> _x0041_".into()),
                Cell::Text("9007199254740993".into()),
                Cell::Number(-22.50),
            ]]
        };
        {
            let mut export = StreamExport::new(path.clone(), "xlsx").unwrap();
            export.sheet(plan()).unwrap();
            export.rows(rows()).unwrap();
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "Informe anterior");
        assert_eq!(directory.path().read_dir().unwrap().count(), 1);
        let mut export = StreamExport::new(path.clone(), "xlsx").unwrap();
        export.sheet(plan()).unwrap();
        export.rows(rows()).unwrap();
        export.finish().unwrap();
        let mut workbook: Xlsx<_> = open_workbook(&path).unwrap();
        let sheet = workbook.worksheet_range("Movimientos").unwrap();
        assert_eq!(
            sheet.get_value((1, 0)),
            Some(&Data::String("=1+1 · Peña & <AJ> _x0041_".into()))
        );
        assert_eq!(
            sheet.get_value((1, 1)),
            Some(&Data::String("9007199254740993".into()))
        );
        assert_eq!(sheet.get_value((1, 2)), Some(&Data::Float(-22.50)));
        assert!(workbook
            .worksheet_formula("Movimientos")
            .unwrap()
            .is_empty());
    }

    #[test]
    fn cancelled_csv_leaves_the_destination_unchanged() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("Informe.csv");
        std::fs::write(&path, b"anterior").unwrap();
        let mut cancelled = StreamExport::new(path.clone(), "csv").unwrap();
        cancelled.csv(b"bloque inicial").unwrap();
        drop(cancelled);
        assert_eq!(std::fs::read(&path).unwrap(), b"anterior");
        let mut export = StreamExport::new(path.clone(), "csv").unwrap();
        export.csv(b"primera\r\n").unwrap();
        export.csv(b"segunda").unwrap();
        export.finish().unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"primera\r\nsegunda");
    }
}
