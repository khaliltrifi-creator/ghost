"""Per-bot notifications: each bot speaks under its own name, delivered by Ghost Bot.

Where a bot message comes from does not matter: a reply to the user, a routine (cron) that fires
while nobody is looking, a finished background task. The hub watches every bot's canonical
"Bot Chat" (a cheap `session.list` message count, plus a nudge from live `message.complete`
events), reads the new rows with `session.history`, and decides per device:

  in the app, looking at that chat   nothing (the message is on screen)
  in the app, somewhere else         the app shows its own banner (frontend)
  Windows, app not focused           a Windows toast: title = bot name, app = "Ghost Bot", bot picture
  Mac, app not focused               a macOS notification from the Ghost Bot helper (mac_notify.py), same look
  phone / browser in the background  Web Push to every subscribed device (iOS 16.4+ Home Screen app,
                                     desktop browsers). Title = bot name, the app is Ghost Bot.

Web Push is implemented here with `cryptography` and `jwt` (both already in Hermes' venv):
RFC 8291 message encryption (aes128gcm) and RFC 8292 VAPID. No third-party push service account
is needed; the browser vendor's push service delivers it.
"""
from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import os
import re
import struct
import urllib.request
import subprocess
import sys
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from .config import AVATAR_DIR, STATE_DIR

log = logging.getLogger("groove.notify")

PUSH_FILE = STATE_DIR / "push.json"
ICON_DIR = STATE_DIR / "notify-icons"
AUMID = "GrooveBot.App"
POLL_S = 8.0
BOT_CHAT = "Bot Chat"


def b64u(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64u(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


# ---------------------------------------------------------------------------- stored state

class PushStore:
    """push.json: VAPID key pair, subscriptions, per-bot mutes. Never leaves this PC."""

    def __init__(self) -> None:
        try:
            self.data = json.loads(PUSH_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self.data = {}
        if not self.data.get("vapid"):
            from cryptography.hazmat.primitives import serialization
            from cryptography.hazmat.primitives.asymmetric import ec
            key = ec.generate_private_key(ec.SECP256R1())
            pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                    serialization.NoEncryption()).decode()
            pub = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
            self.data["vapid"] = {"private": pem, "public": b64u(pub)}
            self.save()
        self.data.setdefault("subs", [])
        self.data.setdefault("muted", {})
        self.data.setdefault("desktop", True)

    def save(self) -> None:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = PUSH_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=2), encoding="utf-8")
        tmp.replace(PUSH_FILE)

    @property
    def public_key(self) -> str:
        return self.data["vapid"]["public"]

    def subscribe(self, sub: dict, device: str) -> None:
        endpoint = str(sub.get("endpoint") or "")
        keys = sub.get("keys") or {}
        if not endpoint.startswith("https://") or not keys.get("p256dh") or not keys.get("auth"):
            raise ValueError("Not a push subscription.")
        self.data["subs"] = [s for s in self.data["subs"] if s["endpoint"] != endpoint]
        self.data["subs"].append({"endpoint": endpoint, "keys": {"p256dh": keys["p256dh"], "auth": keys["auth"]},
                                  "device": device[:60], "added": time.time()})
        self.save()

    def unsubscribe(self, endpoint: str) -> None:
        self.data["subs"] = [s for s in self.data["subs"] if s["endpoint"] != endpoint]
        self.save()


# ---------------------------------------------------------------------------- Web Push (RFC 8291 / 8292)

def encrypt_payload(payload: bytes, p256dh: str, auth: str) -> bytes:
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF

    ua_public = unb64u(p256dh)
    auth_secret = unb64u(auth)
    ua_key = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_public)
    as_key = ec.generate_private_key(ec.SECP256R1())
    as_public = as_key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    shared = as_key.exchange(ec.ECDH(), ua_key)
    ikm = HKDF(hashes.SHA256(), 32, auth_secret, b"WebPush: info\x00" + ua_public + as_public).derive(shared)
    salt = os.urandom(16)
    cek = HKDF(hashes.SHA256(), 16, salt, b"Content-Encoding: aes128gcm\x00").derive(ikm)
    nonce = HKDF(hashes.SHA256(), 12, salt, b"Content-Encoding: nonce\x00").derive(ikm)
    record = AESGCM(cek).encrypt(nonce, payload + b"\x02", None)
    return salt + struct.pack("!I", 4096) + bytes([len(as_public)]) + as_public + record


def vapid_header(store: PushStore, endpoint: str) -> str:
    import jwt
    parts = urlsplit(endpoint)
    claims = {"aud": f"{parts.scheme}://{parts.netloc}", "exp": int(time.time()) + 12 * 3600,
              "sub": "https://github.com/Syst4n/Ghost-Bot"}
    token = jwt.encode(claims, store.data["vapid"]["private"], algorithm="ES256")
    return f"vapid t={token}, k={store.public_key}"


def send_web_push(store: PushStore, sub: dict, message: dict) -> int:
    import httpx
    body = encrypt_payload(json.dumps(message, ensure_ascii=False).encode(), sub["keys"]["p256dh"], sub["keys"]["auth"])
    response = httpx.post(sub["endpoint"], content=body, timeout=15, headers={
        "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", "TTL": "86400",
        "Urgency": "high", "Topic": re.sub(r"[^A-Za-z0-9_-]", "", str(message.get("profile") or "groove"))[:32] or "groove",
        "Authorization": vapid_header(store, sub["endpoint"]),
    })
    return response.status_code


# ---------------------------------------------------------------------------- Windows toast

def _ps(script: str, timeout: float = 20) -> tuple[int, str]:
    encoded = base64.b64encode(script.encode("utf-16-le")).decode()
    proc = subprocess.run(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
                           "-EncodedCommand", encoded], capture_output=True, text=True, timeout=timeout,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return proc.returncode, (proc.stdout + proc.stderr).strip()


def _xml(text: str) -> str:
    return (text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;").replace("'", "&apos;"))


def register_windows_app(icon: Path | None) -> None:
    """Toasts carry the app name "Ghost Bot" through a registered AppUserModelID (no installer needed)."""
    if os.name != "nt":
        return
    key = rf"HKCU\Software\Classes\AppUserModelId\{AUMID}"
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    subprocess.run(["reg", "add", key, "/v", "DisplayName", "/t", "REG_EXPAND_SZ", "/d", "Ghost Bot", "/f"],
                   capture_output=True, creationflags=flags)
    if icon and icon.is_file():
        subprocess.run(["reg", "add", key, "/v", "IconUri", "/t", "REG_EXPAND_SZ", "/d", str(icon), "/f"],
                       capture_output=True, creationflags=flags)
    subprocess.run(["reg", "add", key, "/v", "IconBackgroundColor", "/t", "REG_SZ", "/d", "FF121212", "/f"],
                   capture_output=True, creationflags=flags)


APPROVE_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


def approve_link(approval_id: str, choice: str) -> str:
    """A notification button's answer to a waiting approval (lib.rs `approval_from_url` reads it)."""
    return f"groovebot://approve/{approval_id}?choice={choice}"


def windows_toast(profile: str, title: str, body: str, image: Path | None, approve: str = "") -> tuple[int, str]:
    launch = f"groovebot://open/{profile}"
    picture = (f'<image placement="appLogoOverride" hint-crop="circle" src="{_xml(image.as_uri())}"/>'
               if image and image.is_file() else "")
    # A bot waiting for Owner's OK: Approve and Deny buttons on the toast itself.
    buttons = ("<actions>"
               f'<action content="Approve" arguments="{_xml(approve_link(approve, "once"))}" activationType="protocol"/>'
               f'<action content="Deny" arguments="{_xml(approve_link(approve, "deny"))}" activationType="protocol"/>'
               "</actions>") if approve and APPROVE_ID.match(approve) else ""
    xml = (f'<toast launch="{_xml(launch)}" activationType="protocol"><visual><binding template="ToastGeneric">'
           f"<text>{_xml(title)}</text><text>{_xml(body)}</text>{picture}</binding></visual>{buttons}"
           '<audio src="ms-winsoundevent:Notification.IM"/></toast>')
    script = (
        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null\n"
        "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null\n"
        "$doc = New-Object Windows.Data.Xml.Dom.XmlDocument\n"
        f"$doc.LoadXml(@'\n{xml}\n'@)\n"
        "$toast = New-Object Windows.UI.Notifications.ToastNotification $doc\n"
        f"$toast.Tag = '{re.sub(r'[^A-Za-z0-9_-]', '', approve or profile)[:60]}'\n"
        "$toast.Group = 'groove'\n"
        f"[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{AUMID}').Show($toast)\n"
    )
    return _ps(script)


def icon_for(profile: str) -> Path | None:
    """The bot's picture for a toast: a photo avatar is cropped here; shape mascots come from the app."""
    target = ICON_DIR / f"{profile}.png"
    photo = AVATAR_DIR / f"{profile}.img"
    if photo.is_file() and (not target.is_file() or target.stat().st_mtime < photo.stat().st_mtime):
        with contextlib.suppress(Exception):
            from PIL import Image
            ICON_DIR.mkdir(parents=True, exist_ok=True)
            with Image.open(photo) as img:
                img = img.convert("RGB")
                side = min(img.size)
                left, top = (img.width - side) // 2, (img.height - side) // 2
                img.crop((left, top, left + side, top + side)).resize((96, 96), Image.LANCZOS).save(target, "PNG")
    return target if target.is_file() else None


# ---------------------------------------------------------------------------- this computer's own banner

# Which native notification this hub's computer shows: a Windows toast or a macOS notification ('' elsewhere).
DESKTOP = "windows" if os.name == "nt" else "mac" if sys.platform == "darwin" else ""


async def desktop_notify(profile: str, title: str, body: str, approve: str = "") -> tuple[int, str]:
    """Show the bot's message as this computer's own notification, with the bot's picture. `approve` is a waiting
    approval's id: the notification then carries Approve and Deny buttons."""
    image = await asyncio.to_thread(icon_for, profile)
    if DESKTOP == "windows":
        return await asyncio.to_thread(windows_toast, profile, title, body, image, approve)
    if DESKTOP == "mac":
        from . import mac_notify
        return await asyncio.to_thread(mac_notify.show, profile, title, body, image, approve=approve)
    return 1, "no desktop notifications on this system"


# ---------------------------------------------------------------------------- message text

MD = re.compile(r"```[\s\S]*?```|`([^`]*)`|!\[[^\]]*\]\([^)]*\)|\[([^\]]+)\]\([^)]*\)|[*_#>~]+")


def clean(text: str, limit: int = 180) -> str:
    def sub(m: re.Match) -> str:
        if m.group(0).startswith("```choices"):
            return " (pick an answer) "
        if m.group(0).startswith("```"):
            return " (code) "
        if m.group(0).startswith("!["):
            return " (image) "
        return m.group(1) or m.group(2) or ""
    out = re.sub(r"\s+", " ", MD.sub(sub, text or "")).strip()
    return out if len(out) <= limit else out[: limit - 1].rstrip() + "…"


RELAY_IN = re.compile(r"^Message from\s+(?:\S+\s+)?[^\n(]+?\s*\(@[\w.-]+\):", re.S)


def _text(row: dict) -> str:
    for key in ("text", "content"):
        value = row.get(key)
        if isinstance(value, str):
            return value
        if isinstance(value, list):
            return "\n".join(p if isinstance(p, str) else str(p.get("text") or "") for p in value)
    return ""


def row_ts(value) -> float:
    """A Hermes row's time in seconds (a number, or an ISO time), 0 when unknown."""
    if isinstance(value, (int, float)):
        return float(value) / (1000 if value > 1e11 else 1)
    if isinstance(value, str) and value:
        with contextlib.suppress(ValueError):
            return float(value)
        from datetime import datetime
        with contextlib.suppress(ValueError):
            return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    return 0.0


def bot_messages(rows: list[dict], after: int) -> list[dict]:
    """New rows a person would want to hear about: bot replies and routine results, not bot-to-bot
    chatter (a turn started by a teammate's relay message) or silent turns."""
    out = []
    started_by_relay = False
    for row in rows:
        rid = int(row.get("row_id") or 0)
        text = _text(row)
        if row.get("role") == "user":
            notes = (row.get("display_metadata") or {}).get("completion_note") or []
            cron = any(str(n).startswith('["cron",') for n in notes) if isinstance(notes, list) else False
            started_by_relay = bool(row.get("display_kind")) and bool(RELAY_IN.match(text))
            if cron and rid > after and text.strip():
                body = re.sub(r"^Cronjob Response: [^\n]+\n\(job_id: [^\n]+\)\n-+\s*", "", text)
                body = body.split("\n\nTo stop or manage this job,")[0]
                out.append({"row": rid, "text": body, "kind": "routine", "ts": row.get("timestamp")})
            continue
        if row.get("role") != "assistant" or rid <= after or started_by_relay:
            continue
        if row.get("display_kind") == "failed_turn" or not text.strip() or re.fullmatch(r"\s*\[SILENT\]\s*", text, re.I):
            continue
        out.append({"row": rid, "text": text, "kind": "reply", "ts": row.get("timestamp")})
    return out


def thread_news(rows: list[dict], after: int | None) -> list[dict]:
    """A thread's replies to tell Owner about: those after `after`, or, the first time the hub sees the thread, those
    of its latest turn (everything after Owner's last message)."""
    if after is None:
        after = max((int(r.get("row_id") or 0) for r in rows if r.get("role") == "user"), default=0)
    # Every answer in a thread is for Owner, also the one a teammate's reply woke (bot_messages skips those turns,
    # which in the bot's chat are bot-to-bot).
    out = []
    for row in rows:
        rid, text = int(row.get("row_id") or 0), _text(row)
        if row.get("role") != "assistant" or rid <= after or row.get("display_kind") == "failed_turn":
            continue
        if text.strip() and not re.fullmatch(r"\s*\[SILENT\]\s*", text, re.I):
            out.append({"row": rid, "text": text, "kind": "reply", "ts": row.get("timestamp")})
    return out


# ---------------------------------------------------------------------------- the notifier

def _read_through(profile: str) -> float:
    """Up to when Owner has read this bot's chat, on any device (seconds)."""
    from . import store
    try:
        return float(store.chat_reads().get(profile) or 0)
    except Exception:  # noqa: BLE001 - a read-state hiccup must not stop notifications
        return 0.0


def send_ntfy(conf: dict, message: dict) -> int:
    """iPhone alerts without a paid Apple developer account: the free ntfy app (App Store) subscribes to a
    private topic and Apple's push wakes it. Tapping opens Ghost Bot on that bot's chat (groovebot://)."""
    body = {"topic": conf["topic"], "title": message["title"], "message": message["body"],
            "click": f"groovebot://chat/{message['profile']}"}  # no tags: ntfy turns a tag into an emoji in the title
    headers = {"Content-Type": "application/json"}
    if conf.get("token"):
        headers["Authorization"] = f"Bearer {conf['token']}"
    request = urllib.request.Request(conf.get("server") or "https://ntfy.sh", method="POST", headers=headers,
                                     data=json.dumps(body).encode())
    from .config import tls_context
    with urllib.request.urlopen(request, timeout=15, context=tls_context()) as response:  # noqa: S310 - the server Owner chose
        return response.status


LOG_FILE = PUSH_FILE.with_name("notify-log.json")  # the last 40 deliveries, kept across hub restarts


def _read_log() -> list[dict]:
    try:
        data = json.loads(LOG_FILE.read_text(encoding="utf-8"))
        return data[-40:] if isinstance(data, list) else []
    except (OSError, ValueError):
        return []


def _write_log(entries: list[dict]) -> None:
    try:
        LOG_FILE.write_text(json.dumps(entries, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass


ALERT_GRACE_S = 2.5  # how long an alert waits for a device's fresh presence before going to the other devices
PHONE_FRESH_S = 45  # the phone resends its presence every 20 s while on screen


class Notifier:
    def __init__(self, hub, link, roster) -> None:
        self.hub = hub          # fan-out to app sockets (hermes.HUB)
        self.link = link        # profile -> GatewayLink
        self.roster = roster    # async () -> [{"profile", "name"}]
        self.store = PushStore()
        self.presence: dict[Any, dict] = {}
        self.counts: dict[str, int] = {}
        self.last_row: dict[str, int] = {}
        self.last_ts: dict[str, float] = {}  # time of the newest message already notified (or read), per bot
        self.chat_ids: dict[str, str] = {}
        self.nudged: set[str] = set()
        self._thread_checks: set[asyncio.Task] = set()
        self.wake = asyncio.Event()
        self.task: asyncio.Task | None = None
        self.log: list[dict] = _read_log()

    # --- presence: every app socket says what it shows
    def set_presence(self, ws, info: dict) -> None:
        self.presence[ws] = {
            "device": str(info.get("device") or "web")[:20], "visible": bool(info.get("visible")),
            "focused": bool(info.get("focused")), "profile": str(info.get("profile") or ""),
            "view": str(info.get("view") or ""), "box": str(info.get("box") or "")[:120],
            "pushEndpoint": str(info.get("pushEndpoint") or "")[:4096],
            "seen": time.time(),
        }

    def drop(self, ws) -> None:
        self.presence.pop(ws, None)

    def _desktop_focused(self) -> bool:
        return any(p["device"] == "desktop" and p["focused"] and p["visible"] for p in self.presence.values())

    def _in_ask_box(self, profile: str) -> bool:
        """The desktop app's Ask box is showing this bot's answer (Settings > "Answers in the box"): it is already on
        screen, so no other alert is sent for it."""
        now = time.time()
        return any(p["device"] == "desktop" and p.get("box") == profile and now - p.get("seen", 0) < PHONE_FRESH_S
                   for p in self.presence.values())

    def _active_device(self) -> str:
        """The client the owner is using right now (fresh, visible, foreground), or '' (Owner, 28 Nov 2026: while one
        device is in use the others get no alert). Clients heartbeat their presence, so a stale one doesn't count."""
        now = time.time()
        for p in self.presence.values():
            if not p.get("visible") or now - p.get("seen", 0) >= PHONE_FRESH_S:
                continue
            if p["device"] in ("phone", "phone-native"):
                return "iPhone"
            if p.get("focused"):
                return "PC" if p["device"] == "desktop" else "web"
        return ""

    def presence_summary(self) -> list[dict]:
        """What each connected client reports right now, for Settings/diag and the notify log. No secrets:
        the push endpoint is reduced to its host so a stuck 'notifies everywhere' can be read at a glance."""
        now = time.time()
        out = []
        for p in self.presence.values():
            age = round(now - p.get("seen", 0), 1)
            out.append({"device": p.get("device"), "visible": p.get("visible"), "focused": p.get("focused"),
                        "view": p.get("view"), "profile": p.get("profile"), "box": p.get("box"), "ageS": age,
                        "fresh": age < PHONE_FRESH_S, "hasPush": bool(p.get("pushEndpoint"))})
        return out

    def _visible_push_endpoints(self) -> set[str]:
        return {p["pushEndpoint"] for p in self.presence.values()
                if p["visible"] and p["pushEndpoint"] and (p["focused"] or p["device"] == "phone")}

    # --- sources
    def nudge(self, profile: str) -> None:
        self.nudged.add(profile)
        self.wake.set()

    def nudge_thread(self, profile: str, thread: dict) -> None:
        """A turn ended in one of the bot's task threads. Only "Bot Chat" was watched, so a thread's answer came with
        no alert (KHA-77). Its new replies are told like the chat's, under the thread's title."""
        with contextlib.suppress(RuntimeError):  # no running loop (tests)
            task = asyncio.get_running_loop().create_task(self._check_thread(profile, thread))
            self._thread_checks.add(task)
            task.add_done_callback(self._thread_checks.discard)

    async def _check_thread(self, profile: str, thread: dict) -> None:
        await asyncio.sleep(1.2)  # the turn's last rows land in Hermes' store just after message.complete
        try:
            bot = self.link(profile)
            history = (await bot.call("session.history", {"session_id": thread["sessionId"]}, timeout=30)).get("messages") or []
            key = f"{profile}~{thread['id']}"
            fresh = thread_news(history, self.last_row.get(key))
            if not fresh:
                return
            self.last_row[key] = max(m["row"] for m in fresh)
            name = next((b["name"] for b in await self.roster() if b["profile"] == profile), profile)
            await self.deliver(profile, name, fresh, thread=thread)
        except Exception as exc:  # noqa: BLE001 - a missed alert must not break the hub
            log.warning("thread notify for %s failed: %s", profile, exc)

    def start(self) -> None:
        if not self.task:
            self.task = asyncio.create_task(self._run(), name="notifier")

    async def _run(self) -> None:
        await asyncio.sleep(4)
        icon = ICON_DIR / "app.png"
        with contextlib.suppress(Exception):  # Windows toasts show the app's logo (new skull logo, 24 Nov 2026)
            from .config import DIST
            logo = DIST / "icon-256.png"
            if logo.is_file() and (not icon.is_file() or icon.read_bytes() != logo.read_bytes()):
                ICON_DIR.mkdir(parents=True, exist_ok=True)
                icon.write_bytes(logo.read_bytes())
        with contextlib.suppress(Exception):
            await asyncio.to_thread(register_windows_app, icon if icon.is_file() else None)
        first = True
        while True:
            try:
                bots = await self.roster()
                for bot in bots:
                    with contextlib.suppress(Exception):
                        await self._check(bot["profile"], bot["name"], quiet=first)
                first = False
            except Exception as exc:  # noqa: BLE001 - keep watching
                log.warning("notifier pass failed: %s", exc)
            self.wake.clear()
            with contextlib.suppress(asyncio.TimeoutError):
                await asyncio.wait_for(self.wake.wait(), timeout=POLL_S)
            await asyncio.sleep(1.2 if self.nudged else 0)
            self.nudged.clear()

    async def _check(self, profile: str, name: str, quiet: bool) -> None:
        bot = self.link(profile)
        if bot.state != "connected":
            return
        listed = (await bot.call("session.list", {"title": BOT_CHAT, "include_hidden": True}, timeout=10)).get("sessions") or []
        if not listed:
            return
        row = listed[0]
        sid, count = row.get("id"), int(row.get("message_count") or 0)
        if self.chat_ids.get(profile) == sid and self.counts.get(profile) == count and profile not in self.nudged:
            return
        self.chat_ids[profile], self.counts[profile] = sid, count
        history = (await bot.call("session.history", {"session_id": sid}, timeout=30)).get("messages") or []
        newest = max((int(r.get("row_id") or 0) for r in history), default=0)
        after = self.last_row.get(profile)
        self.last_row[profile] = max(newest, after or 0)
        # Hermes can write old messages again under new row ids (a compacted or reloaded chat), which brought back
        # notifications Owner had already read (Dec 2026). Only a message newer than what he read, and newer than the
        # last one we told him about, is news.
        newest_ts = max((row_ts(r.get("timestamp")) for r in history), default=0.0)
        seen = self.last_ts.get(profile)
        self.last_ts[profile] = max(newest_ts, seen or 0.0)
        if quiet or after is None or seen is None:
            return
        read = await asyncio.to_thread(_read_through, profile)
        fresh = [m for m in bot_messages(history, after)
                 if not (t := row_ts(m.get("ts"))) or t > max(seen, read)]
        if fresh:
            await self.deliver(profile, name, fresh)

    # --- delivery
    async def deliver(self, profile: str, name: str, fresh: list[dict], thread: dict | None = None) -> None:
        latest = fresh[-1]
        body = clean(latest["text"]) or "Sent you a message"
        if len(fresh) > 1:
            body = f"{body} (+{len(fresh) - 1} more)"
        # A thread's alert names the thread ("Dana · Riga day plan") and opens it (KHA-77).
        title = f"{name} · {thread['title']}" if thread else name
        chat = f"{profile}~{thread['id']}" if thread else profile
        extra = {"thread": thread["id"]} if thread else {}
        record = {"ts": time.time(), "profile": profile, "title": title, "body": body, "kind": latest["kind"], "sent": [], **extra}
        if self.store.data["muted"].get(profile):
            record["sent"].append("muted")
        else:
            # Each client suppresses its own banner when the conversation is visible.
            await self.hub.send({"type": "notify", "profile": profile, "title": title, "body": body, "kind": latest["kind"],
                                 "ts": latest.get("ts"), **extra})
            if self.presence:
                record["sent"].append("in-app banner")
            # While the owner is actively using one device, the in-app banner there is enough: no Windows toast, push
            # or ntfy to any device (Owner, 28 Nov 2026: don't double-notify the devices he isn't on either).
            active = self._active_device()
            if not active and self.presence:
                # A device that just came back (the app opened from the alert's sound, a socket reconnecting) says
                # where it is a moment later. Without this wait the phone got an alert for the chat it showed
                # (KHA-59: the notify log had the phone on that chat 0.1 s after the alert went out).
                await asyncio.sleep(ALERT_GRACE_S)
                active = self._active_device()
            if self._in_ask_box(profile):
                record["sent"].append("quiet (answer shown in the Ask box)")
            elif active:
                record["sent"].append(f"quiet ({active} in use)")
            else:
                if DESKTOP and self.store.data.get("desktop", True):
                    code, out = await desktop_notify(profile, title, body)
                    record["sent"].append(DESKTOP if code == 0 else f"{DESKTOP} failed: {out[:120]}")
                url = f"/?bot={profile}" + (f"&thread={thread['id']}" if thread else "")
                record["sent"] += await self.push_all({"title": title, "body": body, "profile": profile, "chat": chat,
                                                        "url": url, "tag": f"groove-{chat}"},
                                                       skip=self._visible_push_endpoints())
                record["sent"] += await self.ntfy({"title": title, "body": body, "profile": profile})
        record["presence"] = self.presence_summary()  # who was connected when this was decided, for debugging
        self.log = (self.log + [record])[-40:]
        _write_log(self.log)
        log.info("notify %s: %s -> %s | active=%r presence=%s", profile, body[:60], ", ".join(record["sent"]) or "none",
                 self._active_device(), json.dumps(record["presence"], ensure_ascii=False))

    async def alert_approval(self, profile: str, name: str, entry: dict) -> None:
        """A bot waits for Owner's OK (approvals.py). Every app already shows the card; like a message, the other
        alerts go out only while no device is in use. Muting a bot does not hide this: the bot is stuck until he answers."""
        title = f"{name} needs your OK"
        body = clean(f"Wants to {entry['action']}", 180)
        record = {"ts": time.time(), "profile": profile, "title": title, "body": body, "kind": "approval", "sent": []}
        active = self._active_device()
        if active:
            record["sent"].append(f"quiet ({active} in use, card shown there)")
        else:
            if DESKTOP and self.store.data.get("desktop", True):
                code, out = await desktop_notify(profile, title, body, approve=entry["id"])
                record["sent"].append(DESKTOP if code == 0 else f"{DESKTOP} failed: {out[:120]}")
            record["sent"] += await self.push_all({"title": title, "body": body, "profile": profile,
                                                    "url": f"/?bot={profile}", "tag": f"groove-ok-{entry['id'][:12]}"})
            record["sent"] += await self.ntfy({"title": title, "body": body, "profile": profile})
        record["presence"] = self.presence_summary()
        self.log = (self.log + [record])[-40:]
        _write_log(self.log)
        log.info("approval %s: %s -> %s", profile, body[:60], ", ".join(record["sent"]) or "none")

    async def push_all(self, message: dict, skip: set[str] | None = None) -> list[str]:
        sent = []
        for sub in list(self.store.data["subs"]):
            if skip and sub["endpoint"] in skip:
                continue
            try:
                status = await asyncio.to_thread(send_web_push, self.store, sub, message)
            except Exception as exc:  # noqa: BLE001 - one device failing should not stop the rest
                sent.append(f"push error: {type(exc).__name__}")
                continue
            if status in (404, 410):
                # The browser dropped this subscription. Say so loudly: a quiet delete left the Home Screen web app
                # with no alerts and nothing in Settings or diag to show why (24 Nov 2026).
                self.store.unsubscribe(sub["endpoint"])
                log.warning("web push subscription for %s expired (%s) and was removed; turn notifications on again there",
                            sub["device"], status)
                sent.append(f"push expired ({sub['device']})")
            elif status >= 400:
                log.warning("web push to %s failed with %s", sub["device"], status)
                sent.append(f"push {status} ({sub['device']})")
            else:
                sent.append(f"push {status} ({sub['device']})")
        return sent

    def _phone_app_showing(self, profile: str) -> bool:
        """The iPhone app is on screen with this bot's chat open, so Owner sees the reply already.

        iOS often suspends the app without a last "visible: false", and the socket can linger for minutes, so a
        phone only counts as looking while it keeps resending its presence (every 20 s while on screen)."""
        now = time.time()
        return any(p["device"] == "phone-native" and p["visible"] and p.get("profile") == profile
                   and p.get("view") == "chat" and now - p.get("seen", 0) < PHONE_FRESH_S
                   for p in self.presence.values())

    async def ntfy(self, message: dict) -> list[str]:
        conf = self.store.data.get("ntfy") or {}
        if not conf.get("enabled") or not conf.get("topic"):
            return []
        try:
            status = await asyncio.to_thread(send_ntfy, conf, message)
        except Exception as exc:  # noqa: BLE001
            log.warning("ntfy alert failed: %s", type(exc).__name__)
            return [f"ntfy error: {type(exc).__name__}"]
        if status >= 400:
            log.warning("ntfy refused the alert with %s", status)
        return [f"ntfy {status}"]

    def last_ntfy(self) -> dict | None:
        """The newest alert that went to (or skipped) the phone, for Settings: when alerts stop, this shows
        whether the PC still sends them, which points at the phone's ntfy subscription instead."""
        for record in reversed(self.log):
            hit = next((s for s in record.get("sent", []) if s.startswith("ntfy")), None)
            if hit:
                return {"ts": record["ts"], "title": record.get("title"), "status": hit}
        return None

    async def test(self, profile: str, name: str) -> dict:
        """Send a sample through every route regardless of focus, for the Settings test button."""
        body = f"This is how {name} reaches you."
        out: dict[str, Any] = {}
        if DESKTOP and self.store.data.get("desktop", True):
            code, text = await desktop_notify(profile, name, body)
            out[DESKTOP] = "shown" if code == 0 else text[:200]
        out["push"] = await self.push_all({"title": name, "body": body, "profile": profile, "url": f"/?bot={profile}",
                                           "tag": f"groove-test-{profile}"})
        out["ntfy"] = await self.ntfy({"title": name, "body": body, "profile": profile})
        sent = [s for s in out["push"] + out["ntfy"]] + ([f"{DESKTOP} {out[DESKTOP]}"] if DESKTOP in out else [])
        self.log = (self.log + [{"ts": time.time(), "profile": profile, "title": f"{name} (test)", "body": body,
                                 "kind": "test", "sent": sent}])[-40:]
        _write_log(self.log)
        return out
