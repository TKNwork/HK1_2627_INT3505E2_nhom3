"""Chạy riêng ca hội thoại mẫu qua AI analyzer và lưu kết quả demo (W13-14)."""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from analyzer import analyze_conversation  # noqa: E402
from schemas import AnalyzeRequest, validate_pair  # noqa: E402


def run_case(input_path: Path, output_path: Path) -> dict:
    raw = json.loads(input_path.read_text(encoding="utf-8"))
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


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Chạy phân tích hội thoại AI và lưu kết quả JSON phục vụ demo."
    )
    parser.add_argument(
        "--input",
        type=Path,
        default=BASE_DIR / "samples" / "resolved.request.json",
        help="Đường dẫn file JSON đầu vào (AnalyzeRequest).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=BASE_DIR / "outputs" / "resolved.result.json",
        help="Đường dẫn file JSON đầu ra (AnalyzeResult).",
    )
    args = parser.parse_args()

    payload = run_case(args.input, args.output)
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    print(f"\nĐã lưu kết quả demo tại: {args.output}")


if __name__ == "__main__":
    main()
