"""When a scheduled workflow is due (9 Dec 2026, KHA-66). Times are this computer's local time.

A schedule is {"every": "hour" | "day" | "weekdays" | "week", "time": "HH:MM", "day": "mon".."sun"}. A workflow is
due when its latest slot at or before now is later than its last run, so each slot fires once, and a slot missed
while the computer slept fires once when it wakes."""
from __future__ import annotations

from datetime import datetime, timedelta

DAYS = ("mon", "tue", "wed", "thu", "fri", "sat", "sun")
EVERY = ("hour", "day", "weekdays", "week")


def _clock(text: str) -> tuple[int, int]:
    try:
        hour, minute = (int(part) for part in str(text or "08:00").split(":", 1))
    except ValueError:
        return 8, 0
    return min(max(hour, 0), 23), min(max(minute, 0), 59)


def latest_slot(rule: dict, now: datetime) -> datetime | None:
    """The newest moment at or before `now` that this schedule names, or None for a rule it doesn't know."""
    every = rule.get("every")
    if every == "hour":
        return now.replace(minute=0, second=0, microsecond=0)
    if every not in EVERY:
        return None
    hour, minute = _clock(rule.get("time", "08:00"))
    slot = now.replace(hour=hour, minute=minute, second=0, microsecond=0)
    if slot > now:
        slot -= timedelta(days=1)
    if every == "weekdays":
        while slot.weekday() >= 5:
            slot -= timedelta(days=1)
    elif every == "week":
        day = DAYS.index(rule.get("day")) if rule.get("day") in DAYS else 0
        while slot.weekday() != day:
            slot -= timedelta(days=1)
    return slot


def due(rule: dict, last: float, now: float) -> bool:
    slot = latest_slot(rule, datetime.fromtimestamp(now))
    return slot is not None and slot.timestamp() > last


def describe(rule: dict) -> str:
    """Short words for the trigger card: "Every day at 08:00"."""
    every = rule.get("every")
    if every == "hour":
        return "Every hour"
    hour, minute = _clock(rule.get("time", "08:00"))
    at = f"{hour:02d}:{minute:02d}"
    if every == "weekdays":
        return f"Weekdays at {at}"
    if every == "week":
        day = rule.get("day") if rule.get("day") in DAYS else "mon"
        return f"Every {day.capitalize()} at {at}"
    return f"Every day at {at}"
