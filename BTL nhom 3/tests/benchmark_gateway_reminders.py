"""Measure the first page of active room reminders via a local Gateway for issue #104."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import csv
from datetime import datetime, timedelta, timezone
from http.client import HTTPConnection, HTTPException
import json
from math import ceil
import os
from pathlib import Path
import platform
import subprocess
from threading import Barrier
from time import perf_counter
from uuid import uuid4


CLIENT_COUNTS = (1, 5, 15)
WARMUP_SECONDS = 5
MEASURE_SECONDS = 15
REQUEST_TIMEOUT_SECONDS = 5
FIXTURE_SIZE = 50
PAGE_SIZE = 20
ROUTE = "/api/v1/groups/{groupId}/reminders?status=active&limit=20"


def create(connection, path, payload, headers=None):
    connection.request(
        "POST", path, json.dumps(payload), {**(headers or {}), "Content-Type": "application/json"}
    )
    response = connection.getresponse()
    body = response.read()
    if response.status != 201:
        raise RuntimeError(f"Fixture setup failed: POST {path} returned HTTP {response.status}")
    return json.loads(body)


def prepare_fixture(port, password):
    with closing(HTTPConnection("127.0.0.1", port, timeout=REQUEST_TIMEOUT_SECONDS)) as conn:
        session = create(conn, "/api/v1/sessions", {
            "email": "owner@smartschedule.example.com",
            "password": password,
        })
        headers = {"Authorization": f"Bearer {session['accessToken']}"}
        group = create(conn, "/api/v1/groups", {"name": f"Load 104 {uuid4().hex[:12]}"}, headers)
        group_id = group["id"]
        reminders = f"/api/v1/groups/{group_id}/reminders"
        start = datetime(2030, 1, 1, tzinfo=timezone.utc)
        for offset in range(FIXTURE_SIZE):
            create(conn, reminders, {
                "title": f"Lịch thử {offset + 1:02d}",
                "startsAt": (start + timedelta(hours=offset)).isoformat(),
                "timezone": "Asia/Ho_Chi_Minh",
                "leadMinutes": 15,
            }, headers)
        path = ROUTE.format(groupId=group_id)
        _, status, result = read_page(conn, path, headers)
        if result != "ok":
            raise RuntimeError(f"Read preflight failed: HTTP {status}, {result}")
        return group_id, path, headers


def read_page(connection, path, headers):
    started = perf_counter()
    try:
        connection.request("GET", path, headers=headers)
        response = connection.getresponse()
        data = response.read()
    except (OSError, HTTPException) as exc:
        connection.close()
        return (perf_counter() - started) * 1000, None, type(exc).__name__

    latency_ms = (perf_counter() - started) * 1000
    if response.status != 200:
        return latency_ms, response.status, f"http_{response.status}"
    try:
        payload = json.loads(data)
    except (ValueError, UnicodeError):
        return latency_ms, response.status, "invalid_json"
    if (
        not isinstance(payload, dict) or not isinstance(payload.get("items"), list)
        or len(payload["items"]) != PAGE_SIZE or not payload.get("nextCursor")
    ):
        return latency_ms, response.status, "unexpected_page"
    return latency_ms, response.status, "ok"


def run_stage(port, path, headers, clients):
    measurement_start = 0.0

    def start_stage():
        nonlocal measurement_start
        measurement_start = perf_counter() + WARMUP_SECONDS

    barrier = Barrier(clients, action=start_stage)

    def worker(_):
        samples = []
        with closing(HTTPConnection("127.0.0.1", port, timeout=REQUEST_TIMEOUT_SECONDS)) as conn:
            barrier.wait()
            deadline = measurement_start + MEASURE_SECONDS
            started = perf_counter()
            while started < deadline:
                sample = read_page(conn, path, headers)
                finished = perf_counter()
                if started >= measurement_start:
                    samples.append((clients, *sample))
                started = finished
        return samples, finished

    with ThreadPoolExecutor(max_workers=clients) as pool:
        results = list(pool.map(worker, range(clients)))

    requests = [sample for samples, _ in results for sample in samples]
    elapsed = max(finished for _, finished in results) - measurement_start
    successful = sorted(row[1] for row in requests if row[3] == "ok")
    errors = Counter(row[3] for row in requests if row[3] != "ok")
    count = len(requests)
    # Nearest-rank percentiles on successful requests only.
    p50 = successful[ceil(len(successful) * 0.50) - 1] if successful else None
    p95 = successful[ceil(len(successful) * 0.95) - 1] if successful else None
    return {
        "clients": clients,
        "elapsed_seconds": round(elapsed, 4),
        "requests": count,
        "successful": len(successful),
        "errors": dict(errors),
        "p50_ms": round(p50, 3) if p50 is not None else None,
        "p95_ms": round(p95, 3) if p95 is not None else None,
        "throughput_requests_per_second": round(count / elapsed, 3),
        "error_rate_percent": round(100 * sum(errors.values()) / count, 5) if count else None,
    }, requests


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=19104, help="Local Gateway port")
    parser.add_argument("--output", type=Path, required=True, help="New results directory")
    args = parser.parse_args()
    password = os.environ.get("DEMO_PASSWORD")
    if not password:
        parser.error("Set DEMO_PASSWORD to the seeded test account password")
    if not 1 <= args.port <= 65535:
        parser.error("Invalid Gateway port")

    args.output.mkdir(parents=True, exist_ok=False)
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    group_id, path, headers = prepare_fixture(args.port, password)
    metadata = {
        "commit": commit,
        "started_at_utc": datetime.now(timezone.utc).isoformat(),
        "route": f"GET {ROUTE}",
        "gateway": f"http://127.0.0.1:{args.port}",
        "fixture": {"group_id": group_id, "active_reminders": FIXTURE_SIZE, "page_size": PAGE_SIZE},
        "warmup_seconds_per_stage": WARMUP_SECONDS,
        "measurement_seconds_per_stage": MEASURE_SECONDS,
        "request_timeout_seconds": REQUEST_TIMEOUT_SECONDS,
        "host": {"platform": platform.platform(), "python": platform.python_version(),
                 "logical_cpus": os.cpu_count()},
        "stages": [],
    }
    with (args.output / "requests.csv").open("w", newline="", encoding="utf-8") as file:
        writer = csv.writer(file)
        writer.writerow(["clients", "latency_ms", "http_status", "result"])
        for clients in CLIENT_COUNTS:
            summary, rows = run_stage(args.port, path, headers, clients)
            writer.writerows((n, f"{ms:.6f}", code, result) for n, ms, code, result in rows)
            metadata["stages"].append(summary)
            print(json.dumps(summary), flush=True)
    (args.output / "summary.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    if any(stage["successful"] == 0 for stage in metadata["stages"]):
        raise SystemExit("At least one stage produced no successful requests")


if __name__ == "__main__":
    main()
