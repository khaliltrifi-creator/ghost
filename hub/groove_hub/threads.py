"""Task threads (KHA-71): extra conversations with a bot, beside its one "Bot Chat".

Each thread is its own Hermes session, so a bot can work on several tasks at once and each keeps its own history.
Hermes holds the messages; this file only remembers which sessions are threads, with their title and when they
started, so every app (PC and phone) lists the same threads. Bot-to-bot messages and memory still use "Bot Chat".
"""
from __future__ import annotations

import json
import secrets
import threading
import time
from pathlib import Path

from .config import STATE_DIR

THREADS_FILE = STATE_DIR / "threads.json"
TITLE_MAX = 120
KEEP_PER_BOT = 200  # the oldest threads drop off the list (their Hermes sessions stay)
SESSION_PREFIX = "Task: "

_lock = threading.Lock()


def clean_title(text: str) -> str:
    """The first line of the request, shortened: the thread's name until someone renames it."""
    line = next((l.strip() for l in str(text or "").splitlines() if l.strip()), "")
    line = " ".join(line.split())
    return (line[: TITLE_MAX - 1].rstrip() + "…") if len(line) > TITLE_MAX else line or "New thread"


# KHA-75 (Owner, 9 Dec 2026): "make the bot name those threads or tasks a bit shorter", "just the small model could
# do it". Hermes' title model (auxiliary task title_generation) writes the name from the first message; until it answers (or if it can't) the name is the request's first line.
SHORT_TITLE_SYSTEM = ("You name a task in a to-do list. Reply with only the name: 2 to 6 words, sentence case, no quotes, "
                      "no period, no emoji, in the language of the request. Name what is being done, like "
                      "\"Favorite MMA fighters\" or \"One-day Riga plan\".")
SHORT_TITLE_MAX = 60


def short_title(raw: str) -> str:
    """The model's answer as a thread name, or "" when it gave nothing usable."""
    line = next((l.strip() for l in str(raw or "").splitlines() if l.strip()), "")
    line = line.removeprefix("Title:").removeprefix("Name:").strip().strip("\"'“”‘’*`#").strip().rstrip(".!")
    line = " ".join(line.split())
    if not line or len(line.split()) > 8 or len(line) > SHORT_TITLE_MAX:
        return ""
    return line[0].upper() + line[1:]


def _read(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


class Threads:
    def __init__(self, path: Path = THREADS_FILE) -> None:
        self.path = path

    def all(self) -> dict[str, list[dict]]:
        with _lock:
            data = _read(self.path)
        return {p: [t for t in rows if isinstance(t, dict) and t.get("id") and t.get("sessionId")]
                for p, rows in data.items() if isinstance(rows, list)}

    def of(self, profile: str) -> list[dict]:
        return self.all().get(profile, [])

    def find(self, profile: str, thread_id: str) -> dict | None:
        return next((t for t in self.of(profile) if t["id"] == thread_id), None)

    def add(self, profile: str, session_id: str, title: str) -> dict:
        row = {"id": secrets.token_hex(6), "sessionId": session_id, "title": clean_title(title), "created": time.time()}
        with _lock:
            data = _read(self.path)
            rows = [t for t in data.get(profile) or [] if isinstance(t, dict)]
            data[profile] = (rows + [row])[-KEEP_PER_BOT:]
            _write(self.path, data)
        return row

    def update(self, profile: str, thread_id: str, **fields) -> dict | None:
        allowed = {k: v for k, v in fields.items() if k in ("title", "archived")}
        if "title" in allowed:
            allowed["title"] = clean_title(allowed["title"])
        if "archived" in allowed:
            allowed["archived"] = bool(allowed["archived"])
        with _lock:
            data = _read(self.path)
            rows = [t for t in data.get(profile) or [] if isinstance(t, dict)]
            hit = next((t for t in rows if t.get("id") == thread_id), None)
            if hit is None:
                return None
            hit.update(allowed)
            data[profile] = rows
            _write(self.path, data)
        return hit

    def remove(self, profile: str, thread_id: str) -> dict | None:
        """Take a thread off the list (KHA-74, "clear" in the bot's chat). Returns the removed row, or None."""
        with _lock:
            data = _read(self.path)
            rows = [t for t in data.get(profile) or [] if isinstance(t, dict)]
            hit = next((t for t in rows if t.get("id") == thread_id), None)
            if hit is None:
                return None
            data[profile] = [t for t in rows if t is not hit]
            _write(self.path, data)
        return hit

    def remove_profile(self, profile: str) -> None:
        with _lock:
            data = _read(self.path)
            if data.pop(profile, None) is not None:
                _write(self.path, data)
