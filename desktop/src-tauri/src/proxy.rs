//! SSRF-safe native HTTP proxy, official ONNX model streaming downloader, & OS external link opener
//! (ported from paipu-review's `proxy.rs` and tailored for `Hot6Mania/majong-party`).

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Write};
use std::net::{IpAddr, SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use url::{Host, Url};

const MAX_MODEL_BYTES: u64 = 256 * 1024 * 1024;
const MAX_HTTP_REQ_BYTES: usize = 32 * 1024 * 1024;
const MAX_HTTP_RESP_BYTES: usize = 64 * 1024 * 1024;

const MODELS_RELEASE_BASE: &str =
    "https://github.com/Hot6Mania/majong-party/releases/download/models-v1";

pub const ALLOWED_MODEL_FILES: &[&str] = &[
    "kdens_s0.fp16.onnx",
    "kdens_s1.fp16.onnx",
    "kdens_s2.fp16.onnx",
    "aug_s0.fp16.onnx",
    "kd10_s8.fp16.onnx",
    "rl_l7b.fp16.onnx",
    "hzl_rlv6_m250.fp16.onnx",
    "fieldclone.fp16.onnx",
    "arthals_resnet20.fp16.onnx",
    "mars_transformer_bc.fp16.onnx",
    "mars_transformer_ppo.fp16.onnx",
    "dealin_pc_v2.fp16.onnx",
];

pub fn desktop_user_agent() -> String {
    let os = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "linux") {
        "linux"
    } else {
        "windows"
    };
    format!("majong-party-{os}/{}", env!("CARGO_PKG_VERSION"))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeHttpResponse {
    pub status: u16,
    pub headers: HashMap<String, String>,
    pub body_b64: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadedModelMeta {
    pub file_name: String,
    pub size_bytes: u64,
    pub sha256: String,
}

fn parse_web_url(raw: &str) -> Option<Url> {
    if raw.is_empty()
        || raw.len() > 4096
        || raw.contains(['\\', '"'])
        || raw.chars().any(|c| c.is_whitespace() || c.is_control())
        || !raw
            .split_once("://")?
            .1
            .split(['/', '?', '#'])
            .next()
            .is_some_and(|s| !s.is_empty() && !s.contains('@'))
    {
        return None;
    }
    let u = Url::parse(raw).ok()?;
    (matches!(u.scheme(), "https" | "http")
        && u.has_host()
        && u.username().is_empty()
        && u.password().is_none())
    .then_some(u)
}

pub fn github_asset_url(raw: &str) -> Option<Url> {
    let u = parse_web_url(raw)?;
    (u.scheme() == "https"
        && u.port().is_none()
        && u.fragment().is_none()
        && matches!(
            u.host_str(),
            Some(
                "github.com"
                    | "release-assets.githubusercontent.com"
                    | "objects.githubusercontent.com"
                    | "github-releases.githubusercontent.com"
                    | "raw.githubusercontent.com"
            )
        ))
    .then_some(u)
}

fn public_address(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            !(v.is_private()
                || v.is_link_local()
                || v.is_loopback()
                || v.is_documentation()
                || a == 0
                || a >= 224
                || (a == 100 && (64..=127).contains(&b))
                || (a == 192 && b == 0 && c == 0)
                || (a == 192 && b == 88 && c == 99)
                || (a == 198 && (b == 18 || b == 19)))
        }
        IpAddr::V6(v) => {
            let p = v.segments();
            (p[0] & 0xe000) == 0x2000
                && !(p[0] == 0x2001 && (p[1] <= 0x01ff || p[1] == 0x0db8))
                && p[0] != 0x2002
                && (p[0] & 0xfff0) != 0x3ff0
        }
    }
}

fn relay_url(raw: &str, allow_dev: bool) -> Option<(Url, bool)> {
    let u = parse_web_url(raw)?;
    if u.fragment().is_some() {
        return None;
    }
    let local = matches!(u.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if local {
        if !allow_dev {
            return None;
        }
    } else {
        if u.scheme() != "https" {
            return None;
        }
        match u.host()? {
            Host::Domain(d)
                if !d.trim_end_matches('.').contains('.')
                    || d.trim_end_matches('.').ends_with(".internal")
                    || d.trim_end_matches('.').ends_with(".local")
                    || d.trim_end_matches('.').ends_with(".localhost") =>
            {
                return None
            }
            Host::Ipv4(ip) if !public_address(ip.into()) => return None,
            Host::Ipv6(ip) if !public_address(ip.into()) => return None,
            _ => {}
        }
    }
    Some((u, local))
}

fn allowed_route(url: &Url, method: &str) -> bool {
    let host = url.host_str().unwrap_or("");
    let trusted_host = matches!(
        host,
        "mahjong-party.cnabe.stream" | "majong-party.pages.dev" | "paipu-api.cnabe.stream"
    );
    if !trusted_host {
        return false;
    }
    url.path() == "/api/feedback" && method == "POST"
}

fn filtered_addresses(addresses: Vec<SocketAddr>, local: bool) -> io::Result<Vec<SocketAddr>> {
    if addresses.is_empty()
        || !addresses.iter().all(|addr| {
            if local {
                addr.ip().is_loopback()
            } else {
                public_address(addr.ip())
            }
        })
    {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "disallowed destination",
        ));
    }
    Ok(addresses)
}

pub fn client(local: bool, timeout: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(timeout))
        .timeout(Duration::from_secs(timeout + 30))
        .resolver(move |addr: &str| filtered_addresses(addr.to_socket_addrs()?.collect(), local))
        .redirects(0)
        .build()
}

fn open_official_model_response(file_name: &str) -> Result<ureq::Response, String> {
    if !ALLOWED_MODEL_FILES.contains(&file_name) {
        return Err(format!("지원하지 않는 모델 파일입니다: {file_name}"));
    }
    let agent = client(false, 120);
    let mut current_url = format!("{MODELS_RELEASE_BASE}/{file_name}");
    for _ in 0..6 {
        let checked = github_asset_url(&current_url)
            .ok_or_else(|| "허용되지 않은 다운로드 URL입니다.".to_string())?;
        let r = match agent
            .get(checked.as_str())
            .set("User-Agent", &desktop_user_agent())
            .set("Accept", "application/octet-stream,*/*")
            .call()
        {
            Ok(ok) => ok,
            Err(ureq::Error::Status(_, r)) => r,
            Err(_) => return Err("모델 다운로드 연결 실패".into()),
        };
        let code = r.status();
        if (300..=399).contains(&code) {
            let loc = r
                .header("Location")
                .ok_or_else(|| "리다이렉트 위치 누락".to_string())?;
            current_url = checked
                .join(loc)
                .map_err(|_| "안전하지 않은 리다이렉트입니다.".to_string())?
                .to_string();
            continue;
        }
        if code != 200 {
            return Err(format!("모델 다운로드 실패 (HTTP {code})"));
        }
        return Ok(r);
    }
    Err("리다이렉트 횟수 초과".into())
}

/// Streams an official ONNX model directly from GitHub Releases `models-v1` to local disk
/// atomically (`.part` -> rename), emitting live progress events to the frontend.
pub fn download_official_model_to_disk(
    app: &AppHandle,
    models_dir: &Path,
    cb_id: &str,
    file_name: &str,
) -> Result<DownloadedModelMeta, String> {
    std::fs::create_dir_all(models_dir).map_err(|_| "모델 저장 폴더 생성 실패".to_string())?;
    let resp = open_official_model_response(file_name)?;
    let total = resp
        .header("Content-Length")
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    if total > MAX_MODEL_BYTES {
        return Err("모델 크기가 허용 한도를 초과했습니다.".into());
    }

    let final_path: PathBuf = models_dir.join(file_name);
    let part_path: PathBuf = models_dir.join(format!("{file_name}.part"));
    let _ = std::fs::remove_file(&part_path);

    let mut out = File::create(&part_path).map_err(|_| "임시 모델 파일 생성 실패".to_string())?;
    let mut reader = resp.into_reader().take(MAX_MODEL_BYTES + 1);
    let mut sha = Sha256::new();
    let mut buf = [0_u8; 65536];
    let mut loaded: u64 = 0;
    let mut last_emit: u64 = 0;

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("모델 읽기 실패: {e}"))?;
        if n == 0 {
            break;
        }
        loaded += n as u64;
        if loaded > MAX_MODEL_BYTES {
            let _ = std::fs::remove_file(&part_path);
            return Err("모델 크기가 허용 한도를 초과했습니다.".into());
        }
        out.write_all(&buf[..n])
            .map_err(|_| "모델 저장 실패".to_string())?;
        sha.update(&buf[..n]);
        if loaded - last_emit >= 256 * 1024 || (total > 0 && loaded >= total) {
            last_emit = loaded;
            let _ = app.emit(
                "jakyeon-native-progress",
                json!({
                    "cbId": cb_id,
                    "completed": loaded,
                    "total": total.max(loaded),
                    "detail": file_name,
                }),
            );
        }
    }
    out.sync_all().map_err(|_| "모델 디스크 동기화 실패".to_string())?;
    drop(out);

    if total > 0 && loaded != total {
        let _ = std::fs::remove_file(&part_path);
        return Err("모델 다운로드가 중간에 끊겼습니다.".into());
    }
    if final_path.exists() {
        let _ = std::fs::remove_file(&final_path);
    }
    std::fs::rename(&part_path, &final_path).map_err(|_| "모델 파일 배치 실패".to_string())?;

    let digest = format!("{:x}", sha.finalize());
    let _ = app.emit(
        "jakyeon-native-progress",
        json!({
            "cbId": cb_id,
            "completed": loaded,
            "total": loaded,
            "detail": file_name,
        }),
    );
    Ok(DownloadedModelMeta {
        file_name: file_name.to_string(),
        size_bytes: loaded,
        sha256: digest,
    })
}

pub fn download_official_model_bytes(file_name: &str) -> Result<Vec<u8>, String> {
    let resp = open_official_model_response(file_name)?;
    let mut bytes = Vec::new();
    resp.into_reader()
        .take(MAX_MODEL_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("모델 읽기 실패: {e}"))?;
    if bytes.len() as u64 > MAX_MODEL_BYTES {
        return Err("모델 파일 크기가 허용 한도를 초과했습니다.".into());
    }
    Ok(bytes)
}

pub fn native_http_fetch(
    url: &str,
    method: &str,
    headers: HashMap<String, String>,
    body_b64: Option<String>,
) -> Result<NativeHttpResponse, String> {
    let (target, local) = relay_url(url, cfg!(debug_assertions))
        .ok_or_else(|| "허용되지 않은 URL입니다.".to_string())?;
    let method_up = method.to_ascii_uppercase();
    if !allowed_route(&target, &method_up) || headers.len() > 12 {
        return Err("허용되지 않은 HTTP 요청입니다.".into());
    }
    let agent = client(local, 30);
    let raw_body = if let Some(b64) = body_b64 {
        if b64.len() > MAX_HTTP_REQ_BYTES.div_ceil(3) * 4 || method_up == "GET" {
            return Err("허용되지 않은 요청 본문입니다.".into());
        }
        let raw = base64::engine::general_purpose::STANDARD
            .decode(b64)
            .map_err(|e| format!("Request body decode failed: {e}"))?;
        if raw.len() > MAX_HTTP_REQ_BYTES {
            return Err("요청 본문이 허용 크기를 초과했습니다.".into());
        }
        Some(raw)
    } else {
        None
    };

    let mut req = agent
        .request(&method_up, target.as_str())
        .set("User-Agent", &desktop_user_agent());
    let mut seen = std::collections::HashSet::new();
    for (key, value) in headers {
        let key = key.to_ascii_lowercase();
        if !matches!(key.as_str(), "accept" | "content-type")
            || !seen.insert(key.clone())
            || value.len() > 4096
            || !value.bytes().all(|b| (32..=126).contains(&b))
        {
            continue;
        }
        req = req.set(&key, &value);
    }
    let result = if let Some(raw) = raw_body {
        req.send_bytes(&raw)
    } else {
        req.call()
    };
    let resp = match result {
        Ok(r) | Err(ureq::Error::Status(_, r)) => r,
        Err(_) => return Err("네트워크 요청 실패".into()),
    };
    let status = resp.status();
    let mut out_headers = HashMap::new();
    for name in resp.headers_names() {
        if !matches!(name.to_ascii_lowercase().as_str(), "content-type" | "cache-control") {
            continue;
        }
        if let Some(val) = resp.header(&name) {
            out_headers.insert(name.to_ascii_lowercase(), val.to_string());
        }
    }
    let mut body = Vec::new();
    resp.into_reader()
        .take((MAX_HTTP_RESP_BYTES + 1) as u64)
        .read_to_end(&mut body)
        .map_err(|e| format!("응답 읽기 실패: {e}"))?;
    if body.len() > MAX_HTTP_RESP_BYTES {
        return Err("응답 크기가 허용 한도를 초과했습니다.".into());
    }
    Ok(NativeHttpResponse {
        status,
        headers: out_headers,
        body_b64: base64::engine::general_purpose::STANDARD.encode(&body),
    })
}

/// Opens an external `http://` or `https://` URL directly via OS shell API (NO `cmd.exe` injection).
pub fn open_external_url(url: &str) -> Result<(), String> {
    let parsed =
        parse_web_url(url).ok_or_else(|| "유효한 http/https URL만 열 수 있습니다.".to_string())?;
    let url = parsed.as_str();
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: *mut std::ffi::c_void,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }

        let to_wide = |s: &str| -> Vec<u16> {
            OsStr::new(s)
                .encode_wide()
                .chain(std::iter::once(0))
                .collect()
        };
        let op = to_wide("open");
        let target = to_wide(url.trim());
        const SW_SHOWNORMAL: i32 = 1;
        let rc = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if rc <= 32 {
            return Err(format!("브라우저 열기 실패 (code {rc})"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url.trim())
            .spawn()
            .map_err(|e| format!("브라우저 열기 실패: {e}"))?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(url.trim())
            .spawn()
            .map_err(|e| format!("브라우저 열기 실패: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relay_policy_allows_only_feedback_on_trusted_hosts() {
        let (fb, _) = relay_url("https://mahjong-party.cnabe.stream/api/feedback", false).unwrap();
        assert!(allowed_route(&fb, "POST"));
        assert!(!allowed_route(&fb, "GET"));
        let (other, _) = relay_url("https://example.org/api/feedback", false).unwrap();
        assert!(!allowed_route(&other, "POST"));
        assert!(relay_url("https://192.168.1.1/api/feedback", false).is_none());
        assert!(relay_url("http://localhost:8765/api/feedback", false).is_none());
        assert!(github_asset_url("https://release-assets.githubusercontent.com/a").is_some());
        assert!(github_asset_url("https://example.org/a").is_none());
    }

    #[test]
    fn dns_policy_rejects_private_addresses() {
        let local: SocketAddr = "127.0.0.1:443".parse().unwrap();
        let public: SocketAddr = "1.1.1.1:443".parse().unwrap();
        assert!(filtered_addresses(vec![local], true).is_ok());
        assert!(filtered_addresses(vec![local, public], false).is_err());
        assert!(filtered_addresses(vec![public], false).is_ok());
        assert!(filtered_addresses(vec![], false).is_err());
    }
}
