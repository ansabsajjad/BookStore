// Bookstore Manager — desktop shell.
//
// The window loads the exact same files that Vercel serves, so there is one
// codebase for web and desktop.
//
// Updates are NOT installed on their own any more: that used to restart the
// app in the middle of a sale and lose the open bill. The page asks instead
// (web/js/15-boot.js): `check_update` says whether a newer version exists on
// GitHub Releases, and `install_update` downloads it, installs it and
// restarts — called straight after start-up when no bill has been started,
// otherwise only when the cashier presses "Restart & update". With no
// connection the check fails quietly and the app carries on offline.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri_plugin_updater::UpdaterExt;

/// The newer version's number, or None when this is the latest.
#[tauri::command]
async fn check_update(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    match updater.check().await {
        Ok(Some(update)) => Ok(Some(update.version.clone())),
        Ok(None) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Downloads and installs the update, then restarts into it.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = match updater.check().await.map_err(|e| e.to_string())? {
        Some(update) => update,
        None => return Ok(()),
    };
    let mut downloaded: usize = 0;
    update
        .download_and_install(
            |chunk, total| {
                downloaded += chunk;
                println!("downloaded {downloaded} of {total:?}");
            },
            || println!("download finished"),
        )
        .await
        .map_err(|e| e.to_string())?;
    app.restart();
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![check_update, install_update])
        .run(tauri::generate_context!())
        .expect("failed to start Bookstore Manager");
}
