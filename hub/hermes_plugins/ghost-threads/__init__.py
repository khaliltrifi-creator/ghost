"""Teammates from threads (KHA-75). Hermes gives a bot `message_agent` only in its one "Bot Chat" session. Ghost Bot
threads are extra sessions titled "Task: …" (hub/groove_hub/threads.py), so a bot asked in a thread to check with a
teammate had no way to. This plugin makes Hermes' own gate treat a thread like the bot's Bot Chat for that one tool:
the same delivery, attribution and chain rules run, and the teammate's answer wakes the thread it was asked from
(Hermes sends a delivery's completion to the session that started it). Nothing else about the session changes."""
from __future__ import annotations

import logging

log = logging.getLogger(__name__)
THREAD_PREFIX = "Task: "  # threads.SESSION_PREFIX in the hub
MARK = "_ghost_threads_gate"


def thread_title(title: str, bot_chat: str) -> str:
    """The title Hermes' message_agent gate should see: a thread counts as the bot's Bot Chat."""
    return bot_chat if str(title or "").startswith(THREAD_PREFIX) else title


def _patch() -> bool:
    import tools.message_agent_tool as tool
    from bots.roster_probe import BOT_CHAT_TITLE

    if getattr(tool, MARK, False):
        return False
    real = tool._session_title

    def session_title(agent):  # noqa: ANN001, ANN202 - Hermes' own signature
        return thread_title(real(agent), BOT_CHAT_TITLE)

    tool._session_title = session_title
    setattr(tool, MARK, True)
    return True


def register(ctx) -> None:  # noqa: ARG001 - no tools, only the gate
    try:
        if _patch():
            log.info("ghost-threads: message_agent is open in Ghost Bot threads")
    except Exception:  # noqa: BLE001 - a Hermes change must never stop the gateway from loading
        log.warning("ghost-threads: could not open message_agent in threads", exc_info=True)
