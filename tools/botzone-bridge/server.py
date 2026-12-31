#!/usr/bin/env python3
"""
Optional local Python Botzone Bridge server for 작연(雀宴 · Mahjong Party).
Allows plugging any custom PyTorch/Python Botzone MCR agent into the browser UI
without ONNX conversion.

Usage:
    python3 tools/botzone-bridge/server.py --port 8765
"""

from __future__ import annotations

import argparse
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any


class BridgeHandler(BaseHTTPRequestHandler):
    def _send_cors(self, status: int = 200, content_type: str = "application/json") -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._send_cors(204)

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/health":
            self._send_cors(200)
            self.wfile.write(json.dumps({"ok": True, "bridge": "mahjong-party-botzone-bridge"}).encode())
            return
        self._send_cors(404)
        self.wfile.write(json.dumps({"error": "not found"}).encode())

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/act":
            self._send_cors(404)
            self.wfile.write(json.dumps({"error": "not found"}).encode())
            return
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        payload: dict[str, Any] = json.loads(raw.decode("utf-8"))
        legal = payload.get("legalActions", [])

        # Default fallback policy: Hu > Flower > Skip > first Discard
        chosen_idx = 0
        for prio in ("hu", "flower", "skip", "discard"):
            found = next((i for i, a in enumerate(legal) if a.get("type") == prio), None)
            if found is not None:
                chosen_idx = found
                break

        self._send_cors(200)
        self.wfile.write(json.dumps({"actionIndex": chosen_idx}).encode())


def main() -> None:
    parser = argparse.ArgumentParser(description="Mahjong Party Local Botzone Bridge")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    srv = HTTPServer((args.host, args.port), BridgeHandler)
    print(f"[mahjong-party] Botzone bridge listening on http://{args.host}:{args.port}")
    srv.serve_forever()


if __name__ == "__main__":
    main()
