"""Unit tests for benchmark_async_latency.py using a local mock HTTP server."""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import sys
import threading
import time
from uuid import uuid4

import pytest

AI_DIR = Path(__file__).resolve().parents[1]
if str(AI_DIR) not in sys.path:
    sys.path.insert(0, str(AI_DIR))

import benchmark_async_latency as bench  # noqa: E402


class _MockGatewayState:
    def __init__(self, *, polls_before_done: int = 2, accept_delay: float = 0.01, poll_delay: float = 0.01,
                 force_status: str = "completed"):
        self.polls_before_done = polls_before_done
        self.accept_delay = accept_delay
        self.poll_delay = poll_delay
        self.force_status = force_status
        self.runs: dict[str, dict] = {}
        self.group_cases: dict[str, str] = {}
        self.lock = threading.Lock()


def _start_mock_server(state: _MockGatewayState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format, *args):  # noqa: A002
            return

        def _read_json(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b""
            return json.loads(raw.decode("utf-8")) if raw else None

        def _send_json(self, status: int, body: dict, headers: dict[str, str] | None = None):
            payload = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            for k, v in (headers or {}).items():
                self.send_header(k, v)
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self):
            body = self._read_json()
            if self.path == "/api/v1/sessions":
                return self._send_json(201, {"accessToken": "secret-demo-token"})
            if self.path == "/api/v1/groups":
                gid = str(uuid4())
                name = (body or {}).get("name", "")
                with state.lock:
                    state.group_cases[gid] = name
                return self._send_json(201, {"id": gid, "name": name})
            if self.path.startswith("/api/v1/groups/") and self.path.endswith("/messages"):
                return self._send_json(201, {"id": str(uuid4()), "text": (body or {}).get("text", "")})
            if self.path.startswith("/api/v1/groups/") and self.path.endswith("/analysis-runs"):
                if state.accept_delay > 0:
                    time.sleep(state.accept_delay)
                gid = self.path.split("/")[4]
                run_id = str(uuid4())
                location = f"/api/v1/groups/{gid}/analysis-runs/{run_id}"
                with state.lock:
                    group_name = state.group_cases.get(gid, "")
                    if "clarify" in group_name:
                        outcome = "needs_clarification"
                    elif "no_action" in group_name:
                        outcome = "no_action"
                    else:
                        outcome = "scheduled"
                    state.runs[run_id] = {
                        "polls": 0,
                        "outcome": outcome,
                        "requestId": str(uuid4()),
                    }
                return self._send_json(
                    202,
                    {"id": run_id, "status": "queued"},
                    headers={"Location": location},
                )
            return self._send_json(404, {"code": "NOT_FOUND", "message": "unknown path"})

        def do_GET(self):
            parts = self.path.strip("/").split("/")
            if len(parts) == 6 and parts[:3] == ["api", "v1", "groups"] and parts[4] == "analysis-runs":
                run_id = parts[5]
                if state.poll_delay > 0:
                    time.sleep(state.poll_delay)
                with state.lock:
                    info = state.runs[run_id]
                    info["polls"] += 1
                    polls = info["polls"]
                    outcome = info["outcome"]
                    req_id = info["requestId"]
                if polls < state.polls_before_done:
                    return self._send_json(
                        200,
                        {
                            "id": run_id,
                            "status": "processing",
                            "outcome": None,
                            "evidenceMessageIds": [],
                            "reminderId": None,
                            "question": None,
                            "errorCode": None,
                        },
                        headers={"X-Request-ID": req_id},
                    )
                if state.force_status == "failed":
                    return self._send_json(
                        200,
                        {
                            "id": run_id,
                            "status": "failed",
                            "outcome": None,
                            "evidenceMessageIds": [],
                            "reminderId": None,
                            "question": None,
                            "errorCode": "AI_ANALYSIS_FAILED",
                        },
                        headers={"X-Request-ID": req_id},
                    )
                return self._send_json(
                    200,
                    {
                        "id": run_id,
                        "status": "completed",
                        "outcome": outcome,
                        "evidenceMessageIds": [],
                        "reminderId": str(uuid4()) if outcome == "scheduled" else None,
                        "question": "Nhóm họp lúc mấy giờ?" if outcome == "needs_clarification" else None,
                        "errorCode": None,
                    },
                    headers={"X-Request-ID": req_id},
                )
            return self._send_json(404, {"code": "NOT_FOUND", "message": "unknown path"})

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"


def test_summarize_latencies_stats():
    stats = bench.summarize_latencies([10.0, 20.0, 30.0, 40.0, 100.0])
    assert stats["count"] == 5
    assert stats["min_ms"] == 10.0
    assert stats["avg_ms"] == 40.0
    assert stats["p95_ms"] == 88.0
    assert stats["max_ms"] == 100.0

    empty = bench.summarize_latencies([])
    assert empty == {"count": 0, "min_ms": None, "avg_ms": None, "p95_ms": None, "max_ms": None}


def test_benchmark_end_to_end_with_mock_server(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(shutil, "which", lambda _: None)
    state = _MockGatewayState(polls_before_done=2, accept_delay=0.01, poll_delay=0.01)
    server, base_url = _start_mock_server(state)
    try:
        out_json = tmp_path / "bench.json"
        out_md = tmp_path / "bench.md"
        args = bench.parse_args([
            "--base-url", base_url,
            "--mode", "rule",
            "--phase", "standard",
            "--cases", "resolved,clarify,no_action",
            "--runs", "2",
            "--poll-interval", "0.01",
            "--wait-timeout", "5",
            "--collect-docker-logs",
            "--output-json", str(out_json),
            "--output-md", str(out_md),
        ])
        report = bench.run_benchmark(args)
    finally:
        server.shutdown()
        server.server_close()

    assert report["summary"]["totalRuns"] == 6
    assert report["summary"]["completed"] == 6
    assert report["summary"]["failed"] == 0
    assert report["summary"]["timedOut"] == 0
    assert report["summary"]["outcomeMatched"] == 6
    assert report["dockerLogs"]["skipped"] is True

    for row in report["runs"]:
        assert row["acceptHttpStatus"] == 202
        assert row["pollCount"] == 2
        assert row["acceptMs"] > 0
        assert row["postAcceptMs"] > 0
        assert row["totalMs"] >= row["acceptMs"]

    assert out_json.is_file()
    assert out_md.is_file()
    json_text = out_json.read_text(encoding="utf-8")
    md_text = out_md.read_text(encoding="utf-8")
    assert "secret-demo-token" not in json_text
    assert "secret-demo-token" not in md_text
    assert "acceptMs" in md_text and "totalMs" in md_text


def test_benchmark_cli_saves_timeout_report_and_returns_failure(tmp_path: Path):
    state = _MockGatewayState(polls_before_done=999, accept_delay=0.0, poll_delay=0.01)
    server, base_url = _start_mock_server(state)
    try:
        report_path = tmp_path / "timeout.json"
        args = [
            "--base-url", base_url,
            "--mode", "hybrid",
            "--phase", "cold",
            "--cases", "resolved",
            "--runs", "1",
            "--poll-interval", "0.02",
            "--wait-timeout", "0.08",
            "--output-json", str(report_path),
        ]
        assert bench.main(args) == 1
        report = json.loads(report_path.read_text(encoding="utf-8"))
    finally:
        server.shutdown()
        server.server_close()

    assert report["summary"]["totalRuns"] == 1
    assert report["summary"]["timedOut"] == 1
    assert report["runs"][0]["finalStatus"] == "timeout"
    assert report["runs"][0]["timedOut"] is True
