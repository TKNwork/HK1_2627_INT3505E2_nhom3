"""Persist a run/reminder, then verify the exact rows after restarting Core.

Run inside the Core environment after migrate/seed. Snapshot is outside the repo.
"""

import argparse
import json
from pathlib import Path
import sys
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "services" / "core"))
from app.database import connect  # noqa: E402


def rows(connection, run_id):
    run = connection.execute("SELECT * FROM analysis_runs WHERE id=%s", (run_id,)).fetchone()
    reminders = connection.execute("SELECT * FROM reminders WHERE analysis_run_id=%s", (run_id,)).fetchall()
    assert run and len(reminders) == 1
    return json.loads(json.dumps({"run": run, "reminder": reminders[0]}, default=str))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("write", "verify"))
    parser.add_argument("--snapshot", required=True, type=Path)
    args = parser.parse_args()
    if args.mode == "write":
        with connect() as connection:
            user = connection.execute("SELECT id FROM users WHERE email='owner@smartschedule.example.com'").fetchone()
            assert user, "Run app.seed first"
            group = connection.execute("""INSERT INTO groups(name,invite_code,last_message_seq)
                VALUES ('Issue 46 persistence probe',%s,1) RETURNING id""", (str(uuid4()),)).fetchone()["id"]
            connection.execute("INSERT INTO memberships(group_id,user_id,role) VALUES (%s,%s,'owner')", (group, user["id"]))
            message = connection.execute("""INSERT INTO messages(group_id,sender_id,text,seq)
                VALUES (%s,%s,'@AI chốt họp ngày 10/12 lúc 10h',1) RETURNING id""", (group, user["id"])).fetchone()["id"]
            run = connection.execute("""INSERT INTO analysis_runs
                (requested_by,group_id,trigger_message_id,idempotency_key,request_payload)
                VALUES (%s,%s,%s,'restart-probe',jsonb_build_object('triggerMessageId',%s::text,'focusMessageId',NULL))
                RETURNING id""", (user["id"], group, message, str(message))).fetchone()["id"]
        # Run is committed before AI work; schedule and terminal result share a transaction.
        with connect() as connection:
            connection.execute("SELECT id FROM analysis_runs WHERE id=%s FOR UPDATE", (run,))
            connection.execute("""INSERT INTO reminders
                (group_id,analysis_run_id,title,starts_at,timezone,lead_minutes)
                VALUES (%s,%s,'Họp nhóm','2026-12-10T10:00:00+07:00','Asia/Ho_Chi_Minh',15)""", (group, run))
            connection.execute("""UPDATE analysis_runs SET status='completed',outcome='scheduled',
                evidence_message_ids=%s,updated_at=now() WHERE id=%s""", ([message], run))
            expected = rows(connection, run)
        args.snapshot.write_text(json.dumps(expected, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"PASS persisted run={run}, reminder={expected['reminder']['id']}")
    else:
        expected = json.loads(args.snapshot.read_text(encoding="utf-8"))
        with connect() as connection:
            assert rows(connection, expected["run"]["id"]) == expected
        print("PASS after Core restart: identical run/reminder IDs and all stored fields")


if __name__ == "__main__":
    main()
