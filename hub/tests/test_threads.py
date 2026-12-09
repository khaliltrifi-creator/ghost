"""Task threads list (KHA-71). Run: python -m pytest tests/test_threads.py"""
from groove_hub.threads import Threads, clean_title, KEEP_PER_BOT


def test_title_is_the_first_line_shortened():
    assert clean_title("  Book a table\nfor two at 8") == "Book a table"
    assert clean_title("") == "New thread"
    long = clean_title("x " * 200)
    assert len(long) <= 120 and long.endswith("…")


def test_threads_are_kept_per_bot(tmp_path):
    t = Threads(tmp_path / "threads.json")
    a = t.add("dana", "s1", "First task")
    t.add("charles", "s2", "Other bot")
    assert [r["sessionId"] for r in t.of("dana")] == ["s1"]
    assert t.find("dana", a["id"])["title"] == "First task"
    assert t.find("charles", a["id"]) is None


def test_update_renames_and_archives_only_known_fields(tmp_path):
    t = Threads(tmp_path / "threads.json")
    a = t.add("dana", "s1", "First")
    row = t.update("dana", a["id"], title="Renamed", archived=1, sessionId="evil")
    assert row["title"] == "Renamed" and row["archived"] is True and row["sessionId"] == "s1"
    assert t.update("dana", "nope", title="x") is None


def test_a_broken_file_reads_as_empty_and_the_list_is_capped(tmp_path):
    path = tmp_path / "threads.json"
    path.write_text("{not json")
    t = Threads(path)
    assert t.all() == {}
    for i in range(KEEP_PER_BOT + 5):
        t.add("dana", f"s{i}", "t")
    rows = t.of("dana")
    assert len(rows) == KEEP_PER_BOT and rows[-1]["sessionId"] == f"s{KEEP_PER_BOT + 4}"


def test_remove_takes_only_that_thread_off(tmp_path):
    t = Threads(tmp_path / "threads.json")
    a = t.add("dana", "s1", "First")
    b = t.add("dana", "s2", "Second")
    assert t.remove("dana", a["id"])["sessionId"] == "s1"
    assert [r["id"] for r in t.of("dana")] == [b["id"]]
    assert t.remove("dana", a["id"]) is None
    assert t.remove("charles", b["id"]) is None
