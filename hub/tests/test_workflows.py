"""Workflows (9 Dec 2026, KHA-66): the engine walks the graph, passes answers along, branches, waits for approval,
and schedules. Run: python -m pytest tests/test_workflows.py

No Hermes needed: the bot, the model and the notifier are stand-ins."""
from __future__ import annotations

import asyncio
import os
import sys
import tempfile
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
os.environ.setdefault("GROOVE_STATE_DIR", tempfile.mkdtemp())

import pytest  # noqa: E402

from groove_hub import workflow_engine as engine  # noqa: E402
from groove_hub import workflow_schedule as schedule  # noqa: E402


def node(nid: str, kind: str, **fields) -> dict:
    return {"id": nid, "kind": kind, "x": 0, "y": 0, "fields": {k: str(v) for k, v in fields.items()}}


def edge(a: str, b: str, branch: str | None = None) -> dict:
    out = {"id": f"{a}-{b}", "from": a, "to": b}
    if branch:
        out["branch"] = branch
    return out


class Fakes:
    def __init__(self, think_answer: str = "a summary") -> None:
        self.asked: list[tuple[str, str]] = []
        self.thought: list[str] = []
        self.notes: list[tuple[str, str]] = []
        self.think_answer = think_answer

    async def ask_bot(self, profile: str, task: str, lead: str = "default") -> str:
        self.asked.append((profile, task))
        return f"{profile} did it"

    async def think(self, prompt: str) -> str:
        self.thought.append(prompt)
        return self.think_answer

    async def notify(self, title: str, body: str) -> None:
        self.notes.append((title, body))

    def deps(self) -> engine.Deps:
        return engine.Deps(ask_bot=self.ask_bot, think=self.think, notify=self.notify, changed=lambda run: None)


def flow(nodes: list[dict], edges: list[dict]) -> dict:
    return {"id": "wf1", "name": "Morning brief", "active": True, "nodes": nodes, "edges": edges}


def test_a_run_passes_each_answer_to_the_next_step():
    fakes = Fakes()
    wf = flow([node("t", "trigger", trigger="manual"), node("p", "prompt", text="Find 5 news lines"),
               node("a", "agent", bot="atlas", task="Do this: {{input}}"), node("o", "output", target="notify")],
              [edge("t", "p"), edge("p", "a"), edge("a", "o")])
    run = asyncio.run(engine.run_workflow(wf, fakes.deps()))
    assert run["state"] == "done"
    assert fakes.asked == [("atlas", "Do this: Find 5 news lines")]
    assert fakes.notes == [("Morning brief", "atlas did it")]
    assert run["steps"]["a"]["output"] == "atlas did it"


def test_a_task_without_the_input_marker_gets_the_input_after_it():
    assert engine.fill("Summarize it", "the text") == "Summarize it\n\nInput:\nthe text"
    assert engine.fill("Summarize it", "") == "Summarize it"
    assert engine.fill("A {{input}} B", "x") == "A x B"


def test_a_condition_follows_only_the_branch_it_chose():
    fakes = Fakes(think_answer="No, the price is still high.")
    wf = flow([node("t", "trigger"), node("c", "condition", rule="Is the price under 100?"),
               node("y", "output", target="notify"), node("n", "agent", bot="scout", task="Check again tomorrow")],
              [edge("t", "c"), edge("c", "y", "yes"), edge("c", "n", "no")])
    run = asyncio.run(engine.run_workflow(wf, fakes.deps()))
    assert run["steps"]["c"]["branch"] == "no"
    assert run["steps"]["y"]["state"] == "skipped"
    assert run["steps"]["n"]["state"] == "done"
    assert fakes.notes == []


def test_an_approval_waits_and_a_decline_stops_what_follows():
    fakes = Fakes()
    wf = flow([node("t", "trigger"), node("p", "prompt", text="Post the report"),
               node("ok", "approval", question="Post it?"), node("o", "output", target="notify")],
              [edge("t", "p"), edge("p", "ok"), edge("ok", "o")])

    async def scenario():
        runner = engine.Runner(fakes.deps())
        task = asyncio.create_task(runner.run(wf))
        for _ in range(50):
            await asyncio.sleep(0.01)
            if runner.waiting():
                break
        (run_id, node_id), = runner.waiting()
        assert node_id == "ok"
        assert fakes.notes and "Post it?" in fakes.notes[0][1]
        runner.answer(run_id, node_id, approve=False)
        return await task

    run = asyncio.run(scenario())
    assert run["steps"]["ok"]["state"] == "declined"
    assert run["steps"]["o"]["state"] == "skipped"
    assert run["state"] == "declined"


def test_a_failed_step_marks_the_run_failed_and_skips_the_rest():
    fakes = Fakes()

    async def broken(profile: str, task: str, lead: str) -> str:
        raise RuntimeError("That bot has no chat yet")

    deps = engine.Deps(ask_bot=broken, think=fakes.think, notify=fakes.notify, changed=lambda run: None)
    wf = flow([node("t", "trigger"), node("a", "agent", bot="atlas", task="x"), node("o", "output", target="notify")],
              [edge("t", "a"), edge("a", "o")])
    run = asyncio.run(engine.run_workflow(wf, deps))
    assert run["state"] == "failed"
    assert "no chat yet" in run["steps"]["a"]["error"]
    assert run["steps"]["o"]["state"] == "skipped"


def test_run_step_runs_one_node_with_the_last_run_inputs():
    fakes = Fakes()
    wf = flow([node("t", "trigger"), node("p", "prompt", text="hello"), node("a", "agent", bot="atlas", task="{{input}}!")],
              [edge("t", "p"), edge("p", "a")])
    last = {"steps": {"p": {"state": "done", "output": "earlier text"}}}
    run = asyncio.run(engine.run_workflow(wf, fakes.deps(), only="a", previous=last))
    assert fakes.asked == [("atlas", "earlier text!")]
    assert set(run["steps"]) == {"a"}


def test_notes_and_loops_are_left_out_of_a_run():
    fakes = Fakes()
    wf = flow([node("t", "trigger"), node("note", "note", text="remember"), node("a", "agent", bot="x", task="go")],
              [edge("t", "a"), edge("a", "a")])
    run = asyncio.run(engine.run_workflow(wf, fakes.deps()))
    assert "note" not in run["steps"]
    assert run["state"] == "done"


def test_bad_workflows_are_refused():
    with pytest.raises(ValueError):
        engine.clean({"name": "x", "nodes": [{"id": "a", "kind": "rocket", "x": 0, "y": 0, "fields": {}}], "edges": []})
    with pytest.raises(ValueError):
        engine.clean({"name": "x", "nodes": [], "edges": [{"id": "e", "from": "a", "to": "b"}]})
    good = engine.clean({"name": "  Brief  ", "nodes": [node("t", "trigger")], "edges": []})
    assert good["name"] == "Brief" and good["id"]


def test_schedules_fire_once_per_slot():
    daily = {"every": "day", "time": "08:00"}
    at = lambda h, m, d=9: datetime(2026, 12, d, h, m).timestamp()  # noqa: E731
    assert schedule.due(daily, last=at(7, 0), now=at(8, 1))
    assert not schedule.due(daily, last=at(8, 1), now=at(8, 30))
    assert not schedule.due(daily, last=at(7, 0), now=at(7, 59))
    assert schedule.due(daily, last=at(8, 1, 8), now=at(8, 0))
    weekly = {"every": "week", "time": "16:00", "day": "fri"}  # 11 Dec 2026 is a Friday
    assert not schedule.due(weekly, last=at(7, 0), now=at(17, 0, 10))
    assert schedule.due(weekly, last=at(7, 0, 10), now=at(16, 5, 11))
    hourly = {"every": "hour"}
    assert schedule.due(hourly, last=at(8, 59), now=at(9, 0))
    assert not schedule.due(hourly, last=at(9, 0), now=at(9, 59))
    assert not schedule.due({"every": "bogus"}, last=0, now=at(9, 0))


def test_saving_keeps_workflows_and_turning_one_on_does_not_fire_a_past_slot(monkeypatch, tmp_path):
    from groove_hub import workflows
    monkeypatch.setattr(workflows, "FILE", tmp_path / "workflows.json")
    wf = workflows.save({"name": "Brief", "active": True, "nodes": [
        node("t", "trigger", trigger="schedule", every="hour")], "edges": []})
    assert workflows.listing()["workflows"][0]["name"] == "Brief"
    started = []
    hub = workflows.Workflows.__new__(workflows.Workflows)
    hub.start_run = lambda wid, reason="manual": started.append((wid, reason))
    assert wf["id"] in workflows._load()["fired"]
    data = workflows._load()
    data["fired"][wf["id"]] = datetime(2026, 12, 9, 8, 10).timestamp()
    workflows._save(data)
    hub._tick(datetime(2026, 12, 9, 8, 50).timestamp())
    assert started == []
    hub._tick(datetime(2026, 12, 9, 9, 1).timestamp())
    assert started == [(wf["id"], "schedule")]
    assert workflows.delete(wf["id"]) and workflows.listing()["workflows"] == []


def test_attachments_step_passes_each_item_on_its_own_line(tmp_path):
    from groove_hub import workflows
    pic = tmp_path / "cat.png"
    pic.write_bytes(b"x")
    found = workflows.resolve(str(pic)), workflows.resolve("https://example.com/a"), workflows.resolve(str(tmp_path / "gone.txt"))
    assert [f["type"] for f in found] == ["image", "link", "file"]
    assert found[2].get("missing") and not found[0].get("missing")

    calls = {}

    async def attach(items):
        return [workflows.resolve(i) for i in items]

    async def bot(profile, task, lead):
        calls["task"] = task
        return f"Done.\n{pic}"

    async def nothing(*a):
        return None

    saved = {}

    async def save(name, text, files):
        saved["files"] = files
        return str(tmp_path / "out")

    deps = engine.Deps(ask_bot=bot, think=nothing, notify=nothing, changed=lambda r: None, save_file=save,
                attach=attach, files_in=workflows.files_in)
    wf = {"id": "w", "name": "pics", "nodes": [
        {"id": "a", "kind": "asset", "x": 0, "y": 0, "fields": {"items": f"{pic}\nhttps://example.com/a"}},
        {"id": "b", "kind": "agent", "x": 1, "y": 0, "fields": {"bot": "dana", "task": "Look: {{input}}"}},
        {"id": "o", "kind": "output", "x": 2, "y": 0, "fields": {"target": "file"}}],
        "edges": [{"from": "a", "to": "b"}, {"from": "b", "to": "o"}]}
    run = asyncio.run(engine.Runner(deps).run(engine.clean(wf)))
    assert run["state"] == "done", run
    assert str(pic) in calls["task"] and "https://example.com/a" in calls["task"]
    assert saved["files"] == [str(pic)]
    assert run["steps"]["o"]["files"][0]["type"] == "image"


def test_output_never_copies_a_whole_home_folder(tmp_path):
    from pathlib import Path
    from groove_hub import workflows
    assert workflows.files_in(f"{Path.home()}  (folder)") == []
    assert workflows.files_in("/\n/Users") == []


def test_image_step_starts_from_the_pictures_it_gets(tmp_path):
    from groove_hub import workflows
    pic = tmp_path / "dog.jpg"
    pic.write_bytes(b"x")
    made = tmp_path / "out.png"
    made.write_bytes(b"y")
    seen = {}

    async def media(kind, fields, prompt, pictures):
        seen.update(kind=kind, prompt=prompt, pictures=pictures, provider=fields.get("provider"))
        return str(made)

    async def nothing(*a):
        return None

    async def attach(items):
        return [workflows.resolve(i) for i in items]

    deps = engine.Deps(ask_bot=nothing, think=nothing, notify=nothing, changed=lambda r: None, attach=attach,
                       files_in=workflows.files_in, make_media=media)
    wf = {"id": "w", "name": "m", "nodes": [
        {"id": "a", "kind": "asset", "x": 0, "y": 0, "fields": {"items": str(pic), "note": "my dog"}},
        {"id": "i", "kind": "image", "x": 1, "y": 0, "fields": {"provider": "openai-codex", "prompt": "Make {{input}} a cartoon"}}],
        "edges": [{"from": "a", "to": "i"}]}
    run = asyncio.run(engine.Runner(deps).run(engine.clean(wf)))
    assert run["state"] == "done", run
    assert seen == {"kind": "image", "prompt": "Make my dog a cartoon", "pictures": [str(pic)], "provider": "openai-codex"}
    assert run["steps"]["i"]["output"] == str(made) and run["steps"]["i"]["files"][0]["type"] == "image"


def test_versions_keep_changes_not_moves(tmp_path, monkeypatch):
    from groove_hub import workflows
    monkeypatch.setattr(workflows, "FILE", tmp_path / "w.json")
    monkeypatch.setattr(workflows, "VERSIONS", tmp_path / "v.json")
    clock = [1000.0]
    monkeypatch.setattr(workflows.time, "time", lambda: clock[0])
    wf = {"id": "w", "name": "A", "nodes": [{"id": "t", "kind": "trigger", "x": 0, "y": 0, "fields": {}}], "edges": []}
    workflows.save(wf)
    clock[0] += 500
    workflows.save({**wf, "nodes": [{**wf["nodes"][0], "x": 90}]})  # a move: same version
    assert len(workflows.versions("w")) == 1 and workflows.versions("w")[0]["workflow"]["nodes"][0]["x"] == 90
    clock[0] += 500
    workflows.save({**wf, "name": "B"}, by="bot")
    clock[0] += 10
    workflows.save({**wf, "name": "C"}, by="bot")  # the same author soon after: one version
    rows = workflows.versions("w")
    assert [r["workflow"]["name"] for r in rows] == ["C", "A"] and rows[0]["by"] == "bot"
    workflows.delete("w")
    assert workflows.versions("w") == []


def test_a_workflow_from_before_versions_keeps_its_old_self(tmp_path, monkeypatch):
    from groove_hub import workflows
    monkeypatch.setattr(workflows, "FILE", tmp_path / "w.json")
    monkeypatch.setattr(workflows, "VERSIONS", tmp_path / "v.json")
    wf = {"id": "w", "name": "Old", "nodes": [{"id": "t", "kind": "trigger", "x": 0, "y": 0, "fields": {}}], "edges": []}
    workflows.save(wf)
    (tmp_path / "v.json").unlink()  # as if saved before versions existed
    workflows.save({**wf, "name": "New"})
    assert [(r["by"], r["workflow"]["name"]) for r in workflows.versions("w")] == [("you", "New"), ("earlier", "Old")]
