mod onnx_engine;
mod proxy;
mod updater;
mod window_state;

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use base64::Engine as _;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};

use crate::onnx_engine::{decode_f32_b64, encode_f32_b64, MarsWireOutput, OnnxEngineCache};
use crate::proxy::{
    download_official_model_bytes, download_official_model_to_disk, native_http_fetch,
    open_external_url, DownloadedModelMeta, NativeHttpResponse,
};
use crate::updater::{
    check_latest_desktop_release, cleanup_old_installers, download_and_install_desktop_update,
    DesktopUpdateInfo,
};

static MAIN_WINDOW_LAST_FULLSCREEN: AtomicBool = AtomicBool::new(false);
const MAX_MODEL_BYTES: u64 = 256 * 1024 * 1024;
const MAX_CHUNK_BYTES: usize = 1024 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct NativeModelFileEntry {
    file_name: String,
    size_bytes: u64,
    modified_at: u64,
}

fn current_desktop_platform() -> &'static str {
    if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "windows"
    }
}

fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "앱 데이터 경로 오류".to_string())?
        .join("models");
    std::fs::create_dir_all(&dir).map_err(|_| "모델 폴더 생성 실패".to_string())?;
    Ok(dir)
}

fn valid_model_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.contains("..")
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn emit_fullscreen_state(app: &AppHandle, enabled: bool) {
    let prev = MAIN_WINDOW_LAST_FULLSCREEN.swap(enabled, Ordering::AcqRel);
    if prev != enabled {
        let _ = app.emit_to("main", "jakyeon-native-fullscreen", enabled);
    }
}

#[tauri::command]
fn desktop_get_app_info(engine: State<'_, OnnxEngineCache>) -> Value {
    let store_build = cfg!(feature = "store-build");
    json!({
        "versionName": env!("CARGO_PKG_VERSION"),
        "versionCode": 0,
        "platform": current_desktop_platform(),
        "arch": std::env::consts::ARCH,
        "nativeOnnx": true,
        "providerLabel": engine.active_provider_label(),
        "storeBuild": store_build,
        "selfUpdateEnabled": !store_build,
        "logicalCores": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4),
    })
}

#[tauri::command]
fn desktop_open_external_url(url: String) -> Result<(), String> {
    open_external_url(&url)
}

#[tauri::command]
fn desktop_set_zoom(window: tauri::WebviewWindow, scale: f64) -> Result<f64, String> {
    let clamped = scale.clamp(0.65, 1.5);
    window
        .set_zoom(clamped)
        .map_err(|e| format!("화면 배율 변경 실패: {e}"))?;
    Ok(clamped)
}

#[tauri::command]
fn desktop_get_fullscreen(window: tauri::WebviewWindow) -> bool {
    let fs = window.is_fullscreen().unwrap_or(false);
    MAIN_WINDOW_LAST_FULLSCREEN.store(fs, Ordering::Release);
    fs
}

#[tauri::command]
fn desktop_set_fullscreen(
    app: AppHandle,
    window: tauri::WebviewWindow,
    enabled: bool,
) -> Result<bool, String> {
    window
        .set_fullscreen(enabled)
        .map_err(|e| format!("전체화면 전환 실패: {e}"))?;
    let actual = window.is_fullscreen().unwrap_or(enabled);
    emit_fullscreen_state(&app, actual);
    Ok(actual)
}

#[tauri::command]
fn desktop_save_download_file(
    app: AppHandle,
    filename: String,
    content: String,
) -> Result<String, String> {
    if content.len() > 16 * 1024 * 1024 {
        return Err("파일 크기가 너무 큽니다 (최대 16MB)".into());
    }
    let safe_name: String = filename
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim_start_matches('.')
        .chars()
        .take(120)
        .collect();
    let final_name = if safe_name.is_empty() {
        "jakyeon-paipu.jsonl".to_string()
    } else {
        safe_name
    };
    let dl_dir = app
        .path()
        .download_dir()
        .or_else(|_| app.path().app_local_data_dir())
        .map_err(|_| "다운로드 경로를 찾지 못했습니다.".to_string())?;
    std::fs::create_dir_all(&dl_dir).map_err(|_| "다운로드 폴더 생성 실패".to_string())?;
    let out_path = dl_dir.join(&final_name);
    std::fs::write(&out_path, content.as_bytes()).map_err(|_| "파일 저장 실패".to_string())?;
    Ok(out_path.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------------------
// Self-Updater Commands
// ---------------------------------------------------------------------------

#[tauri::command]
async fn desktop_check_update() -> Result<DesktopUpdateInfo, String> {
    if cfg!(feature = "store-build") {
        return Err("스토어 빌드에서는 앱 내 업데이트를 지원하지 않습니다.".into());
    }
    tauri::async_runtime::spawn_blocking(check_latest_desktop_release)
        .await
        .map_err(|_| "업데이트 확인 작업 오류".to_string())?
}

#[tauri::command]
async fn desktop_download_and_install_update(
    app: AppHandle,
    cb_id: String,
    apk_url: String,
    version: String,
) -> Result<bool, String> {
    if cfg!(feature = "store-build") {
        return Err("스토어 빌드에서는 앱 내 업데이트를 지원하지 않습니다.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        download_and_install_desktop_update(&app, &cb_id, &apk_url, &version)
    })
    .await
    .map_err(|_| "업데이트 실행 오류".to_string())??;
    Ok(true)
}

// ---------------------------------------------------------------------------
// Native Model Disk Vault & HTTP Relay Commands
// ---------------------------------------------------------------------------

#[tauri::command]
fn desktop_list_native_models(app: AppHandle) -> Result<Vec<NativeModelFileEntry>, String> {
    let dir = models_dir(&app)?;
    let mut out = Vec::new();
    let entries = std::fs::read_dir(&dir).map_err(|_| "모델 폴더 읽기 실패".to_string())?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(|s| s.to_string()) else {
            continue;
        };
        if !name.ends_with(".onnx") {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            let modified_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            out.push(NativeModelFileEntry {
                file_name: name,
                size_bytes: meta.len(),
                modified_at,
            });
        }
    }
    Ok(out)
}

#[tauri::command]
fn desktop_has_native_model(app: AppHandle, file_name: String) -> bool {
    if !valid_model_file_name(&file_name) {
        return false;
    }
    models_dir(&app)
        .map(|d| d.join(&file_name).is_file())
        .unwrap_or(false)
}

#[tauri::command]
fn desktop_verify_native_model(
    app: AppHandle,
    file_name: String,
    expected_size: u64,
    expected_sha256: String,
) -> bool {
    if !valid_model_file_name(&file_name)
        || expected_size == 0
        || expected_size > MAX_MODEL_BYTES
        || expected_sha256.len() != 64
    {
        return false;
    }
    let Ok(dir) = models_dir(&app) else {
        return false;
    };
    let path = dir.join(&file_name);
    let Ok(mut f) = File::open(&path) else {
        return false;
    };
    let Ok(meta) = f.metadata() else {
        return false;
    };
    if !meta.is_file() || meta.len() != expected_size {
        return false;
    }
    let mut sha = Sha256::new();
    let mut buf = [0_u8; 65536];
    let mut total = 0_u64;
    loop {
        let Ok(n) = f.read(&mut buf) else {
            return false;
        };
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > expected_size {
            return false;
        }
        sha.update(&buf[..n]);
    }
    total == expected_size && format!("{:x}", sha.finalize()) == expected_sha256.to_ascii_lowercase()
}

#[tauri::command]
fn desktop_write_model_chunk(
    app: AppHandle,
    file_name: String,
    base64_chunk: String,
    append: bool,
) -> bool {
    if !valid_model_file_name(&file_name) {
        return false;
    }
    let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(&base64_chunk) else {
        return false;
    };
    if raw.is_empty() || raw.len() > MAX_CHUNK_BYTES {
        return false;
    }
    let Ok(dir) = models_dir(&app) else {
        return false;
    };
    let path = dir.join(&file_name);
    let cur_len = if append {
        std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0)
    } else {
        0
    };
    if cur_len.saturating_add(raw.len() as u64) > MAX_MODEL_BYTES {
        return false;
    }
    let file_res = if append {
        OpenOptions::new().create(true).append(true).open(&path)
    } else {
        OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .open(&path)
    };
    let Ok(mut f) = file_res else {
        return false;
    };
    f.write_all(&raw).is_ok()
}

#[tauri::command]
fn desktop_delete_native_model(
    app: AppHandle,
    engine: State<'_, OnnxEngineCache>,
    file_name: String,
) -> bool {
    if !valid_model_file_name(&file_name) {
        return false;
    }
    engine.unload_model(&file_name);
    models_dir(&app)
        .map(|d| std::fs::remove_file(d.join(&file_name)).is_ok())
        .unwrap_or(false)
}

#[tauri::command]
async fn desktop_download_official_model(
    app: AppHandle,
    cb_id: String,
    file_name: String,
) -> Result<DownloadedModelMeta, String> {
    let dir = models_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        download_official_model_to_disk(&app, &dir, &cb_id, &file_name)
    })
    .await
    .map_err(|_| "모델 다운로드 스레드 오류".to_string())?
}

#[tauri::command]
async fn desktop_download_official_model_bytes(
    file_name: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        download_official_model_bytes(&file_name)
    })
    .await
    .map_err(|_| "모델 다운로드 오류".to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn desktop_http_fetch(
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body_b64: Option<String>,
) -> Result<NativeHttpResponse, String> {
    tauri::async_runtime::spawn_blocking(move || native_http_fetch(&url, &method, headers, body_b64))
        .await
        .map_err(|_| "HTTP 요청 처리 오류".to_string())?
}

// ---------------------------------------------------------------------------
// Native ONNX Inference Commands (Rust `ort` v2)
// ---------------------------------------------------------------------------

#[tauri::command]
async fn desktop_onnx_load(
    app: AppHandle,
    engine: State<'_, OnnxEngineCache>,
    model_key: String,
    file_names: Vec<String>,
) -> Result<Value, String> {
    let dir = models_dir(&app)?;
    let providers = engine.load_model(&dir, &model_key, &file_names)?;
    Ok(json!({ "providers": providers }))
}

#[tauri::command]
async fn desktop_onnx_infer_resfused38(
    engine: State<'_, OnnxEngineCache>,
    model_key: String,
    obs_b64: String,
    mask_b64: String,
) -> Result<String, String> {
    let obs = decode_f32_b64(&obs_b64)?;
    let mask = decode_f32_b64(&mask_b64)?;
    let logits = engine.infer_resfused38(&model_key, &obs, &mask)?;
    Ok(encode_f32_b64(&logits))
}

#[tauri::command]
async fn desktop_onnx_infer_arthals60(
    engine: State<'_, OnnxEngineCache>,
    model_key: String,
    obs_b64: String,
    vec_b64: String,
    mask_b64: String,
) -> Result<String, String> {
    let obs = decode_f32_b64(&obs_b64)?;
    let vec = decode_f32_b64(&vec_b64)?;
    let mask = decode_f32_b64(&mask_b64)?;
    let logits = engine.infer_arthals60(&model_key, &obs, &vec, &mask)?;
    Ok(encode_f32_b64(&logits))
}

#[tauri::command]
async fn desktop_onnx_infer_mars_token(
    engine: State<'_, OnnxEngineCache>,
    model_key: String,
    features_b64: String,
    feature_mask_b64: String,
    actions_b64: String,
    action_mask_b64: String,
    action_token_mask_b64: String,
    num_actions: usize,
) -> Result<MarsWireOutput, String> {
    let features = decode_f32_b64(&features_b64)?;
    let feature_mask = decode_f32_b64(&feature_mask_b64)?;
    let actions = decode_f32_b64(&actions_b64)?;
    let action_mask = decode_f32_b64(&action_mask_b64)?;
    let action_token_mask = decode_f32_b64(&action_token_mask_b64)?;
    engine.infer_mars_token(
        &model_key,
        &features,
        &feature_mask,
        &actions,
        &action_mask,
        &action_token_mask,
        num_actions,
    )
}

#[tauri::command]
async fn desktop_onnx_infer_dealin_pc_v2(
    engine: State<'_, OnnxEngineCache>,
    model_key: String,
    obs_batch_b64: String,
    batch_size: usize,
) -> Result<String, String> {
    let obs_batch = decode_f32_b64(&obs_batch_b64)?;
    let probs = engine.infer_dealin_batch(&model_key, &obs_batch, batch_size)?;
    Ok(encode_f32_b64(&probs))
}

#[tauri::command]
fn desktop_onnx_unload(engine: State<'_, OnnxEngineCache>, model_key: String) {
    engine.unload_model(&model_key);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(OnnxEngineCache::default())
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }))
        .setup(|app| {
            cleanup_old_installers(app.handle());
            if let Some(w) = app.get_webview_window("main") {
                window_state::restore_window_state(app.handle(), &w);
                let fs = w.is_fullscreen().unwrap_or(false);
                MAIN_WINDOW_LAST_FULLSCREEN.store(fs, Ordering::Release);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Resized(_) | WindowEvent::Moved(_) => {
                    let fs = window.is_fullscreen().unwrap_or(false);
                    emit_fullscreen_state(window.app_handle(), fs);
                }
                WindowEvent::CloseRequested { .. } => {
                    if let Some(w) = window.app_handle().get_webview_window("main") {
                        window_state::save_window_state(window.app_handle(), &w);
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            desktop_get_app_info,
            desktop_open_external_url,
            desktop_set_zoom,
            desktop_get_fullscreen,
            desktop_set_fullscreen,
            desktop_save_download_file,
            desktop_check_update,
            desktop_download_and_install_update,
            desktop_list_native_models,
            desktop_has_native_model,
            desktop_verify_native_model,
            desktop_write_model_chunk,
            desktop_delete_native_model,
            desktop_download_official_model,
            desktop_download_official_model_bytes,
            desktop_http_fetch,
            desktop_onnx_load,
            desktop_onnx_infer_resfused38,
            desktop_onnx_infer_arthals60,
            desktop_onnx_infer_mars_token,
            desktop_onnx_infer_dealin_pc_v2,
            desktop_onnx_unload,
        ])
        .run(tauri::generate_context!())
        .expect("error while running 작연 desktop application");
}
