"""Compare the Gateway contract, repository OpenAPI and Markdown inventory."""
import argparse
import json
from pathlib import Path
import re
from urllib.request import urlopen

import yaml


def check(base):
    docs = Path(__file__).resolve().parents[1] / "docs"
    source = yaml.safe_load((docs / "api/openapi.yaml").read_text(encoding="utf-8"))
    with urlopen(base + "/openapi.json", timeout=10) as response:
        live = json.load(response)
    expected = {path: ops for path, ops in source["paths"].items() if not path.startswith("/admin/")}
    assert sum(map(len, expected.values())) == 27
    assert sum(map(len, source["paths"].values())) == 31
    assert live["paths"] == expected and live["components"] == source["components"]
    assert live["servers"] == source["servers"]
    rows = {}
    for line in (docs / "03-api-contract.md").read_text(encoding="utf-8").splitlines():
        operation = re.search(r"`(GET|POST|PATCH|DELETE) /api/v1([^\s`]+)`", line)
        if operation and line.startswith("|"):
            columns = line.split("|")
            rows[(operation[1], operation[2])] = set(re.findall(r"`(\d{3})`", " ".join(columns[-3:-1])))
    for path, methods in source["paths"].items():
        for method, op in methods.items():
            key = method.upper(), path
            assert rows[key] == set(op["responses"]), (key, rows[key], list(op["responses"]))
            print(*key, op["operationId"], "live" if path in expected else "admin")
    assert len(rows) == 31


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://127.0.0.1:8080")
    check(parser.parse_args().base_url.rstrip("/"))
