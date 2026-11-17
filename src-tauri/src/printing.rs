use std::path::Path;

#[cfg(any(target_os = "windows", test))]
fn printable_rect(w: u32, h: u32, width: i32, height: i32) -> Result<(i32, i32, i32, i32), String> {
    if width <= 0 || height <= 0 || w == 0 || h == 0 {
        return Err("La impresora no ofrece un área imprimible válida.".into());
    }
    let scale = (f64::from(width) / f64::from(w)).min(f64::from(height) / f64::from(h));
    let dw = (f64::from(w) * scale) as i32;
    let dh = (f64::from(h) * scale) as i32;
    if dw == 0 || dh == 0 {
        return Err("La página no cabe en el área imprimible.".into());
    }
    Ok(((width - dw) / 2, (height - dh) / 2, dw, dh))
}

#[cfg(any(target_os = "windows", test))]
fn page_range(
    requested: Option<(u16, u16)>,
    count: u16,
) -> Result<std::ops::RangeInclusive<u16>, String> {
    let (from, to) = requested.unwrap_or((1, count));
    if from == 0 || from > to || to > count {
        return Err("Selecciona un intervalo de páginas válido.".into());
    }
    Ok(from..=to)
}

#[cfg(any(target_os = "windows", test))]
fn verify_paper(document_mm: (f64, f64), printer_mm: (f64, f64)) -> Result<(), String> {
    let (width_mm, height_mm) = document_mm;
    if (width_mm - printer_mm.0).abs() > 5.0 || (height_mm - printer_mm.1).abs() > 5.0 {
        let orientation = if width_mm > height_mm {
            "horizontal"
        } else {
            "vertical"
        };
        return Err(format!(
            "En las propiedades de la impresora, selecciona el papel del informe ({width_mm:.0} × {height_mm:.0} mm, {orientation}) y vuelve a imprimir."
        ));
    }
    Ok(())
}

#[cfg(any(target_os = "windows", test))]
fn spool_document(
    pages: std::ops::RangeInclusive<u16>,
    start: impl FnOnce() -> Result<(), String>,
    mut page: impl FnMut(u16) -> Result<(), String>,
    finish: impl FnOnce() -> Result<(), String>,
    abort: impl FnOnce(),
) -> Result<bool, String> {
    start()?;
    let result = (|| {
        for index in pages {
            page(index)?;
        }
        finish()?;
        Ok(true)
    })();
    if result.is_err() {
        abort();
    }
    result
}

#[cfg(target_os = "windows")]
struct PrintDialogResources(windows_sys::Win32::UI::Controls::Dialogs::PRINTDLGW);

#[cfg(target_os = "windows")]
impl Drop for PrintDialogResources {
    fn drop(&mut self) {
        unsafe {
            if !self.0.hDC.is_null() {
                windows_sys::Win32::Graphics::Gdi::DeleteDC(self.0.hDC);
            }
            for handle in [self.0.hDevMode, self.0.hDevNames] {
                if !handle.is_null() {
                    windows_sys::Win32::Foundation::GlobalFree(handle);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
unsafe fn draw_bitmap(
    dc: windows_sys::Win32::Graphics::Gdi::HDC,
    pixels: &[u8],
    w: u32,
    h: u32,
    width: i32,
    height: i32,
) -> Result<(), String> {
    use windows_sys::Win32::Graphics::Gdi::*;
    let (x, y, dw, dh) = printable_rect(w, h, width, height)?;
    let mut bi: BITMAPINFO = unsafe { std::mem::zeroed() };
    bi.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: w as i32,
        biHeight: -(h as i32),
        biPlanes: 1,
        biBitCount: 32,
        biCompression: BI_RGB,
        biSizeImage: pixels.len() as u32,
        biXPelsPerMeter: 0,
        biYPelsPerMeter: 0,
        biClrUsed: 0,
        biClrImportant: 0,
    };
    unsafe {
        SetStretchBltMode(dc, HALFTONE);
        let copied = StretchDIBits(
            dc,
            x,
            y,
            dw,
            dh,
            0,
            0,
            w as i32,
            h as i32,
            pixels.as_ptr().cast(),
            &bi,
            DIB_RGB_COLORS,
            SRCCOPY,
        );
        if matches!(copied, 0 | -1) {
            return Err("No se ha podido imprimir una página.".into());
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn print_pdf(resources: &Path, bytes: &[u8], owner: usize) -> Result<bool, String> {
    use pdfium_render::prelude::*;
    use windows_sys::Win32::{Graphics::Gdi::*, Storage::Xps::*, UI::Controls::Dialogs::*};
    let dll = resources.join("resources").join("pdfium.dll");
    let bindings = Pdfium::bind_to_library(&dll)
        .map_err(|e| format!("No se ha podido cargar el motor de impresión: {e}"))?;
    let pdfium = Pdfium::new(bindings);
    let document = pdfium
        .load_pdf_from_byte_slice(bytes, None)
        .map_err(|e| e.to_string())?;
    unsafe {
        let mut dialog: PRINTDLGW = std::mem::zeroed();
        dialog.hwndOwner = owner as _;
        dialog.lStructSize = std::mem::size_of::<PRINTDLGW>() as u32;
        dialog.Flags = PD_RETURNDC | PD_USEDEVMODECOPIESANDCOLLATE | PD_NOSELECTION;
        dialog.nMinPage = 1;
        dialog.nMaxPage = document.pages().len();
        dialog.nFromPage = 1;
        dialog.nToPage = dialog.nMaxPage;
        dialog.nCopies = 1;
        let accepted = PrintDlgW(&mut dialog);
        let resources = PrintDialogResources(dialog);
        let dialog = &resources.0;
        if accepted == 0 {
            return if CommDlgExtendedError() == 0 {
                Ok(false)
            } else {
                Err("No se ha podido abrir el diálogo de impresión.".into())
            };
        }
        let dc = dialog.hDC;
        if dc.is_null() {
            return Err("La impresora no ha devuelto una configuración válida.".into());
        }
        let requested =
            (dialog.Flags & PD_PAGENUMS != 0).then_some((dialog.nFromPage, dialog.nToPage));
        let range = page_range(requested, dialog.nMaxPage)?;
        let first_page = document
            .pages()
            .get(*range.start() - 1)
            .map_err(|e| e.to_string())?;
        let width_mm = first_page.width().value as f64 * 25.4 / 72.0;
        let height_mm = first_page.height().value as f64 * 25.4 / 72.0;
        let dpi_x = GetDeviceCaps(dc, LOGPIXELSX as i32);
        let dpi_y = GetDeviceCaps(dc, LOGPIXELSY as i32);
        let physical_width = GetDeviceCaps(dc, PHYSICALWIDTH as i32);
        let physical_height = GetDeviceCaps(dc, PHYSICALHEIGHT as i32);
        if dpi_x > 0 && dpi_y > 0 && physical_width > 0 && physical_height > 0 {
            let printer_width = f64::from(physical_width) * 25.4 / f64::from(dpi_x);
            let printer_height = f64::from(physical_height) * 25.4 / f64::from(dpi_y);
            verify_paper((width_mm, height_mm), (printer_width, printer_height))?;
        }
        let mut output_path = None;
        if !dialog.hDevNames.is_null() {
            let raw = windows_sys::Win32::System::Memory::GlobalLock(dialog.hDevNames);
            if !raw.is_null() {
                let names = &*(raw as *const DEVNAMES);
                let device = (raw as *const u16).add(names.wDeviceOffset as usize);
                let mut len = 0;
                while *device.add(len) != 0 {
                    len += 1;
                }
                let printer = String::from_utf16_lossy(std::slice::from_raw_parts(device, len));
                windows_sys::Win32::System::Memory::GlobalUnlock(dialog.hDevNames);
                // Give the PDF driver a destination explicitly. A worker thread cannot
                // reliably host the driver's own asynchronous save prompt.
                if printer.eq_ignore_ascii_case("Microsoft Print to PDF") {
                    let mut filename = vec![0u16; 32768];
                    for (i, c) in "Informe.pdf".encode_utf16().enumerate() {
                        filename[i] = c;
                    }
                    let filter: Vec<u16> = "Documento PDF\0*.pdf\0\0".encode_utf16().collect();
                    let title: Vec<u16> = "Guardar impresión PDF\0".encode_utf16().collect();
                    let extension: Vec<u16> = "pdf\0".encode_utf16().collect();
                    let mut save: OPENFILENAMEW = std::mem::zeroed();
                    save.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
                    save.hwndOwner = owner as _;
                    save.lpstrFile = filename.as_mut_ptr();
                    save.nMaxFile = filename.len() as u32;
                    save.lpstrFilter = filter.as_ptr();
                    save.lpstrTitle = title.as_ptr();
                    save.lpstrDefExt = extension.as_ptr();
                    save.Flags = OFN_OVERWRITEPROMPT | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;
                    if GetSaveFileNameW(&mut save) == 0 {
                        return if CommDlgExtendedError() == 0 {
                            Ok(false)
                        } else {
                            Err("No se ha podido elegir el archivo PDF.".into())
                        };
                    }
                    output_path = Some(filename);
                }
            }
        }
        let title: Vec<u16> = "Libro de caja\0".encode_utf16().collect();
        let info = DOCINFOW {
            cbSize: std::mem::size_of::<DOCINFOW>() as i32,
            lpszDocName: title.as_ptr(),
            lpszOutput: output_path
                .as_ref()
                .map_or(std::ptr::null(), |p| p.as_ptr()),
            lpszDatatype: std::ptr::null(),
            fwType: 0,
        };
        let width = GetDeviceCaps(dc, HORZRES as i32);
        let height = GetDeviceCaps(dc, VERTRES as i32);
        spool_document(
            range,
            || {
                if StartDocW(dc, &info) > 0 {
                    Ok(())
                } else {
                    Err("La impresora no ha aceptado el documento.".into())
                }
            },
            |index| {
                let page = document.pages().get(index - 1).map_err(|e| e.to_string())?;
                let target_width = width.clamp(1, 4000);
                let bitmap = page
                    .render_with_config(&PdfRenderConfig::new().set_target_width(target_width))
                    .map_err(|e| e.to_string())?;
                let image = bitmap.as_image().to_rgba8();
                let (w, h) = image.dimensions();
                let mut pixels = image.into_raw();
                for p in pixels.as_chunks_mut::<4>().0 {
                    p.swap(0, 2);
                }
                if StartPage(dc) <= 0 {
                    return Err("No se ha podido iniciar una página.".into());
                }
                draw_bitmap(dc, &pixels, w, h, width, height)?;
                if EndPage(dc) <= 0 {
                    return Err("La impresión se ha interrumpido.".into());
                }
                Ok(())
            },
            || {
                if EndDoc(dc) > 0 {
                    Ok(())
                } else {
                    Err("No se ha podido terminar la impresión.".into())
                }
            },
            || {
                AbortDoc(dc);
            },
        )
    }
}
#[cfg(target_os = "macos")]
pub fn print_pdf(_: &Path, bytes: &[u8], _: usize) -> Result<bool, String> {
    use objc2::{AnyThread, MainThreadMarker};
    use objc2_app_kit::NSPrintInfo;
    use objc2_foundation::NSData;
    use objc2_pdf_kit::{PDFDocument, PDFPrintScalingMode};

    let mtm = MainThreadMarker::new()
        .ok_or_else(|| "La impresión de macOS debe abrirse desde el hilo principal.".to_string())?;
    let data = NSData::with_bytes(bytes);
    let document = unsafe { PDFDocument::initWithData(PDFDocument::alloc(), &data) }
        .ok_or_else(|| "No se ha podido leer el PDF para imprimir.".to_string())?;
    let info = NSPrintInfo::sharedPrintInfo();
    let operation = unsafe {
        document.printOperationForPrintInfo_scalingMode_autoRotate(
            Some(&info),
            PDFPrintScalingMode::PageScaleDownToFit,
            true,
            mtm,
        )
    }
    .ok_or_else(|| "macOS no ha podido preparar el trabajo de impresión.".to_string())?;
    operation.setShowsPrintPanel(true);
    operation.setShowsProgressPanel(true);
    Ok(operation.runOperation())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn print_pdf(_: &Path, _: &[u8], _: usize) -> Result<bool, String> {
    Err("La impresión nativa está disponible en Windows y macOS.".into())
}

#[cfg(all(test, target_os = "windows"))]
mod tests {
    use pdfium_render::prelude::*;
    #[test]
    fn failed_gdi_copy_is_not_reported_as_printed() {
        let pixels = [255u8; 16];
        assert!(
            unsafe { super::draw_bitmap(std::ptr::null_mut(), &pixels, 2, 2, 10, 10) }.is_err()
        );
    }
    #[test]
    fn bitmap_is_copied_to_a_real_windows_memory_surface() {
        use windows_sys::Win32::Graphics::Gdi::*;
        unsafe {
            let dc = CreateCompatibleDC(std::ptr::null_mut());
            assert!(!dc.is_null());
            let mut info: BITMAPINFO = std::mem::zeroed();
            info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            info.bmiHeader.biWidth = 2;
            info.bmiHeader.biHeight = -2;
            info.bmiHeader.biPlanes = 1;
            info.bmiHeader.biBitCount = 32;
            info.bmiHeader.biCompression = BI_RGB;
            let mut bits = std::ptr::null_mut();
            let bitmap = CreateDIBSection(
                dc,
                &info,
                DIB_RGB_COLORS,
                &mut bits,
                std::ptr::null_mut(),
                0,
            );
            assert!(!bitmap.is_null() && !bits.is_null());
            let previous = SelectObject(dc, bitmap);
            let pixels = [0x20, 0x40, 0x80, 0].repeat(4);
            let result = super::draw_bitmap(dc, &pixels, 2, 2, 2, 2);
            GdiFlush();
            let copied = std::slice::from_raw_parts(bits.cast::<u8>(), pixels.len()).to_vec();
            SelectObject(dc, previous);
            DeleteObject(bitmap);
            DeleteDC(dc);
            result.unwrap();
            assert_eq!(copied, pixels);
        }
    }
    #[test]
    fn print_dialog_resources_are_released_on_early_return() {
        use windows_sys::Win32::{Graphics::Gdi::*, System::Memory::*};
        unsafe {
            let mut dialog: windows_sys::Win32::UI::Controls::Dialogs::PRINTDLGW =
                std::mem::zeroed();
            dialog.hDC = CreateCompatibleDC(std::ptr::null_mut());
            dialog.hDevMode = GlobalAlloc(GMEM_MOVEABLE, 64);
            dialog.hDevNames = GlobalAlloc(GMEM_MOVEABLE, 64);
            let (dc, mode, names) = (dialog.hDC, dialog.hDevMode, dialog.hDevNames);
            assert!(!dc.is_null() && !mode.is_null() && !names.is_null());
            assert!(GlobalSize(mode) >= 64 && GlobalSize(names) >= 64);
            assert_ne!(GetObjectType(dc), 0);
            drop(super::PrintDialogResources(dialog));
            assert_eq!(GlobalSize(mode), 0);
            assert_eq!(GlobalSize(names), 0);
            assert_eq!(DeleteDC(dc), 0, "El contexto ya debe estar liberado");
        }
    }
    #[test]
    fn bundled_pdfium_loads_and_renders() {
        let library = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/pdfium.dll");
        let pdfium = Pdfium::new(Pdfium::bind_to_library(library).expect("PDFium incluido"));
        let document = pdfium
            .load_pdf_from_byte_slice(include_bytes!("../../tests/fixtures/sample.pdf"), None)
            .unwrap();
        assert_eq!(document.pages().len(), 1);
        let page = document.pages().get(0).unwrap();
        let bitmap = page
            .render_with_config(&PdfRenderConfig::new().set_target_width(600))
            .unwrap();
        assert!(bitmap.width() > 0);
        assert!(bitmap.height() > 0);
    }
    #[test]
    #[ignore = "Opens the native Windows print dialog for an interactive smoke test"]
    fn native_print_dialog_smoke() {
        let result = super::print_pdf(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")),
            include_bytes!("../../tests/fixtures/sample.pdf"),
            0,
        );
        assert!(result.expect("Impresión nativa"));
    }
}

#[cfg(test)]
mod spool_tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn paper_orientation_range_and_centering_are_checked() {
        assert!(verify_paper((210.0, 297.0), (211.0, 296.0)).is_ok());
        assert!(verify_paper((420.0, 297.0), (420.0, 297.0)).is_ok());
        assert!(verify_paper((420.0, 297.0), (297.0, 420.0))
            .unwrap_err()
            .contains("horizontal"));
        assert_eq!(
            page_range(Some((2, 3)), 4).unwrap().collect::<Vec<_>>(),
            [2, 3]
        );
        assert!(page_range(Some((2, 5)), 4).is_err());
        assert!(page_range(None, 0).is_err());
        assert_eq!(
            printable_rect(200, 100, 100, 100).unwrap(),
            (0, 25, 100, 50)
        );
        assert!(printable_rect(200, 100, 0, 100).is_err());
    }

    #[test]
    fn spool_aborts_only_a_started_job_and_stops_on_page_failure() {
        for (failure, expected) in [
            ("start", vec!["start"]),
            ("second", vec!["start", "first", "second", "abort"]),
            (
                "finish",
                vec!["start", "first", "second", "third", "finish", "abort"],
            ),
            ("", vec!["start", "first", "second", "third", "finish"]),
        ] {
            let calls = RefCell::new(Vec::new());
            let run = |step: &'static str| {
                calls.borrow_mut().push(step);
                if step == failure {
                    Err(step.to_owned())
                } else {
                    Ok(())
                }
            };
            let result = spool_document(
                1..=3,
                || run("start"),
                |page| run(["first", "second", "third"][usize::from(page - 1)]),
                || run("finish"),
                || {
                    run("abort").unwrap();
                },
            );
            assert_eq!(calls.into_inner(), expected);
            assert_eq!(result.is_ok(), failure.is_empty());
        }
    }
}
