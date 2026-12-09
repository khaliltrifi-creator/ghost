"""Workflows on the hub (9 Dec 2026, KHA-66): where they are kept, when scheduled ones run, and how a step reaches a
bot, a model or Owner's devices. The engine itself is workflow_engine.py.

Kept in <state>/workflows.json: the workflows, the last runs of each, and when each schedule last fired. A run's
progress goes to every open app as {"type": "workflow.run", "run": ...} on the hub socket.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import re
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Awaitable, Callable

from . import workflow_schedule
from .config import STATE_DIR
from .workflow_engine import Deps, Runner, clean

log = logging.getLogger("groove.workflows")
FILE = STATE_DIR / "workflows.json"
KEEP_RUNS = 10
MAX_WORKFLOWS = 200
TICK_S = 30
BOT_WAIT_S = 60 * 60
OUT_DIR = Path.home() / "Documents" / "Ghost Bot" / "Workflows"
DONE = ("settled", "failed", "cancelled")

_lock = threading.Lock()


def _load() -> dict:
    try:
        data = json.loads(FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    return {"workflows": data.get("workflows") or [], "runs": data.get("runs") or {}, "fired": data.get("fired") or {}}


def _save(data: dict) -> None:
    FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(FILE)


def listing() -> dict:
    data = _load()
    return {"workflows": data["workflows"], "runs": data["runs"]}


def save(raw: dict) -> dict:
    workflow = clean(raw)
    with _lock:
        data = _load()
        others = [w for w in data["workflows"] if w["id"] != workflow["id"]]
        before = next((w for w in data["workflows"] if w["id"] == workflow["id"]), None)
        if before is None and len(others) >= MAX_WORKFLOWS:
            raise ValueError(f"You can keep at most {MAX_WORKFLOWS} workflows.")
        workflow["updated"] = time.time()
        if workflow["active"] and not (before or {}).get("active"):
            data["fired"][workflow["id"]] = time.time()  # turning it on doesn't fire a slot that already passed
        data["workflows"] = [*others, workflow] if before is None else [workflow if w["id"] == workflow["id"] else w
                                                                       for w in data["workflows"]]
        _save(data)
    return workflow


def delete(workflow_id: str) -> bool:
    with _lock:
        data = _load()
        kept = [w for w in data["workflows"] if w["id"] != workflow_id]
        if len(kept) == len(data["workflows"]):
            return False
        data["workflows"] = kept
        data["runs"].pop(workflow_id, None)
        data["fired"].pop(workflow_id, None)
        _save(data)
    return True


def _keep_run(run: dict) -> None:
    with _lock:
        data = _load()
        runs = [r for r in data["runs"].get(run["workflow"], []) if r["id"] != run["id"]]
        data["runs"][run["workflow"]] = [run, *runs][:KEEP_RUNS]
        _save(data)


def last_run(workflow_id: str) -> dict | None:
    runs = _load()["runs"].get(workflow_id) or []
    return runs[0] if runs else None


def _safe(name: str) -> str:
    return re.sub(r"[^\w\- ]+", "", name).strip()[:60] or "Workflow"


async def save_file(name: str, text: str) -> str:
    path = OUT_DIR / f"{_safe(name)} {datetime.now():%Y-%m-%d %H%M}.md"
    await asyncio.to_thread(path.parent.mkdir, parents=True, exist_ok=True)
    await asyncio.to_thread(path.write_text, text, encoding="utf-8")
    return str(path)


def _envelope(task: str) -> str:
    return (f"Message from \N{GEAR} Workflow (@workflow): {task.strip()}\n\n[Ghost Bot workflow: this is one step of "
            "a workflow Owner set up. Do it, then reply once with the result. Your reply goes on to the workflow's next "
            "step, so put only the result in it.]")


async def ask_bot(profile: str, task: str) -> str:
    """Give one bot a task in its own chat and wait for its answer (and a teammate's, after a hand-off)."""
    from . import agent_bridge
    delivery = uuid.uuid4().hex
    record = await asyncio.to_thread(agent_bridge._deliver, profile, _envelope(task), delivery, "workflow")
    job = {"id": delivery[:12], "target": profile, "bot": profile, "delivery": delivery,
           "status": record.get("status") or "queued", "reply": record.get("reply") or ""}
    deadline = time.monotonic() + BOT_WAIT_S
    while job.get("status") not in DONE:
        if time.monotonic() > deadline:
            raise TimeoutError(f"{profile} didn't answer within an hour.")
        await asyncio.sleep(2)
        job = await asyncio.to_thread(agent_bridge.refresh, job)
    if job["status"] != "settled":
        raise RuntimeError(job.get("error") or f"{profile} could not do it ({job['status']}).")
    return str(job.get("reply") or "")


async def think(prompt: str) -> str:
    from .hermes import complete
    return await asyncio.to_thread(complete, "default", "You are one step of an automated workflow. Answer plainly.",
                                   prompt, 180)


class Workflows:
    """The hub's runner, its live runs, and the schedule clock."""

    def __init__(self, send: Callable[[dict], Awaitable[None]], notify: Callable[[str, str], Awaitable[None]]) -> None:
        self._send = send
        self.runner = Runner(Deps(ask_bot=ask_bot, think=think, notify=notify, changed=self._changed,
                                  save_file=save_file))
        self.live: dict[str, dict] = {}
        self._task: asyncio.Task | None = None

    def _changed(self, run: dict) -> None:
        self.live[run["id"]] = run
        snapshot = json.loads(json.dumps(run))
        if run["state"] != "running":
            self.live.pop(run["id"], None)
            _keep_run(snapshot)
        with contextlib.suppress(RuntimeError):
            asyncio.get_running_loop().create_task(self._send({"type": "workflow.run", "run": snapshot}))

    def start_run(self, workflow_id: str, only: str | None = None, reason: str = "manual") -> str:
        workflow = next((w for w in _load()["workflows"] if w["id"] == workflow_id), None)
        if workflow is None:
            raise ValueError("That workflow no longer exists.")
        previous = last_run(workflow_id) if only else None

        async def go() -> None:
            try:
                await self.runner.run(workflow, only=only, previous=previous, reason=reason)
            except Exception:  # noqa: BLE001 - logged; the run's own steps show what failed
                log.exception("workflow %s failed", workflow_id)

        asyncio.get_running_loop().create_task(go(), name=f"workflow:{workflow_id}")
        return workflow_id

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.get_running_loop().create_task(self._clock(), name="workflows")

    async def _clock(self) -> None:
        while True:
            await asyncio.sleep(TICK_S)
            with contextlib.suppress(Exception):
                self._tick(time.time())

    def _tick(self, now: float) -> None:
        with _lock:
            data = _load()
            due, changed = [], False
            for w in data["workflows"]:
                if not w.get("active"):
                    continue
                for node in w["nodes"]:
                    f = node["fields"]
                    if node["kind"] == "trigger" and f.get("trigger") == "schedule":
                        if w["id"] not in data["fired"]:
                            data["fired"][w["id"]], changed = now, True  # first seen: start counting from now
                        if workflow_schedule.due(f, float(data["fired"][w["id"]]), now):
                            due.append(w["id"])
                            break
            for wid in due:
                data["fired"][wid] = now
            if due or changed:
                _save(data)
        for wid in due:
            log.info("workflow %s: scheduled run", wid)
            self.start_run(wid, reason="schedule")
