#!/usr/bin/env python3
"""
High-Throughput Dynamic-Batching ONNX GPU Inference Server for 작연 AI Arena.

Listens on a local Unix Domain Socket using a minimal zero-copy binary framing protocol:
  Request  : [u32 payload_len][u32 req_id][u16 model_idx][u16 flags]
             [u32 obs_len][u32 vec_len][u32 mask_len]
             [float32 obs...][float32 vec...][float32 mask...]
  Response : [u32 req_id][u32 status][float32 logits[235]]

Supports:
  - CUDAExecutionProvider (RTX 4070 SUPER FP16/Tensor Cores) with automatic CPU fallback
  - In-memory dynamic batch patching of static-batch `[1, ...]` ONNX graphs (0.000000 diff)
  - Fused `kdens3` ensemble key (copies obs/mask once, averages softmax across s0/s1/s2)
  - Adaptive micro-batching per model queue to saturate GPU while keeping latency < 3 ms
"""

from __future__ import annotations

import argparse
import asyncio
import os
import signal
import struct
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import onnx
import onnxruntime as ort
from onnx import numpy_helper

# Stable model index table shared 1:1 with gpuOnnxClient.ts
MODEL_ID_TABLE: Dict[int, str] = {
    0: "kdens_s0.fp16.onnx",
    1: "kdens_s1.fp16.onnx",
    2: "kdens_s2.fp16.onnx",
    3: "kd10_s8.fp16.onnx",
    4: "hzl_rlv6_m250.fp16.onnx",
    5: "arthals_resnet20.fp16.onnx",
    6: "aug_s0.fp16.onnx",
    7: "rl_l7b.fp16.onnx",
    8: "kdens3_ensemble",  # Fused s0 + s1 + s2 probability ensemble
}

REQ_HEADER_FMT = "<IIHHIII"  # req_id, payload_check? No: payload_len read first, then <IHHIII
REQ_META_FMT = "<IHHIII"  # req_id(4), model_idx(2), flags(2), obs_n(4), vec_n(4), mask_n(4) = 20 bytes
REQ_META_SIZE = struct.calcsize(REQ_META_FMT)
RESP_HEADER_FMT = "<II"  # req_id(4), status(4) = 8 bytes
NUM_ACTIONS = 235


def patch_onnx_dynamic_batch(model_path: Path) -> bytes:
    """Patch dim-0 of inputs/outputs/value_info (and HZL Constant shapes) to dynamic batch."""
    m = onnx.load(str(model_path))
    for t in list(m.graph.input) + list(m.graph.output) + list(m.graph.value_info):
        if t.type.tensor_type.shape.dim:
            t.type.tensor_type.shape.dim[0].ClearField("dim_value")
            t.type.tensor_type.shape.dim[0].dim_param = "batch"
    for n in m.graph.node:
        if n.op_type == "Constant":
            for a in n.attribute:
                if a.name == "value" and a.t.data_type == onnx.TensorProto.INT64:
                    arr = numpy_helper.to_array(a.t).copy()
                    if arr.ndim == 1 and len(arr) >= 2 and arr[0] == 1:
                        arr[0] = -1
                        a.t.CopyFrom(numpy_helper.from_array(arr))
    return m.SerializeToString()


def create_session(model_path: Path, use_cuda: bool, cpu_threads: int) -> ort.InferenceSession:
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    opts.log_severity_level = 3
    if not use_cuda:
        opts.intra_op_num_threads = max(1, cpu_threads)
        opts.inter_op_num_threads = 1

    model_bytes = patch_onnx_dynamic_batch(model_path)
    providers: List[object] = []
    if use_cuda and "CUDAExecutionProvider" in ort.get_available_providers():
        providers.append(
            (
                "CUDAExecutionProvider",
                {
                    "device_id": 0,
                    "arena_extend_strategy": "kSameAsRequested",
                    "cudnn_conv_algo_search": "HEURISTIC",
                    "do_copy_in_default_stream": True,
                },
            )
        )
    providers.append("CPUExecutionProvider")
    return ort.InferenceSession(model_bytes, sess_options=opts, providers=providers)


def masked_softmax_batch(logits: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Exact batch equivalent of NodeOnnxPool.softmax235."""
    legal = mask > 0.0
    masked = np.where(legal, logits, -1e9)
    max_v = np.max(masked, axis=1, keepdims=True)
    shifted = np.clip(masked - max_v, -60.0, 0.0)
    exps = np.where(legal, np.exp(shifted), 0.0)
    sums = np.sum(exps, axis=1, keepdims=True)
    safe_sums = np.where(sums > 0.0, sums, 1.0)
    return exps / safe_sums


@dataclass
class PendingRequest:
    req_id: int
    model_idx: int
    obs: np.ndarray
    vec: Optional[np.ndarray]
    mask: np.ndarray
    writer: asyncio.StreamWriter


class ModelRunner:
    def __init__(self, models_dir: Path, model_indices: List[int], use_cuda: bool, cpu_threads: int) -> None:
        self.models_dir = models_dir
        self.use_cuda = use_cuda and ("CUDAExecutionProvider" in ort.get_available_providers())
        self.cpu_threads = cpu_threads
        self.sessions: Dict[str, ort.InferenceSession] = {}
        self.active_provider = "CPUExecutionProvider"

        files_to_load: List[str] = []
        for idx in model_indices:
            name = MODEL_ID_TABLE[idx]
            if name == "kdens3_ensemble":
                for sub in ("kdens_s0.fp16.onnx", "kdens_s1.fp16.onnx", "kdens_s2.fp16.onnx"):
                    if sub not in files_to_load:
                        files_to_load.append(sub)
            elif name not in files_to_load:
                files_to_load.append(name)

        t0 = time.perf_counter()
        for fname in files_to_load:
            fpath = models_dir / fname
            if not fpath.exists():
                raise FileNotFoundError(f"ONNX model not found: {fpath}")
            sess = create_session(fpath, self.use_cuda, self.cpu_threads)
            self.sessions[fname] = sess
            provs = sess.get_providers()
            if "CUDAExecutionProvider" in provs:
                self.active_provider = "CUDAExecutionProvider"

        if use_cuda and self.active_provider != "CUDAExecutionProvider":
            raise RuntimeError(
                "CUDAExecutionProvider failed to initialize (fell back to CPU). "
                "Check CUDA/cuDNN version match (e.g. onnxruntime-gpu==1.22.0 for CUDA 12.x)."
            )

        # Warm up CUDA kernels so first real batch has zero cuDNN search stall
        self._warmup(model_indices)
        elapsed = time.perf_counter() - t0
        print(
            f"[GPU-Server] Loaded {len(self.sessions)} ONNX files in {elapsed:.2f}s · Provider={self.active_provider}",
            flush=True,
        )

    def _warmup(self, model_indices: List[int]) -> None:
        for idx in model_indices:
            name = MODEL_ID_TABLE[idx]
            if name == "kdens3_ensemble":
                obs = np.zeros((4, 38, 4, 9), dtype=np.float32)
                mask = np.ones((4, NUM_ACTIONS), dtype=np.float32)
                self._run_resfused("kdens_s0.fp16.onnx", obs, mask)
                self._run_resfused("kdens_s1.fp16.onnx", obs, mask)
                self._run_resfused("kdens_s2.fp16.onnx", obs, mask)
            elif name == "hzl_rlv6_m250.fp16.onnx":
                obs = np.zeros((4, 96, 4, 9), dtype=np.float32)
                vec = np.zeros((4, 196), dtype=np.float32)
                mask = np.ones((4, NUM_ACTIONS), dtype=np.float32)
                self._run_obs_vec_mask(name, obs, vec, mask)
            elif name == "arthals_resnet20.fp16.onnx":
                obs = np.zeros((4, 60, 4, 9), dtype=np.float32)
                vec = np.zeros((4, 117), dtype=np.float32)
                mask = np.ones((4, NUM_ACTIONS), dtype=np.float32)
                self._run_obs_vec_mask(name, obs, vec, mask)
            else:
                obs = np.zeros((4, 38, 4, 9), dtype=np.float32)
                mask = np.ones((4, NUM_ACTIONS), dtype=np.float32)
                self._run_resfused(name, obs, mask)

    def _run_resfused(self, fname: str, obs: np.ndarray, mask: np.ndarray) -> np.ndarray:
        sess = self.sessions[fname]
        in_names = [i.name for i in sess.get_inputs()]
        feeds = {in_names[0]: obs}
        if len(in_names) >= 2:
            feeds[in_names[1]] = mask
        raw = sess.run(None, feeds)[0].astype(np.float32, copy=False)
        return np.where(mask > 0.0, raw, -1e9).astype(np.float32, copy=False)

    def _run_obs_vec_mask(self, fname: str, obs: np.ndarray, vec: np.ndarray, mask: np.ndarray) -> np.ndarray:
        sess = self.sessions[fname]
        in_names = [i.name for i in sess.get_inputs()]
        feeds = {in_names[0]: obs, in_names[1]: vec}
        if len(in_names) >= 3:
            feeds[in_names[2]] = mask
        raw = sess.run(None, feeds)[0].astype(np.float32, copy=False)
        return np.where(mask > 0.0, raw, -1e9).astype(np.float32, copy=False)

    def infer_batch(self, model_idx: int, batch: List[PendingRequest]) -> np.ndarray:
        name = MODEL_ID_TABLE[model_idx]
        bsz = len(batch)
        mask = np.stack([r.mask for r in batch], axis=0)

        if name == "kdens3_ensemble":
            obs = np.stack([r.obs for r in batch], axis=0).reshape(bsz, 38, 4, 9)
            p0 = masked_softmax_batch(self._run_resfused("kdens_s0.fp16.onnx", obs, mask), mask)
            p1 = masked_softmax_batch(self._run_resfused("kdens_s1.fp16.onnx", obs, mask), mask)
            p2 = masked_softmax_batch(self._run_resfused("kdens_s2.fp16.onnx", obs, mask), mask)
            mean_p = (p0 + p1 + p2) / 3.0
            logits = np.where(mask > 0.0, np.log(np.maximum(1e-12, mean_p)), -1e9)
            return logits.astype(np.float32, copy=False)

        if name == "hzl_rlv6_m250.fp16.onnx":
            obs = np.stack([r.obs for r in batch], axis=0).reshape(bsz, 96, 4, 9)
            vec = np.stack([r.vec for r in batch], axis=0).reshape(bsz, 196)
            return self._run_obs_vec_mask(name, obs, vec, mask)

        if name == "arthals_resnet20.fp16.onnx":
            obs = np.stack([r.obs for r in batch], axis=0).reshape(bsz, 60, 4, 9)
            vec = np.stack([r.vec for r in batch], axis=0).reshape(bsz, 117)
            return self._run_obs_vec_mask(name, obs, vec, mask)

        obs = np.stack([r.obs for r in batch], axis=0).reshape(bsz, 38, 4, 9)
        return self._run_resfused(name, obs, mask)


class DynamicBatchServer:
    def __init__(
        self,
        runner: ModelRunner,
        socket_path: str,
        max_batch: int = 48,
        min_immediate_batch: int = 16,
        max_wait_ms: float = 1.5,
    ) -> None:
        self.runner = runner
        self.socket_path = socket_path
        self.max_batch = max_batch
        self.min_immediate_batch = min_immediate_batch
        self.max_wait_sec = max_wait_ms / 1000.0
        self.queues: Dict[int, List[PendingRequest]] = {}
        self.queue_events: Dict[int, asyncio.Event] = {}
        self.total_reqs = 0
        self.total_batches = 0
        self.gpu_busy_sec = 0.0
        self.running = True

    def _enqueue(self, req: PendingRequest) -> None:
        q = self.queues.setdefault(req.model_idx, [])
        ev = self.queue_events.setdefault(req.model_idx, asyncio.Event())
        q.append(req)
        ev.set()

    async def handle_client(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            while self.running:
                len_buf = await reader.readexactly(4)
                (payload_len,) = struct.unpack("<I", len_buf)
                payload = await reader.readexactly(payload_len)
                req_id, model_idx, _flags, obs_n, vec_n, mask_n = struct.unpack_from(REQ_META_FMT, payload, 0)

                off = REQ_META_SIZE
                obs = np.frombuffer(payload, dtype=np.float32, count=obs_n, offset=off).copy()
                off += obs_n * 4
                vec = (
                    np.frombuffer(payload, dtype=np.float32, count=vec_n, offset=off).copy()
                    if vec_n > 0
                    else None
                )
                off += vec_n * 4
                mask = np.frombuffer(payload, dtype=np.float32, count=mask_n, offset=off).copy()

                self._enqueue(
                    PendingRequest(
                        req_id=req_id,
                        model_idx=model_idx,
                        obs=obs,
                        vec=vec,
                        mask=mask,
                        writer=writer,
                    )
                )
        except (asyncio.IncompleteReadError, ConnectionResetError, BrokenPipeError):
            pass
        finally:
            try:
                writer.close()
                await writer.wait_closed()
            except Exception:
                pass

    async def batch_loop(self) -> None:
        """Single GPU execution loop dispatching largest ready model queue first."""
        while self.running:
            # Find any non-empty queue
            non_empty = [m for m, q in self.queues.items() if q]
            if not non_empty:
                # Wait briefly for any incoming request
                await asyncio.sleep(0.0005)
                continue

            # Pick the model with the largest waiting queue
            best_m = max(non_empty, key=lambda m: len(self.queues[m]))
            q = self.queues[best_m]

            # Micro-wait up to max_wait_sec to coalesce concurrent worker requests
            if len(q) < self.min_immediate_batch and self.max_wait_sec > 0:
                deadline = time.perf_counter() + self.max_wait_sec
                while len(q) < self.min_immediate_batch and time.perf_counter() < deadline:
                    await asyncio.sleep(0.0003)
                # Re-select largest queue after coalescing
                non_empty = [m for m, ql in self.queues.items() if ql]
                best_m = max(non_empty, key=lambda m: len(self.queues[m]))
                q = self.queues[best_m]

            batch = q[: self.max_batch]
            del q[: len(batch)]
            if not q:
                self.queue_events[best_m].clear()

            t0 = time.perf_counter()
            try:
                logits_batch = self.runner.infer_batch(best_m, batch)
                ok = True
            except Exception as exc:
                print(f"[GPU-Server] Infer error model={best_m}: {exc}", file=sys.stderr, flush=True)
                logits_batch = np.zeros((len(batch), NUM_ACTIONS), dtype=np.float32)
                ok = False
            self.gpu_busy_sec += time.perf_counter() - t0
            self.total_reqs += len(batch)
            self.total_batches += 1

            status = 0 if ok else 1
            for i, req in enumerate(batch):
                if req.writer.is_closing():
                    continue
                try:
                    header = struct.pack(RESP_HEADER_FMT, req.req_id, status)
                    req.writer.write(header + logits_batch[i].tobytes())
                except Exception:
                    pass

            # Flush distinct writers once per batch
            flushed = set()
            for req in batch:
                w = req.writer
                if id(w) not in flushed and not w.is_closing():
                    flushed.add(id(w))
                    try:
                        await w.drain()
                    except Exception:
                        pass

    async def stats_loop(self) -> None:
        last_reqs = 0
        last_batches = 0
        last_t = time.perf_counter()
        while self.running:
            await asyncio.sleep(30.0)
            now = time.perf_counter()
            dt = max(1e-6, now - last_t)
            d_reqs = self.total_reqs - last_reqs
            d_batches = self.total_batches - last_batches
            if d_reqs > 0:
                avg_b = d_reqs / max(1, d_batches)
                print(
                    f"[GPU-Server] {d_reqs / dt:,.0f} inf/s · avg_batch={avg_b:.1f} · total={self.total_reqs:,}",
                    flush=True,
                )
            last_reqs = self.total_reqs
            last_batches = self.total_batches
            last_t = now

    async def serve(self) -> None:
        if os.path.exists(self.socket_path):
            os.unlink(self.socket_path)
        server = await asyncio.start_unix_server(self.handle_client, path=self.socket_path, limit=4 * 1024 * 1024)
        print(f"[GPU-Server] READY socket={self.socket_path}", flush=True)

        loop = asyncio.get_running_loop()
        stop_ev = asyncio.Event()

        def _stop() -> None:
            self.running = False
            stop_ev.set()

        for sig in (signal.SIGINT, signal.SIGTERM):
            try:
                loop.add_signal_handler(sig, _stop)
            except NotImplementedError:
                pass

        batch_task = asyncio.create_task(self.batch_loop())
        stats_task = asyncio.create_task(self.stats_loop())
        async with server:
            await stop_ev.wait()
        batch_task.cancel()
        stats_task.cancel()
        if os.path.exists(self.socket_path):
            try:
                os.unlink(self.socket_path)
            except OSError:
                pass


def main() -> None:
    parser = argparse.ArgumentParser(description="작연 AI Arena GPU Batch Inference Server")
    parser.add_argument("--socket", required=True, help="Unix domain socket path")
    parser.add_argument("--models-dir", required=True, help="Path to public/models directory")
    parser.add_argument(
        "--model-indices",
        default="3,4,5,8",
        help="Comma-separated MODEL_ID_TABLE indices to preload (default: Top-5 Finals: 3,4,5,8)",
    )
    parser.add_argument("--max-batch", type=int, default=48)
    parser.add_argument("--min-batch", type=int, default=16)
    parser.add_argument("--max-wait-ms", type=float, default=1.5)
    parser.add_argument("--cpu", action="store_true", help="Force CPUExecutionProvider (for parity testing)")
    parser.add_argument("--cpu-threads", type=int, default=2)
    args = parser.parse_args()

    indices = [int(x.strip()) for x in args.model_indices.split(",") if x.strip()]
    runner = ModelRunner(
        models_dir=Path(args.models_dir),
        model_indices=indices,
        use_cuda=not args.cpu,
        cpu_threads=args.cpu_threads,
    )
    srv = DynamicBatchServer(
        runner=runner,
        socket_path=args.socket,
        max_batch=args.max_batch,
        min_immediate_batch=args.min_batch,
        max_wait_ms=args.max_wait_ms,
    )
    asyncio.run(srv.serve())


if __name__ == "__main__":
    main()
