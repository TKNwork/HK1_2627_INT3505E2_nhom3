"""So sánh 3 phiên bản AI Service trên vn_dataset.json (17 ca) và eval_realworld.json (25 ca).

  1. rule               : analyzer.analyze_conversation_rule (chạy trực tiếp, không context_builder)
  2. qwen2.5:3b         : Ollama, model gốc
  3. smartschedule-qwen : Ollama, bản LoRA

Bản LLM đi đúng đường production: build_context -> analyze_with_ollama (-> validate_pair bên trong).
Với eval_realworld.json truyền `reference_now = referenceNow` của từng ca vào build_context.
Dùng lại `compare_case` của evaluate_dataset.py để tiêu chí exact_match đúng chuẩn dự án.

Chạy:  python benchmark_3way.py [--timeout 180] [--json-out ket_qua.json]
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Optional

HERE = Path(__file__).resolve().parent
AI_DIR = HERE.parent
sys.path.insert(0, str(AI_DIR))

from analyzer import analyze_conversation_rule  # noqa: E402
from context_builder import build_context  # noqa: E402
from evaluate_dataset import compare_case  # noqa: E402
from llm_client import OllamaConfig, analyze_with_ollama  # noqa: E402
from schemas import AnalyzeRequest, AnalyzeResult, validate_pair  # noqa: E402

DATASETS = [("vn_dataset (17 ca chuẩn)", AI_DIR / "samples" / "vn_dataset.json"),
            ("eval_realworld (25 ca đời thực)", HERE / "eval_realworld.json")]
VERSIONS = [("rule", None), ("qwen2.5:3b", "qwen2.5:3b"), ("smartschedule-qwen", "smartschedule-qwen")]
KNOWN_BUGS = {"AI-16": "bịa ngày (thiếu ngày)", "AI-17": "bịa giờ (thiếu giờ)", "AI-13": "thừa leadMinutes"}
CORE_FIELDS = ("startsAt", "location", "leadMinutes")


def make_runner(model: Optional[str], timeout: float) -> Callable[[AnalyzeRequest, dict], AnalyzeResult]:
    if model is None:
        return lambda req, case: analyze_conversation_rule(req)
    cfg = OllamaConfig(model=model, timeout=timeout)

    def run(req: AnalyzeRequest, case: dict) -> AnalyzeResult:
        ref = datetime.fromisoformat(case["referenceNow"]) if case.get("referenceNow") else None
        ctx = build_context(req, reference_now=ref)
        return analyze_with_ollama(req, context=ctx, config=cfg)

    return run


def warm_up(model: str, timeout: float) -> float:
    """1 request mồi (chưa tính vào thống kê) để nạp model vào RAM/VRAM."""
    ids = ["00000000-0000-4000-8000-00000000000%d" % i for i in (1, 2)]
    req = AnalyzeRequest(groupId=ids[0], triggerMessageId=ids[1], timezone="Asia/Ho_Chi_Minh", messages=[
        {"id": ids[0], "seq": 1, "text": "Họp nhóm ngày 20/12/2026 lúc 9h nhé."}, {"id": ids[1], "seq": 2, "text": "@ai xem giúp"}])
    t0 = time.perf_counter()
    try:
        analyze_with_ollama(req, config=OllamaConfig(model=model, timeout=timeout))
    except Exception as exc:  # noqa: BLE001 - chỉ để làm nóng, lỗi parse không quan trọng
        print(f"    (mồi {model}: {type(exc).__name__}: {str(exc)[:80]})")
    return time.perf_counter() - t0


def core_ok(row: dict) -> bool:
    """Đúng outcome và đúng startsAt/location/leadMinutes, bỏ qua câu chữ của question và thứ tự evidence."""
    return (row["actual"] is not None and not row["classification_error"]
            and not any(f in CORE_FIELDS for f in row["field_errors"]))


def run_version(name: str, model: Optional[str], cases: list[dict], timeout: float) -> list[dict]:
    runner = make_runner(model, timeout)
    rows = []
    for case in cases:
        req = AnalyzeRequest(**case["request"])
        expected = AnalyzeResult(**case["expected"])
        actual, contract_err, run_err = None, None, None
        t0 = time.perf_counter()
        try:
            actual = AnalyzeResult.model_validate(runner(req, case))
            validate_pair(req, actual)
        except Exception as exc:  # noqa: BLE001
            run_err = f"{type(exc).__name__}: {str(exc)[:160]}"
        dt = time.perf_counter() - t0
        row = compare_case(case["id"], case["name"], expected, actual, contract_err, run_err)
        row["seconds"] = dt
        row["core_ok"] = core_ok(row)
        rows.append(row)
    return rows


def pct(n: int, d: int) -> str:
    return f"{n}/{d} ({n / d:.0%})" if d else "-"


def short(row: dict) -> str:
    a = row["actual"]
    if a is None:
        return f"LỖI: {row['analyzer_error']}"
    return f"{a['outcome']} startsAt={a['startsAt']} lead={a['leadMinutes']} loc={a['location']}"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--timeout", type=float, default=180.0)
    ap.add_argument("--json-out", type=Path, default=None)
    args = ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    datasets = {n: json.loads(p.read_text(encoding="utf-8"))["cases"] for n, p in DATASETS}
    results: dict[str, dict[str, list[dict]]] = {n: {} for n in datasets}
    for vname, model in VERSIONS:
        print(f"\n>>> {vname}")
        if model:
            print(f"    warm-up: {warm_up(model, args.timeout):.1f}s (không tính vào thống kê)")
        for dname, cases in datasets.items():
            results[dname][vname] = run_version(vname, model, cases, args.timeout)
            print(f"    {dname}: xong {len(cases)} ca")

    print("\n" + "=" * 100 + "\nBẢNG SO SÁNH\n" + "=" * 100)
    hdr = f"{'Bộ đề':<34}{'Phiên bản':<20}{'đúng outcome':<16}{'exact_match':<16}{'core*':<16}{'lỗi chạy':<10}{'TB giây/ca':<10}"
    print(hdr + "\n" + "-" * len(hdr))
    for dname, per in results.items():
        for vname, rows in per.items():
            n = len(rows)
            oc = sum(1 for r in rows if r["actual"] is not None and not r["classification_error"])
            ex = sum(1 for r in rows if r["exact_match"])
            co = sum(1 for r in rows if r["core_ok"])
            er = sum(1 for r in rows if r["actual"] is None)
            avg = sum(r["seconds"] for r in rows) / n
            print(f"{dname:<34}{vname:<20}{pct(oc, n):<16}{pct(ex, n):<16}{pct(co, n):<16}{er:<10}{avg:<10.2f}")
        print()
    print("core* = đúng outcome + startsAt + location + leadMinutes (bỏ qua câu chữ question / thứ tự evidence).")
    print("exact_match = tiêu chí nghiêm của dự án (so khớp nguyên văn cả question và evidenceMessageIds).")

    print("\n" + "=" * 100 + "\n3 LỖI CŨ trên vn_dataset\n" + "=" * 100)
    vn = results[DATASETS[0][0]]
    for cid, why in KNOWN_BUGS.items():
        print(f"\n{cid} - {why}")
        for vname, _ in VERSIONS:
            r = next(x for x in vn[vname] if x["id"] == cid)
            if r["exact_match"]:
                verdict = "ĐÚNG hoàn toàn"
            elif r["core_ok"]:
                verdict = f"đúng lõi, lệch {r['field_errors']}"
            else:
                verdict = "SAI"
            print(f"  {vname:<20}{verdict:<34}{short(r)}")
        r = next(x for x in vn["smartschedule-qwen"] if x["id"] == cid)
        e = r["expected"]
        print(f"  {'(kỳ vọng)':<20}{'':<34}{e['outcome']} startsAt={e['startsAt']} lead={e['leadMinutes']}")
    fixed = all(next(x for x in vn["smartschedule-qwen"] if x["id"] == c)["core_ok"] for c in KNOWN_BUGS)
    print(f"\n=> smartschedule-qwen {'ĐÃ hết' if fixed else 'CHƯA hết'} 3 lỗi cũ (xét lõi outcome/startsAt/leadMinutes).")

    rw = results[DATASETS[1][0]]
    rule = {r["id"]: r for r in rw["rule"]}
    lora = rw["smartschedule-qwen"]
    base = {r["id"]: r for r in rw["qwen2.5:3b"]}
    print("\n" + "=" * 100 + "\nCa mà smartschedule-qwen THẮNG rule (eval_realworld)\n" + "=" * 100)
    wins = [r for r in lora if r["core_ok"] and not rule[r["id"]]["core_ok"]]
    for r in wins:
        print(f"  {r['id']} {r['name']}\n      rule : {short(rule[r['id']])}\n      lora : {short(r)}")
    print(f"  => {len(wins)} ca (theo core*)")
    loses = [r for r in lora if rule[r["id"]]["core_ok"] and not r["core_ok"]]
    print(f"\nCa rule đúng mà smartschedule-qwen sai: {[r['id'] for r in loses] or 'không có'}")
    gains = [r["id"] for r in lora if r["core_ok"] and not base[r["id"]]["core_ok"]]
    print(f"Ca smartschedule-qwen đúng mà qwen2.5:3b gốc sai: {len(gains)} -> {gains}")

    print("\n" + "=" * 100 + "\nCa smartschedule-qwen còn SAI (eval_realworld, theo core*)\n" + "=" * 100)
    wrong = [r for r in lora if not r["core_ok"]]
    for r in wrong:
        e = r["expected"]
        print(f"  {r['id']} {r['name']}\n      kỳ vọng: {e['outcome']} startsAt={e['startsAt']} lead={e['leadMinutes']} loc={e['location']}\n      thực tế: {short(r)}")
    if not wrong:
        print("  (không có)")
    soft = [r for r in lora if r["core_ok"] and not r["exact_match"]]
    print(f"\nĐúng lõi nhưng lệch question/evidence/chi tiết ({len(soft)} ca): "
          + ", ".join(f"{r['id']}[{','.join(r['field_errors'])}]" for r in soft))

    if args.json_out:
        args.json_out.write_text(json.dumps(results, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
        print(f"\nĐã ghi {args.json_out}")


if __name__ == "__main__":
    main()
