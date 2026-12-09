"""hub.db: things Ghost Bot adds on top of Hermes transcripts (reactions, uploads, the bots' step messages).

Replies need no table: a reply travels inside the message text as a `[Reply to …]` header line
(see app.build_prompt), so every client and every bot sees the same thing.
"""
from __future__ import annotations

import contextlib
import sqlite3
import threading
import time

from .config import DB_FILE, STATE_DIR

_lock = threading.Lock()
_conn: sqlite3.Connection | None = None

SCHEMA = """
CREATE TABLE IF NOT EXISTS reactions (
  profile TEXT NOT NULL,
  msg_key TEXT NOT NULL,
  emoji   TEXT NOT NULL,
  actor   TEXT NOT NULL DEFAULT 'user',
  ts      REAL NOT NULL,
  told    INTEGER NOT NULL DEFAULT 0,
  snippet TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (profile, msg_key, emoji, actor)
);
CREATE TABLE IF NOT EXISTS uploads (
  id      TEXT PRIMARY KEY,
  profile TEXT NOT NULL,
  name    TEXT NOT NULL,
  path    TEXT NOT NULL,
  mime    TEXT NOT NULL,
  size    INTEGER NOT NULL,
  ts      REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS deleted (
  profile TEXT NOT NULL,
  msg_key TEXT NOT NULL,
  ts      REAL NOT NULL,
  PRIMARY KEY (profile, msg_key)
);
CREATE TABLE IF NOT EXISTS interim (
  profile TEXT NOT NULL,
  ts      REAL NOT NULL,
  text    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS interim_profile_ts ON interim (profile, ts);
CREATE TABLE IF NOT EXISTS chat_reads (
  profile TEXT PRIMARY KEY,
  through REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS reports (
  profile TEXT NOT NULL,
  msg_key TEXT NOT NULL,
  reason  TEXT NOT NULL,
  snippet TEXT NOT NULL DEFAULT '',
  ts      REAL NOT NULL
);
"""


def db() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        _conn = sqlite3.connect(DB_FILE, check_same_thread=False)
        _conn.row_factory = sqlite3.Row
        _conn.executescript(SCHEMA)
        with contextlib.suppress(sqlite3.OperationalError):  # stores made before step lines knew their session
            _conn.execute("ALTER TABLE interim ADD COLUMN session TEXT NOT NULL DEFAULT ''")
        _conn.commit()
    return _conn


def chat_reads() -> dict[str, float]:
    with _lock:
        return dict(db().execute("SELECT profile, through FROM chat_reads"))


def mark_chat_read(profile: str, through: float) -> float:
    with _lock:
        c = db()
        row = c.execute(
            "INSERT INTO chat_reads VALUES (?, ?) ON CONFLICT(profile) DO UPDATE SET "
            "through = max(chat_reads.through, excluded.through) RETURNING through",
            (profile, through),
        ).fetchone()
        c.commit()
        return row[0]


def reactions(profile: str) -> dict[str, list[dict]]:
    with _lock:
        out: dict[str, list[dict]] = {}
        for r in db().execute("SELECT msg_key, emoji, actor FROM reactions WHERE profile=? ORDER BY ts", (profile,)):
            out.setdefault(r["msg_key"], []).append({"emoji": r["emoji"], "actor": r["actor"]})
    return out


def toggle_reaction(profile: str, msg_key: str, emoji: str, actor: str = "user", snippet: str = "") -> bool:
    """Returns True when the reaction is now set, False when it was removed."""
    with _lock:
        c = db()
        row = c.execute("SELECT 1 FROM reactions WHERE profile=? AND msg_key=? AND emoji=? AND actor=?",
                        (profile, msg_key, emoji, actor)).fetchone()
        if row:
            c.execute("DELETE FROM reactions WHERE profile=? AND msg_key=? AND emoji=? AND actor=?",
                      (profile, msg_key, emoji, actor))
            c.commit()
            return False
        c.execute("INSERT INTO reactions (profile, msg_key, emoji, actor, ts, snippet) VALUES (?,?,?,?,?,?)",
                  (profile, msg_key, emoji, actor, time.time(), snippet[:160]))
        c.commit()
        return True


def deleted(profile: str) -> list[str]:
    """Messages Owner deleted from a chat: hidden in every app (the bot's own history on the PC is kept)."""
    with _lock:
        return [r["msg_key"] for r in db().execute("SELECT msg_key FROM deleted WHERE profile=? ORDER BY ts", (profile,))]


def delete_message(profile: str, msg_key: str) -> None:
    with _lock:
        c = db()
        c.execute("INSERT OR REPLACE INTO deleted (profile, msg_key, ts) VALUES (?,?,?)", (profile, msg_key, time.time()))
        c.execute("DELETE FROM reactions WHERE profile=? AND msg_key=?", (profile, msg_key))
        c.commit()


def untold_reactions(profile: str) -> list[dict]:
    """User reactions the bot has not been told about yet (delivered with the next message)."""
    with _lock:
        c = db()
        rows = [dict(r) for r in c.execute(
            "SELECT msg_key, emoji, snippet FROM reactions WHERE profile=? AND actor='user' AND told=0 ORDER BY ts",
            (profile,))]
        if rows:
            c.execute("UPDATE reactions SET told=1 WHERE profile=? AND actor='user' AND told=0", (profile,))
            c.commit()
    return rows


def add_report(profile: str, msg_key: str, reason: str, snippet: str = "") -> None:
    """A reply Owner flagged from the message menu (wrong, made up, unsafe...). Kept on this PC only."""
    with _lock:
        c = db()
        c.execute("INSERT INTO reports (profile, msg_key, reason, snippet, ts) VALUES (?,?,?,?,?)",
                  (profile, msg_key, reason[:60], snippet[:400], time.time()))
        c.commit()


def reports(limit: int = 200) -> list[dict]:
    with _lock:
        return [dict(r) for r in db().execute(
            "SELECT profile, msg_key, reason, snippet, ts FROM reports ORDER BY ts DESC LIMIT ?", (limit,))]


def add_upload(uid: str, profile: str, name: str, path: str, mime: str, size: int) -> None:
    with _lock:
        c = db()
        c.execute("INSERT OR REPLACE INTO uploads (id, profile, name, path, mime, size, ts) VALUES (?,?,?,?,?,?,?)",
                  (uid, profile, name, path, mime, size, time.time()))
        c.commit()


def uploads(profile: str) -> list[dict]:
    with _lock:
        return [dict(r) for r in db().execute(
            "SELECT id, name, path, mime, size, ts FROM uploads WHERE profile=? ORDER BY ts DESC LIMIT 400", (profile,))]


def upload(uid: str) -> dict | None:
    with _lock:
        row = db().execute("SELECT id, profile, name, path, mime FROM uploads WHERE id=?", (uid,)).fetchone()
        return dict(row) if row else None


# A bot's "what I'm doing" messages between tool calls ("Got them. I'll make the visa into a PDF..."). Hermes shows
# them live but doesn't keep them in the transcript, so they vanished once the answer came. The hub keeps them and
# the apps put them back in place by time (app/src/lib/chat.ts mergeInterim).
def add_interim(profile: str, text: str, ts: float | None = None, session: str = "") -> None:
    text = text.strip()
    if not text:
        return
    with _lock:
        c = db()
        c.execute("INSERT INTO interim (profile, ts, text, session) VALUES (?, ?, ?, ?)",
                  (profile, ts or time.time(), text[:8000], session or ""))
        c.execute("DELETE FROM interim WHERE profile=? AND ts < ?", (profile, time.time() - 120 * 86400))
        c.commit()


def interim(profile: str, since: float = 0, session: str | None = None, skip: frozenset[str] = frozenset()) -> list[dict]:
    """Step lines of one session, or (session None) of every session but those in `skip` (the bot's threads)."""
    with _lock:
        rows = db().execute("SELECT ts, text, session FROM interim WHERE profile=? AND ts>=? ORDER BY ts LIMIT 2000",
                            (profile, since)).fetchall()
    keep = (lambda s: s == session) if session is not None else (lambda s: s not in skip)
    return [{"ts": r["ts"], "text": r["text"]} for r in rows if keep(r["session"])]
