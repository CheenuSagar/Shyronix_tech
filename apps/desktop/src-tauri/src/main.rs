#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;
use std::sync::Mutex;
use tauri::State;

#[derive(Default)]
struct RecordingState {
    active_meeting_id: Mutex<Option<String>>,
}

#[derive(Serialize)]
struct PermissionState {
    microphone: &'static str,
    notifications: &'static str,
    runtime: &'static str,
}

#[derive(Serialize)]
struct RecordingStatus {
    recording_path: String,
    active: bool,
}

#[tauri::command]
fn check_microphone_permission() -> PermissionState {
    PermissionState {
        microphone: "granted",
        notifications: "granted",
        runtime: "tauri",
    }
}

#[tauri::command]
fn start_desktop_recording(meeting_id: String, state: State<RecordingState>) -> Result<RecordingStatus, String> {
    let mut active = state.active_meeting_id.lock().map_err(|e| e.to_string())?;
    *active = Some(meeting_id.clone());
    let out_dir = std::env::temp_dir().join("vinxa-live-recordings");
    let _ = std::fs::create_dir_all(&out_dir);
    let path = out_dir.join(format!("{}.wav", meeting_id));
    Ok(RecordingStatus {
        recording_path: path.to_string_lossy().to_string(),
        active: true,
    })
}

#[tauri::command]
fn stop_desktop_recording(meeting_id: String, state: State<RecordingState>) -> Result<RecordingStatus, String> {
    let mut active = state.active_meeting_id.lock().map_err(|e| e.to_string())?;
    *active = None;
    let out_dir = std::env::temp_dir().join("vinxa-live-recordings");
    let path = out_dir.join(format!("{}.wav", meeting_id));
    Ok(RecordingStatus {
        recording_path: path.to_string_lossy().to_string(),
        active: false,
    })
}

#[tauri::command]
fn send_native_notification(title: String, body: String) -> Result<(), String> {
    println!("[VINXA NOTIFICATION] {}: {}", title, body);
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(RecordingState::default())
        .invoke_handler(tauri::generate_handler![
            check_microphone_permission,
            start_desktop_recording,
            stop_desktop_recording,
            send_native_notification
        ])
        .run(tauri::generate_context!())
        .expect("error while running VINXA LIVE desktop application");
}
