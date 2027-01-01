#!/usr/bin/env python3
"""
Download, convert, and verify open-source MCR Mahjong AI models to browser-ready ONNX
for 작연(雀宴 · Mahjong Party).

Stores weights as FP16 inside ONNX with FP32 compute (via Cast-to-FP32), giving
50% smaller downloads with 100% compatibility across WebGPU AND WASM SIMD!

Supported targets (--targets):
  kdens      : Dannibal/ijcai-mahjong-ckpts-2026 champion/kdens_s{0,1,2}_fp16.npz (MIT)
  kdens_s0   : Single student kdens_s0 only (faster download, 26.5MB)
  arthals    : Local MCR-Masters-Agents/checkpoints/checkpoint.pkl (SelfVecModel 60x4x9+117)
  mars       : Mars-Dingdang/Botzone-Chinese-Standard-Mahjong TokenTransformer (BC & PPO)
  variants   : aug_s0 (BC baseline) + fieldclone_strong (defense specialist) from HF (MIT)
  all        : All of the above

Usage:
  python3 scripts/prepare_mcr_models.py --targets arthals kdens_s0 mars --verify
"""

from __future__ import annotations

import argparse
import io
import os
import sys
import urllib.request
from pathlib import Path
from typing import Any

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT / ".model_cache"
OUT_DIR = ROOT / "public" / "models"

HF_BASE = "https://huggingface.co/Dannibal/ijcai-mahjong-ckpts-2026/resolve/main"
MARS_BASE = "https://raw.githubusercontent.com/Mars-Dingdang/Botzone-Chinese-Standard-Mahjong/main"
LOCAL_ARTHALS_CKPT = Path("/mnt/c/Users/uyu/Documents/GitHub/MCR-Masters-Agents/checkpoints/checkpoint.pkl")


def download_file(url: str, dest: Path) -> Path:
    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 1024:
        print(f"  [cache] {dest.name} ({dest.stat().st_size / 1e6:.1f} MB)")
        return dest
    print(f"  [download] {url} -> {dest.name}")
    req = urllib.request.Request(url, headers={"User-Agent": "mahjong-party-model-prep/1.0"})
    tmp = dest.with_suffix(dest.suffix + ".part")
    with urllib.request.urlopen(req, timeout=120) as resp, open(tmp, "wb") as f:
        total = int(resp.headers.get("Content-Length", "0") or "0")
        got = 0
        while True:
            chunk = resp.read(1024 * 512)
            if not chunk:
                break
            f.write(chunk)
            got += len(chunk)
            if total > 0:
                pct = got * 100.0 / total
                print(f"\r    {got / 1e6:.1f} / {total / 1e6:.1f} MB ({pct:.1f}%)", end="", flush=True)
    print()
    tmp.replace(dest)
    return dest


def compress_onnx_weights_fp16(onnx_path: Path) -> None:
    """
    Convert large float32 initializers (>= 1024 elements) to float16 + inline Cast(to=FLOAT)
    so files are ~50% smaller while running 100% natively in both WebGPU and WASM SIMD.
    """
    import onnx
    from onnx import TensorProto, helper, numpy_helper

    model = onnx.load(str(onnx_path))
    graph = model.graph

    cast_nodes = []
    new_inits = []
    replaced = 0

    for init in graph.initializer:
        if init.data_type == TensorProto.FLOAT:
            arr = numpy_helper.to_array(init)
            if arr.size >= 1024:
                fp16_name = init.name + "__fp16"
                arr16 = np.clip(arr, -65504.0, 65504.0).astype(np.float16)
                new_inits.append(numpy_helper.from_array(arr16, name=fp16_name))
                cast_nodes.append(
                    helper.make_node(
                        "Cast",
                        inputs=[fp16_name],
                        outputs=[init.name],
                        to=TensorProto.FLOAT,
                        name=f"cast_{init.name}",
                    )
                )
                replaced += 1
                continue
        new_inits.append(init)

    del graph.initializer[:]
    graph.initializer.extend(new_inits)
    for node in reversed(cast_nodes):
        graph.node.insert(0, node)

    onnx.save(model, str(onnx_path))
    print(f"  [fp16-pack] {onnx_path.name}: {replaced} tensors packed -> {onnx_path.stat().st_size / 1e6:.2f} MB")


def verify_onnx_parity(
    onnx_path: Path,
    torch_model: nn.Module,
    sample_inputs: dict[str, np.ndarray],
    tol: float = 2e-2,
) -> None:
    import onnxruntime as ort

    torch_model.eval()
    with torch.no_grad():
        t_args = [torch.from_numpy(v) for v in sample_inputs.values()]
        ref = torch_model(*t_args).cpu().numpy()

    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    got = sess.run(None, sample_inputs)[0]

    # Compare only valid (non-masked) entries if masked with -1e9
    valid = ref > -1e6
    if valid.any():
        diff = float(np.max(np.abs(ref[valid] - got[valid])))
    else:
        diff = float(np.max(np.abs(ref - got)))
    ref_arg = int(np.argmax(ref))
    got_arg = int(np.argmax(got))
    print(f"  [verify] {onnx_path.name}: max_abs_diff={diff:.6f}, argmax_match={ref_arg == got_arg} ({ref_arg} vs {got_arg})")
    if ref_arg != got_arg or diff > tol:
        raise RuntimeError(f"Parity check failed for {onnx_path.name}: diff={diff}, argmax={ref_arg}!={got_arg}")


# ---------------------------------------------------------------------------
# 1. ResFused 38x4x9 (Dannibal kdens3 / aug_s0 / fieldclone)
# ---------------------------------------------------------------------------
class ResFusedBlock(nn.Module):
    def __init__(self, c: int) -> None:
        super().__init__()
        self.c1 = nn.Conv2d(c, c, 3, padding=1)
        self.c2 = nn.Conv2d(c, c, 3, padding=1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        y = F.relu(self.c1(x))
        y = self.c2(y)
        return F.relu(x + y)


class ResFusedTorch(nn.Module):
    def __init__(self, channels: int = 128, blocks: int = 40, foot_hidden: int = 512) -> None:
        super().__init__()
        self.stem = nn.Conv2d(38, channels, 3, padding=1)
        self.body = nn.ModuleList([ResFusedBlock(channels) for _ in range(blocks)])
        self.foot1 = nn.Linear(channels * 4 * 9, foot_hidden)
        self.foot3 = nn.Linear(foot_hidden, 235)

    def forward(self, obs: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        x = F.relu(self.stem(obs))
        for b in self.body:
            x = b(x)
        f = torch.flatten(x, start_dim=1)
        h = F.relu(self.foot1(f))
        out = self.foot3(h)
        return torch.where(mask > 0.5, out, torch.full_like(out, -1e9))


def convert_resfused_state_dict(sd_raw: dict[str, Any], out_onnx: Path, do_verify: bool) -> None:
    # Support both .npz (numpy arrays) and PyTorch .pkl state_dict (tensors, optionally under "model")
    raw = sd_raw["model"] if isinstance(sd_raw, dict) and "model" in sd_raw and isinstance(sd_raw["model"], dict) else sd_raw
    def to_t(k: str) -> torch.Tensor:
        v = raw[k]
        if isinstance(v, torch.Tensor):
            return v.detach().cpu().to(torch.float32)
        return torch.from_numpy(np.asarray(v, dtype=np.float32))

    keys = list(raw.keys())
    channels = int(to_t("stem.weight").shape[0])
    blocks = (
        int(raw["meta_blocks"][0])
        if "meta_blocks" in keys
        else 1 + max(int(k.split(".")[1]) for k in keys if k.startswith("body.") and k.endswith(".c1.weight"))
    )
    foot_hidden = int(to_t("foot.1.weight").shape[0])

    model = ResFusedTorch(channels=channels, blocks=blocks, foot_hidden=foot_hidden)
    sd: dict[str, torch.Tensor] = {
        "stem.weight": to_t("stem.weight"),
        "stem.bias": to_t("stem.bias"),
        "foot1.weight": to_t("foot.1.weight"),
        "foot1.bias": to_t("foot.1.bias"),
        "foot3.weight": to_t("foot.3.weight"),
        "foot3.bias": to_t("foot.3.bias"),
    }
    for i in range(blocks):
        sd[f"body.{i}.c1.weight"] = to_t(f"body.{i}.c1.weight")
        sd[f"body.{i}.c1.bias"] = to_t(f"body.{i}.c1.bias")
        sd[f"body.{i}.c2.weight"] = to_t(f"body.{i}.c2.weight")
        sd[f"body.{i}.c2.bias"] = to_t(f"body.{i}.c2.bias")
    model.load_state_dict(sd, strict=True)
    model.eval()

    obs = torch.zeros(1, 38, 4, 9, dtype=torch.float32)
    obs[0, 0, 3, 0] = 1.0
    obs[0, 2, 0, 0] = 1.0
    mask = torch.zeros(1, 235, dtype=torch.float32)
    mask[0, 2:16] = 1.0

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model,
        (obs, mask),
        str(out_onnx),
        input_names=["obs", "mask"],
        output_names=["logits"],
        opset_version=17,
        do_constant_folding=True,
    )
    compress_onnx_weights_fp16(out_onnx)
    if do_verify:
        verify_onnx_parity(out_onnx, model, {"obs": obs.numpy(), "mask": mask.numpy()})


def convert_resfused_npz(npz_path: Path, out_onnx: Path, do_verify: bool) -> None:
    z = np.load(npz_path)
    convert_resfused_state_dict({k: z[k] for k in z.files}, out_onnx, do_verify)


def prepare_kdens(indices: list[int], do_verify: bool) -> None:
    print(f"\n=== Preparing KDens ({indices}) ===")
    for idx in indices:
        npz_name = f"kdens_s{idx}_fp16.npz"
        npz_path = download_file(f"{HF_BASE}/champion/{npz_name}", CACHE_DIR / npz_name)
        out_onnx = OUT_DIR / f"kdens_s{idx}.fp16.onnx"
        convert_resfused_npz(npz_path, out_onnx, do_verify)


def prepare_variants(do_verify: bool) -> None:
    print("\n=== Preparing ResFused Variants (Aug-BC 40B & FieldClone) ===")
    variants = [
        ("ckpt/aug/aug_128x40_s0.pkl", "aug_s0.fp16.onnx"),
        ("ckpt/danger/fieldclone_strong.pkl", "fieldclone.fp16.onnx"),
    ]
    for remote_rel, out_name in variants:
        pkl_path = download_file(f"{HF_BASE}/{remote_rel}", CACHE_DIR / Path(remote_rel).name)
        sd = torch.load(str(pkl_path), map_location="cpu", weights_only=False)
        convert_resfused_state_dict(sd, OUT_DIR / out_name, do_verify)


# ---------------------------------------------------------------------------
# 2. Local MCR-Masters-Agents Arthals SelfVecModel (60x4x9 + 117 -> 235)
# ---------------------------------------------------------------------------
class ArthalsSelfVecExport(nn.Module):
    def __init__(self, obs_dim: int = 60, vec_dim: int = 117, hidden: int = 128, num_blocks: int = 20) -> None:
        super().__init__()
        self._input_layer = nn.Sequential(
            nn.Conv2d(obs_dim, 128, 3, 1, 1, bias=False),
            nn.BatchNorm2d(128),
            nn.GELU(),
            nn.Conv2d(128, hidden, 3, 1, 1, bias=False),
            nn.BatchNorm2d(hidden),
            nn.GELU(),
        )
        self._hidden_layers = nn.ModuleList([
            nn.Sequential(
                nn.Conv2d(hidden, hidden, 3, 1, 1, bias=False),
                nn.BatchNorm2d(hidden),
                nn.GELU(),
                nn.Conv2d(hidden, hidden, 3, 1, 1, bias=False),
                nn.BatchNorm2d(hidden),
            )
            for _ in range(num_blocks)
        ])
        down_sample_ratio = ((hidden * 4 * 9 + vec_dim) / 235) ** (1 / 3)
        d1 = int((hidden * 4 * 9 + vec_dim) / down_sample_ratio) // 8 * 8
        d2 = int(d1 / down_sample_ratio) // 8 * 8
        self._output_layer = nn.Sequential(
            nn.Linear(hidden * 4 * 9 + vec_dim, d1),
            nn.GELU(),
            nn.Linear(d1, d2),
            nn.GELU(),
            nn.Linear(d2, 235),
        )

    def forward(self, obs: torch.Tensor, vec: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        x = self._input_layer(obs)
        for block in self._hidden_layers:
            x = F.gelu(x + block(x))
        x = torch.flatten(x, start_dim=1)
        x = torch.cat([x, vec], dim=1)
        out = self._output_layer(x)
        return torch.where(mask > 0.5, out, torch.full_like(out, -1e9))


def prepare_arthals(ckpt_path: Path, do_verify: bool) -> None:
    print("\n=== Preparing Arthals ResNet20 (MCR-Masters-Agents) ===")
    if not ckpt_path.exists():
        print(f"  [skip] Local checkpoint not found: {ckpt_path}")
        return
    model = ArthalsSelfVecExport()
    sd = torch.load(str(ckpt_path), map_location="cpu", weights_only=False)
    model.load_state_dict(sd, strict=True)
    model.eval()

    obs = torch.zeros(1, 60, 4, 9, dtype=torch.float32)
    obs[0, 22, 0, 0] = 2.0
    obs[0, 23, 3, 0] = 1.0
    obs[0, 24, 3, 0] = 1.0
    vec = torch.zeros(1, 117, dtype=torch.float32)
    vec[0, 0:4] = 13.0
    vec[0, 47:] = 10.0
    mask = torch.zeros(1, 235, dtype=torch.float32)
    mask[0, 2:16] = 1.0

    out_onnx = OUT_DIR / "arthals_resnet20.fp16.onnx"
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model,
        (obs, vec, mask),
        str(out_onnx),
        input_names=["obs", "vec", "mask"],
        output_names=["logits"],
        opset_version=17,
        do_constant_folding=True,
    )
    compress_onnx_weights_fp16(out_onnx)
    if do_verify:
        verify_onnx_parity(out_onnx, model, {"obs": obs.numpy(), "vec": vec.numpy(), "mask": mask.numpy()})


# ---------------------------------------------------------------------------
# 3. Mars-Dingdang TokenTransformer (BC & PPO)
# ---------------------------------------------------------------------------
def prepare_mars(do_verify: bool) -> None:
    print("\n=== Preparing Mars-Dingdang TokenTransformer (BC & PPO) ===")
    # Download only token_transformer.py and provide minimal TOKEN_SIZE=12 stub to avoid engine deps
    src_dir = CACHE_DIR / "mars_src" / "mahjong_agent"
    (src_dir / "models").mkdir(parents=True, exist_ok=True)
    (src_dir / "features").mkdir(parents=True, exist_ok=True)
    download_file(
        f"{MARS_BASE}/mahjong_agent/models/token_transformer.py",
        CACHE_DIR / "mars_src" / "mahjong_agent" / "models" / "token_transformer.py",
    )
    (CACHE_DIR / "mars_src" / "mahjong_agent" / "__init__.py").write_text("")
    (CACHE_DIR / "mars_src" / "mahjong_agent" / "models" / "__init__.py").write_text("")
    (CACHE_DIR / "mars_src" / "mahjong_agent" / "features" / "__init__.py").write_text("")
    (CACHE_DIR / "mars_src" / "mahjong_agent" / "features" / "token_encoder.py").write_text("TOKEN_SIZE = 12\n")

    sys.path.insert(0, str(CACHE_DIR / "mars_src"))
    from mahjong_agent.models.token_transformer import TokenTransformer

    class MarsPolicyWrapper(nn.Module):
        def __init__(self, inner: nn.Module) -> None:
            super().__init__()
            self.inner = inner

        def forward(
            self,
            features: torch.Tensor,
            actions: torch.Tensor,
            action_mask: torch.Tensor,
            feature_mask: torch.Tensor,
            action_token_mask: torch.Tensor,
        ):
            out = self.inner(
                features,
                actions,
                action_mask=action_mask,
                feature_mask=feature_mask,
                action_token_mask=action_token_mask,
            )
            if isinstance(out, dict):
                return (
                    out["logits"],
                    out["value"],
                    out["outcome"],
                    out["fan_logits"],
                    out["action_outcome"],
                    out["action_fan_logits"],
                    out["belief_logits"],
                )
            if isinstance(out, (tuple, list)):
                return out[0]
            return out

    targets = [
        ("artifacts/botzone_model_bc.pt", "mars_transformer_bc.fp16.onnx"),
        ("artifacts/botzone_model.pt", "mars_transformer_ppo.fp16.onnx"),
    ]
    for remote_rel, out_name in targets:
        pt_path = download_file(f"{MARS_BASE}/{remote_rel}", CACHE_DIR / Path(remote_rel).name)
        ckpt: Any = torch.load(str(pt_path), map_location="cpu", weights_only=False)
        meta = ckpt.get("metadata", {}) if isinstance(ckpt, dict) else {}
        cfg = dict(
            ckpt.get("model_config")
            or (meta.get("model_config") if isinstance(meta, dict) else None)
            or {}
        ) if isinstance(ckpt, dict) else {}
        if isinstance(meta, dict) and meta.get("belief_mode") in ("aux", "actor"):
            cfg["belief_mode"] = meta["belief_mode"]
        sd = (
            ckpt.get("model")
            or ckpt.get("model_state_dict")
            or ckpt.get("state_dict")
            or ckpt
        ) if isinstance(ckpt, dict) else ckpt

        inner = TokenTransformer(**cfg)
        inner.load_state_dict(sd, strict=True)
        inner.eval()
        wrapper = MarsPolicyWrapper(inner).eval()

        A = 14
        features = torch.zeros(1, 256, 12, dtype=torch.float32)
        features[0, 0, 0] = 1.0
        features[0, 1:15, 0] = 2.0
        features[0, 1:15, 1] = torch.arange(1, 15, dtype=torch.float32)
        feature_mask = torch.zeros(1, 256, dtype=torch.float32)
        feature_mask[0, :15] = 1.0
        actions = torch.zeros(1, A, 4, 12, dtype=torch.float32)
        actions[0, :, 0, 0] = 7.0
        actions[0, :, 0, 1] = torch.arange(1, A + 1, dtype=torch.float32)
        actions[0, :, 0, 3] = 2.0
        action_mask = torch.ones(1, A, dtype=torch.float32)
        action_token_mask = torch.zeros(1, A, 4, dtype=torch.float32)
        action_token_mask[0, :, 0] = 1.0

        out_onnx = OUT_DIR / out_name
        OUT_DIR.mkdir(parents=True, exist_ok=True)
        torch.onnx.export(
            wrapper,
            (features, actions, action_mask, feature_mask, action_token_mask),
            str(out_onnx),
            input_names=["features", "actions", "action_mask", "feature_mask", "action_token_mask"],
            output_names=[
                "logits",
                "value",
                "outcome",
                "fan_logits",
                "action_outcome",
                "action_fan_logits",
                "belief_logits",
            ],
            dynamic_axes={
                "actions": {1: "num_actions"},
                "action_mask": {1: "num_actions"},
                "action_token_mask": {1: "num_actions"},
                "logits": {1: "num_actions"},
                "action_outcome": {1: "num_actions"},
                "action_fan_logits": {1: "num_actions"},
            },
            opset_version=17,
            do_constant_folding=True,
        )
        compress_onnx_weights_fp16(out_onnx)
        if do_verify:
            import onnxruntime as ort
            with torch.no_grad():
                ref_tuple = wrapper(features, actions, action_mask, feature_mask, action_token_mask)
            sess = ort.InferenceSession(str(out_onnx), providers=["CPUExecutionProvider"])
            got_list = sess.run(
                None,
                {
                    "features": features.numpy(),
                    "actions": actions.numpy(),
                    "action_mask": action_mask.numpy(),
                    "feature_mask": feature_mask.numpy(),
                    "action_token_mask": action_token_mask.numpy(),
                },
            )
            for idx_o, name_o in enumerate(["logits", "value", "outcome", "fan_logits", "action_outcome", "action_fan_logits", "belief_logits"]):
                ref_arr = ref_tuple[idx_o].cpu().numpy()
                got_arr = got_list[idx_o]
                diff = float(np.max(np.abs(ref_arr - got_arr)))
                print(f"    [verify {out_name}:{name_o}] shape={got_arr.shape}, max_abs_diff={diff:.6f}")
                if diff > 5e-2:
                    raise RuntimeError(f"Parity check failed for {out_name}:{name_o}: diff={diff}")


class DealInPcV2Torch(nn.Module):
    def __init__(self, in_planes: int = 39, channels: int = 128, blocks: int = 40, foot_hidden: int = 512) -> None:
        super().__init__()
        self.stem = nn.Conv2d(in_planes, channels, 3, padding=1)
        self.body = nn.ModuleList([ResFusedBlock(channels) for _ in range(blocks)])
        self.foot1 = nn.Linear(channels * 4 * 9, foot_hidden)
        self.foot3 = nn.Linear(foot_hidden, 1)

    def forward(self, obs: torch.Tensor) -> torch.Tensor:
        x = F.relu(self.stem(obs))
        for b in self.body:
            x = b(x)
        f = torch.flatten(x, start_dim=1)
        h = F.relu(self.foot1(f))
        return torch.sigmoid(self.foot3(h)).squeeze(-1)


def prepare_dealin_pc_v2(do_verify: bool) -> None:
    print("\n=== Preparing Dannibal DealIn-PC-V2 (Per-Candidate 8-Fan Ron Deal-In Predictor) ===")
    pt_path = download_file(
        f"{HF_BASE}/ckpt/dealin_pc_v2/dealin_pc_v2_s0.pt",
        CACHE_DIR / "dealin_pc_v2_s0.pt",
    )
    ck: Any = torch.load(str(pt_path), map_location="cpu", weights_only=False)
    raw = ck["model"] if isinstance(ck, dict) and "model" in ck else ck

    def to_t(k: str) -> torch.Tensor:
        v = raw[k]
        return v.detach().cpu().to(torch.float32) if isinstance(v, torch.Tensor) else torch.from_numpy(np.asarray(v, dtype=np.float32))

    in_planes = int(to_t("stem.weight").shape[1])
    channels = int(to_t("stem.weight").shape[0])
    blocks = 1 + max(int(k.split(".")[1]) for k in raw.keys() if k.startswith("body.") and k.endswith(".c1.weight"))
    foot_hidden = int(to_t("foot.1.weight").shape[0])

    model = DealInPcV2Torch(in_planes=in_planes, channels=channels, blocks=blocks, foot_hidden=foot_hidden)
    sd: dict[str, torch.Tensor] = {
        "stem.weight": to_t("stem.weight"),
        "stem.bias": to_t("stem.bias"),
        "foot1.weight": to_t("foot.1.weight"),
        "foot1.bias": to_t("foot.1.bias"),
        "foot3.weight": to_t("foot.3.weight"),
        "foot3.bias": to_t("foot.3.bias"),
    }
    for i in range(blocks):
        sd[f"body.{i}.c1.weight"] = to_t(f"body.{i}.c1.weight")
        sd[f"body.{i}.c1.bias"] = to_t(f"body.{i}.c1.bias")
        sd[f"body.{i}.c2.weight"] = to_t(f"body.{i}.c2.weight")
        sd[f"body.{i}.c2.bias"] = to_t(f"body.{i}.c2.bias")
    model.load_state_dict(sd, strict=True)
    model.eval()

    obs = torch.zeros(4, in_planes, 4, 9, dtype=torch.float32)
    obs[:, 0, 3, 0] = 1.0
    for bi in range(4):
        obs[bi, 38, 0, bi] = 1.0

    out_onnx = OUT_DIR / "dealin_pc_v2.fp16.onnx"
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        model,
        (obs,),
        str(out_onnx),
        input_names=["obs"],
        output_names=["deal_in_prob"],
        dynamic_axes={"obs": {0: "batch"}, "deal_in_prob": {0: "batch"}},
        opset_version=17,
        do_constant_folding=True,
    )
    compress_onnx_weights_fp16(out_onnx)
    if do_verify:
        import onnxruntime as ort
        with torch.no_grad():
            ref = model(obs).cpu().numpy()
        sess = ort.InferenceSession(str(out_onnx), providers=["CPUExecutionProvider"])
        got = sess.run(None, {"obs": obs.numpy()})[0]
        diff = float(np.max(np.abs(ref - got)))
        print(f"  [verify] dealin_pc_v2.fp16.onnx: shape={got.shape}, max_abs_diff={diff:.6f}, sample={got.tolist()}")
        if diff > 1e-2:
            raise RuntimeError(f"Parity check failed for dealin_pc_v2.fp16.onnx: diff={diff}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare local MCR AI ONNX models for Mahjong Party")
    parser.add_argument(
        "--targets",
        nargs="+",
        default=["arthals", "kdens_s0", "mars", "variants", "dealin"],
        choices=["kdens", "kdens_s0", "arthals", "mars", "variants", "dealin", "all"],
    )
    parser.add_argument("--arthals-ckpt", default=str(LOCAL_ARTHALS_CKPT))
    parser.add_argument("--verify", action="store_true", help="Verify ONNX output parity against PyTorch")
    args = parser.parse_args()

    targets = set(args.targets)
    if "all" in targets:
        targets = {"kdens", "arthals", "mars", "variants", "dealin"}

    if "arthals" in targets:
        prepare_arthals(Path(args.arthals_ckpt), args.verify)
    if "kdens" in targets:
        prepare_kdens([0, 1, 2], args.verify)
    elif "kdens_s0" in targets:
        prepare_kdens([0], args.verify)
    if "mars" in targets:
        prepare_mars(args.verify)
    if "variants" in targets:
        prepare_variants(args.verify)
    if "dealin" in targets:
        prepare_dealin_pc_v2(args.verify)

    print("\nAll requested models prepared in:", OUT_DIR)


if __name__ == "__main__":
    main()
