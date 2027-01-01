//! Native ONNX Runtime (`ort` v2) MCR Inference Engine for 작연 (雀宴 · Mahjong Party).
//!
//! Hardware acceleration priority:
//!  - Windows: DirectML GPU -> Multi-threaded CPU fallback
//!  - macOS:   CoreML -> Multi-threaded CPU fallback
//!  - Linux:   Multi-threaded CPU
//!
//! Implements exact mathematical parity with `src/ai/engines/onnxMcrWorker.ts` for all 4 model families:
//!  1. `resfused38` (single or 3-model `kdens3` ensemble executed in parallel via `rayon`)
//!  2. `arthals60`
//!  3. `mars_token` (full 6-head output: logits, value, outcome, fan_logits, action_outcome, action_fan_logits)
//!  4. `dealin_pc_v2` (batched `[B, 39, 4, 9]`)

use std::borrow::Cow;
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use base64::Engine as _;
use ort::execution_providers::CPUExecutionProvider;
#[cfg(target_os = "macos")]
use ort::execution_providers::CoreMLExecutionProvider;
#[cfg(target_os = "windows")]
use ort::execution_providers::DirectMLExecutionProvider;
use ort::session::{builder::GraphOptimizationLevel, Session, SessionInputValue};
use ort::value::{Tensor, Value};
use rayon::prelude::*;
use serde::Serialize;

pub struct LoadedSlot {
    session: Arc<Mutex<Session>>,
    input_names: Vec<String>,
    output_names: Vec<String>,
    provider: String,
    use_dml: bool,
}

/// Global DirectML execution mutex: D3D12/DirectML sessions sharing the default adapter
/// must never create or execute command lists concurrently across threads.
static DML_EXEC_LOCK: Mutex<()> = Mutex::new(());

#[derive(Default)]
pub struct OnnxEngineCache {
    models: Mutex<HashMap<String, Vec<Arc<LoadedSlot>>>>,
    last_provider: Mutex<Option<String>>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarsWireOutput {
    pub logits_b64: String,
    pub value_b64: Option<String>,
    pub outcome_b64: Option<String>,
    pub fan_logits_b64: Option<String>,
    pub action_outcome_b64: Option<String>,
    pub action_fan_logits_b64: Option<String>,
}

pub fn default_provider_label() -> String {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    #[cfg(target_os = "windows")]
    {
        format!("DirectML / CPU {cores}T")
    }
    #[cfg(target_os = "macos")]
    {
        format!("CoreML / CPU {cores}T")
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        format!("Native CPU {cores}T")
    }
}

pub fn decode_f32_b64(b64: &str) -> Result<Vec<f32>, String> {
    let raw = base64::engine::general_purpose::STANDARD
        .decode(b64)
        .map_err(|e| format!("텐서 Base64 디코딩 실패: {e}"))?;
    if raw.len() % 4 != 0 {
        return Err("텐서 바이트 길이가 float32 배수가 아닙니다.".into());
    }
    let mut out = Vec::with_capacity(raw.len() / 4);
    for chunk in raw.chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(out)
}

pub fn encode_f32_b64(slice: &[f32]) -> String {
    let mut bytes = Vec::with_capacity(slice.len() * 4);
    for &v in slice {
        bytes.extend_from_slice(&v.to_le_bytes());
    }
    base64::engine::general_purpose::STANDARD.encode(&bytes)
}

pub fn softmax_235(logits: &[f32], mask: &[f32]) -> [f32; 235] {
    let mut max_v = f32::NEG_INFINITY;
    for i in 0..235 {
        if mask[i] > 0.0 && logits[i] > max_v {
            max_v = logits[i];
        }
    }
    let mut out = [0.0_f32; 235];
    let mut sum = 0.0_f32;
    for i in 0..235 {
        if mask[i] > 0.0 {
            let e = (logits[i] - max_v).max(-60.0).exp();
            out[i] = e;
            sum += e;
        }
    }
    if sum > 0.0 {
        for v in &mut out {
            *v /= sum;
        }
    }
    out
}

pub fn combine_ensemble_logits(all_logits: &[[f32; 235]], mask: &[f32]) -> [f32; 235] {
    let count = all_logits.len().max(1) as f32;
    let mut mean_prob = [0.0_f32; 235];
    for logits in all_logits {
        let p = softmax_235(logits, mask);
        for i in 0..235 {
            mean_prob[i] += p[i] / count;
        }
    }
    let mut ens = [-1e9_f32; 235];
    for i in 0..235 {
        if mask[i] > 0.0 {
            ens[i] = mean_prob[i].max(1e-12).ln();
        }
    }
    ens
}

fn resolve_ort_dylib_candidate() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("ORT_DYLIB_PATH") {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    let dylib_name = if cfg!(target_os = "windows") {
        "onnxruntime.dll"
    } else if cfg!(target_os = "macos") {
        "libonnxruntime.dylib"
    } else {
        "libonnxruntime.so"
    };
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for candidate in [dir.join(dylib_name), dir.join("resources").join(dylib_name)] {
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    None
}

fn ensure_ort_initialized() -> Result<(), String> {
    static INIT_RES: OnceLock<Result<(), String>> = OnceLock::new();
    INIT_RES
        .get_or_init(|| {
            let Some(dylib_path) = resolve_ort_dylib_candidate() else {
                return Err("onnxruntime 동적 라이브러리를 찾을 수 없습니다.".to_string());
            };
            std::env::set_var("ORT_DYLIB_PATH", &dylib_path);
            let dylib_str = dylib_path.to_string_lossy().into_owned();
            let res = catch_unwind(AssertUnwindSafe(|| {
                let _ = ort::init_from(dylib_str.as_str()).commit();
                // Verify Session::builder() succeeds against the loaded ORT ABI version
                let _ = Session::builder()
                    .map_err(|e| format!("ONNX Runtime API 확인 실패: {e}"))?;
                Ok::<(), String>(())
            }));
            match res {
                Ok(inner) => inner,
                Err(_) => Err("ONNX Runtime 동적 라이브러리 초기화 중 예외가 발생했습니다.".to_string()),
            }
        })
        .clone()
}

fn create_session_from_file(path: &Path) -> Result<LoadedSlot, String> {
    ensure_ort_initialized()?;
    let threads = std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(1, 8))
        .unwrap_or(4);

    // Try GPU / accelerator Execution Provider first, then fall back safely to multi-threaded CPU
    #[cfg(target_os = "windows")]
    {
        let dml_res = catch_unwind(AssertUnwindSafe(|| {
            let _dml_guard = DML_EXEC_LOCK.lock().ok();
            let builder = Session::builder().ok()?;
            // Microsoft DirectML EP REQUIRES memory_pattern=false and parallel_execution=false
            // to prevent D3D12/DirectML native access violations on dynamic/multi-session graphs!
            let b = builder
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .and_then(|b| b.with_memory_pattern(false))
                .and_then(|b| b.with_parallel_execution(false))
                .and_then(|b| {
                    b.with_execution_providers([DirectMLExecutionProvider::default().build()])
                })
                .ok()?;
            let session = b.commit_from_file(path).ok()?;
            let input_names = session.inputs.iter().map(|i| i.name.clone()).collect();
            let output_names = session.outputs.iter().map(|o| o.name.clone()).collect();
            Some(LoadedSlot {
                session: Arc::new(Mutex::new(session)),
                input_names,
                output_names,
                provider: "DirectML GPU".to_string(),
                use_dml: true,
            })
        }));
        if let Ok(Some(slot)) = dml_res {
            return Ok(slot);
        }
    }

    #[cfg(target_os = "macos")]
    {
        let coreml_res = catch_unwind(AssertUnwindSafe(|| {
            let builder = Session::builder().ok()?;
            let b = builder
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .and_then(|b| b.with_execution_providers([CoreMLExecutionProvider::default().build()]))
                .ok()?;
            let session = b.commit_from_file(path).ok()?;
            let input_names = session.inputs.iter().map(|i| i.name.clone()).collect();
            let output_names = session.outputs.iter().map(|o| o.name.clone()).collect();
            Some(LoadedSlot {
                session: Arc::new(Mutex::new(session)),
                input_names,
                output_names,
                provider: "CoreML".to_string(),
                use_dml: false,
            })
        }));
        if let Ok(Some(slot)) = coreml_res {
            return Ok(slot);
        }
    }

    let cpu_res = catch_unwind(AssertUnwindSafe(|| {
        let session = Session::builder()
            .map_err(|e| format!("ORT 빌더 오류: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("ORT 최적화 설정 오류: {e}"))?
            .with_intra_threads(threads)
            .map_err(|e| format!("ORT 스레드 설정 오류: {e}"))?
            .with_execution_providers([CPUExecutionProvider::default().build()])
            .map_err(|e| format!("ORT CPU 프로바이더 오류: {e}"))?
            .commit_from_file(path)
            .map_err(|e| format!("ONNX 모델 로드 실패 ({}): {e}", path.display()))?;

        let input_names = session.inputs.iter().map(|i| i.name.clone()).collect();
        let output_names = session.outputs.iter().map(|o| o.name.clone()).collect();
        Ok::<LoadedSlot, String>(LoadedSlot {
            session: Arc::new(Mutex::new(session)),
            input_names,
            output_names,
            provider: format!("CPU {threads}T"),
            use_dml: false,
        })
    }));
    match cpu_res {
        Ok(r) => r,
        Err(_) => Err(format!("ONNX 모델 로드 중 예기치 않은 예외 발생 ({})", path.display())),
    }
}

fn run_slot_resfused38(slot: &LoadedSlot, obs: &[f32], mask: &[f32]) -> Result<[f32; 235], String> {
    if obs.len() != 38 * 4 * 9 || mask.len() != 235 {
        return Err("resfused38 입력 텐서 크기가 올바르지 않습니다.".into());
    }
    let mut feeds: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(2);
    let t0: Value = Tensor::from_array(([1usize, 38, 4, 9], obs.to_vec()))
        .map_err(|e| format!("텐서 생성 실패: {e}"))?
        .into();
    feeds.push((Cow::Borrowed(slot.input_names[0].as_str()), t0.into()));
    if slot.input_names.len() >= 2 {
        let t1: Value = Tensor::from_array(([1usize, 235], mask.to_vec()))
            .map_err(|e| format!("마스크 텐서 생성 실패: {e}"))?
            .into();
        feeds.push((Cow::Borrowed(slot.input_names[1].as_str()), t1.into()));
    }

    let _dml_guard = if slot.use_dml {
        Some(DML_EXEC_LOCK.lock().map_err(|_| "DirectML 잠금 오류".to_string())?)
    } else {
        None
    };
    let mut sess = slot
        .session
        .lock()
        .map_err(|_| "ONNX 세션 잠금 오류".to_string())?;
    let outputs = sess
        .run(feeds)
        .map_err(|e| format!("resfused38 추론 실패: {e}"))?;
    let out_val = outputs
        .get(slot.output_names[0].as_str())
        .ok_or_else(|| "resfused38 출력 누락".to_string())?;
    let (_, raw) = out_val
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("resfused38 출력 추출 실패: {e}"))?;
    if raw.len() < 235 {
        return Err("resfused38 출력 길이가 235보다 작습니다.".into());
    }
    let mut logits = [-1e9_f32; 235];
    for i in 0..235 {
        if mask[i] > 0.0 {
            logits[i] = raw[i];
        }
    }
    Ok(logits)
}

impl OnnxEngineCache {
    pub fn active_provider_label(&self) -> String {
        self.last_provider
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .unwrap_or_else(default_provider_label)
    }

    pub fn load_model(
        &self,
        models_dir: &Path,
        model_key: &str,
        file_names: &[String],
    ) -> Result<Vec<String>, String> {
        if let Ok(map) = self.models.lock() {
            if let Some(existing) = map.get(model_key) {
                return Ok(existing.iter().map(|s| s.provider.clone()).collect());
            }
        }
        if file_names.is_empty() || file_names.len() > 8 {
            return Err("모델 파일 목록이 올바르지 않습니다.".into());
        }
        let mut slots = Vec::with_capacity(file_names.len());
        for name in file_names {
            if name.is_empty()
                || name.contains("..")
                || name.contains('/')
                || name.contains('\\')
                || !name.ends_with(".onnx")
            {
                return Err(format!("허용되지 않은 모델 파일명: {name}"));
            }
            let full = models_dir.join(name);
            if !full.is_file() {
                return Err(format!("모델 파일이 디스크에 없습니다: {name}"));
            }
            slots.push(Arc::new(create_session_from_file(&full)?));
        }
        let providers: Vec<String> = slots.iter().map(|s| s.provider.clone()).collect();
        if let Some(first) = providers.first() {
            if let Ok(mut lp) = self.last_provider.lock() {
                *lp = Some(first.clone());
            }
        }
        if let Ok(mut map) = self.models.lock() {
            map.insert(model_key.to_string(), slots);
        }
        Ok(providers)
    }

    fn get_slots(&self, model_key: &str) -> Result<Vec<Arc<LoadedSlot>>, String> {
        let map = self
            .models
            .lock()
            .map_err(|_| "모델 캐시 잠금 오류".to_string())?;
        map.get(model_key)
            .cloned()
            .ok_or_else(|| format!("로드되지 않은 모델입니다: {model_key}"))
    }

    pub fn infer_resfused38(
        &self,
        model_key: &str,
        obs: &[f32],
        mask: &[f32],
    ) -> Result<Vec<f32>, String> {
        let slots = self.get_slots(model_key)?;
        if slots.len() == 1 {
            return Ok(run_slot_resfused38(&slots[0], obs, mask)?.to_vec());
        }
        // Run 3-model kdens3 ensemble in parallel ONLY on CPU slots; DirectML executes sequentially under DML_EXEC_LOCK
        let any_dml = slots.iter().any(|s| s.use_dml);
        let all_logits: Result<Vec<[f32; 235]>, String> = if any_dml {
            slots
                .iter()
                .map(|slot| run_slot_resfused38(slot, obs, mask))
                .collect()
        } else {
            slots
                .par_iter()
                .map(|slot| run_slot_resfused38(slot, obs, mask))
                .collect()
        };
        let combined = combine_ensemble_logits(&all_logits?, mask);
        Ok(combined.to_vec())
    }

    pub fn infer_arthals60(
        &self,
        model_key: &str,
        obs: &[f32],
        vec: &[f32],
        mask: &[f32],
    ) -> Result<Vec<f32>, String> {
        if obs.len() != 60 * 4 * 9 || vec.len() != 117 || mask.len() != 235 {
            return Err("arthals60 입력 텐서 크기가 올바르지 않습니다.".into());
        }
        let slots = self.get_slots(model_key)?;
        let slot = &slots[0];
        let mut feeds: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(3);
        let t0: Value = Tensor::from_array(([1usize, 60, 4, 9], obs.to_vec()))
            .map_err(|e| format!("텐서 생성 실패: {e}"))?
            .into();
        let t1: Value = Tensor::from_array(([1usize, 117], vec.to_vec()))
            .map_err(|e| format!("벡터 텐서 생성 실패: {e}"))?
            .into();
        feeds.push((Cow::Borrowed(slot.input_names[0].as_str()), t0.into()));
        feeds.push((Cow::Borrowed(slot.input_names[1].as_str()), t1.into()));
        if slot.input_names.len() >= 3 {
            let t2: Value = Tensor::from_array(([1usize, 235], mask.to_vec()))
                .map_err(|e| format!("마스크 텐서 생성 실패: {e}"))?
                .into();
            feeds.push((Cow::Borrowed(slot.input_names[2].as_str()), t2.into()));
        }

        let _dml_guard = if slot.use_dml {
            Some(DML_EXEC_LOCK.lock().map_err(|_| "DirectML 잠금 오류".to_string())?)
        } else {
            None
        };
        let mut sess = slot
            .session
            .lock()
            .map_err(|_| "ONNX 세션 잠금 오류".to_string())?;
        let outputs = sess
            .run(feeds)
            .map_err(|e| format!("arthals60 추론 실패: {e}"))?;
        let out_val = outputs
            .get(slot.output_names[0].as_str())
            .ok_or_else(|| "arthals60 출력 누락".to_string())?;
        let (_, raw) = out_val
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("arthals60 출력 추출 실패: {e}"))?;
        if raw.len() < 235 {
            return Err("arthals60 출력 길이가 235보다 작습니다.".into());
        }
        let mut logits = vec![-1e9_f32; 235];
        for i in 0..235 {
            if mask[i] > 0.0 {
                logits[i] = raw[i];
            }
        }
        Ok(logits)
    }

    pub fn infer_hzl96(
        &self,
        model_key: &str,
        obs: &[f32],
        vec: &[f32],
        mask: &[f32],
    ) -> Result<Vec<f32>, String> {
        if obs.len() != 96 * 4 * 9 || vec.len() != 196 || mask.len() != 235 {
            return Err("hzl96 입력 텐서 크기가 올바르지 않습니다.".into());
        }
        let slots = self.get_slots(model_key)?;
        let slot = &slots[0];
        let mut feeds: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(3);
        let t0: Value = Tensor::from_array(([1usize, 96, 4, 9], obs.to_vec()))
            .map_err(|e| format!("텐서 생성 실패: {e}"))?
            .into();
        let t1: Value = Tensor::from_array(([1usize, 196], vec.to_vec()))
            .map_err(|e| format!("벡터 텐서 생성 실패: {e}"))?
            .into();
        feeds.push((Cow::Borrowed(slot.input_names[0].as_str()), t0.into()));
        feeds.push((Cow::Borrowed(slot.input_names[1].as_str()), t1.into()));
        if slot.input_names.len() >= 3 {
            let t2: Value = Tensor::from_array(([1usize, 235], mask.to_vec()))
                .map_err(|e| format!("마스크 텐서 생성 실패: {e}"))?
                .into();
            feeds.push((Cow::Borrowed(slot.input_names[2].as_str()), t2.into()));
        }

        let _dml_guard = if slot.use_dml {
            Some(DML_EXEC_LOCK.lock().map_err(|_| "DirectML 잠금 오류".to_string())?)
        } else {
            None
        };
        let mut sess = slot
            .session
            .lock()
            .map_err(|_| "ONNX 세션 잠금 오류".to_string())?;
        let outputs = sess
            .run(feeds)
            .map_err(|e| format!("hzl96 추론 실패: {e}"))?;
        let out_val = outputs
            .get(slot.output_names[0].as_str())
            .ok_or_else(|| "hzl96 출력 누락".to_string())?;
        let (_, raw) = out_val
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("hzl96 출력 추출 실패: {e}"))?;
        if raw.len() < 235 {
            return Err("hzl96 출력 길이가 235보다 작습니다.".into());
        }
        let mut logits = vec![-1e9_f32; 235];
        for i in 0..235 {
            if mask[i] > 0.0 {
                logits[i] = raw[i];
            }
        }
        Ok(logits)
    }

    pub fn infer_mars_token(
        &self,
        model_key: &str,
        features: &[f32],
        feature_mask: &[f32],
        actions: &[f32],
        action_mask: &[f32],
        action_token_mask: &[f32],
        num_actions: usize,
    ) -> Result<MarsWireOutput, String> {
        if num_actions == 0
            || features.len() != 256 * 12
            || feature_mask.len() != 256
            || actions.len() != num_actions * 4 * 12
            || action_mask.len() != num_actions
            || action_token_mask.len() != num_actions * 4
        {
            return Err("mars_token 입력 텐서 크기가 올바르지 않습니다.".into());
        }
        let slots = self.get_slots(model_key)?;
        let slot = &slots[0];
        let resolve_name = |key: &str, fallback_idx: usize| -> Option<&str> {
            slot.input_names
                .iter()
                .find(|n| n.as_str() == key)
                .or_else(|| slot.input_names.get(fallback_idx))
                .map(|s| s.as_str())
        };

        let mut feeds: Vec<(Cow<'_, str>, SessionInputValue<'_>)> = Vec::with_capacity(5);
        if let Some(n) = resolve_name("features", 0) {
            let v: Value = Tensor::from_array(([1usize, 256, 12], features.to_vec()))
                .map_err(|e| format!("features 텐서 실패: {e}"))?
                .into();
            feeds.push((Cow::Borrowed(n), v.into()));
        }
        if let Some(n) = resolve_name("actions", 1) {
            let v: Value = Tensor::from_array(([1usize, num_actions, 4, 12], actions.to_vec()))
                .map_err(|e| format!("actions 텐서 실패: {e}"))?
                .into();
            feeds.push((Cow::Borrowed(n), v.into()));
        }
        if let Some(n) = resolve_name("action_mask", 2) {
            let v: Value = Tensor::from_array(([1usize, num_actions], action_mask.to_vec()))
                .map_err(|e| format!("action_mask 텐서 실패: {e}"))?
                .into();
            feeds.push((Cow::Borrowed(n), v.into()));
        }
        if let Some(n) = resolve_name("feature_mask", 3) {
            let v: Value = Tensor::from_array(([1usize, 256], feature_mask.to_vec()))
                .map_err(|e| format!("feature_mask 텐서 실패: {e}"))?
                .into();
            feeds.push((Cow::Borrowed(n), v.into()));
        }
        if let Some(n) = resolve_name("action_token_mask", 4) {
            let v: Value = Tensor::from_array(([1usize, num_actions, 4], action_token_mask.to_vec()))
                .map_err(|e| format!("action_token_mask 텐서 실패: {e}"))?
                .into();
            feeds.push((Cow::Borrowed(n), v.into()));
        }

        let _dml_guard = if slot.use_dml {
            Some(DML_EXEC_LOCK.lock().map_err(|_| "DirectML 잠금 오류".to_string())?)
        } else {
            None
        };
        let mut sess = slot
            .session
            .lock()
            .map_err(|_| "ONNX 세션 잠금 오류".to_string())?;
        let outputs = sess
            .run(feeds)
            .map_err(|e| format!("mars_token 추론 실패: {e}"))?;

        let logits_val = outputs
            .get("logits")
            .or_else(|| outputs.get(slot.output_names[0].as_str()))
            .ok_or_else(|| "mars_token logits 출력 누락".to_string())?;
        let (_, raw_logits) = logits_val
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("mars_token logits 추출 실패: {e}"))?;
        if raw_logits.len() < num_actions {
            return Err("mars_token logits 길이가 부족합니다.".into());
        }

        let opt_b64 = |key: &str| -> Option<String> {
            outputs
                .get(key)
                .and_then(|v| v.try_extract_tensor::<f32>().ok())
                .map(|(_, s)| encode_f32_b64(s))
        };

        Ok(MarsWireOutput {
            logits_b64: encode_f32_b64(&raw_logits[..num_actions]),
            value_b64: opt_b64("value"),
            outcome_b64: opt_b64("outcome"),
            fan_logits_b64: opt_b64("fan_logits"),
            action_outcome_b64: opt_b64("action_outcome"),
            action_fan_logits_b64: opt_b64("action_fan_logits"),
        })
    }

    pub fn infer_dealin_batch(
        &self,
        model_key: &str,
        obs_batch: &[f32],
        batch_size: usize,
    ) -> Result<Vec<f32>, String> {
        if batch_size == 0 || obs_batch.len() != batch_size * 39 * 4 * 9 {
            return Err("dealin_pc_v2 입력 텐서 크기가 올바르지 않습니다.".into());
        }
        let slots = self.get_slots(model_key)?;
        let slot = &slots[0];
        let v: Value = Tensor::from_array(([batch_size, 39, 4, 9], obs_batch.to_vec()))
            .map_err(|e| format!("dealin 텐서 실패: {e}"))?
            .into();
        let feeds = vec![(Cow::Borrowed(slot.input_names[0].as_str()), SessionInputValue::from(v))];

        let _dml_guard = if slot.use_dml {
            Some(DML_EXEC_LOCK.lock().map_err(|_| "DirectML 잠금 오류".to_string())?)
        } else {
            None
        };
        let mut sess = slot
            .session
            .lock()
            .map_err(|_| "ONNX 세션 잠금 오류".to_string())?;
        let outputs = sess
            .run(feeds)
            .map_err(|e| format!("dealin_pc_v2 추론 실패: {e}"))?;
        let out_val = outputs
            .get(slot.output_names[0].as_str())
            .ok_or_else(|| "dealin_pc_v2 출력 누락".to_string())?;
        let (_, raw) = out_val
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("dealin_pc_v2 출력 추출 실패: {e}"))?;
        if raw.len() < batch_size {
            return Err("dealin_pc_v2 출력 길이가 부족합니다.".into());
        }
        Ok(raw[..batch_size].to_vec())
    }

    pub fn unload_model(&self, model_key: &str) {
        if let Ok(mut map) = self.models.lock() {
            map.remove(model_key);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f32_base64_roundtrip_is_exact() {
        let src = vec![0.0_f32, -1.5, 3.1415927, 1e-6, -1e9];
        let b64 = encode_f32_b64(&src);
        let dst = decode_f32_b64(&b64).unwrap();
        assert_eq!(src, dst);
    }

    #[test]
    fn softmax_and_ensemble_match_worker_math() {
        let mut mask = [0.0_f32; 235];
        mask[0] = 1.0;
        mask[1] = 1.0;
        let mut l1 = [-1e9_f32; 235];
        l1[0] = 2.0;
        l1[1] = 0.0;
        let mut l2 = [-1e9_f32; 235];
        l2[0] = 0.0;
        l2[1] = 2.0;

        let p1 = softmax_235(&l1, &mask);
        assert!((p1[0] + p1[1] - 1.0).abs() < 1e-6);
        assert_eq!(p1[2], 0.0);

        let ens = combine_ensemble_logits(&[l1, l2], &mask);
        assert!((ens[0] - ens[1]).abs() < 1e-6);
        assert!((ens[0] - (0.5_f32).ln()).abs() < 1e-5);
        assert_eq!(ens[2], -1e9);
    }

    #[test]
    fn ort_dynamic_library_initializes_without_panic() {
        if std::env::var_os("ORT_DYLIB_PATH").is_none() {
            return;
        }
        ensure_ort_initialized().expect("Bundled onnxruntime.dll must match ort crate ABI");
    }
}
