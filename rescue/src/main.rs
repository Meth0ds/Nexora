#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod book;
use book::{Entry, Inventory, Outcome, Report};
use std::{path::PathBuf, sync::Mutex};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

#[derive(Default)]
struct Session {
    sources: Vec<PathBuf>,
    checked: Option<(PathBuf, Report)>,
    saved: Option<PathBuf>,
}
type State = Mutex<Session>;
fn profile(app: &AppHandle) -> Outcome<PathBuf> {
    app.path()
        .data_dir()
        .map(|d| d.join("com.nexora.cashbook"))
        .map_err(|_| "No se pudo localizar el perfil de Nexora.".to_owned())
}
fn session(app: &AppHandle) -> Outcome<std::sync::MutexGuard<'_, Session>> {
    app.state::<State>()
        .inner()
        .lock()
        .map_err(|_| "Vuelve a abrir Rescate.".into())
}
async fn task<T: Send + 'static>(work: impl FnOnce() -> Outcome<T> + Send + 'static) -> Outcome<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| "No se ha podido completar la operación.".to_string())?
}
#[tauri::command]
async fn inventory(app: AppHandle) -> Outcome<Inventory> {
    task(move || {
        let result = book::scan(&profile(&app)?);
        let mut s = session(&app)?;
        s.sources = result.entries.iter().map(|e| e.path.clone()).collect();
        s.checked = None;
        Ok(result)
    })
    .await
}
#[tauri::command]
async fn browse(app: AppHandle) -> Outcome<Option<Entry>> {
    task(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_title("Seleccionar una copia de Nexora")
            .add_filter("Copias de Nexora", &["sqlite", "nexora"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let entry = book::entry(
            file.into_path()
                .map_err(|_| "Selecciona un archivo local.")?,
            "Archivo seleccionado".into(),
            "Externa",
        )?;
        session(&app)?.sources.push(entry.path.clone());
        Ok(Some(entry))
    })
    .await
}
#[tauri::command]
async fn review(app: AppHandle, path: PathBuf) -> Outcome<Report> {
    task(move || {
        {
            let mut s = session(&app)?;
            s.checked = None;
            if !s.sources.contains(&path) {
                return Err("Vuelve a seleccionar la copia.".into());
            }
        }
        let report = book::inspect(&path)?;
        session(&app)?.checked = Some((path, report.clone()));
        Ok(report)
    })
    .await
}
#[tauri::command]
async fn save(app: AppHandle, path: PathBuf, hash: String) -> Outcome<Option<PathBuf>> {
    task(move || {
        let (_, report) = session(&app)?
            .checked
            .clone()
            .filter(|(p, r)| p == &path && r.hash == hash)
            .ok_or("Vuelve a comprobar la copia.")?;
        let Some(folder) = app
            .dialog()
            .file()
            .set_title("Guardar un rescate en una carpeta nueva")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let dest = folder.into_path().map_err(|_| "Elige una carpeta local.")?;
        let output = book::export(&path, &report, &dest, &profile(&app)?)?;
        session(&app)?.saved = Some(output.clone());
        Ok(Some(output))
    })
    .await
}
#[tauri::command]
fn reveal(app: AppHandle) -> Outcome<()> {
    let path = session(&app)?
        .saved
        .clone()
        .ok_or("Primero guarda una copia.")?;
    let dir = path
        .parent()
        .filter(|p| p.is_dir())
        .ok_or("La carpeta ya no está disponible.")?;
    #[cfg(target_os = "windows")]
    let cmd = std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .ok_or("Windows no disponible")?
        .join("explorer.exe");
    #[cfg(not(target_os = "windows"))]
    let cmd = if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "xdg-open"
    };
    std::process::Command::new(cmd)
        .arg(dir)
        .spawn()
        .map_err(|_| "Abre la carpeta desde el explorador.")?;
    Ok(())
}
fn main() {
    tauri::Builder::default()
        .manage(State::default())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            inventory, browse, review, save, reveal
        ])
        .run(tauri::generate_context!())
        .expect("No se pudo abrir Nexora Rescate");
}
