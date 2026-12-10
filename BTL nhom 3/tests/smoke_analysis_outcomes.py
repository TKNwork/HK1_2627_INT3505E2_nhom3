"""Run against a seeded Gateway using the AI service's three synthetic conversations."""
import argparse
import json
import os
from pathlib import Path
import time
from uuid import uuid4

from smoke_analysis_runs import call, connect


def main(base, wait_timeout=20):
    status, _, login = call(base, "POST", "/api/v1/sessions", {
        "email": "owner@smartschedule.example.com", "password": os.environ["DEMO_PASSWORD"],
    })
    assert status == 201
    token = login["accessToken"]
    samples = Path(__file__).resolve().parents[1] / "services/ai/samples"
    for sample, outcome in [("resolved", "scheduled"), ("clarify", "needs_clarification"), ("no_action", "no_action")]:
        conversation = json.loads((samples / f"{sample}.request.json").read_text(encoding="utf-8"))
        _, _, room = call(base, "POST", "/api/v1/groups", {"name": f"Checkpoint {sample}"}, token)
        path = f"/api/v1/groups/{room['id']}"
        ids = []
        for msg in conversation["messages"]:
            status, _, posted = call(base, "POST", path + "/messages", {"text": msg["text"]}, token)
            assert status == 201
            ids.append(posted["id"])
        status, headers, _ = call(base, "POST", path + "/analysis-runs", {"triggerMessageId": ids[-1]},
                                  token, {"Idempotency-Key": str(uuid4())})
        assert status == 202
        deadline = time.monotonic() + wait_timeout
        while True:
            status, _, run = call(base, "GET", headers["Location"], token=token)
            assert status == 200
            if run["status"] in ("completed", "failed") or time.monotonic() >= deadline:
                break
            time.sleep(0.2)
        assert run["status"] == "completed" and run["outcome"] == outcome, run
        assert run["errorCode"] is None and set(run["evidenceMessageIds"]) <= set(ids)
        assert call(base, "GET", headers["Location"], token=token)[2] == run
        with connect() as db:
            reminders = db.execute("SELECT id FROM reminders WHERE group_id=%s", (room["id"],)).fetchall()
            questions = db.execute("SELECT text FROM messages WHERE group_id=%s AND sender_type='ai'",
                                   (room["id"],)).fetchall()
        assert [str(r["id"]) for r in reminders] == ([run["reminderId"]] if run["reminderId"] else [])
        assert [q["text"] for q in questions] == ([run["question"]] if run["question"] else [])
        assert bool(reminders) == (outcome == "scheduled")
        assert bool(questions) == (outcome == "needs_clarification")
        status, _, page = call(base, "GET", path + "/reminders", token=token)
        assert status == 200 and page["nextCursor"] is None
        assert [r["id"] for r in page["items"]] == [str(r["id"]) for r in reminders]
        print(headers["Location"], json.dumps(run, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", required=True)
    parser.add_argument("--wait-timeout", type=float, default=20)
    args = parser.parse_args()
    main(args.base_url.rstrip("/"), args.wait_timeout)
