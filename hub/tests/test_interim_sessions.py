"""Step lines of a bot's threads stay out of its own chat (KHA-74, Owner 9 Dec 2026)."""
import sqlite3
import time

from groove_hub import store


def test_thread_step_lines_stay_in_their_thread(monkeypatch, tmp_path):
    conn = sqlite3.connect(tmp_path / "hub.db", check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.executescript(store.SCHEMA)
    conn.execute("ALTER TABLE interim ADD COLUMN session TEXT NOT NULL DEFAULT ''")
    monkeypatch.setattr(store, "_conn", conn)
    now = time.time()

    store.add_interim("dana", "checking the weather", ts=now + 1, session="chat")
    store.add_interim("dana", "the route is set", ts=now + 2, session="thread-riga")
    store.add_interim("dana", "an old line", ts=now)

    own = store.interim("dana", 0, None, frozenset({"thread-riga"}))
    thread = store.interim("dana", 0, "thread-riga")

    assert [r["text"] for r in own] == ["an old line", "checking the weather"]
    assert [r["text"] for r in thread] == ["the route is set"]
