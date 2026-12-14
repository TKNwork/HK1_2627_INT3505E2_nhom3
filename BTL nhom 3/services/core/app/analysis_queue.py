"""Durable work queue for analysis runs (issue #47 · T14-C02).

The ``analysis_runs`` row committed by ``POST /groups/{groupId}/analysis-runs`` *is* the
queue entry: there is no second "enqueue" step that could be lost between saving the run
and starting work. Workers pick runs with one atomic ``UPDATE ... FOR UPDATE SKIP LOCKED``
statement, which moves ``queued`` to ``processing`` and stamps a fresh ``claim_token``
plus a lease (``claim_expires_at``). A worker that crashes leaves an expired lease that a
later poll reclaims (bounded by ``ANALYSIS_MAX_ATTEMPTS``); exhausted runs end ``failed``.

Three different duplicates are prevented at three layers:

* duplicate *runs*  -> ``UNIQUE(requested_by, group_id, idempotency_key)`` in the POST;
* duplicate *claims* -> the atomic claim UPDATE (one active ``claim_token`` per run);
* duplicate *business results* -> :func:`finish_claimed_run` locks the run ``FOR UPDATE``,
  ignores runs that are already terminal, rejects stale claim tokens, and runs the
  result writer inside that single transaction (``reminders.analysis_run_id`` is UNIQUE
  as a last line of defence).

Calling AI and persisting its result is C03 (#48). This module only exposes the hand-off:
:func:`register_processor` receives a callable ``processor(claimed_run) -> apply`` that
does the slow work *outside* any DB transaction and returns ``apply(connection, locked_row)``
which must write side effects and move the run to ``completed``/``failed``. Without a
registered processor the dispatcher is not started and runs stay durably ``queued``.
"""

import logging
import os
import threading
from typing import Any, Callable, Optional

from . import database

logger = logging.getLogger(__name__)

TERMINAL_STATUSES = ("completed", "failed")
LEASE_SECONDS = int(os.environ.get("ANALYSIS_LEASE_SECONDS", "120"))
MAX_ATTEMPTS = int(os.environ.get("ANALYSIS_MAX_ATTEMPTS", "3"))
POLL_SECONDS = float(os.environ.get("ANALYSIS_POLL_SECONDS", "2"))
EXHAUSTED_ERROR_CODE = "ANALYSIS_TIMEOUT"
PROCESSING_ERROR_CODE = "ANALYSIS_PROCESSING_ERROR"

ClaimedRun = dict
Apply = Callable[[Any, dict], None]
Processor = Callable[[ClaimedRun], Apply]

CLAIM_SQL = """
WITH candidate AS (
    SELECT id FROM analysis_runs
    WHERE status = 'queued'
       OR (status = 'processing' AND claim_expires_at <= now() AND attempt_count < %(max_attempts)s)
    ORDER BY created_at, id
    LIMIT 1
    FOR UPDATE SKIP LOCKED
)
UPDATE analysis_runs r
SET status = 'processing',
    claim_token = gen_random_uuid(),
    claim_expires_at = now() + %(lease_seconds)s * interval '1 second',
    attempt_count = r.attempt_count + 1,
    updated_at = now()
FROM candidate
WHERE r.id = candidate.id
RETURNING r.id, r.group_id, r.requested_by, r.trigger_message_id, r.focus_message_id,
          r.request_payload, r.claim_token, r.claim_expires_at, r.attempt_count, r.request_id
"""


def claim_next_run(connection, *, lease_seconds=None, max_attempts=None) -> Optional[ClaimedRun]:
    """Atomically claim one runnable run and commit the claim before returning it."""
    with connection.transaction():
        return connection.execute(CLAIM_SQL, {
            "lease_seconds": LEASE_SECONDS if lease_seconds is None else lease_seconds,
            "max_attempts": MAX_ATTEMPTS if max_attempts is None else max_attempts,
        }).fetchone()


def expire_exhausted_runs(connection, *, max_attempts=None) -> list:
    """End runs whose lease expired after the last allowed attempt, so none stays processing."""
    with connection.transaction():
        rows = connection.execute(
            """UPDATE analysis_runs SET status = 'failed', error_code = %s, updated_at = now()
               WHERE status = 'processing' AND claim_expires_at <= now() AND attempt_count >= %s
               RETURNING id""",
            (EXHAUSTED_ERROR_CODE, MAX_ATTEMPTS if max_attempts is None else max_attempts),
        ).fetchall()
    for row in rows:
        logger.warning("analysis run %s failed: lease expired after max attempts", row["id"])
    return [row["id"] for row in rows]


def finish_claimed_run(connection, run_id, claim_token, apply: Apply) -> str:
    """Run ``apply`` once, fenced by the claim token, inside one transaction.

    Returns ``applied``, ``already_terminal`` (another attempt already finished: nothing is
    written again), ``lost_claim`` (lease was taken over by a newer claim) or ``missing``.
    """
    with connection.transaction():
        # Room deletion takes the group lock before deleting its runs.
        group = connection.execute(
            """SELECT g.id FROM groups g JOIN analysis_runs r ON r.group_id = g.id
               WHERE r.id = %s FOR UPDATE OF g""", (run_id,),
        ).fetchone()
        if group is None:
            return "missing"
        row = connection.execute(
            "SELECT * FROM analysis_runs WHERE id = %s FOR UPDATE", (run_id,)
        ).fetchone()
        if row is None:
            return "missing"
        if row["status"] in TERMINAL_STATUSES:
            return "already_terminal"
        if row["status"] != "processing" or row["claim_token"] != claim_token:
            return "lost_claim"
        apply(connection, row)
        status = connection.execute(
            "SELECT status FROM analysis_runs WHERE id = %s", (run_id,)
        ).fetchone()["status"]
        if status not in TERMINAL_STATUSES:
            raise RuntimeError("apply() must move the analysis run to completed or failed")
    return "applied"


def mark_failed(error_code: str) -> Apply:
    def apply(connection, row):
        connection.execute(
            "UPDATE analysis_runs SET status = 'failed', error_code = %s, updated_at = now() WHERE id = %s",
            (error_code, row["id"]),
        )
    return apply


def process_one(processor: Processor, connect=None) -> Optional[str]:
    """Claim at most one run, process it outside DB locks and finish it. None if idle."""
    connect = connect or database.connect
    with connect() as connection:
        expire_exhausted_runs(connection)
        claimed = claim_next_run(connection)
    if claimed is None:
        return None
    run_id, token = claimed["id"], claimed["claim_token"]
    try:
        apply = processor(claimed)  # slow work (AI call): no transaction or row lock is held here
    except Exception:
        logger.exception("analysis run %s: processor failed", run_id)
        apply = mark_failed(PROCESSING_ERROR_CODE)
    try:
        with connect() as connection:
            return finish_claimed_run(connection, run_id, token, apply)
    except Exception:
        # The result transaction rolled back as a whole; record failure separately.
        logger.error("Result transaction failed runId=%s requestId=%s", run_id, claimed["request_id"])
        with connect() as connection:
            return finish_claimed_run(connection, run_id, token, mark_failed(PROCESSING_ERROR_CODE))


class Dispatcher:
    """Background poller. ``wake()`` is only a latency hint; polling guarantees progress."""

    def __init__(self, processor: Processor, *, connect=None, poll_seconds=None):
        self.processor = processor
        self.connect = connect
        self.poll_seconds = POLL_SECONDS if poll_seconds is None else poll_seconds
        self._wake = threading.Event()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._loop, name="analysis-dispatcher", daemon=True)

    def start(self):
        self._thread.start()
        return self

    def wake(self):
        self._wake.set()

    def stop(self, timeout=10):
        self._stop.set()
        self._wake.set()
        self._thread.join(timeout)

    def _loop(self):
        while not self._stop.is_set():
            try:
                while not self._stop.is_set() and process_one(self.processor, self.connect) is not None:
                    pass
            except Exception:
                logger.exception("analysis dispatcher iteration failed; retrying after poll interval")
            self._wake.wait(self.poll_seconds)
            self._wake.clear()


_processor: Optional[Processor] = None
_dispatcher: Optional[Dispatcher] = None


def register_processor(processor: Optional[Processor]):
    """Hand-off point for C03 (#48)."""
    global _processor
    _processor = processor


def start_dispatcher():
    global _dispatcher
    if _processor is None or os.environ.get("ANALYSIS_WORKER_ENABLED", "true").lower() == "false":
        logger.warning("analysis dispatcher not started: no processor registered (C03 #48); "
                       "accepted runs stay queued in the database")
        return None
    _dispatcher = Dispatcher(_processor).start()
    return _dispatcher


def stop_dispatcher():
    global _dispatcher
    if _dispatcher is not None:
        _dispatcher.stop()
        _dispatcher = None


def notify_new_run():
    """Called after the POST transaction commits; safe no-op when no dispatcher runs."""
    if _dispatcher is not None:
        _dispatcher.wake()
