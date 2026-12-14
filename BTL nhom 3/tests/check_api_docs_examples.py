"""Validate OpenAPI examples, Markdown contract alignment, Quickstart JSON blocks, and Core /openapi.json."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import sys

from fastapi.testclient import TestClient
from jsonschema import Draft202012Validator, FormatChecker
import yaml

PROJECT_ROOT = Path(__file__).resolve().parents[1]
DOCS_DIR = PROJECT_ROOT / "docs"
OPENAPI_PATH = DOCS_DIR / "api" / "openapi.yaml"
CONTRACT_PATH = DOCS_DIR / "03-api-contract.md"
QUICKSTART_PATH = DOCS_DIR / "15-quickstart-api.md"

EXAMPLE_BLOCK_RE = re.compile(
    r"<!--\s*openapi:\s*(GET|POST|PATCH|DELETE)\s+(\S+)\s+(request|\d{3})\s*-->\s*```json\s*(.*?)\s*```",
    re.DOTALL,
)


def resolve_refs(node, root):
    """Inline local JSON Pointer references for Draft202012Validator."""
    if isinstance(node, dict):
        if "$ref" in node:
            pointer = node["$ref"]
            if not pointer.startswith("#/"):
                raise ValueError(f"Unsupported external $ref: {pointer}")
            target = root
            for part in pointer[2:].split("/"):
                target = target[part]
            return resolve_refs(target, root)
        return {key: resolve_refs(value, root) for key, value in node.items()}
    if isinstance(node, list):
        return [resolve_refs(item, root) for item in node]
    return node


def validate_value(schema, value, spec, label: str) -> None:
    """Validate a single JSON instance against an OpenAPI schema fragment."""
    resolved = resolve_refs(schema, spec)
    validator = Draft202012Validator(resolved, format_checker=FormatChecker())
    errors = sorted(validator.iter_errors(value), key=lambda err: list(err.path))
    if errors:
        first = errors[0]
        raise AssertionError(f"{label}: schema validation failed: {first.message}")


def check_contract_alignment(spec: dict) -> dict:
    """Verify 31 OpenAPI operations (27 live, 4 admin) match 03-api-contract.md."""
    rows: dict[tuple[str, str], set[str]] = {}
    for line in CONTRACT_PATH.read_text(encoding="utf-8").splitlines():
        operation = re.search(r"`(GET|POST|PATCH|DELETE) /api/v1([^\s`]+)`", line)
        if operation and line.startswith("|"):
            columns = line.split("|")
            rows[(operation[1], operation[2])] = set(re.findall(r"`(\d{3})`", " ".join(columns[-3:-1])))

    expected_live = {path: ops for path, ops in spec["paths"].items() if not path.startswith("/admin/")}
    live_count = sum(len(ops) for ops in expected_live.values())
    total_count = sum(len(ops) for ops in spec["paths"].values())
    assert total_count == 31, f"Expected 31 OpenAPI operations, found {total_count}"
    assert live_count == 27, f"Expected 27 live OpenAPI operations, found {live_count}"
    assert len(rows) == 31, f"Expected 31 Markdown contract rows, found {len(rows)}"

    for path, methods in spec["paths"].items():
        for method, op in methods.items():
            key = (method.upper(), path)
            assert key in rows, f"Missing Markdown contract row for {key}"
            assert rows[key] == set(op["responses"]), (key, rows[key], set(op["responses"]))
    print(f"PASS contract alignment: {total_count} total ops ({live_count} live, {total_count - live_count} admin)")
    return expected_live


def check_openapi_examples(spec: dict) -> None:
    """Validate all OpenAPI request/response examples and confirm 2xx + JSON request coverage."""
    validated_count = 0
    for path, methods in spec["paths"].items():
        for method, op in methods.items():
            op_label = f"{method.upper()} {path}"
            req_json = op.get("requestBody", {}).get("content", {}).get("application/json")
            if req_json is not None:
                has_req_ex = "example" in req_json or bool(req_json.get("examples"))
                assert has_req_ex, f"{op_label} requestBody is missing example/examples"
                if "example" in req_json:
                    validate_value(req_json["schema"], req_json["example"], spec, f"{op_label} request")
                    validated_count += 1
                for ex_name, ex_obj in req_json.get("examples", {}).items():
                    validate_value(req_json["schema"], ex_obj["value"], spec, f"{op_label} request.{ex_name}")
                    validated_count += 1

            for status, resp in op.get("responses", {}).items():
                resp_json = resp.get("content", {}).get("application/json")
                if resp_json is None:
                    continue
                if status.startswith("2"):
                    has_resp_ex = "example" in resp_json or bool(resp_json.get("examples"))
                    assert has_resp_ex, f"{op_label} response {status} is missing example/examples"
                if "example" in resp_json:
                    validate_value(resp_json["schema"], resp_json["example"], spec, f"{op_label} {status}")
                    validated_count += 1
                for ex_name, ex_obj in resp_json.get("examples", {}).items():
                    validate_value(
                        resp_json["schema"],
                        ex_obj["value"],
                        spec,
                        f"{op_label} {status}.{ex_name}",
                    )
                    validated_count += 1

    print(f"PASS openapi examples: validated {validated_count} request/response example payloads")


def check_quickstart_examples(spec: dict) -> None:
    """Validate every tagged JSON example block in docs/15-quickstart-api.md against openapi.yaml."""
    content = QUICKSTART_PATH.read_text(encoding="utf-8")
    matches = EXAMPLE_BLOCK_RE.findall(content)
    assert len(matches) >= 10, f"Expected >= 10 tagged JSON blocks in {QUICKSTART_PATH}, found {len(matches)}"

    for index, (method, path, target, raw_json) in enumerate(matches, start=1):
        op = spec["paths"][path][method.lower()]
        payload = json.loads(raw_json)
        if target == "request":
            schema = op["requestBody"]["content"]["application/json"]["schema"]
        else:
            schema = op["responses"][target]["content"]["application/json"]["schema"]
        validate_value(schema, payload, spec, f"Quickstart block #{index} ({method} {path} {target})")

    print(f"PASS quickstart examples: validated {len(matches)} JSON blocks in {QUICKSTART_PATH.name}")


def check_core_live_openapi(spec: dict, expected_live: dict) -> None:
    """Verify Core FastAPI /openapi.json (when supported by local FastAPI) and /docs match docs/api/openapi.yaml."""
    core_dir = PROJECT_ROOT / "services" / "core"
    if str(core_dir) not in sys.path:
        sys.path.insert(0, str(core_dir))
    os.environ.setdefault("JWT_SECRET", "0123456789abcdef0123456789abcdef")

    from app import analysis_runs, auth, calendar, reminders, rooms  # noqa: E402
    from app.main import app  # noqa: E402

    implemented = {
        (route.path.removeprefix("/api/v1"), method.lower())
        for router in (auth.router, rooms.router, analysis_runs.router, reminders.router, calendar.router)
        for route in router.routes
        if route.path.startswith("/api/v1/")
        for method in route.methods
    }
    expected_keys = {(path, method) for path, ops in expected_live.items() for method in ops}
    assert implemented == expected_keys, (implemented ^ expected_keys)

    client = TestClient(app)
    if all(hasattr(route, "path") for route in app.routes):
        app.openapi_schema = None
        openapi_resp = client.get("/openapi.json")
        assert openapi_resp.status_code == 200, openapi_resp.text
        live = openapi_resp.json()
        assert live["paths"] == expected_live, "Live /openapi.json paths do not match non-admin paths in openapi.yaml"
        assert live["components"] == spec["components"], "Live /openapi.json components do not match openapi.yaml"
        assert live["servers"] == spec["servers"], "Live /openapi.json servers do not match openapi.yaml"
        openapi_mode = "live /openapi.json"
    else:
        openapi_mode = "router inventory (local FastAPI wraps routers in _IncludedRouter)"

    docs_resp = client.get("/docs")
    assert docs_resp.status_code == 200
    assert "SwaggerUIBundle" in docs_resp.text
    print(f"PASS Core {openapi_mode} and /docs match openapi.yaml ({len(implemented)} live ops)")


def main() -> None:
    spec = yaml.safe_load(OPENAPI_PATH.read_text(encoding="utf-8"))
    expected_live = check_contract_alignment(spec)
    check_openapi_examples(spec)
    check_quickstart_examples(spec)
    check_core_live_openapi(spec, expected_live)


if __name__ == "__main__":
    main()
