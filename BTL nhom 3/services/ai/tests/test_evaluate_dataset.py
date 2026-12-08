"""Kiểm thử đơn vị cho script đánh giá evaluate_dataset.py (#64 / T14-A05)."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from uuid import UUID

AI_DIR = Path(__file__).resolve().parents[1]
EVAL_SCRIPT = AI_DIR / "evaluate_dataset.py"
DATASET_PATH = AI_DIR / "samples" / "vn_dataset.json"

sys.path.insert(0, str(AI_DIR))
from analyzer import analyze_conversation  # noqa: E402
from evaluate_dataset import (  # noqa: E402
    EXTRACTION_FIELDS,
    OUTCOME_ORDER,
    evaluate_dataset,
    render_markdown,
)
from schemas import AnalyzeRequest, AnalyzeResult, InvalidEvidenceError, Outcome, ReminderDraft  # noqa: E402


def test_evaluate_dataset_sums_match_total_17_cases():
    """Tổng 3 nhánh outcome phải khớp tổng số ca chạy (17 ca) và cộng được từ bảng từng ca."""
    report = evaluate_dataset(DATASET_PATH)

    meta = report["metadata"]
    summary = report["summary"]
    by_outcome = summary["by_outcome"]

    assert meta["dataset_version"] == "1.0"
    assert len(meta["dataset_sha256"]) == 64
    assert meta["total_cases"] == 17
    assert len(report["cases"]) == 17

    assert sum(by_outcome[o]["total"] for o in OUTCOME_ORDER) == summary["total_cases"] == 17
    assert sum(by_outcome[o]["correct"] for o in OUTCOME_ORDER) == summary["exact_match_cases"]
    assert by_outcome["scheduled"]["total"] == 9
    assert by_outcome["needs_clarification"]["total"] == 6
    assert by_outcome["no_action"]["total"] == 2

    # Đối chiếu lại trực tiếp từ bảng từng ca.
    recounted_correct = sum(1 for c in report["cases"] if c["exact_match"])
    assert recounted_correct == summary["exact_match_cases"] == 17
    assert summary["errors"]["classification_errors"]["count"] == 0
    assert summary["errors"]["contract_errors"]["count"] == 0
    for field in EXTRACTION_FIELDS:
        assert summary["errors"]["field_extraction_errors"][field]["count"] == 0


def test_evaluate_dataset_separates_classification_and_field_extraction_errors():
    """Tách bạch lỗi phân loại outcome và lỗi trích xuất từng trường (startsAt, location, leadMinutes, evidenceMessageIds)."""
    def faulty_analyzer(req: AnalyzeRequest) -> AnalyzeResult:
        res = analyze_conversation(req)
        # AI-01: cố tình lệch nhánh outcome -> tính vào lỗi phân loại, không cộng chồng lỗi trích xuất.
        if str(req.triggerMessageId) == "11000000-0000-4000-8000-000000000004":
            return AnalyzeResult(
                outcome=Outcome.no_action,
                evidenceMessageIds=[],
                reminder=None,
                question=None,
            )
        # AI-05: đúng outcome=scheduled nhưng sai location và leadMinutes.
        if str(req.triggerMessageId) == "05000000-0000-4000-8000-000000000004":
            assert res.reminder is not None
            return AnalyzeResult(
                outcome=Outcome.scheduled,
                evidenceMessageIds=res.evidenceMessageIds,
                reminder=ReminderDraft(
                    title=res.reminder.title,
                    startsAt=res.reminder.startsAt,
                    timezone=res.reminder.timezone,
                    leadMinutes=None,
                    location="Phòng B",
                ),
                question=None,
            )
        # AI-02: đúng outcome=needs_clarification nhưng sai evidenceMessageIds và question.
        if str(req.triggerMessageId) == "22000000-0000-4000-8000-000000000003":
            return AnalyzeResult(
                outcome=Outcome.needs_clarification,
                evidenceMessageIds=[UUID("22000000-0000-4000-8000-000000000001")],
                reminder=None,
                question="Hỏi khác mẫu?",
            )
        return res

    report = evaluate_dataset(DATASET_PATH, analyzer_fn=faulty_analyzer)
    summary = report["summary"]
    errors = summary["errors"]

    assert summary["total_cases"] == 17
    assert summary["exact_match_cases"] == 14
    assert sum(summary["by_outcome"][o]["total"] for o in OUTCOME_ORDER) == 17

    # Lỗi phân loại chỉ ghi nhận AI-01.
    assert errors["classification_errors"] == {"count": 1, "cases": ["AI-01"]}
    assert summary["by_outcome"]["scheduled"]["classification_errors"] == 1

    # Lỗi trích xuất trường chỉ ghi nhận trên ca đúng outcome (AI-05 và AI-02).
    assert errors["field_error_cases"] == {"count": 2, "cases": ["AI-02", "AI-05"]}
    assert errors["field_extraction_errors"]["location"] == {"count": 1, "cases": ["AI-05"]}
    assert errors["field_extraction_errors"]["leadMinutes"] == {"count": 1, "cases": ["AI-05"]}
    assert errors["field_extraction_errors"]["startsAt"] == {"count": 0, "cases": []}
    assert errors["field_extraction_errors"]["question"] == {"count": 1, "cases": ["AI-02"]}
    assert errors["field_extraction_errors"]["evidenceMessageIds"] == {
        "count": 1,
        "cases": ["AI-02"],
    }

    md = render_markdown(report)
    assert "Sai (outcome)" in md
    assert "Sai (location, leadMinutes)" in md
    assert "Sai (question, evidenceMessageIds)" in md


def test_evaluate_dataset_cli_markdown_and_json():
    """Script chạy độc lập từ CLI in ra đầy đủ Markdown và JSON hợp lệ."""
    proc_md = subprocess.run(
        [sys.executable, str(EVAL_SCRIPT), "--strict"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert proc_md.returncode == 0, proc_md.stderr
    assert "Tổng cộng" in proc_md.stdout
    assert "Lỗi phân loại (`outcome`)" in proc_md.stdout
    assert "Không suy rộng tỷ lệ" in proc_md.stdout
    for idx in range(1, 18):
        assert f"`AI-{idx:02d}`" in proc_md.stdout

    proc_json = subprocess.run(
        [sys.executable, str(EVAL_SCRIPT), "--format", "json"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert proc_json.returncode == 0, proc_json.stderr
    parsed = json.loads(proc_json.stdout)
    assert parsed["metadata"]["total_cases"] == 17
    assert parsed["summary"]["exact_match_cases"] == 17

def test_runtime_and_contract_errors_do_not_stop_evaluation():
    def failing_analyzer(request):
        if request.triggerMessageId == UUID("11000000-0000-4000-8000-000000000004"):
            raise InvalidEvidenceError("unknown evidence")
        if request.triggerMessageId == UUID("22000000-0000-4000-8000-000000000003"):
            raise RuntimeError("service unavailable")
        return analyze_conversation(request)

    report = evaluate_dataset(DATASET_PATH, analyzer_fn=failing_analyzer)
    summary = report["summary"]
    assert summary["total_cases"] == 17
    assert summary["exact_match_cases"] == 15
    assert summary["errors"]["contract_errors"] == {"count": 1, "cases": ["AI-01"]}
    assert summary["errors"]["analyzer_errors"] == {"count": 1, "cases": ["AI-02"]}
    assert summary["errors"]["classification_errors"]["count"] == 0
    assert report["cases"][0]["actual"] is None
    assert report["cases"][-1]["exact_match"]
    markdown = render_markdown(report)
    assert "Sai (contract)" in markdown
    assert "Sai (analyzer)" in markdown
    assert " / A: —" in markdown


def test_external_dataset_keeps_analyzer_commit(tmp_path):
    external = tmp_path / DATASET_PATH.name
    external.write_bytes(DATASET_PATH.read_bytes())
    assert evaluate_dataset(external)["metadata"] == evaluate_dataset()["metadata"]
