"""Thread notifications and choice descriptions (KHA-77). Run: python -m pytest tests/test_kha77.py"""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from groove_hub import abilities, notify


def _row(rid, role, text, **extra):
    return {"row_id": rid, "role": role, "content": text, **extra}


def test_first_sight_of_a_thread_tells_only_its_latest_turn():
    rows = [_row(1, "user", "plan riga"), _row(2, "assistant", "Old plan"), _row(3, "user", "now tallinn"),
            _row(4, "assistant", "Here is Tallinn")]
    assert [m["text"] for m in notify.thread_news(rows, None)] == ["Here is Tallinn"]
    assert notify.thread_news(rows, 4) == []


def test_an_answer_a_teammate_woke_is_still_news_in_a_thread():
    relay = "Message from Connor McGregor (@connor-mcgregor): Khabib, easily."
    rows = [_row(1, "user", "ask connor"), _row(2, "assistant", "[SILENT]"),
            _row(3, "user", relay, display_kind="relay"), _row(4, "assistant", "Connor picks Khabib.")]
    assert [m["text"] for m in notify.thread_news(rows, 2)] == ["Connor picks Khabib."]
    # The bot's own chat still keeps those turns quiet.
    assert notify.bot_messages(rows, 2) == []


def test_a_thread_alert_names_the_thread_and_opens_it():
    notifier = notify.Notifier.__new__(notify.Notifier)
    notifier.hub = SimpleNamespace(send=AsyncMock())
    notifier.store = SimpleNamespace(data={"desktop": True, "muted": {}, "subs": [{"endpoint": "e", "device": "phone"}]})
    notifier.presence, notifier.log = {}, []
    notifier.ntfy = AsyncMock(return_value=[])
    notify.ALERT_GRACE_S = 0
    with (patch.object(notify, "send_web_push", return_value=201) as push, patch.object(notify, "_write_log"),
          patch.object(notify, "DESKTOP", "")):
        thread = {"id": "ab12", "sessionId": "s1", "title": "Riga day plan"}
        asyncio.run(notifier.deliver("dana", "Dana", [{"text": "Done", "kind": "reply"}], thread=thread))
    sent = notifier.hub.send.await_args.args[0]
    assert sent["title"] == "Dana · Riga day plan" and sent["thread"] == "ab12"
    message = push.call_args.args[2]
    assert message["chat"] == "dana~ab12" and message["url"] == "/?bot=dana&thread=ab12"


def test_bots_are_told_to_write_a_line_under_each_choice():
    assert "new line" in abilities.ASK_NOTE and "\\n" in abilities.ASK_NOTE
