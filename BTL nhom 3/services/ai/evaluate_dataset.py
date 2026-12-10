"""Đánh giá tự động bộ luật tiếng Việt của AI Service trên vn_dataset.json (#64 / T14-A05).

Chạy độc lập 1 lệnh để tái tạo đúng bảng kết quả từng ca, tổng hợp theo 3 nhánh outcome
và tách riêng lỗi phân loại với lỗi trích xuất trường:

    python "BTL nhom 3/services/ai/evaluate_dataset.py"
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Callable, Optional

from pydantic import ValidationError

BASE_DIR = Path(__file__).resolve().parent
if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

from analyzer import analyze_conversation_rule  # noqa: E402
from llm_client import OllamaConfig, analyze_with_ollama  # noqa: E402
from schemas import AnalyzeRequest, AnalyzeResult, InvalidEvidenceError, validate_pair  # noqa: E402

DEFAULT_DATASET = BASE_DIR / "samples" / "vn_dataset.json"
OUTCOME_ORDER = ("scheduled", "needs_clarification", "no_action")
EXTRACTION_FIELDS = ("startsAt", "location", "leadMinutes", "question", "evidenceMessageIds")


def compute_file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def get_git_commit(cwd: Path = BASE_DIR) -> str:
    try:
        proc = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=str(cwd),
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip()
    except OSError:
        pass
    return "unknown"


def extract_fields(result: AnalyzeResult) -> dict[str, Any]:
    reminder = result.reminder
    return {
        "outcome": result.outcome.value,
        "startsAt": reminder.startsAt.isoformat() if reminder is not None else None,
        "leadMinutes": reminder.leadMinutes if reminder is not None else None,
        "location": reminder.location if reminder is not None else None,
        "question": result.question,
        "evidenceMessageIds": [str(uid) for uid in result.evidenceMessageIds],
    }


def _starts_at_matches(expected: AnalyzeResult, actual: AnalyzeResult) -> bool:
    exp_rem = expected.reminder
    act_rem = actual.reminder
    if exp_rem is None and act_rem is None:
        return True
    if exp_rem is None or act_rem is None:
        return False
    return (
        exp_rem.startsAt == act_rem.startsAt
        and exp_rem.startsAt.utcoffset() == act_rem.startsAt.utcoffset()
    )


def compare_case(
    case_id: str,
    case_name: str,
    expected: AnalyzeResult,
    actual: AnalyzeResult | None,
    contract_error: Optional[str] = None,
    analyzer_error: Optional[str] = None,
) -> dict[str, Any]:
    exp_fields = extract_fields(expected)
    act_fields = extract_fields(actual) if actual is not None else None

    valid_output = actual is not None and contract_error is None
    classification_error = valid_output and actual.outcome != expected.outcome
    field_errors: list[str] = []

    # Chỉ tính lỗi trích xuất trường khi outcome đã đúng, để tách bạch 2 nhóm lỗi.
    if valid_output and not classification_error:
        if not _starts_at_matches(expected, actual):
            field_errors.append("startsAt")
        if exp_fields["location"] != act_fields["location"]:
            field_errors.append("location")
        if exp_fields["leadMinutes"] != act_fields["leadMinutes"]:
            field_errors.append("leadMinutes")
        if exp_fields["question"] != act_fields["question"]:
            field_errors.append("question")
        if exp_fields["evidenceMessageIds"] != act_fields["evidenceMessageIds"]:
            field_errors.append("evidenceMessageIds")

    exact_match = (
        valid_output
        and not classification_error
        and len(field_errors) == 0
    )

    return {
        "id": case_id,
        "name": case_name,
        "expected": exp_fields,
        "actual": act_fields,
        "exact_match": exact_match,
        "contract_error": contract_error,
        "analyzer_error": analyzer_error,
        "classification_error": classification_error,
        "field_errors": field_errors,
    }


def evaluate_dataset(
    dataset_path: Path = DEFAULT_DATASET,
    analyzer_fn: Callable[[AnalyzeRequest], AnalyzeResult] = analyze_conversation_rule,
) -> dict[str, Any]:
    raw = json.loads(dataset_path.read_text(encoding="utf-8"))
    cases = raw["cases"]
    dataset_sha256 = compute_file_sha256(dataset_path)

    by_outcome: dict[str, dict[str, int]] = {
        outcome: {
            "total": 0,
            "correct": 0,
            "incorrect": 0,
            "classification_errors": 0,
            "field_error_cases": 0,
            "contract_errors": 0,
            "analyzer_errors": 0,
        }
        for outcome in OUTCOME_ORDER
    }

    classification_error_cases: list[str] = []
    contract_error_cases: list[str] = []
    analyzer_error_cases: list[str] = []
    field_error_cases: list[str] = []
    field_extraction_errors: dict[str, dict[str, Any]] = {
        field: {"count": 0, "cases": []} for field in EXTRACTION_FIELDS
    }

    evaluated_cases: list[dict[str, Any]] = []
    for case in cases:
        req = AnalyzeRequest(**case["request"])
        expected = AnalyzeResult(**case["expected"])
        actual = None
        contract_error = None
        analyzer_error = None
        try:
            actual = AnalyzeResult.model_validate(analyzer_fn(req))
            validate_pair(req, actual)
        except (InvalidEvidenceError, ValidationError) as exc:
            contract_error = str(exc)
        except Exception as exc:  # noqa: BLE001
            analyzer_error = f"{type(exc).__name__}: {exc}"

        row = compare_case(
            case_id=case["id"],
            case_name=case["name"],
            expected=expected,
            actual=actual,
            contract_error=contract_error,
            analyzer_error=analyzer_error,
        )
        evaluated_cases.append(row)

        exp_outcome = expected.outcome.value
        bucket = by_outcome[exp_outcome]
        bucket["total"] += 1

        if row["exact_match"]:
            bucket["correct"] += 1
        else:
            bucket["incorrect"] += 1

        if contract_error is not None:
            bucket["contract_errors"] += 1
            contract_error_cases.append(case["id"])

        if analyzer_error is not None:
            bucket["analyzer_errors"] += 1
            analyzer_error_cases.append(case["id"])

        if row["classification_error"]:
            bucket["classification_errors"] += 1
            classification_error_cases.append(case["id"])
        elif row["field_errors"]:
            bucket["field_error_cases"] += 1
            field_error_cases.append(case["id"])
            for field in row["field_errors"]:
                field_extraction_errors[field]["count"] += 1
                field_extraction_errors[field]["cases"].append(case["id"])

    total_cases = len(evaluated_cases)
    exact_match_cases = sum(1 for c in evaluated_cases if c["exact_match"])
    exact_match_rate = (exact_match_cases / total_cases) if total_cases else 0.0

    return {
        "metadata": {
            "commit": get_git_commit(),
            "dataset_path": str(dataset_path.name),
            "dataset_version": raw.get("version", "unknown"),
            "dataset_sha256": dataset_sha256,
            "dataset_sha256_short": dataset_sha256[:12],
            "total_cases": total_cases,
        },
        "cases": evaluated_cases,
        "summary": {
            "total_cases": total_cases,
            "exact_match_cases": exact_match_cases,
            "exact_match_rate": exact_match_rate,
            "by_outcome": by_outcome,
            "errors": {
                "classification_errors": {
                    "count": len(classification_error_cases),
                    "cases": classification_error_cases,
                },
                "field_extraction_errors": field_extraction_errors,
                "field_error_cases": {
                    "count": len(field_error_cases),
                    "cases": field_error_cases,
                },
                "contract_errors": {
                    "count": len(contract_error_cases),
                    "cases": contract_error_cases,
                },
                "analyzer_errors": {
                    "count": len(analyzer_error_cases),
                    "cases": analyzer_error_cases,
                },
            },
        },
    }


def _fmt_val(value: Any) -> str:
    if value is None:
        return "`null`"
    if isinstance(value, list):
        if not value:
            return "`[]`"
        return ", ".join(f"`{v}`" for v in value)
    text = str(value).replace("|", "\\|")
    return f"`{text}`" if isinstance(value, (int, float)) else text


_MISSING_OUTPUT = object()


def _fmt_pair(exp_val: Any, act_val: Any, is_code: bool = False) -> str:
    def _render(v: Any) -> str:
        if v is None:
            return "`null`"
        if isinstance(v, list):
            if not v:
                return "`[]`"
            return ", ".join(f"`{item}`" for item in v)
        raw_str = str(v).replace("|", "\\|")
        return f"`{raw_str}`" if is_code else raw_str

    if act_val is _MISSING_OUTPUT:
        return f"E: {_render(exp_val)} / A: —"
    if exp_val == act_val:
        return f"E=A: {_render(exp_val)}"
    return f"E: {_render(exp_val)} / A: {_render(act_val)}"


def render_markdown(report: dict[str, Any]) -> str:
    meta = report["metadata"]
    summary = report["summary"]
    by_outcome = summary["by_outcome"]
    errors = summary["errors"]

    lines: list[str] = [
        "# SmartSchedule AI evaluation",
        f"- Engine: `{report.get('engine', 'rule')}`",
        f"- Model: `{report.get('model', 'n/a')}`",
        "",
        "## 1. Thông tin cố định phiên bản",
        f"- **Commit Git:** `{meta['commit']}`",
        f"- **Bộ ca kiểm thử:** `{meta['dataset_path']}` (phiên bản `{meta['dataset_version']}`, SHA-256 rút gọn `{meta['dataset_sha256_short']}`)",
        f"- **Tổng số ca chạy:** `{meta['total_cases']}`",
        "- **Tiêu chí đúng cả ca:** `validate_pair` hợp lệ **và** khớp hoàn toàn cả 6 trường (`outcome`, `startsAt` kèm offset múi giờ, `leadMinutes`, `location`, `question`, `evidenceMessageIds`).",
        "",
        "## 2. Kết quả tổng hợp theo 3 nhánh `outcome`",
        "",
        "| Nhánh `outcome` | Số ca đúng | Tổng số ca | Tỷ lệ đúng | Lỗi phân loại (`outcome`) | Ca lỗi trích xuất trường |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]

    sum_correct = 0
    sum_total = 0
    sum_cls_err = 0
    sum_field_err_cases = 0
    for outcome in OUTCOME_ORDER:
        b = by_outcome[outcome]
        rate = (b["correct"] / b["total"] * 100.0) if b["total"] else 0.0
        sum_correct += b["correct"]
        sum_total += b["total"]
        sum_cls_err += b["classification_errors"]
        sum_field_err_cases += b["field_error_cases"]
        lines.append(
            f"| `{outcome}` | {b['correct']} | {b['total']} | {rate:.1f}% | "
            f"{b['classification_errors']} | {b['field_error_cases']} |"
        )

    total_rate = (sum_correct / sum_total * 100.0) if sum_total else 0.0
    lines.append(
        f"| **Tổng cộng** | **{sum_correct}** | **{sum_total}** | **{total_rate:.1f}%** | "
        f"**{sum_cls_err}** | **{sum_field_err_cases}** |"
    )

    lines.extend(
        [
            "",
            "## 3. Phân loại lỗi (tách lỗi phân loại và lỗi trích xuất trường)",
            "",
            "| Nhóm / Trường lỗi | Số lượng | Danh sách mã ca |",
            "| --- | ---: | --- |",
            f"| Lỗi phân loại (`outcome`) | {errors['classification_errors']['count']} | "
            f"{', '.join(errors['classification_errors']['cases']) or '—'} |",
        ]
    )

    for field in EXTRACTION_FIELDS:
        info = errors["field_extraction_errors"][field]
        lines.append(
            f"| Lỗi trích xuất `{field}` | {info['count']} | "
            f"{', '.join(info['cases']) or '—'} |"
        )

    lines.append(
        f"| Lỗi hợp đồng (`validate_pair`) | {errors['contract_errors']['count']} | "
        f"{', '.join(errors['contract_errors']['cases']) or '—'} |"
    )

    lines.append(
        f"| Lỗi chạy bộ phân tích | {errors['analyzer_errors']['count']} | "
        f"{', '.join(errors['analyzer_errors']['cases']) or '—'} |"
    )

    lines.extend(
        [
            "",
            "## 4. Bảng chi tiết từng ca (`Expected` / `Actual` đủ 6 trường)",
            "",
            "| Mã ca | `outcome` | `startsAt` | `leadMinutes` | `location` | `question` | `evidenceMessageIds` | Kết quả |",
            "| --- | --- | --- | --- | --- | --- | --- | --- |",
        ]
    )

    for case in report["cases"]:
        exp = case["expected"]
        act = case["actual"]
        if act is None:
            act = dict.fromkeys(exp, _MISSING_OUTPUT)
        if case["exact_match"]:
            status = "Đúng"
        else:
            reasons: list[str] = []
            if case["contract_error"]:
                reasons.append("contract")
            if case["analyzer_error"]:
                reasons.append("analyzer")
            if case["classification_error"]:
                reasons.append("outcome")
            reasons.extend(case["field_errors"])
            status = "Sai (" + ", ".join(reasons) + ")"

        lines.append(
            f"| `{case['id']}` | "
            f"{_fmt_pair(exp['outcome'], act['outcome'], is_code=True)} | "
            f"{_fmt_pair(exp['startsAt'], act['startsAt'], is_code=True)} | "
            f"{_fmt_pair(exp['leadMinutes'], act['leadMinutes'], is_code=True)} | "
            f"{_fmt_pair(exp['location'], act['location'])} | "
            f"{_fmt_pair(exp['question'], act['question'])} | "
            f"{_fmt_pair(exp['evidenceMessageIds'], act['evidenceMessageIds'])} | "
            f"{status} |"
        )

    lines.extend(
        [
            "",
            "> **Lưu ý phương pháp:** Kết quả trên đo trực tiếp trên bộ 17 ca mẫu chuẩn hóa (`vn_dataset.json`, dùng ngày tuyệt đối `dd/mm/yyyy` và văn phong chuẩn hóa của dự án). Không suy rộng tỷ lệ đúng trên bộ 17 ca này thành độ chính xác cho mọi hội thoại tiếng Việt tự nhiên ngoài tập mẫu.",
        ]
    )
    return "\n".join(lines)


def main() -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(
        description="Đánh giá bộ luật tiếng Việt của AI Service trên vn_dataset.json (#64)."
    )
    parser.add_argument(
        "--dataset",
        type=Path,
        default=DEFAULT_DATASET,
        help="Đường dẫn tới file bộ ca chuẩn hóa (mặc định: samples/vn_dataset.json).",
    )
    parser.add_argument(
        "--format",
        choices=("markdown", "json"),
        default="markdown",
        help="Định dạng đầu ra (mặc định: markdown).",
    )
    parser.add_argument(
        "--strict",
        action="store_true",
        help="Trả mã thoát 1 nếu có ít nhất 1 ca không khớp hoàn toàn.",
    )
    parser.add_argument(
        "--engine",
        choices=("rule", "ollama"),
        default="rule",
        help="Use the rule baseline or call Ollama directly with fallback disabled.",
    )
    args = parser.parse_args()

    if args.engine == "ollama":
        report = evaluate_dataset(args.dataset, analyzer_fn=analyze_with_ollama)
        report["engine"] = "ollama"
        report["model"] = OllamaConfig.from_env().model
    else:
        report = evaluate_dataset(args.dataset)
        report["engine"] = "rule"
    if args.format == "json":
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print(render_markdown(report))

    if args.strict and report["summary"]["exact_match_cases"] != report["summary"]["total_cases"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
