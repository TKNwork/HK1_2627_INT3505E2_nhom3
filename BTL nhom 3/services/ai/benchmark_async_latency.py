"""Benchmark thời gian xử lý bất đồng bộ của @AI qua Gateway/Core (Issue #105 · T15-12).

Chỉ dùng thư viện chuẩn Python để chạy trực tiếp trên host hoặc trong container:
- Đăng nhập lấy token (`POST /api/v1/sessions`)
- Tạo phòng chat tách biệt cho từng lượt (`POST /api/v1/groups`)
- Gửi hội thoại mẫu (`POST /api/v1/groups/{groupId}/messages`)
- Kích hoạt phân tích (`POST /api/v1/groups/{groupId}/analysis-runs`) -> đo `accept_ms` (202 Accepted)
- Poll theo header `Location` (`GET <Location>`) đến khi `completed` / `failed` -> đo `post_accept_ms` và `total_ms`
- Tự xuất JSON thô và bảng Markdown (kèm min/avg/p95/max), an toàn bỏ qua thu thập `docker logs` nếu máy chưa cài Docker.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
from typing import Any, Optional
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin
from urllib.request import Request, urlopen
from uuid import uuid4

DEFAULT_BASE_URL = "http://127.0.0.1:8080"
DEFAULT_EMAIL = "owner@smartschedule.example.com"
DEFAULT_CASES = ("resolved", "clarify", "no_action")
EXPECTED_OUTCOMES = {
    "resolved": "scheduled",
    "clarify": "needs_clarification",
    "no_action": "no_action",
}
TERMINAL_STATUSES = ("completed", "failed")


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def get_git_short_sha(cwd: Optional[Path] = None) -> str:
    try:
        completed = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
        sha = completed.stdout.strip()
        return sha or "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


def get_git_branch(cwd: Optional[Path] = None) -> str:
    try:
        completed = subprocess.run(
            ["git", "branch", "--show-current"],
            cwd=str(cwd) if cwd else None,
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
        branch = completed.stdout.strip()
        return branch or "unknown"
    except (OSError, subprocess.SubprocessError):
        return "unknown"


def percentile(sorted_values: list[float], pct: float) -> float:
    """Linear-interpolated percentile on an already sorted non-empty list."""
    if not sorted_values:
        raise ValueError("sorted_values must not be empty")
    if len(sorted_values) == 1:
        return sorted_values[0]
    rank = (pct / 100.0) * (len(sorted_values) - 1)
    low = math.floor(rank)
    high = math.ceil(rank)
    if low == high:
        return sorted_values[low]
    weight = rank - low
    return sorted_values[low] + (sorted_values[high] - sorted_values[low]) * weight


def summarize_latencies(values: list[float]) -> dict[str, Optional[float] | int]:
    if not values:
        return {
            "count": 0,
            "min_ms": None,
            "avg_ms": None,
            "p95_ms": None,
            "max_ms": None,
        }
    ordered = sorted(values)
    return {
        "count": len(ordered),
        "min_ms": round(ordered[0], 2),
        "avg_ms": round(sum(ordered) / len(ordered), 2),
        "p95_ms": round(percentile(ordered, 95.0), 2),
        "max_ms": round(ordered[-1], 2),
    }


def http_json(
    base_url: str,
    method: str,
    path_or_url: str,
    *,
    body: Any = None,
    token: Optional[str] = None,
    headers: Optional[dict[str, str]] = None,
    timeout: float = 15.0,
) -> tuple[int, dict[str, str], Any]:
    url = (
        path_or_url
        if path_or_url.startswith(("http://", "https://"))
        else urljoin(base_url.rstrip("/") + "/", path_or_url.lstrip("/"))
    )
    req_headers = {"Content-Type": "application/json"}
    if token:
        req_headers["Authorization"] = f"Bearer {token}"
    if headers:
        req_headers.update(headers)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    request = Request(url, data=data, headers=req_headers, method=method)
    try:
        response = urlopen(request, timeout=timeout)
    except HTTPError as error:
        response = error
    with response:
        raw = response.read()
        resp_headers = {k: v for k, v in response.headers.items()}
        parsed = json.loads(raw.decode("utf-8")) if raw else None
        return response.status, resp_headers, parsed


def header_ci(headers: dict[str, str], name: str) -> Optional[str]:
    target = name.lower()
    for key, value in headers.items():
        if key.lower() == target:
            return value
    return None


def load_sample_messages(samples_dir: Path, case_name: str) -> list[str]:
    sample_file = samples_dir / f"{case_name}.request.json"
    if not sample_file.is_file():
        raise FileNotFoundError(f"Không tìm thấy mẫu hội thoại: {sample_file}")
    payload = json.loads(sample_file.read_text(encoding="utf-8"))
    messages = [msg["text"] for msg in payload.get("messages", []) if msg.get("text")]
    if not messages:
        raise ValueError(f"Mẫu hội thoại rỗng: {sample_file}")
    return messages


def collect_docker_logs(
    *,
    since_iso: str,
    ai_container: str,
    core_container: str,
    raw_log_dir: Optional[Path] = None,
    prefix: str = "run",
) -> dict[str, Any]:
    """Thu thập log container AI và Core một cách an toàn nếu máy có lệnh `docker`."""
    docker_bin = shutil.which("docker")
    if not docker_bin:
        return {
            "collected": False,
            "skipped": True,
            "reason": "docker command not found in PATH",
            "fallback_detected": None,
            "containers": {},
        }

    containers_info: dict[str, Any] = {}
    fallback_detected = False

    if raw_log_dir is not None:
        raw_log_dir.mkdir(parents=True, exist_ok=True)

    for role, container_name in (("ai", ai_container), ("core", core_container)):
        try:
            completed = subprocess.run(
                [docker_bin, "logs", "--since", since_iso, container_name],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=15,
                check=False,
            )
            combined = (completed.stdout or "") + (completed.stderr or "")
            if completed.returncode != 0:
                containers_info[role] = {
                    "container": container_name,
                    "ok": False,
                    "error": combined.strip() or f"exit code {completed.returncode}",
                }
                continue

            saved_path: Optional[str] = None
            if raw_log_dir is not None:
                log_file = raw_log_dir / f"{prefix}-{role}.log"
                log_file.write_text(combined, encoding="utf-8")
                saved_path = str(log_file)

            fallback_lines = [
                line for line in combined.splitlines()
                if "fallback" in line.lower()
            ]
            if role == "ai" and fallback_lines:
                fallback_detected = True

            containers_info[role] = {
                "container": container_name,
                "ok": True,
                "line_count": len(combined.splitlines()),
                "fallback_mentions": len(fallback_lines),
                "saved_path": saved_path,
            }
        except (OSError, subprocess.SubprocessError) as exc:
            containers_info[role] = {
                "container": container_name,
                "ok": False,
                "error": str(exc),
            }

    any_ok = any(info.get("ok") for info in containers_info.values())
    return {
        "collected": any_ok,
        "skipped": not any_ok,
        "reason": None if any_ok else "no target container logs could be collected",
        "fallback_detected": fallback_detected if containers_info.get("ai", {}).get("ok") else None,
        "containers": containers_info,
    }


def run_single_iteration(
    *,
    base_url: str,
    token: str,
    case_name: str,
    messages: list[str],
    iteration: int,
    poll_interval: float,
    wait_timeout: float,
    request_timeout: float,
) -> dict[str, Any]:
    # 1. Tạo phòng chat riêng cho từng lượt để không bị lẫn lịch sử.
    status, _, room = http_json(
        base_url,
        "POST",
        "/api/v1/groups",
        body={"name": f"Bench {case_name} #{iteration} {uuid4().hex[:6]}"},
        token=token,
        timeout=request_timeout,
    )
    if status != 201 or not isinstance(room, dict) or "id" not in room:
        raise RuntimeError(f"Tạo phòng thất bại: HTTP {status} {room}")
    group_id = room["id"]

    # 2. Gửi toàn bộ tin nhắn hội thoại mẫu.
    message_ids: list[str] = []
    for text in messages:
        m_status, _, posted = http_json(
            base_url,
            "POST",
            f"/api/v1/groups/{group_id}/messages",
            body={"text": text},
            token=token,
            timeout=request_timeout,
        )
        if m_status != 201 or not isinstance(posted, dict) or "id" not in posted:
            raise RuntimeError(f"Gửi tin nhắn thất bại: HTTP {m_status} {posted}")
        message_ids.append(posted["id"])
    trigger_message_id = message_ids[-1]

    # 3. Kích hoạt phân tích @AI và đo mốc (a): thời gian nhận 202 Accepted.
    idem_key = f"bench-{case_name}-{iteration}-{uuid4().hex[:8]}"
    started_at = utc_now_iso()
    t0 = time.perf_counter()
    a_status, a_headers, a_body = http_json(
        base_url,
        "POST",
        f"/api/v1/groups/{group_id}/analysis-runs",
        body={"triggerMessageId": trigger_message_id},
        token=token,
        headers={"Idempotency-Key": idem_key},
        timeout=request_timeout,
    )
    t_accept = time.perf_counter()
    accept_ms = round((t_accept - t0) * 1000.0, 2)

    if a_status != 202 or not isinstance(a_body, dict):
        raise RuntimeError(f"POST analysis-runs không trả 202: HTTP {a_status} {a_body}")
    location = header_ci(a_headers, "Location")
    if not location:
        raise RuntimeError(f"Thiếu header Location trong phản hồi 202: {a_headers}")

    # 4. Poll theo header Location đến khi trạng thái kết thúc -> đo mốc (b).
    deadline = t0 + wait_timeout
    poll_count = 0
    timed_out = False
    final_body: dict[str, Any] = {}
    request_id: Optional[str] = None

    while True:
        poll_count += 1
        p_status, p_headers, p_body = http_json(
            base_url,
            "GET",
            location,
            token=token,
            timeout=request_timeout,
        )
        if p_status != 200 or not isinstance(p_body, dict):
            raise RuntimeError(f"Poll {location} thất bại: HTTP {p_status} {p_body}")
        final_body = p_body
        request_id = header_ci(p_headers, "X-Request-ID") or request_id
        if final_body.get("status") in TERMINAL_STATUSES:
            break
        if time.perf_counter() >= deadline:
            timed_out = True
            break
        if poll_interval > 0:
            time.sleep(poll_interval)

    t_done = time.perf_counter()
    total_ms = round((t_done - t0) * 1000.0, 2)
    post_accept_ms = round((t_done - t_accept) * 1000.0, 2)
    final_status = "timeout" if timed_out else str(final_body.get("status"))
    outcome = final_body.get("outcome")
    expected_outcome = EXPECTED_OUTCOMES.get(case_name)

    return {
        "iteration": iteration,
        "case": case_name,
        "expectedOutcome": expected_outcome,
        "startedAt": started_at,
        "groupId": group_id,
        "runId": a_body.get("id"),
        "location": location,
        "requestId": request_id,
        "acceptHttpStatus": a_status,
        "initialStatus": a_body.get("status"),
        "finalStatus": final_status,
        "outcome": outcome,
        "outcomeMatched": (final_status == "completed" and outcome == expected_outcome),
        "errorCode": final_body.get("errorCode"),
        "reminderId": final_body.get("reminderId"),
        "hasQuestion": bool(final_body.get("question")),
        "pollCount": poll_count,
        "timedOut": timed_out,
        "acceptMs": accept_ms,
        "postAcceptMs": post_accept_ms,
        "totalMs": total_ms,
    }


def build_report(
    *,
    results: list[dict[str, Any]],
    metadata: dict[str, Any],
    docker_logs: Optional[dict[str, Any]] = None,
) -> dict[str, Any]:
    accept_values = [r["acceptMs"] for r in results]
    post_accept_values = [r["postAcceptMs"] for r in results]
    total_values = [r["totalMs"] for r in results]

    completed_count = sum(1 for r in results if r["finalStatus"] == "completed")
    failed_count = sum(1 for r in results if r["finalStatus"] == "failed")
    timeout_count = sum(1 for r in results if r["timedOut"])
    matched_count = sum(1 for r in results if r["outcomeMatched"])

    by_case: dict[str, Any] = {}
    seen_cases = list(dict.fromkeys(r["case"] for r in results))
    for case_name in seen_cases:
        case_rows = [r for r in results if r["case"] == case_name]
        by_case[case_name] = {
            "runs": len(case_rows),
            "completed": sum(1 for r in case_rows if r["finalStatus"] == "completed"),
            "failed": sum(1 for r in case_rows if r["finalStatus"] == "failed"),
            "timedOut": sum(1 for r in case_rows if r["timedOut"]),
            "accept": summarize_latencies([r["acceptMs"] for r in case_rows]),
            "postAccept": summarize_latencies([r["postAcceptMs"] for r in case_rows]),
            "total": summarize_latencies([r["totalMs"] for r in case_rows]),
        }

    return {
        "metadata": metadata,
        "summary": {
            "totalRuns": len(results),
            "completed": completed_count,
            "failed": failed_count,
            "timedOut": timeout_count,
            "outcomeMatched": matched_count,
            "accept": summarize_latencies(accept_values),
            "postAccept": summarize_latencies(post_accept_values),
            "total": summarize_latencies(total_values),
        },
        "byCase": by_case,
        "dockerLogs": docker_logs,
        "runs": results,
    }


def _fmt(value: Optional[float]) -> str:
    return "-" if value is None else f"{value:.2f}"


def render_markdown(report: dict[str, Any]) -> str:
    meta = report["metadata"]
    summary = report["summary"]
    lines = [
        f"## Kết quả đo độ trễ bất đồng bộ `@AI` ({meta['mode']} / {meta['phase']})",
        "",
        f"- **Thời điểm đo (UTC):** `{meta['startedAt']}` → `{meta['finishedAt']}`",
        f"- **Commit / Nhánh:** `{meta['gitCommit']}` (`{meta['gitBranch']}`)",
        f"- **Endpoint:** `{meta['baseUrl']}`",
        f"- **Cấu hình:** `AI_ENGINE={meta['aiEngine']}`, `AI_TIMEOUT_SECONDS={meta['aiTimeoutSeconds']}`, "
        f"`OLLAMA_MODEL={meta['ollamaModel']}`, `OLLAMA_TIMEOUT={meta['ollamaTimeout']}`",
        f"- **Tham số đo:** `runs_per_case={meta['runsPerCase']}`, `cases={','.join(meta['cases'])}`, "
        f"`poll_interval={meta['pollIntervalSeconds']}s`, `wait_timeout={meta['waitTimeoutSeconds']}s`",
        f"- **Tổng kết trạng thái:** `{summary['completed']}/{summary['totalRuns']}` `completed`, "
        f"`{summary['failed']}` `failed`, `{summary['timedOut']}` `timeout`, "
        f"`{summary['outcomeMatched']}/{summary['totalRuns']}` khớp `outcome` kỳ vọng.",
    ]

    docker_logs = report.get("dockerLogs")
    if docker_logs is not None:
        if docker_logs.get("skipped"):
            lines.append(f"- **Log Docker:** Đã bỏ qua ({docker_logs.get('reason')}).")
        else:
            lines.append(
                f"- **Phát hiện fallback từ log AI:** `{docker_logs.get('fallback_detected')}`."
            )

    lines.extend([
        "",
        "### Thống kê tổng hợp (ms)",
        "",
        "| Giai đoạn đo | Số lượt | Min (ms) | Avg (ms) | P95 (ms) | Max (ms) |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
        f"| (a) Nhận `202 Accepted` (`acceptMs`) | {summary['accept']['count']} | "
        f"{_fmt(summary['accept']['min_ms'])} | {_fmt(summary['accept']['avg_ms'])} | "
        f"{_fmt(summary['accept']['p95_ms'])} | {_fmt(summary['accept']['max_ms'])} |",
        f"| (b1) Từ `202` tới kết thúc (`postAcceptMs`) | {summary['postAccept']['count']} | "
        f"{_fmt(summary['postAccept']['min_ms'])} | {_fmt(summary['postAccept']['avg_ms'])} | "
        f"{_fmt(summary['postAccept']['p95_ms'])} | {_fmt(summary['postAccept']['max_ms'])} |",
        f"| (b2) Tổng thời gian chờ (`totalMs`) | {summary['total']['count']} | "
        f"{_fmt(summary['total']['min_ms'])} | {_fmt(summary['total']['avg_ms'])} | "
        f"{_fmt(summary['total']['p95_ms'])} | {_fmt(summary['total']['max_ms'])} |",
        "",
        "### Chi tiết từng lượt",
        "",
        "| Lượt | Kịch bản | Trạng thái | Outcome | `acceptMs` | `postAcceptMs` | `totalMs` | Số lần poll | `errorCode` |",
        "| ---: | --- | --- | --- | ---: | ---: | ---: | ---: | --- |",
    ])

    for idx, row in enumerate(report["runs"], 1):
        lines.append(
            f"| {idx} | `{row['case']}` | `{row['finalStatus']}` | `{row['outcome'] or '-'}` | "
            f"{_fmt(row['acceptMs'])} | {_fmt(row['postAcceptMs'])} | {_fmt(row['totalMs'])} | "
            f"{row['pollCount']} | `{row['errorCode'] or '-'}` |"
        )

    lines.append("")
    return "\n".join(lines)


def run_benchmark(args: argparse.Namespace) -> dict[str, Any]:
    repo_root = Path(__file__).resolve().parents[2]
    samples_dir = Path(__file__).resolve().parent / "samples"
    cases = [c.strip() for c in args.cases.split(",") if c.strip()]
    if not cases or args.runs < 1:
        raise ValueError("Cần ít nhất một kịch bản và một lượt đo.")
    for case_name in cases:
        if case_name not in EXPECTED_OUTCOMES:
            raise ValueError(f"Kịch bản không hợp lệ: {case_name}. Chọn trong {list(EXPECTED_OUTCOMES)}")

    loaded_cases = {c: load_sample_messages(samples_dir, c) for c in cases}

    # Đăng nhập lấy token (không lưu token vào báo cáo)
    login_status, _, login_body = http_json(
        args.base_url,
        "POST",
        "/api/v1/sessions",
        body={"email": args.email, "password": args.password},
        timeout=args.request_timeout,
    )
    if login_status != 201 or not isinstance(login_body, dict) or "accessToken" not in login_body:
        raise RuntimeError(f"Đăng nhập thất bại: HTTP {login_status} {login_body}")
    token = login_body["accessToken"]

    started_at = utc_now_iso()
    results: list[dict[str, Any]] = []
    for iteration in range(1, args.runs + 1):
        for case_name in cases:
            row = run_single_iteration(
                base_url=args.base_url,
                token=token,
                case_name=case_name,
                messages=loaded_cases[case_name],
                iteration=iteration,
                poll_interval=args.poll_interval,
                wait_timeout=args.wait_timeout,
                request_timeout=args.request_timeout,
            )
            results.append(row)
    finished_at = utc_now_iso()

    docker_logs: Optional[dict[str, Any]] = None
    if args.collect_docker_logs:
        raw_log_dir = Path(args.raw_log_dir) if args.raw_log_dir else (
            Path(args.output_json).parent if args.output_json else None
        )
        docker_logs = collect_docker_logs(
            since_iso=started_at,
            ai_container=args.ai_container,
            core_container=args.core_container,
            raw_log_dir=raw_log_dir,
            prefix=f"{args.mode}-{args.phase}",
        )

    metadata = {
        "startedAt": started_at,
        "finishedAt": finished_at,
        "gitCommit": get_git_short_sha(repo_root),
        "gitBranch": get_git_branch(repo_root),
        "baseUrl": args.base_url.rstrip("/"),
        "mode": args.mode,
        "phase": args.phase,
        "aiEngine": args.mode,
        "aiTimeoutSeconds": args.ai_timeout,
        "ollamaModel": args.ollama_model,
        "ollamaTimeout": args.ollama_timeout,
        "ollamaBaseUrl": args.ollama_base_url,
        "cases": cases,
        "runsPerCase": args.runs,
        "pollIntervalSeconds": args.poll_interval,
        "waitTimeoutSeconds": args.wait_timeout,
    }
    report = build_report(results=results, metadata=metadata, docker_logs=docker_logs)

    if args.output_json:
        out_json = Path(args.output_json)
        out_json.parent.mkdir(parents=True, exist_ok=True)
        out_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    md_text = render_markdown(report)
    if args.output_md:
        out_md = Path(args.output_md)
        out_md.parent.mkdir(parents=True, exist_ok=True)
        out_md.write_text(md_text, encoding="utf-8")

    return report


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=os.environ.get("GATEWAY_BASE_URL", DEFAULT_BASE_URL))
    parser.add_argument("--email", default=DEFAULT_EMAIL)
    parser.add_argument("--password", default=os.environ.get("DEMO_PASSWORD", "SmartSchedule-demo-13"))
    parser.add_argument("--mode", choices=("rule", "hybrid"), default=os.environ.get("AI_ENGINE", "rule"))
    parser.add_argument("--phase", choices=("standard", "cold", "warm"), default="standard")
    parser.add_argument("--cases", default=",".join(DEFAULT_CASES))
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--poll-interval", type=float, default=0.1)
    parser.add_argument("--wait-timeout", type=float, default=90.0)
    parser.add_argument("--request-timeout", type=float, default=15.0)
    parser.add_argument("--ai-timeout", default=os.environ.get("AI_TIMEOUT_SECONDS", "15"))
    parser.add_argument("--ollama-model", default=os.environ.get("OLLAMA_MODEL", "qwen2.5:3b"))
    parser.add_argument("--ollama-timeout", default=os.environ.get("OLLAMA_TIMEOUT", "60"))
    parser.add_argument(
        "--ollama-base-url",
        default=os.environ.get("OLLAMA_BASE_URL", "http://host.docker.internal:11434/v1"),
    )
    parser.add_argument("--collect-docker-logs", action="store_true")
    parser.add_argument("--ai-container", default="smartschedule-ai-1")
    parser.add_argument("--core-container", default="smartschedule-core-1")
    parser.add_argument("--raw-log-dir", default=None)
    parser.add_argument("--output-json", default=None)
    parser.add_argument("--output-md", default=None)
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    try:
        report = run_benchmark(args)
    except (URLError, RuntimeError, ValueError, FileNotFoundError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    print(render_markdown(report))
    summary = report["summary"]
    if summary["outcomeMatched"] != summary["totalRuns"]:
        print("ERROR: Có lượt đo không hoàn tất hoặc sai outcome kỳ vọng.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(errors="backslashreplace")
    raise SystemExit(main())
