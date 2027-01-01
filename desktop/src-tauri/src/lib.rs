mod onnx_engine;
mod proxy;
mod updater;
mod window_state;

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use base64::Engine as _;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, PhysicalSize, Size, State, WindowEvent};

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
/// Lock-free storage for the active aspect ratio (`f64::to_bits`, `0` = unlocked),
/// read directly inside the Win32 `WM_SIZING` subclass procedure (Windows) or resize handler (macOS/Linux).
static LOCKED_ASPECT_RATIO_BITS: AtomicU64 = AtomicU64::new(0);
#[cfg(not(target_os = "windows"))]
static ASPECT_RESIZE_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
const MAX_MODEL_BYTES: u64 = 256 * 1024 * 1024;
const MAX_CHUNK_BYTES: usize = 1024 * 1024;

#[allow(dead_code)]
#[repr(C)]
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
struct WinRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[allow(dead_code)]
const WMSZ_LEFT: usize = 1;
#[allow(dead_code)]
const WMSZ_RIGHT: usize = 2;
#[allow(dead_code)]
const WMSZ_TOP: usize = 3;
#[allow(dead_code)]
const WMSZ_TOPLEFT: usize = 4;
#[allow(dead_code)]
const WMSZ_TOPRIGHT: usize = 5;
#[allow(dead_code)]
const WMSZ_BOTTOM: usize = 6;
#[allow(dead_code)]
const WMSZ_BOTTOMLEFT: usize = 7;
#[allow(dead_code)]
const WMSZ_BOTTOMRIGHT: usize = 8;

/// Adjusts a proposed outer window `RECT` during `WM_SIZING` so the client area maintains `ratio`
/// while keeping the opposite edge/corner anchored. Runs before Windows paints each frame,
/// completely eliminating post-resize jitter (ported from paipu-review).
#[allow(dead_code)]
fn constrain_sizing_rect(
    rect: &mut WinRect,
    edge: usize,
    chrome_w: i32,
    chrome_h: i32,
    min_client_w: i32,
    min_client_h: i32,
    ratio: f64,
) -> bool {
    if !ratio.is_finite() || !(0.5..=4.0).contains(&ratio) {
        return false;
    }
    let min_h = (min_client_h.max(360) as f64).max(min_client_w.max(640) as f64 / ratio);
    let min_w = min_h * ratio;
    let max_h = 4320.0_f64.min(7680.0 / ratio);
    let max_w = max_h * ratio;

    let cw = ((rect.right - rect.left) - chrome_w).max(1) as f64;
    let ch = ((rect.bottom - rect.top) - chrome_h).max(1) as f64;

    let (tw, th) = match edge {
        WMSZ_LEFT | WMSZ_RIGHT => {
            let w = cw.clamp(min_w, max_w);
            (w.round() as i32, (w / ratio).round() as i32)
        }
        WMSZ_TOP | WMSZ_BOTTOM => {
            let h = ch.clamp(min_h, max_h);
            ((h * ratio).round() as i32, h.round() as i32)
        }
        WMSZ_TOPLEFT | WMSZ_TOPRIGHT | WMSZ_BOTTOMLEFT | WMSZ_BOTTOMRIGHT => {
            let h = ((ratio * cw + ch) / (ratio * ratio + 1.0)).clamp(min_h, max_h);
            ((h * ratio).round() as i32, h.round() as i32)
        }
        _ => return false,
    };

    let outer_w = tw + chrome_w;
    let outer_h = th + chrome_h;

    match edge {
        WMSZ_LEFT => {
            rect.left = rect.right - outer_w;
            rect.bottom = rect.top + outer_h;
        }
        WMSZ_RIGHT => {
            rect.right = rect.left + outer_w;
            rect.bottom = rect.top + outer_h;
        }
        WMSZ_TOP => {
            rect.top = rect.bottom - outer_h;
            rect.right = rect.left + outer_w;
        }
        WMSZ_BOTTOM => {
            rect.bottom = rect.top + outer_h;
            rect.right = rect.left + outer_w;
        }
        WMSZ_TOPLEFT => {
            rect.left = rect.right - outer_w;
            rect.top = rect.bottom - outer_h;
        }
        WMSZ_TOPRIGHT => {
            rect.right = rect.left + outer_w;
            rect.top = rect.bottom - outer_h;
        }
        WMSZ_BOTTOMLEFT => {
            rect.left = rect.right - outer_w;
            rect.bottom = rect.top + outer_h;
        }
        WMSZ_BOTTOMRIGHT => {
            rect.right = rect.left + outer_w;
            rect.bottom = rect.top + outer_h;
        }
        _ => return false,
    }
    true
}

#[cfg(target_os = "windows")]
mod win_aspect {
    use super::{constrain_sizing_rect, WinRect, LOCKED_ASPECT_RATIO_BITS};
    use std::ffi::c_void;
    use std::sync::atomic::Ordering;

    const WM_SIZING: u32 = 0x0214;
    const SUBCLASS_ID: usize = 0x4A4B_4153; // "JKAS"

    type SubclassProc = unsafe extern "system" fn(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
        uid_subclass: usize,
        dw_ref_data: usize,
    ) -> isize;

    #[link(name = "comctl32")]
    extern "system" {
        fn SetWindowSubclass(
            hwnd: *mut c_void,
            pfn_subclass: SubclassProc,
            uid_subclass: usize,
            dw_ref_data: usize,
        ) -> i32;
        fn DefSubclassProc(hwnd: *mut c_void, msg: u32, wparam: usize, lparam: isize) -> isize;
    }

    #[link(name = "user32")]
    extern "system" {
        fn GetWindowRect(hwnd: *mut c_void, lp_rect: *mut WinRect) -> i32;
        fn GetClientRect(hwnd: *mut c_void, lp_rect: *mut WinRect) -> i32;
        fn GetDpiForWindow(hwnd: *mut c_void) -> u32;
    }

    unsafe extern "system" fn aspect_subclass_proc(
        hwnd: *mut c_void,
        msg: u32,
        wparam: usize,
        lparam: isize,
        _uid_subclass: usize,
        _dw_ref_data: usize,
    ) -> isize {
        if msg == WM_SIZING && lparam != 0 {
            let bits = LOCKED_ASPECT_RATIO_BITS.load(Ordering::Relaxed);
            if bits != 0 {
                let ratio = f64::from_bits(bits);
                let mut win_rc = WinRect::default();
                let mut cli_rc = WinRect::default();
                if GetWindowRect(hwnd, &mut win_rc) != 0 && GetClientRect(hwnd, &mut cli_rc) != 0 {
                    let chrome_w = (win_rc.right - win_rc.left) - (cli_rc.right - cli_rc.left);
                    let chrome_h = (win_rc.bottom - win_rc.top) - (cli_rc.bottom - cli_rc.top);
                    let dpi = GetDpiForWindow(hwnd).max(96) as f64;
                    let scale = dpi / 96.0;
                    let min_cw = (900.0 * scale).ceil() as i32;
                    let min_ch = (640.0 * scale).ceil() as i32;
                    let rect = &mut *(lparam as *mut WinRect);
                    if constrain_sizing_rect(rect, wparam, chrome_w, chrome_h, min_cw, min_ch, ratio)
                    {
                        return 1;
                    }
                }
            }
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    pub fn install(window: &tauri::WebviewWindow) {
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                let _ = SetWindowSubclass(hwnd.0 as *mut c_void, aspect_subclass_proc, SUBCLASS_ID, 0);
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod win_aspect {
    pub fn install(_window: &tauri::WebviewWindow) {}
}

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
fn desktop_get_app_info(engine: State<'_, Arc<OnnxEngineCache>>) -> Value {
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
    let clamped = scale.clamp(0.6, 1.6);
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
fn desktop_set_window_size(
    app: AppHandle,
    window: tauri::WebviewWindow,
    width: u32,
    height: u32,
) -> Result<(u32, u32), String> {
    if window.is_fullscreen().unwrap_or(false) {
        let _ = window.set_fullscreen(false);
        emit_fullscreen_state(&app, false);
    }
    let _ = window.unmaximize();
    let mut w = width.clamp(640, 7680);
    let mut h = height.clamp(480, 4320);
    if let Ok(Some(mon)) = window.current_monitor() {
        let ms = mon.size();
        let max_w = ms.width.max(640);
        let max_h = ms.height.saturating_sub(40).max(480);
        if w > max_w || h > max_h {
            let scale = (max_w as f64 / w as f64).min(max_h as f64 / h as f64);
            w = ((w as f64 * scale).round() as u32).max(640);
            h = ((h as f64 * scale).round() as u32).max(480);
        }
    }
    window
        .set_size(Size::Physical(PhysicalSize::new(w, h)))
        .map_err(|e| format!("창 크기 변경 실패: {e}"))?;
    let _ = window.center();
    Ok((w, h))
}

#[tauri::command]
fn desktop_set_aspect_lock(
    window: tauri::WebviewWindow,
    ratio: Option<f64>,
) -> Result<Option<f64>, String> {
    let clean = ratio.filter(|r| r.is_finite() && *r >= 0.5 && *r <= 4.0);
    LOCKED_ASPECT_RATIO_BITS.store(clean.map(f64::to_bits).unwrap_or(0), Ordering::Relaxed);
    if let Some(r) = clean {
        if !window.is_maximized().unwrap_or(false) && !window.is_fullscreen().unwrap_or(false) {
            if let Ok(cur) = window.inner_size() {
                let scale = window.scale_factor().unwrap_or(1.0).max(1.0);
                let min_w = (900.0 * scale).ceil();
                let min_h = (640.0 * scale).ceil();
                let eff_min_h = min_h.max(min_w / r);
                let eff_min_w = eff_min_h * r;
                let mut w = (cur.width as f64).max(eff_min_w);
                let mut h = w / r;
                if let Ok(Some(mon)) = window.current_monitor() {
                    let ms = mon.size();
                    let max_w = (ms.width as f64).max(eff_min_w);
                    let max_h = (ms.height.saturating_sub(40) as f64).max(eff_min_h);
                    if w > max_w || h > max_h {
                        let fit = (max_w / w).min(max_h / h);
                        w = (w * fit).max(eff_min_w);
                        h = (w / r).max(eff_min_h);
                    }
                }
                let tw = w.round() as u32;
                let th = h.round() as u32;
                if (tw as i64 - cur.width as i64).abs() > 2
                    || (th as i64 - cur.height as i64).abs() > 2
                {
                    let _ = window.set_size(Size::Physical(PhysicalSize::new(tw, th)));
                }
            }
        }
    }
    Ok(clean)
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
    engine: State<'_, Arc<OnnxEngineCache>>,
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
// Native ONNX Inference Commands (Rust `ort` v2 — always offloaded to blocking pool!)
// ---------------------------------------------------------------------------

#[tauri::command]
async fn desktop_onnx_load(
    app: AppHandle,
    engine: State<'_, Arc<OnnxEngineCache>>,
    model_key: String,
    file_names: Vec<String>,
) -> Result<Value, String> {
    let dir = models_dir(&app)?;
    let engine_arc = Arc::clone(engine.inner());
    let providers = tauri::async_runtime::spawn_blocking(move || {
        engine_arc.load_model(&dir, &model_key, &file_names)
    })
    .await
    .map_err(|_| "ONNX 모델 로드 스레드 오류".to_string())??;
    Ok(json!({ "providers": providers }))
}

#[tauri::command]
async fn desktop_onnx_infer_resfused38(
    engine: State<'_, Arc<OnnxEngineCache>>,
    model_key: String,
    obs_b64: String,
    mask_b64: String,
) -> Result<String, String> {
    let engine_arc = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let obs = decode_f32_b64(&obs_b64)?;
        let mask = decode_f32_b64(&mask_b64)?;
        let logits = engine_arc.infer_resfused38(&model_key, &obs, &mask)?;
        Ok(encode_f32_b64(&logits))
    })
    .await
    .map_err(|_| "ONNX 추론 스레드 오류".to_string())?
}

#[tauri::command]
async fn desktop_onnx_infer_arthals60(
    engine: State<'_, Arc<OnnxEngineCache>>,
    model_key: String,
    obs_b64: String,
    vec_b64: String,
    mask_b64: String,
) -> Result<String, String> {
    let engine_arc = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let obs = decode_f32_b64(&obs_b64)?;
        let vec = decode_f32_b64(&vec_b64)?;
        let mask = decode_f32_b64(&mask_b64)?;
        let logits = engine_arc.infer_arthals60(&model_key, &obs, &vec, &mask)?;
        Ok(encode_f32_b64(&logits))
    })
    .await
    .map_err(|_| "ONNX 추론 스레드 오류".to_string())?
}

#[tauri::command]
async fn desktop_onnx_infer_hzl96(
    engine: State<'_, Arc<OnnxEngineCache>>,
    model_key: String,
    obs_b64: String,
    vec_b64: String,
    mask_b64: String,
) -> Result<String, String> {
    let engine_arc = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let obs = decode_f32_b64(&obs_b64)?;
        let vec = decode_f32_b64(&vec_b64)?;
        let mask = decode_f32_b64(&mask_b64)?;
        let logits = engine_arc.infer_hzl96(&model_key, &obs, &vec, &mask)?;
        Ok(encode_f32_b64(&logits))
    })
    .await
    .map_err(|_| "ONNX 추론 스레드 오류".to_string())?
}

#[tauri::command]
async fn desktop_onnx_infer_mars_token(
    engine: State<'_, Arc<OnnxEngineCache>>,
    model_key: String,
    features_b64: String,
    feature_mask_b64: String,
    actions_b64: String,
    action_mask_b64: String,
    action_token_mask_b64: String,
    num_actions: usize,
) -> Result<MarsWireOutput, String> {
    let engine_arc = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let features = decode_f32_b64(&features_b64)?;
        let feature_mask = decode_f32_b64(&feature_mask_b64)?;
        let actions = decode_f32_b64(&actions_b64)?;
        let action_mask = decode_f32_b64(&action_mask_b64)?;
        let action_token_mask = decode_f32_b64(&action_token_mask_b64)?;
        engine_arc.infer_mars_token(
            &model_key,
            &features,
            &feature_mask,
            &actions,
            &action_mask,
            &action_token_mask,
            num_actions,
        )
    })
    .await
    .map_err(|_| "ONNX 추론 스레드 오류".to_string())?
}

#[tauri::command]
async fn desktop_onnx_infer_dealin_pc_v2(
    engine: State<'_, Arc<OnnxEngineCache>>,
    model_key: String,
    obs_batch_b64: String,
    batch_size: usize,
) -> Result<String, String> {
    let engine_arc = Arc::clone(engine.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let obs_batch = decode_f32_b64(&obs_batch_b64)?;
        let probs = engine_arc.infer_dealin_batch(&model_key, &obs_batch, batch_size)?;
        Ok(encode_f32_b64(&probs))
    })
    .await
    .map_err(|_| "ONNX 추론 스레드 오류".to_string())?
}

#[tauri::command]
fn desktop_onnx_unload(engine: State<'_, Arc<OnnxEngineCache>>, model_key: String) {
    engine.unload_model(&model_key);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Arc::new(OnnxEngineCache::default()))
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
                win_aspect::install(&w);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::Resized(size) => {
                    let _ = size;
                    let fs = window.is_fullscreen().unwrap_or(false);
                    emit_fullscreen_state(window.app_handle(), fs);
                    #[cfg(not(target_os = "windows"))]
                    {
                        let bits = LOCKED_ASPECT_RATIO_BITS.load(Ordering::Relaxed);
                        if bits != 0
                            && size.width > 0
                            && size.height > 0
                            && !fs
                            && !window.is_maximized().unwrap_or(false)
                            && !window.is_minimized().unwrap_or(false)
                            && !ASPECT_RESIZE_IN_FLIGHT.swap(true, Ordering::AcqRel)
                        {
                            let ratio = f64::from_bits(bits);
                            if ratio.is_finite() && (0.5..=4.0).contains(&ratio) {
                                let target_h =
                                    ((size.width as f64) / ratio).round().max(480.0) as u32;
                                if (target_h as i64 - size.height as i64).abs() > 3 {
                                    let _ = window.set_size(Size::Physical(PhysicalSize::new(
                                        size.width, target_h,
                                    )));
                                }
                            }
                            ASPECT_RESIZE_IN_FLIGHT.store(false, Ordering::Release);
                        }
                    }
                }
                WindowEvent::Moved(_) => {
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
            desktop_set_window_size,
            desktop_set_aspect_lock,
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
            desktop_onnx_infer_hzl96,
            desktop_onnx_infer_mars_token,
            desktop_onnx_infer_dealin_pc_v2,
            desktop_onnx_unload,
        ])
        .run(tauri::generate_context!())
        .expect("error while running 작연 desktop application");
}
