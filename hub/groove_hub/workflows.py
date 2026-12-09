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
import shutil
import threading
import time
import uuid
from datetime import datetime
from pathlib import Path
from typing import Awaitable, Callable

from . import workflow_schedule
from .config import HERMES_HOME, STATE_DIR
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


IMAGE = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".bmp", ".svg"}
VIDEO = {".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi"}
AUDIO = {".mp3", ".m4a", ".wav", ".aac", ".ogg", ".flac"}
URL = re.compile(r"^https?://\S+$", re.I)
PATH_LINE = re.compile(r"^\s*(?:[-*]\s+)?`?((?:~|/|[A-Za-z]:\\)[^`\n]*?)`?\s*$")
MAX_COPY = 2 * 1024 ** 3  # a folder bigger than this is linked, not copied


def _kind(path: Path) -> str:
    if path.is_dir():
        return "folder"
    ext = path.suffix.lower()
    return "image" if ext in IMAGE else "video" if ext in VIDEO else "audio" if ext in AUDIO else "file"


def _record(path: Path, name: str | None = None) -> dict:
    return {"ref": str(path), "name": name or path.name, "type": _kind(path), **({} if path.exists() else {"missing": True})}


def resolve(item: str) -> dict:
    """One attachment: an upload from the app ("upload:<id>"), a link, or a file or folder on this computer."""
    item = item.strip()
    if URL.match(item):
        return {"ref": item, "name": item, "type": "link"}
    if item.startswith("upload:"):
        from . import store
        row = store.upload(item.split(":", 2)[1])
        if not row:
            return {"ref": item, "name": item.split(":", 2)[-1], "type": "file", "missing": True}
        return _record(Path(row["path"]), row["name"])
    return _record(Path(item).expanduser())


async def attach(items: list[str]) -> list[dict]:
    return await asyncio.to_thread(lambda: [resolve(i) for i in items])


def files_in(text: str) -> list[dict]:
    """Files and folders a step's answer names on lines of their own, and its bare links, in order, once each."""
    seen, out = set(), []
    for line in text.splitlines():
        line = line.strip()
        if URL.match(line) and line not in seen:
            seen.add(line)
            out.append({"ref": line, "name": line, "type": "link"})
            continue
        m = PATH_LINE.match(line)
        if not m:
            continue
        raw = m.group(1).strip()
        marked = raw.endswith("(folder)")
        path = Path(re.sub(r"\s+\(folder\)$", "", raw)).expanduser()
        if str(path) in seen or not path.is_absolute() or not path.exists():
            continue
        if path.is_dir() and not (marked and _safe_folder(path)):
            continue  # a folder only when the attachments step passed it on, and never a whole home or drive
        seen.add(str(path))
        out.append(_record(path))
    return out


def _safe_folder(path: Path) -> bool:
    home = Path.home().resolve()
    real = path.resolve()
    return real != home and home in real.parents


def _size(path: Path) -> int:
    """Bytes, stopping early once past MAX_COPY."""
    if not path.is_dir():
        return path.stat().st_size
    total = 0
    for p in path.rglob("*"):
        if p.is_file():
            total += p.stat().st_size
            if total > MAX_COPY:
                break
    return total


def _write_out(name: str, text: str, files: list[str]) -> str:
    folder = OUT_DIR / f"{_safe(name)} {datetime.now():%Y-%m-%d %H%M}"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "Result.md").write_text(text, encoding="utf-8")
    for raw in files:
        src = Path(raw)
        try:
            if not src.exists() or (src.is_dir() and not _safe_folder(src)) or _size(src) > MAX_COPY:
                continue
            dst = folder / src.name
            if src.is_dir():
                shutil.copytree(src, dst, dirs_exist_ok=True)
            else:
                shutil.copy2(src, dst)
        except OSError as exc:
            log.warning("workflow output: couldn't copy %s: %s", src, exc)
    return str(folder)


async def save_file(name: str, text: str, files: list[str] | None = None) -> str:
    """The answer as Result.md in a folder of its own, with a copy of each file the steps before made."""
    return await asyncio.to_thread(_write_out, name, text, files or [])


MEDIA_WORKER = Path(__file__).with_name("media_worker.py")
MEDIA_DIR = OUT_DIR / "Media"
MEDIA_TIMEOUT = {"image": 300, "video": 900}


async def media_worker(request: dict, timeout: float) -> dict:
    """Runs media_worker.py with Hermes' own Python, so the hub never imports Hermes' providers itself."""
    from .abilities import PYTHON
    import os
    proc = await asyncio.create_subprocess_exec(
        str(PYTHON), "-I", str(MEDIA_WORKER), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL, env={**os.environ, "HERMES_HOME": str(HERMES_HOME)}, cwd=str(HERMES_HOME))
    try:
        out, _ = await asyncio.wait_for(proc.communicate(json.dumps(request).encode()), timeout)
    except asyncio.TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            proc.kill()
        raise TimeoutError("The model took too long.") from None
    lines = [l for l in out.decode("utf-8", "replace").splitlines() if l.strip().startswith("{")]
    if not lines:
        raise RuntimeError("The image and video helper gave no answer.")
    return json.loads(lines[-1])


async def make_media(kind: str, fields: dict, prompt: str, pictures: list[str]) -> str:
    req = {"action": "make", "kind": kind, "provider": fields.get("provider") or "", "model": fields.get("model") or "",
           "prompt": prompt, "sources": pictures, "aspect": fields.get("aspect") or "", "duration": fields.get("duration") or "",
           "out": str(MEDIA_DIR)}
    res = await media_worker(req, MEDIA_TIMEOUT[kind])
    if res.get("error"):
        raise RuntimeError(res["error"])
    return str(res["path"])


def _envelope(task: str) -> str:
    return (f"Message from \N{GEAR} Workflow (@workflow): {task.strip()}\n\n[Ghost Bot workflow: this is one step of "
            "a workflow Owner set up. Do it, then reply once with the result. Your reply goes on to the workflow's next "
            "step, so put only the result in it. To pass on a file, picture or video you made, save it and write its full path on a line of its own.]")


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
                                  save_file=save_file, attach=attach, files_in=files_in,
                                  make_media=make_media))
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
