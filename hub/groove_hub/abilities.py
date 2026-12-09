"""Bot abilities that live in the app layer, not in each bot's SOUL.md.

  browser    a persistent Chromium profile per bot, so sign-ins survive between tasks
  guard      Hermes `pre_tool_call` hook (guard.py) + per-bot permissions + audit log
  planning   a per-turn note that tells the bot to plan from memory, skills and connected tools,
             with the matching skills and connectors already looked up by the hub
  picker     data for the composer's "/" command menu and "@" picker
  botctl     proposes edits for the owner to review in the Ghost Bot app

Everything is built on Hermes features: `browser.user_data_dir`, shell hooks with the `approve`
directive, `commands.catalog`, skills and MCP servers. The user signs in inside the bot's browser window.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from threading import Lock
from urllib.parse import urlsplit

from . import guard, router
from .config import HERMES_AGENT, PORT, ROOT, add_hermes_to_path, profile_home

add_hermes_to_path()

from hermes_constants import reset_hermes_home_override, set_hermes_home_override  # noqa: E402

SHARED_DIR = guard.SHARED_DIR  # outside AppData on purpose, see guard.py
BROWSER_DIR = SHARED_DIR / "browser"
HOOK_FILE = SHARED_DIR / "hooks" / "groove_guard.py"
BOTCTL_FILE = SHARED_DIR / "tools" / "botctl.py"
TAG_IMAGE_FILE = SHARED_DIR / "tools" / "tag_image.py"
HUB_FILE = SHARED_DIR / "hub.json"
HOOK_EVENT = "pre_tool_call"
HOOK_TIMEOUT = 20
BROWSER_MODES = ("own", "chrome", "fresh")
PLANNING_MODES = ("auto", "always", "off")
PYTHON = HERMES_AGENT / "venv" / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
_SETTINGS_LOCK = Lock()


def _quoted(path: Path) -> str:
    text = str(path)
    return f'"{text}"' if " " in text else text


def hook_command() -> str:
    return f"{_quoted(PYTHON)} {_quoted(HOOK_FILE)}"


# --------------------------------------------------------------------------- settings

def _table() -> dict:
    try:
        data = json.loads(guard.STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    return data if isinstance(data, dict) else {}


def settings(profile: str) -> dict:
    return guard.abilities(profile, _table())


def save_settings(profile: str, patch: dict) -> dict:
    allowed = {"actions": guard.MODES, "editBots": guard.EDIT_MODES, "planning": PLANNING_MODES, "browser": BROWSER_MODES,
               "setup": guard.SETUP_MODES}
    if any(k not in allowed or v not in allowed[k] for k, v in patch.items()):
        raise ValueError("Invalid ability setting.")
    with _SETTINGS_LOCK:
        table = _table()
        table[profile] = {**guard.abilities(profile, table), **patch}
        SHARED_DIR.mkdir(parents=True, exist_ok=True)
        tmp = guard.STATE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(table, indent=2), encoding="utf-8")
        tmp.replace(guard.STATE_FILE)
        return table[profile]


def approval_rules() -> dict[str, list[str]]:
    return guard.approval_rules(_table())


def save_approval_rules(kind: str, rules: list) -> list[str]:
    """Owner's "Ask first" or "Allow" rules for every bot, one per line (max 20, 1000 characters each)."""
    if kind not in ("ask", "allow"):
        raise ValueError("Choose ask or allow.")
    clean: list[str] = []
    for rule in rules or []:
        text = re.sub(r"\s+", " ", str(rule)).strip().lstrip("-•").strip()[:guard.RULE_LEN]
        if text and text.casefold() not in {r.casefold() for r in clean}:
            clean.append(text)
    clean = clean[:guard.MAX_RULES]
    with _SETTINGS_LOCK:
        table = _table()
        saved = table.get("_rules") if isinstance(table.get("_rules"), dict) else {}
        table["_rules"] = {**saved, kind: clean}
        SHARED_DIR.mkdir(parents=True, exist_ok=True)
        tmp = guard.STATE_FILE.with_suffix(".tmp")
        tmp.write_text(json.dumps(table, indent=2), encoding="utf-8")
        tmp.replace(guard.STATE_FILE)
    return clean


# --------------------------------------------------------------------------- Hermes profile config

def _in_home(profile: str, fn):
    token = set_hermes_home_override(str(profile_home(profile)))
    try:
        return fn()
    finally:
        reset_hermes_home_override(token)


def _raw_config() -> dict:
    from hermes_cli.config import read_user_config_raw
    return read_user_config_raw() or {}


def _edit_config(profile: str, change) -> None:
    """Read the profile's own config.yaml, apply `change(cfg)`, write it back through Hermes."""
    def run():
        from hermes_cli.config import save_config
        cfg = _raw_config()
        change(cfg)
        save_config(cfg)
    _in_home(profile, run)


# Settings that belong to one model, not to the bot. Hermes keeps them in the `model:` block when the model changes,
# so the next model inherited them: Lyrics went from GLM 5.3 Flash (sees pictures) to GLM 5.3 (text only) and kept
# "supports_vision: true" and "max_tokens: 2048", which sent it pictures it couldn't read and cut its pages off
# mid-tag (25 Nov 2026). Without them Hermes takes each model's own limits and abilities from its catalog.
MODEL_LEFTOVERS = ("supports_vision", "max_tokens", "max_output_tokens", "thinking", "context_length")


def clear_model_leftovers(profile: str) -> list[str]:
    """Drop the previous model's own settings from a profile's config after a cloud model switch. Returns what went."""
    gone: list[str] = []

    def change(cfg: dict) -> None:
        block = cfg.get("model")
        if isinstance(block, dict):
            for key in MODEL_LEFTOVERS:
                if key in block:
                    block.pop(key)
                    gone.append(key)
    _edit_config(profile, change)
    return gone


# --------------------------------------------------------------------------- browser profile

def browser_dir(profile: str) -> Path:
    # One Ghost Bot browser profile shared by every bot (23 Nov 2026): sign in to a site once and every bot is signed in,
    # like Grok. Before, bots browsed a copy of the everyday Chrome profile, which Windows locks while Chrome is open,
    # so they mostly got a fresh signed-out browser ("your Chrome profile was locked").
    return BROWSER_DIR / "shared"


def browser_state(profile: str) -> dict:
    cfg = (_in_home(profile, _raw_config).get("browser") or {})
    own = browser_dir(profile)
    pinned = str(cfg.get("user_data_dir") or "")
    mode = "own" if pinned else "chrome" if cfg.get("use_real_profile") else "fresh"
    used = own.is_dir() and any(own.iterdir())
    return {"mode": mode, "dir": pinned or str(own), "ours": bool(pinned) and Path(pinned) == own, "used": used}


def set_browser(profile: str, mode: str) -> dict:
    if mode not in BROWSER_MODES:
        raise ValueError("browser mode must be own, chrome or fresh")
    target = browser_dir(profile)
    if mode == "own":
        target.mkdir(parents=True, exist_ok=True)

    def change(cfg: dict) -> None:
        section = dict(cfg.get("browser") or {})
        if section.get("cdp_url"):
            raise ValueError("Disconnect the external browser in Hermes first.")
        section["cloud_provider"] = "local"
        section["engine"] = "auto"
        section["user_data_dir"] = str(target) if mode == "own" else ""
        section["use_real_profile"] = mode == "chrome"
        chrome = _installed_chrome()
        if mode == "own" and chrome:
            section["executable_path"] = chrome  # see pin_shared_browser: one browser build per shared profile
        cfg["browser"] = section
    _edit_config(profile, change)
    save_settings(profile, {"browser": mode})
    return browser_state(profile)


KEEP_PAINTING = ("--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding",
                 # Chrome keeps only the last --disable-features, and Hermes passes Translate: keep it in the list.
                 "--disable-background-timer-throttling", "--disable-features=Translate,CalculateNativeWinOcclusion")


def _launcher():
    """Hermes' browser launcher: tools/browser_launcher.py before v0.23, browser/launcher.py from v0.23 on."""
    try:
        from browser import launcher
    except ImportError:
        from tools import browser_launcher as launcher
    return launcher


def pin_shared_browser(profile: str) -> str | None:
    """Every bot on the shared Ghost Bot browser must open it with the same Chrome build. Cherri, Forge and Lyrics had
    no `executable_path`, so Hermes opened the shared profile with its own bundled Chromium (v145) while the others
    used the installed Chrome (v158). Chrome treats an older build opening a newer profile as a downgrade and resets
    the profile, and the two builds can't read each other's cookies: on 1 Dec 2026 that signed every bot out of
    Amazon, Google and the rest. Returns what changed, or None."""
    chrome = _installed_chrome()
    if not chrome:
        return None
    shared = os.path.normcase(os.path.normpath(str(BROWSER_DIR / "shared")))
    changed: list[str] = []

    def change(cfg: dict) -> None:
        section = cfg.get("browser")
        if not isinstance(section, dict) or not section.get("user_data_dir"):
            return
        if os.path.normcase(os.path.normpath(str(section["user_data_dir"]))) != shared:
            return
        if os.path.normcase(str(section.get("executable_path") or "")) != os.path.normcase(chrome):
            section["executable_path"] = chrome
            changed.append(chrome)
        # The bots' Chrome is a real window parked off-screen (stealth mode). Windows reports such a window as
        # hidden, and Chrome then stops painting it: take-over pictures froze on "Opening..." and timers slowed.
        args = section.get("chromium_args")
        if isinstance(args, list) and section.get("headed"):
            missing = [a for a in KEEP_PAINTING if a not in args]
            if missing:
                section["chromium_args"] = [*args, *missing]
                changed.append("chromium_args")
    if _in_home(profile, lambda: (_raw_config().get("browser") or {}).get("user_data_dir")):
        _edit_config(profile, change)
    return changed[0] if changed else None


# A bot's chat is one long "Bot Chat" session. Hermes only compacts it at 50-75% of the model's window, so on a
# 400K-1M model every step can re-send hundreds of thousands of tokens of old browsing and tool dumps.
# 64K (4 Dec 2026) was too tight (re-summarized every few steps). 128K (5 Dec) still let cheap/small models
# (glm-5.3-flash, local 9B qwen) summarize their own chats (hallucinations, 20-100 s stalls) and slow deep models
# (gpt-6.2-sol) burn 3-4 minutes summarizing, while giant old tool payloads sat unpruned.
# Now:
#   1. Deterministic tool-output pruning kicks in at 64K (zero LLM calls, zero hallucinations), trimming old >4 KB
#      tool dumps before an LLM summary is ever needed.
#   2. LLM compaction threshold sits at 160K (OLD_CAPS are values the hub itself wrote; hand-set values are kept).
#   3. When ChatGPT Codex is authenticated, auxiliary.compression routes to a dedicated accurate model (gpt-6-luna)
#      instead of letting small cheap/local models summarize themselves. Explicit user choices are kept.
CONTEXT_CAP_TOKENS = 160000
OLD_CAPS = (64000, 128000)
PROACTIVE_PRUNE_TOKENS = 64000
PROACTIVE_PRUNE_MIN_CHARS = 4000
CODEX_SUMMARY_PROVIDER = "openai-codex"
CODEX_SUMMARY_MODEL = "gpt-6-luna"


def _codex_authenticated(profile: str) -> bool:
    """True when ChatGPT Codex OAuth is present on this profile or the shared Hermes home (never reads secrets)."""
    candidates = [profile_home(profile) / "auth.json", profile_home("default") / "auth.json"]
    seen: set[Path] = set()
    for path in candidates:
        if path in seen or not path.is_file():
            continue
        seen.add(path)
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        providers = data.get("providers") if isinstance(data, dict) else None
        if isinstance(providers, dict) and providers.get(CODEX_SUMMARY_PROVIDER):
            return True
    return (Path.home() / ".codex" / "auth.json").is_file()


def _needs_summary_model(cfg: dict) -> bool:
    """True when auxiliary.compression has no explicit model, points at this bot's own local custom model,
    or has leftover local base_url/api_key fields on a Codex route."""
    block = ((cfg.get("auxiliary") or {}).get("compression") or {})
    if not isinstance(block, dict):
        return True
    prov = str(block.get("provider") or "").strip().lower()
    mod = str(block.get("model") or "").strip()
    if not prov or prov == "auto" or not mod:
        return True
    if prov == CODEX_SUMMARY_PROVIDER and (block.get("base_url") or block.get("api_key")):
        return True
    main = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    main_prov = str(main.get("provider") or "").strip().lower()
    main_mod = str(main.get("default") or "").strip()
    return prov == "custom" and main_prov == "custom" and mod == main_mod


def _summary_route(cfg: dict, use_codex: bool) -> dict:
    main = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    base = str(main.get("base_url") or "")
    if main.get("provider") == "custom" and main.get("default"):
        try:
            local = urlsplit(base).hostname in ("localhost", "127.0.0.1", "::1")
        except ValueError:
            local = False
        if local:
            aux = cfg.get("auxiliary") or {}
            block = aux.get("compression") if isinstance(aux, dict) else None
            block = block if isinstance(block, dict) else {}
            managed_codex = (block.get("provider"), block.get("model")) == (CODEX_SUMMARY_PROVIDER, CODEX_SUMMARY_MODEL)
            if not block.get("provider") or block.get("provider") == "auto" or managed_codex:
                return {"provider": "custom", "model": main["default"], "base_url": base,
                        "api_key": main.get("api_key") or "no-key-required", "fallback_chain": []}
            return {}
    if use_codex and _needs_summary_model(cfg):
        return {"provider": CODEX_SUMMARY_PROVIDER, "model": CODEX_SUMMARY_MODEL}
    return {}


def cap_context(profile: str) -> bool:
    """Tune context compression: prune stale tool outputs first, cap LLM summaries at CONTEXT_CAP_TOKENS, and
    route summaries through a dedicated accurate model instead of small cheap/local bot models. True if changed."""
    use_codex = _codex_authenticated(profile)
    changed: list[bool] = []

    def change(cfg: dict) -> None:
        section = cfg.get("compression")
        section = dict(section) if isinstance(section, dict) else {}
        comp_changed = False
        if not section.get("threshold_tokens") or section.get("threshold_tokens") in OLD_CAPS:
            section["threshold_tokens"] = CONTEXT_CAP_TOKENS
            comp_changed = True
        if not section.get("proactive_prune_tokens"):
            section["proactive_prune_tokens"] = PROACTIVE_PRUNE_TOKENS
            comp_changed = True
        if not section.get("proactive_prune_min_result_chars"):
            section["proactive_prune_min_result_chars"] = PROACTIVE_PRUNE_MIN_CHARS
            comp_changed = True
        if comp_changed:
            cfg["compression"] = section
            changed.append(True)

        aux = cfg.get("auxiliary")
        aux = dict(aux) if isinstance(aux, dict) else {}
        block = aux.get("compression")
        block = dict(block) if isinstance(block, dict) else {}
        aux_changed = False
        if not str(block.get("reasoning_effort") or "").strip():
            block["reasoning_effort"] = "none"
            aux_changed = True
        if route := _summary_route(cfg, use_codex):
            block.pop("base_url", None)
            block.pop("api_key", None)
            block.update(route)
            aux_changed = True
        if aux_changed:
            aux["compression"] = block
            cfg["auxiliary"] = aux
            changed.append(True)

    def needed() -> bool:
        raw = _raw_config()
        comp = raw.get("compression") or {}
        cap = comp.get("threshold_tokens")
        prune = comp.get("proactive_prune_tokens")
        min_chars = comp.get("proactive_prune_min_result_chars")
        effort = (((raw.get("auxiliary") or {}).get("compression") or {}).get("reasoning_effort") or "")
        return (
            not cap or cap in OLD_CAPS
            or not prune or not min_chars
            or not str(effort).strip()
            or bool(_summary_route(raw, use_codex))
        )
    if _in_home(profile, needed):
        _edit_config(profile, change)
    return bool(changed)


def _installed_chrome() -> str | None:
    roots = [os.environ.get(k, "") for k in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]
    for root in filter(None, roots):
        if (Path(root) / "Google/Chrome/Application/chrome.exe").is_file():
            return str(Path(root) / "Google/Chrome/Application/chrome.exe")
    mac = Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
    return str(mac) if mac.is_file() else shutil.which("google-chrome")


def _chromium() -> str | None:
    if _installed_chrome():
        return _installed_chrome()
    with_hermes = None
    try:
        with_hermes = _launcher()._resolve_executable()
    except Exception:  # noqa: BLE001 - fall back to an installed browser
        with_hermes = None
    if with_hermes and Path(with_hermes).is_file():
        return with_hermes
    roots = [os.environ.get(k, "") for k in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA")]
    for root in filter(None, roots):
        for rel in ("Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"):
            if (Path(root) / rel).is_file():
                return str(Path(root) / rel)
    return shutil.which("chromium") or shutil.which("google-chrome")


def https_browser_url(url: str) -> str:
    parsed = urlsplit(url)
    if (len(url) > 2048 or parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or re.search(r"[\x00-\x20\\]", url)):
        raise ValueError("Enter an HTTPS site address without credentials.")
    return url


def open_browser(profile: str, url: str = "", *, shared_signin: bool = False) -> dict:
    """Open the bot's own browser profile in a visible window on this PC so the user can sign in
    themselves. Ghost Bot never sees what is typed there."""
    state = browser_state(profile)
    if not state["ours"] and not shared_signin:
        raise ValueError("Select the shared browser first.")
    if url:
        https_browser_url(url)
    folder = browser_dir(profile)
    folder.mkdir(parents=True, exist_ok=True)
    exe = _in_home(profile, _chromium)
    if not exe:
        raise RuntimeError("No Chromium, Chrome or Edge found. Install Hermes' browser with `hermes pm install chromium`.")
    if _launcher()._singleton_pid(str(folder)):
        raise ValueError("The shared Chrome profile is already open. Close that window if it does not support Take over.")
    argv = [exe, f"--user-data-dir={folder}", "--remote-debugging-port=0", "--no-first-run",
            "--no-default-browser-check", "--disable-background-mode", url or "about:blank"]
    subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,  # noqa: S603
                     creationflags=getattr(subprocess, "DETACHED_PROCESS", 0))
    guard.audit(profile, "browser", "opened for sign-in", urlsplit(url).hostname or "the bot's browser profile")
    return {"ok": True, "dir": str(folder)}


# --------------------------------------------------------------------------- computer control approvals

# Hermes' own approval gate covers terminal commands and computer_use actions. Per profile:
#   manual  ask before every gated action
#   smart   Hermes' guardian model approves routine steps and asks only for risky ones
#   off     never ask (the bot works on its own; the deny list still blocks)
APPROVAL_MODES = ("manual", "smart", "off")


def approval_state(profile: str) -> dict:
    approvals = (_in_home(profile, _raw_config).get("approvals") or {})
    mode = str(approvals.get("mode") or "smart")
    if mode in ("yolo", "auto"):
        mode = "off"
    return {"mode": mode if mode in APPROVAL_MODES else "smart", "timeout": approvals.get("timeout")}


def set_approvals(profile: str, mode: str) -> dict:
    if mode not in APPROVAL_MODES:
        raise ValueError("computer control must be manual, smart or off")

    def change(cfg: dict) -> None:
        section = dict(cfg.get("approvals") or {})
        section["mode"] = mode
        cfg["approvals"] = section
    _edit_config(profile, change)
    guard.audit(profile, "settings", "changed by user", f"computer control approvals: {mode}")
    return approval_state(profile)


# --------------------------------------------------------------------------- guard hook

def _hook_entries(cfg: dict) -> list:
    hooks = cfg.get("hooks")
    entries = hooks.get(HOOK_EVENT) if isinstance(hooks, dict) else None
    return list(entries) if isinstance(entries, list) else []


def _is_ours(entry) -> bool:
    return isinstance(entry, dict) and "groove_guard.py" in str(entry.get("command") or "")


def guard_state(profile: str) -> dict:
    def run():
        from agent import shell_hooks
        configured = any(_is_ours(e) and e.get("command") == hook_command() for e in _hook_entries(_raw_config()))
        return configured, (HOOK_EVENT, hook_command()) in shell_hooks.allowlisted_pairs()
    try:
        configured, consented = _in_home(profile, run)
    except Exception as exc:  # noqa: BLE001 - shown in the app
        return {"installed": False, "error": f"{type(exc).__name__}: {exc}"[:200]}
    return {"installed": configured and consented and HOOK_FILE.is_file(), "configured": configured, "consented": consented}


def refresh_hook_file() -> None:
    """Hermes runs a copy outside the repo, so moving or rebuilding the repo never breaks the hook."""
    HOOK_FILE.parent.mkdir(parents=True, exist_ok=True)
    source = Path(guard.__file__)
    if not HOOK_FILE.is_file() or HOOK_FILE.read_bytes() != source.read_bytes():
        shutil.copyfile(source, HOOK_FILE)
    BOTCTL_FILE.parent.mkdir(parents=True, exist_ok=True)
    for name, target in (("botctl.py", BOTCTL_FILE), ("tag_image.py", TAG_IMAGE_FILE)):
        tool = ROOT / "hub" / "tools" / name
        if tool.is_file() and (not target.is_file() or target.read_bytes() != tool.read_bytes()):
            shutil.copyfile(tool, target)
    wanted = json.dumps({"port": PORT})
    if not HUB_FILE.is_file() or HUB_FILE.read_text(encoding="utf-8") != wanted:
        HUB_FILE.write_text(wanted, encoding="utf-8")


def set_guard(profile: str, on: bool) -> dict:
    refresh_hook_file()
    command = hook_command()

    def change(cfg: dict) -> None:
        hooks = dict(cfg.get("hooks") or {})
        kept = [e for e in _hook_entries(cfg) if not _is_ours(e)]
        if on:
            kept.append({"command": command, "timeout": HOOK_TIMEOUT, "fail_closed": True})
        if kept:
            hooks[HOOK_EVENT] = kept
        else:
            hooks.pop(HOOK_EVENT, None)
        if hooks:
            cfg["hooks"] = hooks
        else:
            cfg.pop("hooks", None)
    _edit_config(profile, change)

    def consent() -> None:
        from agent import shell_hooks
        if on:
            shell_hooks._record_approval(HOOK_EVENT, command)  # noqa: SLF001 - the documented manual allowlist entry
        else:
            with shell_hooks._locked_update_approvals() as data:  # noqa: SLF001
                data["approvals"] = [e for e in data.get("approvals", [])
                                     if "groove_guard.py" not in str(isinstance(e, dict) and e.get("command") or "")]
    _in_home(profile, consent)
    guard.audit(profile, "guard", "turned on" if on else "turned off", "approval guard")
    return guard_state(profile)


# --------------------------------------------------------------------------- per-turn notes

TASK = re.compile(
    r"\b(book|order|buy|find|send|email|create|make|build|set ?up|schedule|fix|organi[sz]e|draft|write|research|compare|"
    r"download|upload|install|check|track|plan|prepare|collect|summari[sz]e|update|post|publish|apply|register|cancel|pay)\b", re.I)
# Errands that really have several steps; a plan helps here. Plain verbs like find, check or write do not need one.
ERRAND = re.compile(r"\b(book|order|buy|purchase|compare|research|track|schedule|set ?up|organi[sz]e|plan|prepare|"
                    r"collect|apply|register|cancel|pay|install|migrate|publish)\b", re.I)
QUESTION = re.compile(r"(what|why|how|who|where|when|which|is|are|can|could|do|does|did|should|would|will|tell me)\b", re.I)
EDIT_BOT = re.compile(r"\b(job|role|model|profile|soul|rename|instructions?|personality|change|update|edit|switch|set|make)\b", re.I)
EDIT_SELF = re.compile(r"\b(?:your (?:own )?|yourself[’']s )(job|role|model|profile)\b", re.I)
WEB = re.compile(r"\b(log ?in|sign ?in|account|browser|website|web ?site|order|book|buy|checkout|inbox)\b|https?://", re.I)
REF = re.compile(r"@(skill|plugin|lib):([A-Za-z0-9_.\-]+)")
WORD = re.compile(r"[a-z][a-z0-9]{3,}")
STOP = {"this", "that", "with", "from", "have", "what", "when", "your", "please", "need", "want", "would", "could",
        "should", "about", "into", "them", "then", "they", "there", "some", "make", "like", "just", "will", "does"}


def wants_plan(text: str, mode: str) -> bool:
    if mode == "off":
        return False
    if mode == "always":
        return True
    words = len(text.split())
    if words < 8:
        return False
    errands = len(ERRAND.findall(text))
    actions = len({m.lower() for m in TASK.findall(text)})
    if QUESTION.match(text.strip()) and words < 25 and not errands:
        return False  # a question gets an answer, not a plan
    if errands and (words >= 10 or actions >= 2):
        return True  # buy, book, compare, track... these really have several steps
    if actions >= 3:
        return True  # "find X, write it up and send it to Y"
    return actions >= 2 and router.classify(text)[0] == "deep"


def matching_skills(text: str, skills: list[dict], limit: int = 4) -> list[str]:
    wanted = {w for w in WORD.findall(text.lower()) if w not in STOP}
    scored = []
    for skill in skills:
        name = str(skill.get("name") or "")
        name_words = set(WORD.findall(name.lower().replace("-", " ").replace("_", " ")))
        desc_words = set(WORD.findall(str(skill.get("description") or "").lower()))
        score = 3 * len(wanted & name_words) + len(wanted & desc_words)
        if score >= 2:
            scored.append((score, name))
    return [name for _, name in sorted(scored, key=lambda s: (-s[0], s[1]))[:limit]]


def plan_note(text: str, skills: list[dict], connectors: list[str]) -> str:
    parts = ["[Groove plan: Before the first tool call, work out the route and show it as a short numbered list "
             "under the word Plan (2 to 4 lines), right after your one-line 'On it' message. Prefer the cheapest route that works: what memory or session_search "
             "already holds"]
    found = matching_skills(text, skills)
    parts.append(f", a skill that fits (likely: {', '.join(found)}; open with skill_view)" if found else ", a skill that fits")
    parts.append(f", a connected tool (connected: {', '.join(connectors[:8])})" if connectors else ", a connected tool")
    parts.append(", and the browser or desktop only when nothing else can do it. Then carry the plan out and report against it.]")
    return "".join(parts)


def refs_note(text: str) -> tuple[str, list[str]]:
    """Note for `@skill:x` / `@plugin:x` mentions, and the Library ids named with `@lib:id`."""
    lines, files = [], []
    for kind, name in dict.fromkeys(REF.findall(text)):
        if kind == "skill":
            lines.append(f'use the skill "{name}" (open it with skill_view first)')
        elif kind == "plugin":
            lines.append(f'use the connector or plugin "{name}"')
        else:
            files.append(name)
    return (f"[Groove references: The user picked these for this message: {'; '.join(lines)}.]" if lines else ""), files


def edit_note() -> str:
    tool = f'"{PYTHON}" "{BOTCTL_FILE}"'
    return (f"[Groove bot editing: To read or propose changes to a profile use this tool in the terminal: {tool} list | "
            "show <bot> | set-job <bot> \"<text>\" | set-role <bot> \"<text>\" | set-model <bot> <provider> <model>. "
            "A change request waits for the user to approve it in Ghost Bot. Report it as pending until applied. "
            "Do not edit another bot's files directly.]")


BROWSER_NOTE = ("[Groove browser: Bots set to the shared browser reuse its sign-ins. Chrome-profile mode tries a "
                "separate copy and can be locked. This does not stop you from offering the site in a take-over card. If a site asks you to log in, use the vault tool when it has a login for that site, "
                "else send the take over card so the user signs in on the page (or opens Details > Abilities > Open browser). "
                "Never ask the user to paste a password or card number into chat.]")


# Files, links, photos and teammates: the turns where a bot may need to know how sharing works in Ghost Bot.
SHARE = re.compile(r"\b(send|share|forward|attach|give|export|save|download|link|url|file|files|pdf|report|document|doc|"
                   r"photo|picture|image|screenshot|spreadsheet|csv|page|html)\b|https?://|@[a-z]", re.I)
EXAMPLE_FILE = r"C:\Users\you\Documents\report.pdf" if os.name == "nt" else "/Users/you/Documents/report.pdf"
SHARE_NOTE = ("[Groove sharing: To give the user a file, save it on this computer and write its full path on its own line "
              f"in your reply (for example {EXAMPLE_FILE}). Ghost Bot shows it as a card the user can open "
              "on the computer and on the phone. Every kind of file works (zip, Office, PDF, images, audio, video, code); "
              "a folder goes as a .zip. When the user says \"send it here\", write the path again on its own line. "
              "When the user asks for a picture, send only the image path and at most one short line, no source link. "
              "When they ask for a file from Drive, email or a website, download it and send the path, not a link. "
              "To share a web page, write its full https link; a link alone on its own line becomes a preview card. "
              "To pass a file to a teammate, put its full path in your message_agent message. When a teammate replies "
              "with a file path or link, repeat it in your reply so the user can open it.]")


# Owner, 9 Dec 2026: questions written into a reply go unseen; asked with the clarify tool they become a card in the
# app (lettered choices, several picks, "Something else") and on the Mac's island at the top of the screen.
ASK_NOTE = ("[Groove questions: When you need an answer or a choice from the user before you can go on, ask with the "
            "clarify tool, not in your reply text: put all independent questions in one call, give choices whenever the "
            "answer is one of a few options (recommended first), set multi_select when several can apply, and leave "
            "choices out only for open answers like dates or budgets. Write each choice as a short name, a new line, "
            "then a few words on what it means or costs (like \"Old Town walk\\nTwo hours, free, starts at the "
            "cathedral\"). Then wait for the answers. Don't end a reply with questions the user has to spot in the "
            "text.]")
ASK_MIN_WORDS = 4

# Owner, 9 Dec 2026, comparing with OpenBot: answers should lead with a bold summary, cite sources as links, and
# leave out file paths and failed self-checks (the app shows pages and files as cards and the steps on their own).
ANSWER_NOTE = ("[Groove answers: Start your final reply with one bold line that sums it up. After a fact you found "
               "online, link the page you read, written as the site's name, like ([liveriga.com](https://...)). Never "
               "write cite or turn markers, never paste file paths, and don't mention checks that failed unless the "
               "user has to act. Don't narrate your steps in the reply: the app already shows them.]")


def team_note(profile: str, text: str, bots: list[dict]) -> str:
    """KHA-75: a thread has no Hermes roster in its prompt, so a bot guessed "connor" and the first hand-off failed.
    When the request names a teammate, give the exact message_agent target for each one named."""
    lowered = text.lower()
    named = []
    for b in bots:
        slug, name = str(b.get("profile") or ""), str(b.get("name") or "")
        if not slug or slug == profile:
            continue
        words = {w for w in (name.lower(), name.lower().split(" ")[0], slug.lower(), slug.lower().split("-")[0]) if len(w) > 2}
        if any(re.search(rf"(?<![a-z0-9]){re.escape(w)}(?![a-z0-9])", lowered) for w in words):
            named.append(f"{name or slug} = {HANDLES.get(slug, slug)}")
    if not named:
        return ""
    return ("[Groove team: message_agent targets for the teammates named here: " + "; ".join(named) +
            ". Several at once: one call with the targets comma-separated. Their answers wake you one by one: reply "
            "[SILENT] until the last one is in, then give Owner one answer that covers them all.]")


HANDLES = {"default": "hermes"}


MEMORY_REQUEST = re.compile(r"^(?:please\s+)?(?:remember\b|save\b[^\n]{0,40}\bmemory\b)", re.I)


def turn_notes(profile: str, text: str, bots: list[dict], skills: list[dict], connectors: list[str],
               browser_mode: str, force_plan: bool = False) -> tuple[list[str], list[str]]:
    """(notes to append to the prompt, Library ids to attach)."""
    conf = settings(profile)
    notes: list[str] = []
    refs, files = refs_note(text)
    if force_plan or wants_plan(text, conf["planning"]):
        notes.append(plan_note(text, skills, connectors))
    if refs:
        notes.append(refs)
    if conf["editBots"] != "block" and EDIT_BOT.search(text):
        lowered = text.lower()
        names = {str(b.get(k) or "").lower() for b in bots for k in ("profile", "name")}
        if EDIT_SELF.search(text) or any(n and re.search(rf"(?<![a-z0-9]){re.escape(n)}(?![a-z0-9])", lowered) for n in names):
            notes.append(edit_note())
    if browser_mode == "own" and WEB.search(text):
        notes.append(BROWSER_NOTE)
    if SHARE.search(text):
        notes.append(SHARE_NOTE)
    if len(text.split()) >= ASK_MIN_WORDS:
        notes.append(ASK_NOTE)
        notes.append(ANSWER_NOTE)
    if conf.get("setup") == "read-only" and (MEMORY_REQUEST.match(text.strip()) or EDIT_BOT.search(text)):
        notes.append(READONLY_NOTE)
    return notes, files


READONLY_NOTE = ("[Groove read-only: You can read the knowledge pages, facts and your memory, but you can't save, edit or "
                 "delete any of them or change any bot's setup. Answer from what is saved; if something should be saved, "
                 "tell the user in one line that another bot can save it.]")
