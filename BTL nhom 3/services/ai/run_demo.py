"""Chạy riêng ca hội thoại mẫu qua AI analyzer và lưu kết quả demo (W13-14, #60)."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Optional

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from analyzer import analyze_conversation  # noqa: E402
from schemas import AnalyzeRequest, validate_pair  # noqa: E402

DEFAULT_DATASET = BASE_DIR / "samples" / "vn_dataset.json"
DEFAULT_INPUT = BASE_DIR / "samples" / "resolved.request.json"
DEFAULT_OUTPUT = BASE_DIR / "outputs" / "resolved.result.json"


def load_dataset(dataset_path: Path = DEFAULT_DATASET) -> list[dict]:
    data = json.loads(dataset_path.read_text(encoding="utf-8"))
    return data["cases"]


def run_request(raw: dict, output_path: Path) -> dict:
    request = AnalyzeRequest(**raw)
    result = analyze_conversation(request)
    validate_pair(request, result)

    payload = result.model_dump(mode="json")
    # Giữ output gọn giống mẫu hợp đồng khi không có địa điểm.
    if payload.get("reminder") is not None and payload["reminder"].get("location") is None:
        payload["reminder"].pop("location", None)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    return payload


def run_case(input_path: Path, output_path: Path) -> dict:
    raw = json.loads(input_path.read_text(encoding="utf-8"))
    return run_request(raw, output_path)


def run_dataset_case(
    case_id: str,
    dataset_path: Path = DEFAULT_DATASET,
    output_path: Optional[Path] = None,
) -> tuple[dict, Path]:
    cases = load_dataset(dataset_path)
    target = next((c for c in cases if c["id"].upper() == case_id.upper()), None)
    if target is None:
        valid_ids = ", ".join(c["id"] for c in cases)
        raise KeyError(f"Không tìm thấy mã ca '{case_id}'. Các mã hợp lệ: {valid_ids}")

    resolved_output = output_path or (BASE_DIR / "outputs" / f"{target['id'].lower()}.result.json")
    payload = run_request(target["request"], resolved_output)
    return payload, resolved_output


def format_case_list(cases: list[dict]) -> str:
    lines = [f"Danh sách {len(cases)} ca trong bộ dữ liệu tiếng Việt:"]
    for case in cases:
        outcome = case["expected"]["outcome"]
        note = " [needsBusinessDecisionA03]" if case.get("needsBusinessDecisionA03") else ""
        lines.append(f"  {case['id']}  [{outcome:<19}]  {case['name']}{note}")
    return "\n".join(lines)


def main() -> None:
    if not sys.stdout.isatty():
        sys.stdout.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(
        description="Chạy phân tích hội thoại AI và lưu kết quả JSON phục vụ demo."
    )
    parser.add_argument(
        "--input",
        type=Path,
        default=DEFAULT_INPUT,
        help="Đường dẫn file JSON đầu vào (AnalyzeRequest).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Đường dẫn file JSON đầu ra (AnalyzeResult).",
    )
    parser.add_argument(
        "--dataset",
        type=Path,
        default=DEFAULT_DATASET,
        help="Đường dẫn bộ dữ liệu hội thoại tiếng Việt (vn_dataset.json).",
    )
    parser.add_argument(
        "--list-cases",
        action="store_true",
        help="Liệt kê toàn bộ mã ca trong bộ dữ liệu và thoát.",
    )
    parser.add_argument(
        "--case",
        type=str,
        default=None,
        help="Chạy một ca cụ thể theo mã (ví dụ: AI-04) từ bộ dữ liệu.",
    )
    args = parser.parse_args()

    if args.list_cases:
        cases = load_dataset(args.dataset)
        print(format_case_list(cases))
        return

    if args.case:
        try:
            payload, out_path = run_dataset_case(args.case, args.dataset, args.output)
        except KeyError as exc:
            parser.error(str(exc))
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        print(f"\nĐã lưu kết quả demo ({args.case.upper()}) tại: {out_path}")
        return

    out_path = args.output or DEFAULT_OUTPUT
    payload = run_case(args.input, out_path)
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    print(f"\nĐã lưu kết quả demo tại: {out_path}")


if __name__ == "__main__":
    main()
