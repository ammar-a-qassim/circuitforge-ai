"""In-process simulation job queue (prototype).

Lifecycle follows docs/02: create -> validate -> queue -> run -> persist -> report.
This keeps the interface a Redis-backed queue + isolated worker pool would
expose later (submit / get), but runs jobs on a bounded local thread pool and
keeps results in memory. Not durable, not multi-process.
"""
from __future__ import annotations

import threading
import uuid
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Callable


class QueueFull(RuntimeError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


@dataclass
class Job:
    id: str
    status: str = "queued"  # queued | running | succeeded | failed
    created_at: str = field(default_factory=_now)
    started_at: str | None = None
    finished_at: str | None = None
    error: str | None = None
    result: dict | None = None

    def summary(self) -> dict:
        """Job status without bulky trace arrays."""
        out = {k: getattr(self, k) for k in ("id", "status", "created_at", "started_at",
                                             "finished_at", "error")}
        if self.result:
            out["analysis"] = self.result.get("analysis")
            out["metadata"] = self.result.get("metadata")
            if "values" in self.result:
                out["values"] = self.result["values"]
        return out


class JobQueue:
    def __init__(self, workers: int = 2, max_pending: int = 50, retain: int = 500):
        self._pool = ThreadPoolExecutor(max_workers=workers, thread_name_prefix="cf-sim")
        self._jobs: OrderedDict[str, Job] = OrderedDict()
        self._lock = threading.Lock()
        self.max_pending = max_pending
        self.retain = retain

    def pending(self) -> int:
        with self._lock:
            return sum(j.status in ("queued", "running") for j in self._jobs.values())

    def submit(self, fn: Callable[[], dict]) -> Job:
        with self._lock:
            if sum(j.status in ("queued", "running") for j in self._jobs.values()) >= self.max_pending:
                raise QueueFull(f"queue full ({self.max_pending} pending jobs)")
            job = Job(id=uuid.uuid4().hex)
            self._jobs[job.id] = job
            self._evict()
        self._pool.submit(self._run, job, fn)
        return job

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            return self._jobs.get(job_id)

    def _run(self, job: Job, fn: Callable[[], dict]) -> None:
        job.status, job.started_at = "running", _now()
        try:
            job.result = fn()
            job.status = "succeeded"
        except Exception as e:  # report any engine failure on the job, never crash the worker
            job.error = f"{type(e).__name__}: {e}"
            job.status = "failed"
        finally:
            job.finished_at = _now()

    def _evict(self) -> None:
        # drop the oldest finished jobs beyond the retention limit
        excess = len(self._jobs) - self.retain
        for jid in [k for k, j in self._jobs.items() if j.status in ("succeeded", "failed")][:max(excess, 0)]:
            del self._jobs[jid]
