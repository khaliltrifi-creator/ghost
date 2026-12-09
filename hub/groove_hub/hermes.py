"""Attached connections to Hermes' canonical gateway, one per bot profile.

Ghost Bot never runs a second agent loop: every turn, tool call, memory write and bot-to-bot message
happens inside Hermes. This module only attaches (the same way Hermes' own TUI/Desktop do, through
`hermes_cli.gateway_client.connect_gateway`) and relays JSON-RPC both ways.
"""
from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import os
import subprocess
import sys
import threading
from typing import Any

from .config import HERMES_AGENT, HERMES_EXE, ROOT, add_hermes_to_path, profile_home
from .transcript import visible_messages

add_hermes_to_path()

from hermes_cli.gateway_client import connect_gateway  # noqa: E402
from hermes_constants import reset_hermes_home_override, set_hermes_home_override  # noqa: E402

log = logging.getLogger("groove.hermes")
NOISY_EVENTS = {"platforms.changed"}


# Methods that are safe to send twice: they only attach or read. prompt.submit is left out on purpose: Hermes
# resolves a stored session for it by itself, and a retry after a vague failure could send a message twice.
SAFE_RETRY = {"image.attach", "image.attach_bytes", "file.attach", "session.mutate", "session.describe", "session.history"}


def _needs_reattach(method: str, exc: Exception) -> bool:
    text = str(exc).lower()
    if text == "permission_denied" or getattr(exc, "code", None) == 4001:
        return True
    if "session not found" in text or "not in memory" in text:
        return True
    return method in SAFE_RETRY and "request_failed" in text


class Hub:
    """Fan-out of hub messages to every connected app socket."""

    def __init__(self) -> None:
        self.sockets: set = set()
        self.watchers: list = []  # callables (profile, event) for hub-side listeners (notifications)
        # callables (profile, frame) -> True when the hub itself answers that server -> client request (approvals)
        self.request_watchers: list = []
        # async callables (profile) run each time a bot's connection comes up (approvals re-reads waiting asks)
        self.connect_watchers: list = []

    async def send(self, message: dict) -> None:
        data = json.dumps(message, default=str)
        for ws in list(self.sockets):
            try:
                await ws.send_text(data)
            except Exception:  # noqa: BLE001 - socket went away
                self.sockets.discard(ws)


HUB = Hub()


def _hub_takes(profile: str, frame: dict) -> bool:
    """True when a hub-side watcher answers this request itself (approvals.py), so the apps don't get the raw frame."""
    for watcher in HUB.request_watchers:
        with contextlib.suppress(Exception):
            if watcher(profile, frame):
                return True
    return False


_BG: set = set()


def _spawn_bg(coro) -> None:
    task = asyncio.get_running_loop().create_task(coro)
    _BG.add(task)
    task.add_done_callback(_BG.discard)


class GatewayLink:
    """One attached gateway connection for one profile, kept alive with backoff."""

    def __init__(self, profile: str) -> None:
        self.profile = profile
        self.client = None
        self.state = "connecting"
        self.detail = ""
        self.ready = asyncio.Event()
        self.attached: set[str] = set()
        self.moved: dict[str, str] = {}  # stored session id -> the id Hermes gave it on resume
        self.stored_of: dict[str, str] = {}  # the id Hermes gave a session on resume or create -> its stored id
        self.task = asyncio.create_task(self._run(), name=f"link:{profile}")

    def status(self) -> dict:
        return {"profile": self.profile, "state": self.state, "detail": self.detail}

    async def _set(self, state: str, detail: str = "") -> None:
        self.state, self.detail = state, detail
        await HUB.send({"type": "link", **self.status()})

    async def _run(self) -> None:
        backoff = 1.0
        while True:
            if self._gone():
                # A deleted bot: stop. Reconnecting made Hermes open a fresh database under the missing profile
                # every few seconds, which Hermes then reported as its database being replaced.
                self.client = None
                self.ready.clear()
                await self._set("gone", "This bot no longer exists.")
                if LINKS.get(self.profile) is self:
                    LINKS.pop(self.profile, None)
                return
            token = set_hermes_home_override(str(profile_home(self.profile)))
            try:
                async with connect_gateway() as client:
                    with contextlib.suppress(Exception):
                        await client.rpc("client.capabilities", server_requests=True)
                    self.client = client
                    await self._reattach()
                    self.ready.set()
                    backoff = 1.0
                    await self._set("connected")
                    for on_connect in HUB.connect_watchers:
                        _spawn_bg(on_connect(self.profile))
                    while True:
                        frame = await client.events.get()
                        if isinstance(frame, Exception):
                            raise frame
                        params = frame.get("params") or {}
                        if frame.get("method") == "event":
                            if params.get("type") in NOISY_EVENTS:
                                continue
                            await HUB.send({"type": "event", "profile": self.profile, "event": params})
                            for watcher in HUB.watchers:
                                with contextlib.suppress(Exception):
                                    watcher(self.profile, params)
                        else:  # server -> client request (sudo, secret, clarify, ...)
                            if not _hub_takes(self.profile, frame):
                                await HUB.send({"type": "request", "profile": self.profile, "frame": frame})
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - report, back off, reconnect
                self.client = None
                self.ready.clear()
                await self._set("error", f"{type(exc).__name__}: {exc}"[:300])
            finally:
                reset_hermes_home_override(token)
            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, 30.0)

    async def call(self, method: str, params: dict | None = None, timeout: float = 60) -> Any:
        """Hermes accepts session writes only from a connection attached to that session, and after a hub or
        gateway restart the session's runtime may be gone from memory (4001 "session not found", which reaches
        us as request_failed). Re-attach once with session.resume and retry, so a photo or file sent to an open
        chat never fails with request_failed or permission_denied."""
        params = dict(params or {})
        if self.state == "gone":
            raise RuntimeError(f"{self.profile} no longer exists")
        sid = asked = params.get("session_id")
        if sid and sid in self.moved:
            params["session_id"] = sid = self.moved[sid]
        await asyncio.wait_for(self.ready.wait(), timeout=25)
        try:
            result = await self.client.rpc(method, _timeout=timeout, **params)
        except Exception as exc:  # noqa: BLE001
            if not sid or method in ("session.resume", "session.create") or not _needs_reattach(method, exc):
                raise
            log.info("re-attaching %s/%s after %s on %s", self.profile, sid, exc, method)
            snap = await self.client.rpc("session.resume", _timeout=60, session_id=sid)
            fresh = (snap or {}).get("session_id") if isinstance(snap, dict) else None
            if fresh and fresh != sid:
                self.moved[sid] = fresh
                params["session_id"] = fresh
            self.attached.add(params["session_id"])
            # A resumed session can come back "lazy": its runtime joins Hermes' session map a moment later. Ask
            # Hermes to start it (if this Hermes has session.activate), then retry for up to ~9 s.
            with contextlib.suppress(Exception):
                await self.client.rpc("session.activate", _timeout=30, session_id=params["session_id"])
            for wait in (0, 0.4, 0.8, 1.5, 2.5, 4):
                await asyncio.sleep(wait)
                try:
                    result = await self.client.rpc(method, _timeout=timeout, **params)
                    break
                except Exception as again:  # noqa: BLE001
                    if wait == 4 or not _needs_reattach(method, again):
                        raise
        if method in ("session.resume", "session.create") and isinstance(result, dict):
            fresh = result.get("session_id") or params.get("session_id")
            if fresh:
                self.attached.add(fresh)
                if sid and fresh != sid:
                    self.moved[sid] = fresh
                stored = result.get("stored_session_id") or asked
                if stored:
                    self.stored_of[fresh] = self.stored_of.get(stored, stored)
        if method in ("session.resume", "session.history") and isinstance(result, dict) and isinstance(result.get("messages"), list):
            result = {**result, "messages": visible_messages(result["messages"])}
        return result

    def stored_id(self, session_id: str) -> str:
        """The stored id of a session, from the id an event carries (Hermes gives a session a new id on resume)."""
        return self.stored_of.get(session_id, session_id)

    def _gone(self) -> bool:
        return self.profile != "default" and not profile_home(self.profile).is_dir()

    async def _reattach(self) -> None:
        for sid in list(self.attached):
            with contextlib.suppress(Exception):
                await self.client.rpc("session.resume", _timeout=60, session_id=sid)

    async def reply(self, frame: dict) -> None:
        await asyncio.wait_for(self.ready.wait(), timeout=25)
        await self.client.websocket.send(json.dumps(frame))


LINKS: dict[str, GatewayLink] = {}


def link(profile: str | None) -> GatewayLink:
    name = profile or "default"
    if name not in LINKS or LINKS[name].state == "gone":
        LINKS[name] = GatewayLink(name)
    return LINKS[name]


def run_hermes(*args: str, timeout: float = 90) -> tuple[int, str]:
    """Run the Hermes CLI (used only for config writes it has no RPC for)."""
    proc = subprocess.run([str(HERMES_EXE), *args], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=timeout,
                          encoding="utf-8", errors="replace",
                          env={**os.environ, "PYTHONIOENCODING": "utf-8"},
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return proc.returncode, (proc.stdout + proc.stderr).strip()


def complete(profile: str, system: str, user: str, timeout: float = 120, max_tokens: int = 4000, task: str | None = None) -> str:
    """Use Hermes' tool-free inference in a child process. Its dependency bootstrap can exit or relaunch."""
    proc = subprocess.run(
        [sys.executable, "-m", "groove_hub.aux_worker"], cwd=ROOT / "hub",
        env={**os.environ, "GROOVE_AUX_AGENT": str(HERMES_AGENT), "HERMES_HOME": str(profile_home(profile)),
             "HERMES_DISABLE_LAZY_INSTALLS": "1", "PYTHONIOENCODING": "utf-8"},
        input=json.dumps({"system": system, "user": user, "timeout": timeout, "max_tokens": max_tokens, "task": task}),
        capture_output=True, encoding="utf-8", errors="replace", timeout=timeout + 20,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Hermes memory helper exited with code {proc.returncode}.")
    for line in reversed(proc.stdout.splitlines()):
        if line.startswith("GROOVE_AUX_RESULT "):
            return json.loads(line.removeprefix("GROOVE_AUX_RESULT "))
    raise RuntimeError("Hermes memory helper produced no result.")


def vault_worker(profile: str, args: dict, timeout: float = 60) -> dict:
    """List or bind one bot's vault items in a child process (see vault_worker.py). Never returns a secret."""
    proc = subprocess.run(
        [sys.executable, "-m", "groove_hub.vault_worker"], cwd=ROOT / "hub",
        env={**os.environ, "GROOVE_AUX_AGENT": str(HERMES_AGENT), "HERMES_HOME": str(profile_home(profile)),
             "HERMES_DISABLE_LAZY_INSTALLS": "1", "PYTHONIOENCODING": "utf-8"},
        input=json.dumps(args), capture_output=True, encoding="utf-8", errors="replace", timeout=timeout,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    for line in reversed(proc.stdout.splitlines()):
        if line.startswith("GROOVE_VAULT_RESULT "):
            return json.loads(line.removeprefix("GROOVE_VAULT_RESULT "))
    raise RuntimeError(f"The vault helper could not do that (exit code {proc.returncode}).")


def account_usage(provider: str = "openai-codex", timeout: float = 45) -> dict:
    """Hermes' live account-usage snapshot for a subscription provider (e.g. the ChatGPT/Codex plan: how much of
    the short and weekly windows is used, with reset times). Real numbers only — returns {available: False, ...}
    when nothing is exposed. Runs in a child process so Hermes' bootstrap can't disturb the hub."""
    try:
        proc = subprocess.run(
            [sys.executable, "-m", "groove_hub.usage_worker"], cwd=ROOT / "hub",
            env={**os.environ, "GROOVE_AUX_AGENT": str(HERMES_AGENT), "HERMES_HOME": str(profile_home("default")),
                 "GROOVE_USAGE_PROVIDER": provider, "HERMES_DISABLE_LAZY_INSTALLS": "1", "PYTHONIOENCODING": "utf-8"},
            capture_output=True, encoding="utf-8", errors="replace", timeout=timeout,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except Exception as exc:  # noqa: BLE001
        return {"available": False, "provider": provider, "reason": type(exc).__name__}
    for line in reversed(proc.stdout.splitlines()):
        if line.startswith("GROOVE_USAGE_RESULT "):
            try:
                return json.loads(line.removeprefix("GROOVE_USAGE_RESULT "))
            except ValueError:
                break
    return {"available": False, "provider": provider, "reason": "no result"}


_ENV_LOCK = threading.Lock()


def _write_env_line(path, name: str, value: str) -> None:
    """Set (or, with an empty value, remove) NAME=value in a .env file, keeping every other line."""
    from pathlib import Path
    path = Path(path)
    lines = path.read_text(encoding="utf-8", errors="replace").splitlines() if path.is_file() else []
    def is_name(line: str) -> bool:
        head, sep, _ = line.strip().partition("=")
        return bool(sep) and head.strip().removeprefix("export ").strip() == name
    kept = [line for line in lines if not is_name(line)]
    if value:
        kept.append(f"{name}={value}")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".groove-tmp")
    tmp.write_text("\n".join(kept) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def save_env_key(profile: str, name: str, value: str) -> None:
    """Store a provider's API key in one bot's own .env (an empty value removes it). Hermes' gateway can't do this for
    every provider: model.save_key answers "unknown provider" for OpenRouter, which Hermes keeps out of its registry on
    purpose (24 Nov 2026). Hermes' own writer is used when it exists, so its locks and file rules still apply; the
    credential pool re-seeds from .env and treats a changed key as a rotation. Blocking: call from a worker thread."""
    home = profile_home(profile)
    with _ENV_LOCK:
        token = set_hermes_home_override(str(home))
        try:
            saver = None
            if value:
                with contextlib.suppress(Exception):
                    from hermes_cli.credential_lifecycle import save_provider_env_credential as saver
            try:
                if saver is None:
                    raise LookupError
                saver(name, value)
            except (LookupError, TypeError):  # older or newer Hermes without that writer, or another signature
                _write_env_line(home / ".env", name, value)
        finally:
            reset_hermes_home_override(token)


def profile_model(profile: str) -> dict:
    """The model a profile's own config names (provider + model + base_url)."""
    token = set_hermes_home_override(str(profile_home(profile)))
    try:
        from hermes_cli.config import read_user_config_raw
        m = (read_user_config_raw() or {}).get("model") or {}
    finally:
        reset_hermes_home_override(token)
    provider = str(m.get("provider") or "")
    base = str(m.get("base_url") or "")
    if provider == "custom" and ":11434" in base:
        provider = "ollama"
    elif provider == "custom" and ":8080" in base:
        provider = "llamacpp"
    return {"provider": provider, "model": str(m.get("default") or ""), "baseUrl": base}
