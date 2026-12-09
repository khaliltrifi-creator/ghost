"""Bots are told to ask with the clarify tool (Owner, 9 Dec 2026: questions in reply text went unseen)."""
from groove_hub import abilities


def _notes(text, monkeypatch):
    monkeypatch.setattr(abilities, "settings", lambda _p: {"planning": "off", "editBots": "block"})
    notes, _files = abilities.turn_notes("dana", text, [], [], [], "fresh")
    return notes


def test_a_task_gets_the_ask_note(monkeypatch):
    assert abilities.ASK_NOTE in _notes("plan me a trip to spain in january", monkeypatch)


def test_a_short_reply_does_not(monkeypatch):
    assert abilities.ASK_NOTE not in _notes("Madrid, 5 days", monkeypatch)


def test_the_note_names_the_clarify_tool():
    assert "clarify tool" in abilities.ASK_NOTE and "multi_select" in abilities.ASK_NOTE
