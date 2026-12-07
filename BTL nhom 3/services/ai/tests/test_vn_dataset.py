import json
import re
import subprocess
import sys
from pathlib import Path
from uuid import UUID

import pytest

AI_DIR = Path(__file__).resolve().parents[1]
SAMPLES = AI_DIR / "samples"
DATASET_PATH = SAMPLES / "vn_dataset.json"
RUN_DEMO = AI_DIR / "run_demo.py"

sys.path.insert(0, str(AI_DIR))
from schemas import AnalyzeRequest, AnalyzeResult, Outcome, validate_pair  # noqa: E402

_ABSOLUTE_DATE_RE = re.compile(r"\b\d{2}/\d{2}/\d{4}\b")
_RELATIVE_DATE_RE = re.compile(
    r"\b(hôm\s+nay|ngày\s+mai|hôm\s+qua|tuần\s+sau|thứ\s+[2-7]|chủ\s+nhật)\b",
    re.IGNORECASE,
)


def _load_dataset() -> dict:
    return json.loads(DATASET_PATH.read_text(encoding="utf-8"))


def _load_cases() -> list[dict]:
    return _load_dataset()["cases"]


def _load_sample(name: str) -> dict:
    return json.loads((SAMPLES / name).read_text(encoding="utf-8"))


def test_dataset_has_17_unique_cases_covering_all_outcomes():
    cases = _load_cases()
    assert len(cases) == 17

    ids = [c["id"] for c in cases]
    assert ids == [f"AI-{i:02d}" for i in range(1, 18)]

    outcomes = {c["expected"]["outcome"] for c in cases}
    assert outcomes == {
        Outcome.scheduled.value,
        Outcome.needs_clarification.value,
        Outcome.no_action.value,
    }


@pytest.mark.parametrize("case", _load_cases(), ids=lambda c: c["id"])
def test_each_case_validates_against_schema_and_rules(case: dict):
    req = AnalyzeRequest(**case["request"])
    res = AnalyzeResult(**case["expected"])
    validate_pair(req, res)

    assert case["category"] == res.outcome.value

    # UUID hợp lệ và seq tăng dần bắt đầu từ 1.
    UUID(str(req.groupId))
    UUID(str(req.triggerMessageId))
    if req.focusMessageId is not None:
        UUID(str(req.focusMessageId))
    seqs = [m.seq for m in req.messages]
    assert seqs == list(range(1, len(req.messages) + 1))
    for msg in req.messages:
        UUID(str(msg.id))

    # Không dùng mốc ngày tương đối mơ hồ; ca có lịch hoặc hỏi lại phải có ngày tuyệt đối dd/mm/yyyy
    # (trừ AI-16 là ca cố tình thiếu ngày để kiểm thử nhánh hỏi lại/no_action ở #62).
    combined_text = " ".join(m.text for m in req.messages)
    assert not _RELATIVE_DATE_RE.search(combined_text)
    if case["id"] == "AI-16":
        assert not _ABSOLUTE_DATE_RE.search(combined_text)
    elif res.outcome in {Outcome.scheduled, Outcome.needs_clarification}:
        assert _ABSOLUTE_DATE_RE.search(combined_text)


def test_special_a02_a03_cases_metadata_and_contract():
    cases_by_id = {c["id"]: c for c in _load_cases()}

    # AI-05: đổi giờ và kế thừa đủ ngày, location, leadMinutes.
    ai_05_reminder = cases_by_id["AI-05"]["expected"]["reminder"]
    assert ai_05_reminder["startsAt"] == "2026-12-08T10:00:00+07:00"
    assert ai_05_reminder["location"] == "Phòng A"
    assert ai_05_reminder["leadMinutes"] == 15

    # Các ca cần chốt quy tắc nghiệp vụ ở #62 (A03).
    for cid in ("AI-10", "AI-13", "AI-16", "AI-17"):
        assert cases_by_id[cid].get("needsBusinessDecisionA03") is True

    assert cases_by_id["AI-13"]["expected"]["outcome"] == Outcome.scheduled.value

    # AI-14: nêu nhắc trước ngay trong tin gọi @ai.
    ai_14 = cases_by_id["AI-14"]
    assert ai_14["expected"]["outcome"] == Outcome.scheduled.value
    assert ai_14["expected"]["reminder"]["leadMinutes"] == 15
    trigger_id = ai_14["request"]["triggerMessageId"]
    trigger_msg = next(m for m in ai_14["request"]["messages"] if m["id"] == trigger_id)
    assert "nhắc trước 15 phút" in trigger_msg["text"].lower()

    # AI-15: chốt sau tin ngoài lề chứa giờ khác (19h30), vẫn giữ 10h ngày 14/12 tại Phòng A.
    ai_15_reminder = cases_by_id["AI-15"]["expected"]["reminder"]
    assert ai_15_reminder["startsAt"] == "2026-12-14T10:00:00+07:00"
    assert ai_15_reminder["location"] == "Phòng A"


@pytest.mark.parametrize(
    ("case_id", "evidence_seqs"),
    [("AI-05", [1, 3]), ("AI-14", [2, 3]), ("AI-15", [1, 3])],
)
def test_expected_evidence_includes_inherited_details(case_id, evidence_seqs):
    case = next(case for case in _load_cases() if case["id"] == case_id)
    ids_by_seq = {msg["seq"]: msg["id"] for msg in case["request"]["messages"]}
    assert case["expected"]["evidenceMessageIds"] == [ids_by_seq[seq] for seq in evidence_seqs]


def test_ai01_and_ai02_match_week13_samples_100_percent():
    cases_by_id = {c["id"]: c for c in _load_cases()}

    assert cases_by_id["AI-01"]["request"] == _load_sample("resolved.request.json")
    assert cases_by_id["AI-01"]["expected"] == _load_sample("resolved.response.json")

    assert cases_by_id["AI-02"]["request"] == _load_sample("clarify.request.json")
    assert cases_by_id["AI-02"]["expected"] == _load_sample("clarify.response.json")


def test_run_demo_cli_list_cases():
    proc = subprocess.run(
        [sys.executable, str(RUN_DEMO), "--list-cases"],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    for idx in range(1, 18):
        assert f"AI-{idx:02d}" in proc.stdout


def test_run_demo_cli_single_case(tmp_path: Path):
    out_file = tmp_path / "ai-04.result.json"
    proc = subprocess.run(
        [sys.executable, str(RUN_DEMO), "--case", "AI-04", "--output", str(out_file)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert out_file.exists()

    cases_by_id = {c["id"]: c for c in _load_cases()}
    req = AnalyzeRequest(**cases_by_id["AI-04"]["request"])
    res = AnalyzeResult(**json.loads(out_file.read_text(encoding="utf-8")))
    validate_pair(req, res)


def test_run_demo_cli_legacy_input_output_still_works(tmp_path: Path):
    out_file = tmp_path / "resolved.result.json"
    proc = subprocess.run(
        [
            sys.executable,
            str(RUN_DEMO),
            "--input",
            str(SAMPLES / "resolved.request.json"),
            "--output",
            str(out_file),
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    assert out_file.exists()

    written = json.loads(out_file.read_text(encoding="utf-8"))
    assert written == _load_sample("resolved.response.json")
