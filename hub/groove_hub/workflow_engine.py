"""Runs a workflow (9 Dec 2026, KHA-66: a workflow panel like OpenBot's, built for Ghost Bot).

A workflow is a graph of steps. Each step gets the answers of the steps that lead into it as its input, does its
job, and passes its own answer on:

* trigger: starts the run (by hand or on a schedule); its answer is the run's payload, if any
* prompt: fixed text
* asset: files, pictures, videos, folders and links Owner attached; the next step gets each one on its own line
* image / video: a picture or a clip from one of the image or video models Hermes can reach; pictures in the input
  (from an attachments step or a bot) are its starting point
* agent: a task for one bot, which works on it in its own chat like a task from a teammate
* llm: one model answer with no tools (Hermes' tool-free inference)
* condition: a yes/no question about the input; only the edges marked with the answer carry on
* approval: waits for Owner to approve in the app; a decline stops what follows
* output: a notification to Owner's devices, or a folder in Documents/Ghost Bot/Workflows with the answer and a
  copy of every file the steps before it made
* note: a sticky note on the board, never run

Steps whose inputs are all ready run together. An edge back to an earlier step (a loop) is not followed. The engine
only calls the functions in Deps, so tests run it without Hermes.
"""
from __future__ import annotations

import asyncio
import re
import time
import uuid
from dataclasses import dataclass
from typing import Awaitable, Callable

KINDS = ("trigger", "prompt", "asset", "image", "video", "agent", "llm", "condition", "approval", "output", "note")
NOT_RUN = {"note"}
MAX_NODES = 120
MAX_EDGES = 300
MAX_FIELD = 8000
MAX_NAME = 80
INPUT_MARK = "{{input}}"
ANSWER_LIMIT = 20000  # a step's answer kept in the run and passed on


@dataclass
class Deps:
    ask_bot: Callable[[str, str, str], Awaitable[str]]  # (bot, task, lead bot that hands it over)
    think: Callable[[str], Awaitable[str]]
    notify: Callable[[str, str], Awaitable[None]]
    changed: Callable[[dict], None]
    save_file: Callable[[str, str, list[str]], Awaitable[str]] | None = None
    # Attachments: resolves the asset step's items ("upload:<id>", a path, a link) to
    # [{"ref": path or link, "name", "type": image|video|audio|file|folder|link, "missing"?: True}].
    attach: Callable[[list[str]], Awaitable[list[dict]]] | None = None
    # The files a text names on lines of their own (how bots hand files over), as the same records.
    files_in: Callable[[str], list[dict]] | None = None
    # Image and video steps: (kind, fields, prompt, source pictures) -> the saved file's path.
    make_media: Callable[[str, dict, str, list[str]], Awaitable[str]] | None = None


def _id() -> str:
    return uuid.uuid4().hex[:12]


def clean(workflow: dict) -> dict:
    """A workflow from the app, checked and trimmed. Raises ValueError with a reason the app can show."""
    if not isinstance(workflow, dict):
        raise ValueError("A workflow must be an object.")
    nodes, edges = workflow.get("nodes") or [], workflow.get("edges") or []
    if not isinstance(nodes, list) or not isinstance(edges, list):
        raise ValueError("Nodes and edges must be lists.")
    if len(nodes) > MAX_NODES or len(edges) > MAX_EDGES:
        raise ValueError(f"A workflow can have at most {MAX_NODES} steps.")
    kept_nodes, ids = [], set()
    for raw in nodes:
        kind = raw.get("kind") if isinstance(raw, dict) else None
        if kind not in KINDS:
            raise ValueError(f"Unknown step type: {kind!r}.")
        nid = str(raw.get("id") or _id())[:40]
        if nid in ids:
            raise ValueError("Two steps have the same id.")
        ids.add(nid)
        fields = {str(k)[:40]: str(v)[:MAX_FIELD] for k, v in (raw.get("fields") or {}).items()}
        kept_nodes.append({"id": nid, "kind": kind, "x": float(raw.get("x") or 0), "y": float(raw.get("y") or 0),
                           "fields": fields})
    kept_edges = []
    for raw in edges:
        if not isinstance(raw, dict) or raw.get("from") not in ids or raw.get("to") not in ids:
            raise ValueError("An arrow points at a step that isn't there.")
        out = {"id": str(raw.get("id") or _id())[:40], "from": raw["from"], "to": raw["to"]}
        if raw.get("branch") in ("yes", "no"):
            out["branch"] = raw["branch"]
        kept_edges.append(out)
    name = str(workflow.get("name") or "").strip()[:MAX_NAME] or "Untitled workflow"
    lead = str(workflow.get("lead") or "default")
    if not re.fullmatch(r"[\w.-]{1,64}", lead):
        raise ValueError("The workflow's lead bot isn't a bot.")
    return {"id": str(workflow.get("id") or _id())[:40], "name": name, "active": bool(workflow.get("active")), "lead": lead,
            "nodes": kept_nodes, "edges": kept_edges}


def fill(template: str, text: str) -> str:
    """A step's text with its input: at {{input}}, or after the text when the marker isn't there."""
    if INPUT_MARK in template:
        return template.replace(INPUT_MARK, text)
    return f"{template}\n\nInput:\n{text}" if text.strip() else template


def _loops(nodes: list[dict], edges: list[dict]) -> set[str]:
    """Edges that close a loop (found by a walk from the steps nothing leads into, then from any left over)."""
    nexts: dict[str, list[dict]] = {}
    for e in edges:
        nexts.setdefault(e["from"], []).append(e)
    into = {e["to"] for e in edges if e["from"] != e["to"]}
    order = [n["id"] for n in nodes if n["id"] not in into] + [n["id"] for n in nodes if n["id"] in into]
    state: dict[str, int] = {}
    back: set[str] = set()

    def visit(nid: str) -> None:
        state[nid] = 1
        for e in nexts.get(nid, []):
            if state.get(e["to"]) == 1:
                back.add(e["id"])
            elif e["to"] not in state:
                visit(e["to"])
        state[nid] = 2

    for nid in order:
        if nid not in state:
            visit(nid)
    return back


class Runner:
    """Runs workflows and holds the approvals they wait on."""

    def __init__(self, deps: Deps) -> None:
        self.deps = deps
        self._waits: dict[tuple[str, str], asyncio.Future] = {}
        self._runs: dict[str, dict] = {}

    def waiting(self) -> list[tuple[str, str]]:
        return [key for key, fut in self._waits.items() if not fut.done()]

    def answer(self, run_id: str, node_id: str, approve: bool) -> bool:
        fut = self._waits.get((run_id, node_id))
        if not fut or fut.done():
            return False
        fut.set_result(bool(approve))
        return True

    def stop(self, run_id: str) -> bool:
        run = self._runs.get(run_id)
        if not run or run["state"] != "running":
            return False
        run["stopping"] = True
        for (rid, _nid), fut in self._waits.items():
            if rid == run_id and not fut.done():
                fut.set_result(False)
        return True

    async def run(self, workflow: dict, *, only: str | None = None, previous: dict | None = None,
                  payload: str = "", reason: str = "manual") -> dict:
        nodes = {n["id"]: n for n in workflow["nodes"] if n["kind"] not in NOT_RUN}
        live = [e for e in workflow["edges"] if e["from"] in nodes and e["to"] in nodes]
        loops = _loops(list(nodes.values()), live)
        edges = [e for e in live if e["id"] not in loops]
        run = {"id": _id(), "workflow": workflow["id"], "name": workflow["name"], "reason": reason, "state": "running",
               "started": time.time(), "steps": {}, "lead": workflow.get("lead") or "default", **({"only": only} if only else {})}
        self._runs[run["id"]] = run
        if only:
            if only not in nodes:
                raise ValueError("That step isn't in the workflow.")
            nodes = {only: nodes[only]}
            earlier = (previous or {}).get("steps") or {}
            inputs = [str(earlier.get(e["from"], {}).get("output") or "") for e in edges if e["to"] == only]
            await self._step(run, nodes[only], "\n\n".join(i for i in inputs if i), payload)
        else:
            await self._walk(run, workflow["name"], nodes, edges, payload)
        states = {s["state"] for s in run["steps"].values()}
        run["state"] = ("stopped" if run.pop("stopping", False) else "failed" if "failed" in states
                        else "declined" if "declined" in states else "done")
        run["finished"] = time.time()
        self.deps.changed(run)
        return run

    async def _walk(self, run: dict, name: str, nodes: dict[str, dict], edges: list[dict], payload: str) -> None:
        into: dict[str, list[dict]] = {nid: [] for nid in nodes}
        for e in edges:
            into[e["to"]].append(e)
        pending = set(nodes)
        while pending:
            ready = [nid for nid in pending if all(e["from"] not in pending for e in into[nid])]
            if not ready:
                break  # cannot happen once loops are cut; stop rather than spin
            for nid in ready:
                pending.discard(nid)
            jobs = []
            for nid in ready:
                incoming = into[nid]
                flowing = [e for e in incoming if self._flows(run, e)]
                if (incoming and not flowing) or run.get("stopping"):
                    run["steps"][nid] = {"state": "skipped"}
                    continue
                text = "\n\n".join(str(run["steps"][e["from"]].get("output") or "") for e in flowing).strip()
                jobs.append(self._step(run, nodes[nid], text, payload))
            self.deps.changed(run)
            await asyncio.gather(*jobs)

    @staticmethod
    def _flows(run: dict, e: dict) -> bool:
        step = run["steps"].get(e["from"]) or {}
        if step.get("state") != "done":
            return False
        return "branch" not in e or step.get("branch") == e["branch"]

    async def _step(self, run: dict, node: dict, text: str, payload: str) -> None:
        step = {"state": "running", "started": time.time(), "input": text[:ANSWER_LIMIT]}
        run["steps"][node["id"]] = step
        self.deps.changed(run)
        try:
            await self._do(run, node, step, text, payload)
            if step["state"] == "running":
                step["state"] = "done"
        except Exception as exc:  # noqa: BLE001 - the step shows why it failed
            step.update(state="failed", error=str(exc)[:500] or type(exc).__name__)
        step["finished"] = time.time()
        if "output" in step:
            step["output"] = str(step["output"])[:ANSWER_LIMIT]
        self.deps.changed(run)

    async def _do(self, run: dict, node: dict, step: dict, text: str, payload: str) -> None:
        f, kind = node["fields"], node["kind"]
        if kind == "trigger":
            step["output"] = payload
        elif kind == "prompt":
            step["output"] = f.get("text", "")
        elif kind == "asset":
            await self._asset(f, step)
        elif kind in ("image", "video"):
            await self._media(kind, f, step, text)
        elif kind == "agent":
            if not f.get("bot"):
                raise ValueError("Pick a bot for this step.")
            step["bot"] = f["bot"]  # the lead's chat draws "Messaged <bot>" while the run goes
            self.deps.changed(run)
            step["output"] = await self.deps.ask_bot(f["bot"], fill(f.get("task", ""), text), run.get("lead") or "default")
            made = self.deps.files_in(step["output"]) if self.deps.files_in else []
            if made:
                step["files"] = made  # the pictures, videos and files the bot handed over, shown on its step
        elif kind == "llm":
            step["output"] = await self.deps.think(fill(f.get("prompt", ""), text))
        elif kind == "condition":
            verdict = await self.deps.think(
                "Answer with one word, yes or no, then one short reason.\n\n"
                f"Question: {f.get('rule', '')}\n\nText to check:\n{text}")
            step["branch"] = "yes" if re.match(r"\W*yes\b", verdict, re.I) else "no"
            step["reason"] = verdict[:300]
            step["output"] = text
        elif kind == "approval":
            await self._approve(run, node, step, text)
        elif kind == "output":
            await self._output(run, f, step, text)

    async def _approve(self, run: dict, node: dict, step: dict, text: str) -> None:
        question = node["fields"].get("question") or "Continue?"
        fut = asyncio.get_running_loop().create_future()
        self._waits[(run["id"], node["id"])] = fut
        step.update(state="waiting", question=question)
        self.deps.changed(run)
        await self.deps.notify(run["name"], f"Needs your OK: {question}")
        try:
            approved = await fut
        finally:
            self._waits.pop((run["id"], node["id"]), None)
        step.update(state="done" if approved else "declined", output=text)

    async def _asset(self, f: dict, step: dict) -> None:
        items = [line.strip() for line in str(f.get("items") or "").splitlines() if line.strip()]
        if not items:
            raise ValueError("Attach at least one file, folder or link.")
        if not self.deps.attach:
            raise ValueError("Attachments aren't available here.")
        found = await self.deps.attach(items)
        gone = [a["name"] for a in found if a.get("missing")]
        if gone:
            raise ValueError(f"Not found: {', '.join(gone)}")
        step["files"] = found
        lines = [f"{a['ref']}  (folder)" if a["type"] == "folder" else a["ref"] for a in found]
        note = str(f.get("note") or "").strip()
        step["output"] = (note + "\n\n" if note else "") + "Attached:\n" + "\n".join(lines)

    async def _media(self, kind: str, f: dict, step: dict, text: str) -> None:
        if not self.deps.make_media:
            raise ValueError("Image and video steps aren't available here.")
        found = self.deps.files_in(text) if self.deps.files_in else []
        pictures = [a["ref"] for a in found if a["type"] == "image"][:4]
        named = {a["ref"] for a in found}
        words = "\n".join(l for l in text.splitlines() if l.strip() and l.strip() not in named
                          and not l.strip().startswith("Attached:")).strip()
        template = str(f.get("prompt") or "").strip()
        prompt = template.replace(INPUT_MARK, words) if INPUT_MARK in template else (template or words)
        if not prompt.strip():
            raise ValueError("Write what to make.")
        path = await self.deps.make_media(kind, f, prompt, pictures)
        made = self.deps.files_in(path) if self.deps.files_in else []
        step["files"] = made or [{"ref": path, "name": path.rsplit("/", 1)[-1], "type": kind}]
        step["output"] = path

    async def _output(self, run: dict, f: dict, step: dict, text: str) -> None:
        files = self.deps.files_in(text) if self.deps.files_in else []
        if files:
            step["files"] = files
        if f.get("target") == "file":
            if not self.deps.save_file:
                raise ValueError("Saving files isn't available here.")
            step["output"] = text
            step["file"] = await self.deps.save_file(run["name"], text, [a["ref"] for a in files if a["type"] != "link"])
            return
        extra = f"\n({len(files)} file{'s' if len(files) != 1 else ''} in the Workflows page)" if files else ""
        await self.deps.notify(run["name"], (text[:600] or "The workflow finished.") + extra)
        step["output"] = text


async def run_workflow(workflow: dict, deps: Deps, **kwargs) -> dict:
    return await Runner(deps).run(workflow, **kwargs)
