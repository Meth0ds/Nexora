use super::{err, now, Store};
use crate::domain::{amount, date, Allocation, CashBox, Entry, Kind, Result};
use calamine::{DataRef, Reader, Xlsx};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    fs::File,
    io::{Cursor, Read},
    path::Path,
};
use uuid::Uuid;
use zeroize::Zeroizing;

const FILE_LIMIT: u64 = 20 * 1024 * 1024;
const INFLATED_LIMIT: u64 = 80 * 1024 * 1024;
const ROW_LIMIT: usize = 10_000;
const COLUMN_LIMIT: usize = 64;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportSource {
    pub path: String,
    pub sheet: Option<String>,
    pub separator: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportMapping {
    pub date: usize,
    pub concept: usize,
    pub amount: Option<usize>,
    pub debit: Option<usize>,
    pub credit: Option<usize>,
    pub kind: Option<usize>,
    pub category: Option<usize>,
    pub notes: Option<usize>,
    pub cash_box: Option<usize>,
    pub reference: Option<usize>,
    pub cents: bool,
    pub decimal_comma: bool,
    #[serde(default)]
    pub date_format: ImportDateFormat,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportDateFormat {
    #[default]
    Auto,
    Iso,
    DayFirst,
    MonthFirst,
}

#[derive(Default)]
struct Cell {
    value: String,
    formula: bool,
    numeric: bool,
}
pub struct ImportTable {
    sheets: Vec<String>,
    rows: BTreeMap<usize, Vec<Cell>>,
    header: usize,
    digest: String,
    label: String,
    separator: Option<char>,
    separator_ambiguous: bool,
    sheet: Option<String>,
}

#[derive(Serialize)]
pub struct ImportColumns {
    sheets: Vec<String>,
    headers: Vec<String>,
    samples: Vec<String>,
    rows: usize,
    separator: Option<char>,
    separator_ambiguous: bool,
    sheet: Option<String>,
}

fn detect_csv_separator(raw: &[u8]) -> (u8, bool) {
    let score = |delimiter| {
        let records = csv::ReaderBuilder::new()
            .delimiter(delimiter)
            .has_headers(false)
            .flexible(true)
            .from_reader(raw)
            .into_byte_records()
            .take(16)
            .map_while(|record| record.ok())
            .collect::<Vec<_>>();
        let header = records.first();
        let nexora_header = header.is_some_and(|row| row.get(0) == Some(b"Negocio"))
            && records.iter().any(|row| {
                row.get(0) == Some(b"Fecha")
                    && row.get(1) == Some(b"Concepto")
                    && row.get(3) == Some(b"Debe")
            });
        let recognized_columns = header
            .filter(|row| row.len() > 1)
            .into_iter()
            .flatten()
            .filter(|field| {
                [
                    b"Fecha".as_slice(),
                    b"Concepto",
                    b"Importe",
                    b"Debe",
                    b"Haber",
                ]
                .iter()
                .any(|name| field.eq_ignore_ascii_case(name))
            })
            .count();
        let matching_records = header.filter(|row| row.len() > 1).map_or(0, |row| {
            records
                .iter()
                .filter(|candidate| candidate.len() == row.len())
                .count()
        });
        let consistency = matching_records * 16 / records.len().max(1);
        (
            nexora_header,
            recognized_columns,
            consistency,
            matching_records,
        )
    };
    let mut candidates = (*b",;\t").map(|delimiter| (delimiter, score(delimiter)));
    candidates.sort_by_key(|(_, score)| std::cmp::Reverse(*score));
    (candidates[0].0, candidates[0].1 == candidates[1].1)
}

impl ImportTable {
    pub fn read(source: &ImportSource) -> Result<Self> {
        let path = Path::new(&source.path);
        let label = path
            .file_name()
            .and_then(|v| v.to_str())
            .ok_or("El nombre del archivo no es válido.")?
            .to_owned();
        let file = File::open(path).map_err(err)?;
        if !file.metadata().map_err(err)?.is_file() {
            return Err("Selecciona un archivo.".into());
        }
        let mut bytes = Zeroizing::new(Vec::new());
        file.take(FILE_LIMIT + 1)
            .read_to_end(&mut bytes)
            .map_err(err)?;
        if bytes.len() as u64 > FILE_LIMIT {
            return Err("El archivo supera 20 MiB.".into());
        }
        let mut digest = Sha256::new();
        digest.update(&*bytes);
        let mut rows = BTreeMap::new();
        let mut sheets = Vec::new();
        let mut separator = None;
        let mut separator_ambiguous = false;
        let mut selected_sheet = None;
        match path
            .extension()
            .and_then(|v| v.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str()
        {
            "csv" => {
                let raw = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&bytes);
                let (delimiter, ambiguous) = match source.separator.as_deref() {
                    Some(";") => (b';', false),
                    Some(",") => (b',', false),
                    Some("\t") => (b'\t', false),
                    None => detect_csv_separator(raw),
                    _ => return Err("Separador inválido.".into()),
                };
                separator = Some(char::from(delimiter));
                separator_ambiguous = ambiguous;
                let mut csv = csv::ReaderBuilder::new()
                    .delimiter(delimiter)
                    .has_headers(false)
                    .flexible(true)
                    .from_reader(raw);
                for (index, record) in csv.records().enumerate() {
                    let record = record.map_err(err)?;
                    if index > ROW_LIMIT + 16 || record.len() > COLUMN_LIMIT {
                        return Err("El archivo supera 10.000 filas de datos o 64 columnas.".into());
                    }
                    rows.insert(
                        index + 1,
                        record
                            .iter()
                            .map(|value| Cell {
                                value: value.into(),
                                ..Cell::default()
                            })
                            .collect(),
                    );
                }
            }
            "xlsx" => {
                let mut archive = zip::ZipArchive::new(Cursor::new(&*bytes)).map_err(err)?;
                if archive.len() > 1024 {
                    return Err("La estructura del Excel supera el límite admitido.".into());
                }
                let mut limit = INFLATED_LIMIT;
                for i in 0..archive.len() {
                    let mut member = archive.by_index(i).map_err(err)?;
                    if member.size() > limit {
                        return Err("El contenido descomprimido del Excel supera 80 MiB.".into());
                    }
                    limit = limit
                        .checked_sub(
                            std::io::copy(
                                &mut member.by_ref().take(limit + 1),
                                &mut std::io::sink(),
                            )
                            .map_err(err)?,
                        )
                        .ok_or("El contenido descomprimido del Excel supera 80 MiB.")?;
                }
                let mut workbook = Xlsx::new(Cursor::new(&*bytes)).map_err(err)?;
                sheets = workbook.sheet_names().to_vec();
                let sheet = source
                    .sheet
                    .as_ref()
                    .or_else(|| sheets.iter().find(|name| name.as_str() == "Movimientos"))
                    .or(sheets.first())
                    .ok_or("El archivo no contiene hojas.")?;
                selected_sheet = Some(sheet.clone());
                digest.update(sheet.as_bytes());
                let mut reader = workbook.worksheet_cells_reader(sheet).map_err(err)?;
                while let Some(cell) = reader.next_cell_with_formula_metadata().map_err(err)? {
                    let row = cell.pos.0 as usize + 1;
                    let column = cell.pos.1 as usize;
                    if row > ROW_LIMIT + 1 || column >= COLUMN_LIMIT {
                        return Err("La hoja supera 10.000 filas de datos o 64 columnas.".into());
                    }
                    let numeric = matches!(cell.value, DataRef::Int(_) | DataRef::Float(_));
                    let value = match cell.value {
                        DataRef::DateTime(value) => {
                            let (year, month, day, ..) = value.to_ymd_hms_milli();
                            format!("{year:04}-{month:02}-{day:02}")
                        }
                        DataRef::DateTimeIso(value) => value
                            .parse::<chrono::DateTime<chrono::FixedOffset>>()
                            .map(|timestamp| timestamp.date_naive())
                            .or_else(|_| {
                                value
                                    .parse::<chrono::NaiveDateTime>()
                                    .map(|timestamp| timestamp.date())
                            })
                            .map_or(value, |day| day.to_string()),
                        value => calamine::Data::from(value).to_string(),
                    };
                    let values: &mut Vec<Cell> = rows.entry(row).or_default();
                    if values.len() <= column {
                        values.resize_with(column + 1, Cell::default);
                    }
                    values[column] = Cell {
                        value,
                        formula: cell.formula.is_some(),
                        numeric,
                    };
                }
            }
            _ => return Err("Selecciona un archivo CSV o XLSX.".into()),
        }
        let header = if rows
            .get(&1)
            .and_then(|row| row.first())
            .is_some_and(|cell| cell.value == "Negocio")
        {
            rows.iter()
                .take(16)
                .find(|(_, cells)| {
                    cells.first().is_some_and(|c| c.value == "Fecha")
                        && cells.get(1).is_some_and(|c| c.value == "Concepto")
                        && cells.get(3).is_some_and(|c| c.value == "Debe")
                })
                .map_or(1, |(row, _)| *row)
        } else {
            1
        };
        if !rows.contains_key(&header) {
            return Err("La primera fila debe contener los nombres de las columnas.".into());
        }
        if rows.range((header + 1)..).count() > ROW_LIMIT {
            return Err("El archivo supera 10.000 filas de datos.".into());
        }
        Ok(Self {
            sheets,
            rows,
            header,
            digest: format!("{:x}", digest.finalize()),
            label,
            separator,
            separator_ambiguous,
            sheet: selected_sheet,
        })
    }

    pub fn columns(&self) -> ImportColumns {
        let width = self.rows.values().map(Vec::len).max().unwrap_or_default();
        let headers = (0..width)
            .map(|i| {
                self.rows[&self.header]
                    .get(i)
                    .map(|cell| cell.value.trim())
                    .filter(|value| !value.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("Columna {}", i + 1))
            })
            .collect();
        ImportColumns {
            sheets: self.sheets.clone(),
            headers,
            samples: (0..width)
                .map(|i| {
                    self.rows
                        .range((self.header + 1)..)
                        .take(5)
                        .filter_map(|(_, row)| row.get(i))
                        .map(|cell| cell.value.trim())
                        .find(|s| !s.is_empty())
                        .unwrap_or("")
                        .chars()
                        .take(48)
                        .collect()
                })
                .collect(),
            rows: self.rows.range((self.header + 1)..).count(),
            separator: self.separator,
            separator_ambiguous: self.separator_ambiguous,
            sheet: self.sheet.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportEntry {
    source_key: String,
    entry: Entry,
    reference: Option<String>,
}

#[derive(Serialize)]
pub struct ImportPreview {
    fingerprint: String,
    pub before_cents: String,
    pub after_cents: String,
    pub source_digest: String,
    pub income_cents: String,
    pub outgoing_cents: String,
    pub valid: usize,
    pub invalid: usize,
    pub duplicates: usize,
    pub previously_imported: usize,
    rows: Vec<ImportPreviewRow>,
    detected_dates: DetectedDates,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "snake_case")]
enum DetectedDates {
    Unknown,
    Iso,
    DayFirst,
    MonthFirst,
    Ambiguous,
    Mixed,
    SameDayAndMonth,
}

fn slash_dates(value: &str) -> (Option<NaiveDate>, Option<NaiveDate>) {
    (
        NaiveDate::parse_from_str(value, "%d/%m/%Y").ok(),
        NaiveDate::parse_from_str(value, "%m/%d/%Y").ok(),
    )
}

fn detect_dates<'a>(cells: impl Iterator<Item = &'a Cell>) -> DetectedDates {
    let mut day_first = false;
    let mut month_first = false;
    let mut ambiguous = false;
    let mut symmetric = false;
    let mut iso = false;
    for cell in cells.filter(|cell| !cell.formula) {
        let value = cell.value.trim();
        if !value.contains('/') {
            iso = iso || date(value).is_ok();
            continue;
        }
        match slash_dates(value) {
            (Some(_), None) => day_first = true,
            (None, Some(_)) => month_first = true,
            (Some(a), Some(b)) if a != b => ambiguous = true,
            (Some(_), Some(_)) => symmetric = true,
            (None, None) => {}
        }
    }
    match (day_first, month_first, ambiguous, symmetric) {
        (true, true, ..) => DetectedDates::Mixed,
        (true, false, ..) => DetectedDates::DayFirst,
        (false, true, ..) => DetectedDates::MonthFirst,
        (false, false, true, _) => DetectedDates::Ambiguous,
        (false, false, false, true) => DetectedDates::SameDayAndMonth,
        _ if iso => DetectedDates::Iso,
        _ => DetectedDates::Unknown,
    }
}

fn import_date(value: &str, format: ImportDateFormat, detected: DetectedDates) -> Result<String> {
    let value = value.trim();
    let iso = date(value);
    if iso.is_ok() || format == ImportDateFormat::Iso || !value.contains('/') {
        return iso.map(|day| day.to_string());
    }
    let (day_first, month_first) = slash_dates(value);
    let parsed = match (format, detected) {
        (ImportDateFormat::DayFirst, _) | (ImportDateFormat::Auto, DetectedDates::DayFirst) => {
            day_first
        }
        (ImportDateFormat::MonthFirst, _) | (ImportDateFormat::Auto, DetectedDates::MonthFirst) => {
            month_first
        }
        (ImportDateFormat::Auto, _) => match (day_first, month_first) {
            (Some(a), Some(b)) if a != b => {
                return Err(format!(
                    "La fecha {value} es ambigua. Elige el orden de día y mes en las columnas."
                ));
            }
            (a, b) => a.or(b),
        },
        (ImportDateFormat::Iso, _) => None,
    }
    .ok_or("Fecha incorrecta para el formato seleccionado.")?;
    date(&parsed.to_string()).map(|day| day.to_string())
}

#[derive(Serialize)]
struct ImportPreviewRow {
    duplicate: bool,
    matched: Option<String>,
    included: bool,
    row: usize,
    date: Option<String>,
    concept: Option<String>,
    cents: Option<String>,
    /// The box an outgoing leaves from, by name.
    origin: Option<String>,
    category_change: Option<(String, String)>,
    above_limit: bool,
    problem: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
pub struct ImportBatch {
    id: String,
    label: String,
    created_at: String,
    reversed_at: Option<String>,
    movements: i64,
}

fn signed_amount(cell: &Cell, mapping: &ImportMapping) -> Result<i64> {
    if cell.value.trim() == "Pendiente" {
        return Err("El importe tiene un reparto pendiente. Completa el desglose antes de importar esta fila.".into());
    }
    let text = cell
        .value
        .trim()
        .trim_end_matches('€')
        .trim()
        .replace('−', "-");
    let (direction, digits) = text
        .strip_prefix('-')
        .map_or((1, text.strip_prefix('+').unwrap_or(&text)), |n| (-1, n));
    if mapping.cents {
        return Ok(direction * amount(digits, true)?);
    }
    let normalized = if mapping.decimal_comma && !cell.numeric {
        let (whole, decimals) = digits.split_once(',').unwrap_or((digits, ""));
        let mut groups = whole.split('.');
        let first = groups.next().unwrap_or_default();
        if whole.contains('.')
            && (first.is_empty()
                || first.len() > 3
                || groups
                    .any(|group| group.len() != 3 || !group.bytes().all(|b| b.is_ascii_digit())))
        {
            return Err("Separador de miles incorrecto.".into());
        }
        format!("{}.{}", whole.replace('.', ""), decimals)
    } else {
        digits.into()
    };
    let (whole, fraction) = normalized.split_once('.').unwrap_or((&normalized, ""));
    if whole.is_empty() || fraction.len() > 2 || !fraction.bytes().all(|b| b.is_ascii_digit()) {
        return Err("El importe debe tener hasta dos decimales.".into());
    }
    Ok(direction * amount(&format!("{whole}{fraction:0<2}"), true)?)
}

fn normalize_row(
    cells: &[Cell],
    mapping: &ImportMapping,
    boxes: &[CashBox],
    nexora_csv: bool,
    detected_dates: DetectedDates,
) -> Result<(Entry, Option<String>)> {
    let empty = Cell::default();
    let get = |column: usize| -> Result<&Cell> {
        let value = cells.get(column).unwrap_or(&empty);
        if value.formula {
            return Err("Sustituye la fórmula por su valor antes de importar.".into());
        }
        Ok(value)
    };
    let text = |column: Option<usize>| -> Result<String> {
        Ok(column
            .map(get)
            .transpose()?
            .map_or("", |v| v.value.trim())
            .into())
    };
    let day = import_date(
        &get(mapping.date)?.value,
        mapping.date_format,
        detected_dates,
    )?;
    let raw_concept = get(mapping.concept)?.value.trim();
    let mut concept = raw_concept;
    let mut class = text(mapping.kind)?;
    let mut category = text(mapping.category)?;
    let mut notes = text(mapping.notes)?;
    if nexora_csv {
        let mut lines = raw_concept.splitn(3, '\n');
        concept = lines.next().unwrap_or_default();
        let descriptor = lines
            .next()
            .ok_or("La fila no corresponde a un movimiento del informe.")?;
        if descriptor.starts_with("Anulado (") {
            return Err("El movimiento consta como anulado en el archivo.".into());
        }
        if class.is_empty() {
            let (detected, suffix) = ["Ajuste · aumenta el fondo", "Ajuste · reduce el fondo"]
                .into_iter()
                .find_map(|kind| {
                    descriptor
                        .strip_prefix(kind)
                        .map(|suffix| (kind, suffix.trim_start_matches(" · ")))
                })
                .unwrap_or_else(|| descriptor.split_once(" · ").unwrap_or((descriptor, "")));
            class = detected.into();
            if category.is_empty() {
                category = suffix.into();
            }
        }
        if notes.is_empty() {
            notes = lines.next().unwrap_or_default().into();
        }
    }
    let signed = if let Some(column) = mapping.amount {
        signed_amount(get(column)?, mapping)?
    } else {
        let read = |col: Option<usize>| -> Result<i64> {
            let Some(col) = col else {
                return Ok(0);
            };
            let cell = get(col)?;
            if cell.value.trim().is_empty() || cell.value.trim() == "—" {
                return Ok(0);
            }
            if nexora_csv && cell.value.starts_with("'-") {
                return signed_amount(
                    &Cell {
                        value: cell.value[1..].into(),
                        ..Cell::default()
                    },
                    mapping,
                );
            }
            signed_amount(cell, mapping)
        };
        let debit = read(mapping.debit)?;
        let credit = read(mapping.credit)?;
        if debit != 0 && credit != 0 {
            return Err("Solo una columna de Debe o Haber puede tener importe.".into());
        }
        credit.abs() - debit.abs()
    };
    if signed == 0 {
        return Err("El importe debe ser mayor que cero.".into());
    }
    let kind = match class.to_lowercase().as_str() {
        "" if signed < 0 => Kind::Expense,
        "" => Kind::OtherIncome,
        "collection" | "recaudación de cajas" => Kind::Collection,
        "expense" | "gasto" => Kind::Expense,
        "other_income" | "otra entrada" => Kind::OtherIncome,
        "other_outgoing" | "otra salida" => Kind::OtherOutgoing,
        "adjustment_positive" | "ajuste · aumenta el fondo" => Kind::AdjustmentPositive,
        "adjustment_negative" | "ajuste · reduce el fondo" => Kind::AdjustmentNegative,
        _ => return Err("La clase del movimiento no se reconoce.".into()),
    };
    if (signed < 0 && kind.sign() > 0)
        || (mapping.amount.is_none() && signed > 0 && kind.sign() < 0)
    {
        return Err("El signo o la columna del importe contradice la clase.".into());
    }
    let cents = signed.unsigned_abs().to_string();
    let box_name = text(mapping.cash_box)?;
    let (members, allocations) = if kind == Kind::Collection {
        let mut members = Vec::new();
        let mut allocations = Vec::new();
        let provenance = box_name
            .strip_suffix(" · Sin desglose")
            .unwrap_or(&box_name);
        let is_box = |value: &str| {
            boxes.iter().any(|entry| {
                entry.active && (entry.id == value || entry.name.eq_ignore_ascii_case(value))
            })
        };
        let labels = if is_box(provenance) {
            vec![provenance]
        } else {
            provenance.split(" + ").collect()
        };
        for label in labels {
            let (name, value) = if is_box(label) {
                (label, None)
            } else {
                label
                    .rsplit_once(": ")
                    .map_or((label, None), |(name, value)| (name, Some(value)))
            };
            let cash_box = boxes
                .iter()
                .find(|entry| {
                    entry.active && (entry.id == name || entry.name.eq_ignore_ascii_case(name))
                })
                .ok_or("Asigna una caja activa a la recaudación.")?;
            if let Some(value) = value {
                let currency = ImportMapping {
                    cents: false,
                    decimal_comma: true,
                    ..mapping.clone()
                };
                let cents = signed_amount(
                    &Cell {
                        value: value.into(),
                        ..Cell::default()
                    },
                    &currency,
                )?;
                allocations.push(Allocation {
                    box_id: cash_box.id.clone(),
                    cents: cents.to_string(),
                });
            }
            members.push(cash_box.id.clone());
        }
        if members.len() == 1 && allocations.is_empty() {
            allocations.push(Allocation {
                box_id: members[0].clone(),
                cents: cents.clone(),
            });
        }
        let box_order = |id: &str| boxes.iter().position(|cash_box| cash_box.id == id);
        members.sort_by_key(|id| box_order(id));
        allocations.sort_by_key(|allocation| box_order(&allocation.box_id));
        (members, allocations)
    } else if kind.is_outgoing() {
        // Files from elsewhere say many things in this column. Only a box in
        // use names where the money left from; anything else is not an error.
        let origin = boxes.iter().find(|entry| {
            entry.active && (entry.id == box_name || entry.name.eq_ignore_ascii_case(&box_name))
        });
        (
            origin.map(|entry| entry.id.clone()).into_iter().collect(),
            vec![],
        )
    } else {
        (vec![], vec![])
    };
    let reference = text(mapping.reference)?;
    if reference.chars().count() > 200 {
        return Err("La referencia supera 200 caracteres.".into());
    }
    Ok((
        Entry {
            id: String::new(),
            date: day,
            position: 0,
            kind,
            concept: concept.into(),
            cents,
            category,
            notes,
            boxes: members,
            allocated: !allocations.is_empty(),
            allocations,
            voided: false,
            version: 0,
            created_at: String::new(),
            updated_at: String::new(),
        },
        (!reference.is_empty()).then_some(reference),
    ))
}

#[derive(Serialize, Default)]
pub struct ImportChoices {
    all: bool,
    rows: std::collections::BTreeSet<usize>,
}
impl From<bool> for ImportChoices {
    fn from(all: bool) -> Self {
        Self {
            all,
            ..Self::default()
        }
    }
}
impl From<Vec<usize>> for ImportChoices {
    fn from(rows: Vec<usize>) -> Self {
        Self {
            all: false,
            rows: rows.into_iter().collect(),
        }
    }
}

impl Store {
    pub async fn prepare_import(
        &mut self,
        data: ImportTable,
        mapping: ImportMapping,
        accept_duplicates: impl Into<ImportChoices>,
    ) -> Result<(ImportPreview, String, Vec<ImportEntry>)> {
        let choices = accept_duplicates.into();
        if data.separator_ambiguous {
            return Err("Elige el separador del CSV antes de continuar.".into());
        }
        if mapping.amount.is_some() == (mapping.debit.is_some() || mapping.credit.is_some()) {
            return Err("Asigna un importe o las columnas Debe y Haber.".into());
        }
        let settings = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let boxes = self.boxes().await?;
        let closed_days: std::collections::HashSet<String> =
            sqlx::query_scalar("SELECT date FROM day_closures WHERE status<>'open'")
                .fetch_all(&mut self.conn)
                .await
                .map_err(err)?
                .into_iter()
                .collect();
        let nexora_csv = data.header > 1;
        let detected_dates = if nexora_csv {
            DetectedDates::DayFirst
        } else {
            detect_dates(
                data.rows
                    .range((data.header + 1)..)
                    .filter_map(|(_, cells)| cells.get(mapping.date)),
            )
        };
        let before = self
            .fund_balance(amount(&settings.opening_cents, true)?, "9999-12-31", true)
            .await?;
        let mut result = ImportPreview {
            before_cents: before.to_string(),
            after_cents: String::new(),
            source_digest: data.digest.clone(),
            fingerprint: String::new(),
            income_cents: String::new(),
            outgoing_cents: String::new(),
            valid: 0,
            invalid: 0,
            duplicates: 0,
            previously_imported: 0,
            rows: vec![],
            detected_dates,
        };
        let columns = [
            Some(mapping.date),
            Some(mapping.concept),
            mapping.amount,
            mapping.debit,
            mapping.credit,
            mapping.kind,
            mapping.category,
            mapping.notes,
            mapping.cash_box,
            mapping.reference,
        ];
        let column_count = data.rows.values().map(Vec::len).max().unwrap_or_default();
        let mut assigned = std::collections::HashSet::new();
        if columns
            .into_iter()
            .flatten()
            .any(|column| column >= column_count || !assigned.insert(column))
        {
            return Err("Asigna una columna distinta y válida a cada campo.".into());
        }
        let headers: Vec<_> = data.rows[&data.header]
            .iter()
            .map(|cell| cell.value.trim().to_lowercase())
            .collect();
        let native_status = headers
            .iter()
            .position(|name| name == "estado")
            .filter(|_| headers.iter().any(|name| name == "importe céntimos"));
        let categories = self.category_settings().await?;
        let limit = if categories.limit_cents.is_empty() {
            None
        } else {
            Some(amount(&categories.limit_cents, false)?)
        };
        let mut candidates = Vec::new();
        for (row, cells) in data.rows.into_iter().filter(|(row, _)| *row > data.header) {
            if cells
                .iter()
                .all(|cell| !cell.formula && cell.value.trim().is_empty())
            {
                continue;
            }
            let source_key = format!("{}:{row}", data.digest);
            let parsed = (|| {
                if let Some(status) = native_status.and_then(|column| cells.get(column)) {
                    if status.formula {
                        return Err(
                            "Sustituye la fórmula del estado por su valor antes de importar."
                                .into(),
                        );
                    }
                    if status.value.trim().eq_ignore_ascii_case("Anulado") {
                        return Err("El movimiento consta como anulado en el archivo.".into());
                    }
                }
                let (entry, reference) =
                    normalize_row(&cells, &mapping, &boxes, nexora_csv, detected_dates)?;
                crate::domain::validate_entry(&entry, &settings, &boxes, None)?;
                Ok::<_, String>((entry, reference))
            })();
            let outcome = match parsed {
                Err(problem) => {
                    result.invalid += 1;
                    ImportPreviewRow {
                        duplicate: false,
                        matched: None,
                        row,
                        date: None,
                        concept: None,
                        cents: None,
                        origin: None,
                        category_change: None,
                        included: false,
                        above_limit: false,
                        problem: Some(problem),
                    }
                }
                Ok((entry, _)) if closed_days.contains(&entry.date) => {
                    result.invalid += 1;
                    let problem =
                        format!("Reabre la jornada del {} antes de modificarla.", entry.date);
                    ImportPreviewRow {
                        duplicate: false,
                        matched: None,
                        row,
                        date: Some(entry.date),
                        concept: Some(entry.concept),
                        cents: Some(entry.cents),
                        origin: None,
                        category_change: None,
                        included: false,
                        above_limit: false,
                        problem: Some(problem),
                    }
                }
                Ok((mut entry, reference)) => {
                    let preferred = categories.preferred(&entry.category).to_owned();
                    let category_change = (entry.category != preferred).then(|| {
                        (
                            std::mem::replace(&mut entry.category, preferred.clone()),
                            preferred,
                        )
                    });
                    let detail = ImportPreviewRow {
                        duplicate: false,
                        matched: None,
                        category_change,
                        included: false,
                        above_limit: limit
                            .is_some_and(|max| entry.cents.parse::<i64>().is_ok_and(|v| v > max)),
                        row,
                        date: Some(entry.date.clone()),
                        concept: Some(entry.concept.chars().take(180).collect()),
                        cents: Some(entry.cents.clone()),
                        origin: entry
                            .boxes
                            .first()
                            .filter(|_| entry.kind.is_outgoing())
                            .and_then(|id| boxes.iter().find(|cash_box| &cash_box.id == id))
                            .map(|cash_box| cash_box.name.clone()),
                        problem: None,
                    };
                    candidates.push((
                        result.rows.len(),
                        ImportEntry {
                            source_key,
                            entry,
                            reference,
                        },
                    ));
                    detail
                }
            };
            result.rows.push(outcome);
        }
        let mut checks = Vec::with_capacity(candidates.len());
        // Up to 600 parameters per statement, within the SQLite limit even on
        // older builds. The database handles indexed comparisons in one call.
        for batch in candidates.chunks(100) {
            let input = batch
                .iter()
                .map(|(_, item)| amount(&item.entry.cents, false).map(|cents| (item, cents)))
                .collect::<Result<Vec<_>>>()?;
            let mut query = sqlx::QueryBuilder::<sqlx::Sqlite>::new(
                "WITH candidates(source_key,date,concept,cents,kind,reference) AS (",
            );
            query.push_values(input, |mut bind, (item, cents)| {
                bind.push_bind(&item.source_key)
                    .push_bind(&item.entry.date)
                    .push_bind(&item.entry.concept)
                    .push_bind(cents)
                    .push_bind(item.entry.kind.as_str())
                    .push_bind(item.reference.as_deref());
            });
            query.push(
                ") SELECT c.source_key,
                (SELECT b.label || CASE WHEN b.reversed_at IS NULL THEN ' · importado' ELSE ' · revertido' END
                 FROM import_members m JOIN import_batches b ON b.id=m.batch_id WHERE m.source_key=c.source_key LIMIT 1),
                COALESCE((SELECT 'Movimiento ' || e.id || ' · ' || e.date FROM journal_entries e WHERE e.date=c.date AND e.kind=c.kind
                    AND e.cents=c.cents AND e.concept=c.concept AND e.voided=0 ORDER BY e.id LIMIT 1),
                    (SELECT 'Referencia ' || c.reference || ' · ' || b.label || CASE WHEN b.reversed_at IS NULL THEN '' ELSE ' · revertido' END
                     FROM import_members m JOIN import_batches b ON b.id=m.batch_id WHERE m.reference=c.reference ORDER BY b.created_at DESC LIMIT 1))
                FROM candidates c",
            );
            checks.extend(
                query
                    .build_query_as::<(String, Option<String>, Option<String>)>()
                    .fetch_all(&mut self.conn)
                    .await
                    .map_err(err)?,
            );
        }
        let checks: HashMap<_, _> = checks
            .into_iter()
            .map(|(key, repeated, possible)| (key, (repeated, possible)))
            .collect();
        let mut income = 0_i128;
        let mut outgoing = 0_i128;
        let mut accepted = Vec::new();
        let mut references = HashMap::new();
        let mut seen = HashMap::new();
        let mut digest = Sha256::new();
        digest.update(data.digest.as_bytes());
        digest.update(categories.limit_cents.as_bytes());
        digest.update(serde_json::to_vec(&mapping).map_err(err)?);
        digest.update(serde_json::to_vec(&choices).map_err(err)?);
        digest.update(before.to_le_bytes());
        let mut approved = 0;
        for (index, candidate) in candidates {
            let entry = &candidate.entry;
            let (repeated, existing) = checks
                .get(&candidate.source_key)
                .ok_or("No se pudo completar la comprobación de duplicados.")?;
            let detail = &mut result.rows[index];
            let reference = candidate
                .reference
                .as_ref()
                .and_then(|r| references.insert(r.clone(), detail.row));
            let previous = seen.insert(
                (
                    entry.date.clone(),
                    entry.concept.clone(),
                    entry.kind.as_str(),
                    entry.cents.clone(),
                ),
                detail.row,
            );
            detail.matched = repeated.clone().or_else(|| existing.clone()).or_else(|| {
                reference
                    .or(previous)
                    .map(|n| format!("Coincide con la fila {n} del archivo"))
            });
            digest.update(serde_json::to_vec(&(&detail.matched, repeated.is_some())).map_err(err)?);
            if repeated.is_some() {
                result.previously_imported += 1;
                detail.problem = Some("Ya importada desde este archivo.".into());
            } else {
                detail.duplicate = detail.matched.is_some();
                if detail.duplicate {
                    result.duplicates += 1;
                    detail.problem = Some("Posible duplicado.".into());
                }
                let selected = detail.duplicate && choices.rows.contains(&detail.row);
                if selected {
                    approved += 1;
                }
                if !detail.duplicate || choices.all || selected {
                    detail.included = true;
                    result.valid += 1;
                    let cents = i128::from(amount(&entry.cents, false)?);
                    if entry.kind.sign() > 0 {
                        income += cents;
                    } else {
                        outgoing += cents;
                    }
                    accepted.push(candidate);
                }
            }
        }
        if approved != choices.rows.len() {
            return Err(
                "NEXORA_CONFLICT:Han cambiado las coincidencias. Revisa el archivo.".into(),
            );
        }
        result.after_cents = (i128::from(before) + income - outgoing).to_string();
        result.income_cents = income.to_string();
        result.outgoing_cents = outgoing.to_string();
        digest.update(serde_json::to_vec(&accepted).map_err(err)?);
        result.fingerprint = format!("{:x}", digest.finalize());
        Ok((result, data.label, accepted))
    }

    pub async fn import_batches(&mut self) -> Result<Vec<ImportBatch>> {
        sqlx::query_as("SELECT id,label,created_at,reversed_at,(SELECT COUNT(*) FROM import_members WHERE batch_id=import_batches.id) AS movements FROM import_batches ORDER BY created_at DESC LIMIT 100")
            .fetch_all(&mut self.conn).await.map_err(err)
    }

    pub(super) async fn save_import(
        &mut self,
        id: Uuid,
        label: String,
        request_hash: String,
        entries: Vec<ImportEntry>,
    ) -> Result<String> {
        if entries.is_empty() || entries.len() > ROW_LIMIT {
            return Err("Selecciona movimientos válidos para importar.".into());
        }
        let id = id.to_string();
        let timestamp = now();
        let settings = self
            .settings()
            .await?
            .ok_or("Primero configura el libro.")?;
        let boxes = self.boxes().await?;
        let mut positions = HashMap::new();
        sqlx::query("INSERT INTO import_batches(id,label,request_hash,created_at) VALUES(?,?,?,?)")
            .bind(&id)
            .bind(&label)
            .bind(request_hash)
            .bind(&timestamp)
            .execute(&mut self.conn)
            .await
            .map_err(err)?;
        let earliest = entries
            .iter()
            .map(|imported| imported.entry.date.as_str())
            .min()
            .ok_or("Selecciona movimientos válidos para importar.")?
            .to_owned();
        let mut rows = Vec::with_capacity(entries.len());
        let names: HashMap<_, _> = boxes
            .iter()
            .map(|cash_box| (&cash_box.id, &cash_box.name))
            .collect();
        for mut imported in entries {
            crate::domain::validate_entry(&imported.entry, &settings, &boxes, None)?;
            let entry = &mut imported.entry;
            entry.position = match positions.get(&entry.date) {
                Some(&previous) => i64::checked_add(previous, 1)
                    .ok_or("No hay una posición disponible para esta jornada.")?,
                None => {
                    self.ensure_day_open(&entry.date).await?;
                    self.entry_position(&entry.date, None).await?
                }
            };
            positions.insert(entry.date.clone(), entry.position);
            entry.id = Uuid::new_v4().to_string();
            entry.version = 1;
            entry.voided = false;
            entry.created_at = timestamp.clone();
            entry.updated_at = timestamp.clone();
            let known_boxes: BTreeMap<_, _> = entry
                .boxes
                .iter()
                .filter_map(|id| names.get(id).map(|name| (id, name)))
                .collect();
            rows.push(serde_json::json!({
                "entry": entry, "source": imported.source_key, "reference": imported.reference,
                "context": { "boxes": known_boxes },
            }));
        }
        // Each statement stays inside the same transaction. Let SQLite expand
        // the vetted rows in batches instead of calling its worker per entry.
        for batch in rows.chunks(100) {
            let input = Zeroizing::new(serde_json::to_string(batch).map_err(err)?);
            for statement in [
                "INSERT INTO journal_entries(id,date,position,kind,concept,cents,category,notes,allocated,voided,version,created_at,updated_at)
                 SELECT value->>'$.entry.id',value->>'$.entry.date',value->>'$.entry.position',value->>'$.entry.kind',
                        value->>'$.entry.concept',CAST(value->>'$.entry.cents' AS INTEGER),value->>'$.entry.category',
                        value->>'$.entry.notes',value->>'$.entry.allocated',0,1,value->>'$.entry.created_at',value->>'$.entry.updated_at'
                 FROM json_each(?)",
                "INSERT INTO entry_box_members(entry_id,box_id)
                 SELECT r.value->>'$.entry.id', b.value FROM json_each(?) r, json_each(r.value,'$.entry.boxes') b",
                "INSERT INTO entry_allocations(entry_id,box_id,cents)
                 SELECT r.value->>'$.entry.id', b.value->>'$.box_id', CAST(b.value->>'$.cents' AS INTEGER)
                 FROM json_each(?) r, json_each(r.value,'$.entry.allocations') b",
                "INSERT INTO audit_events(entry_id,occurred_at,action,after_json,context_json)
                 SELECT value->>'$.entry.id',value->>'$.entry.created_at','creación',value->'$.entry',value->'$.context'
                 FROM json_each(?)",
            ] {
                sqlx::query(statement).bind(input.as_str()).execute(&mut self.conn).await.map_err(err)?;
            }
            let membership = sqlx::query(
                "INSERT INTO import_members(batch_id,entry_id,version,source_key,reference)
                 SELECT ?,value->>'$.entry.id',1,value->>'$.source',value->>'$.reference' FROM json_each(?)",
            ).bind(&id).bind(input.as_str()).execute(&mut self.conn).await;
            if membership
                .as_ref()
                .err()
                .and_then(|error| error.as_database_error())
                .is_some_and(|error| error.is_unique_violation())
            {
                return Err(
                    "NEXORA_CONFLICT:El archivo ya contiene filas que se importaron.".into(),
                );
            }
            membership.map_err(err)?;
        }
        self.mark_changed_closures(&earliest, None).await?;
        self.audit(None, "importación de movimientos", None, Some(id.clone()))
            .await?;
        Ok(id)
    }

    pub(super) async fn reverse_import(&mut self, id: Uuid) -> Result<String> {
        let id = id.to_string();
        let timestamp = now();
        if sqlx::query("UPDATE import_batches SET reversed_at=? WHERE id=? AND reversed_at IS NULL")
            .bind(&timestamp)
            .bind(&id)
            .execute(&mut self.conn)
            .await
            .map_err(err)?
            .rows_affected()
            != 1
        {
            return Err("El lote ya se revirtió o no existe.".into());
        }
        let linked: bool = sqlx::query_scalar(
            "SELECT EXISTS(SELECT 1 FROM import_members m
            JOIN movement_compensations c ON c.original_id=m.entry_id
            JOIN journal_entries a ON a.id=c.adjustment_id WHERE m.batch_id=? AND a.voided=0)",
        )
        .bind(&id)
        .fetch_one(&mut self.conn)
        .await
        .map_err(err)?;
        if linked {
            return Err("El lote contiene una compensación activa. Anula la compensación vinculada antes de revertir la importación.".into());
        }
        let block: Option<String> = sqlx::query_scalar(
            "SELECT c.date FROM import_members m JOIN journal_entries e ON e.id=m.entry_id
             JOIN day_closures c ON c.date=e.date WHERE m.batch_id=? AND c.status<>'open' ORDER BY c.date LIMIT 1",
        ).bind(&id).fetch_optional(&mut self.conn).await.map_err(err)?;
        if let Some(day) = block {
            return Err(format!(
                "NEXORA_DAY_CLOSED:Reabre la jornada del {day} antes de revertir el lote."
            ));
        }
        let entries = self.read_entries_matching(
            "e.date>=?1 AND e.date<=?2 AND e.id IN (SELECT entry_id FROM import_members WHERE batch_id=?3)",
            None, None, Some(&id),
        ).await?;
        let earliest = entries
            .first()
            .ok_or("El lote no contiene movimientos.")?
            .date
            .clone();
        let changed = sqlx::query(
            "UPDATE journal_entries SET voided=1,version=version+1,updated_at=?
             WHERE voided=0 AND (id,version) IN (SELECT entry_id,version FROM import_members WHERE batch_id=?)",
        ).bind(&timestamp).bind(&id).execute(&mut self.conn).await.map_err(err)?;
        if changed.rows_affected() as usize != entries.len() {
            return Err("NEXORA_CONFLICT:El lote contiene movimientos modificados. Revisa el historial antes de corregirlos.".into());
        }
        let boxes = self.boxes().await?;
        let names: HashMap<_, _> = boxes
            .iter()
            .map(|cash_box| (&cash_box.id, &cash_box.name))
            .collect();
        for batch in entries.chunks(100) {
            let history: Vec<_> = batch.iter().map(|before| {
                let mut after = before.clone();
                after.voided = true;
                after.updated_at = timestamp.clone();
                after.version += 1;
                let known_boxes: BTreeMap<_, _> = before.boxes.iter().filter_map(|id| names.get(id).map(|name| (id, name))).collect();
                serde_json::json!({ "before": before, "after": after, "context": { "boxes": known_boxes } })
            }).collect();
            let input = Zeroizing::new(serde_json::to_string(&history).map_err(err)?);
            sqlx::query(
                "INSERT INTO audit_events(entry_id,occurred_at,action,before_json,after_json,context_json)
                 SELECT value->>'$.before.id',?,'anulación',value->'$.before',value->'$.after',value->'$.context'
                 FROM json_each(?)",
            ).bind(&timestamp).bind(input.as_str()).execute(&mut self.conn).await.map_err(err)?;
        }
        self.mark_changed_closures(&earliest, None).await?;
        self.audit(None, "reversión de importación", None, Some(id.clone()))
            .await?;
        Ok(id)
    }

    pub async fn commit_import(
        &mut self,
        operation: Uuid,
        data: ImportTable,
        mapping: ImportMapping,
        fingerprint: String,
        include_duplicates: impl Into<ImportChoices>,
        skip_invalid: bool,
    ) -> Result<String> {
        let id = operation.to_string();
        let include_duplicates = include_duplicates.into();
        let request = serde_json::to_vec(&(
            &data.digest,
            &mapping,
            &fingerprint,
            &include_duplicates,
            skip_invalid,
        ))
        .map_err(err)?;
        let request_hash = format!("{:x}", Sha256::digest(request));
        let existing: Option<String> =
            sqlx::query_scalar("SELECT request_hash FROM import_batches WHERE id=?")
                .bind(&id)
                .fetch_optional(&mut self.conn)
                .await
                .map_err(err)?;
        if let Some(existing) = existing {
            if existing == request_hash {
                return Ok(id);
            }
            return Err(
                "NEXORA_CONFLICT:La operación ya se usó para otro lote de importación.".into(),
            );
        }
        let (preview, label, entries) = self
            .prepare_import(data, mapping, include_duplicates)
            .await?;
        if preview.fingerprint != fingerprint {
            return Err(
                "NEXORA_CONFLICT:El archivo o el libro han cambiado. Comprueba el lote otra vez."
                    .into(),
            );
        }
        if preview.invalid != 0 && !skip_invalid {
            return Err("Revisa las filas con incidencias o confirma su exclusión.".into());
        }
        self.mutate(super::Action::ImportMovements {
            operation,
            label,
            request_hash,
            entries,
        })
        .await
    }
}
