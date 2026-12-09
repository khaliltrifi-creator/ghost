"""Gives the main bot the workflow tools (KHA-67): copies hermes_plugins/ghost-workflows into its Hermes home,
writes hub.json beside it (the hub's address and token) and enables it. Only the main bot's own plugins folder, so
the other bots don't get the tools. Runs at hub start; a changed plugin is copied again."""
from __future__ import annotations

import json
import logging
import shutil
from pathlib import Path

from .config import HERMES_HOME, PORT, STATE

log = logging.getLogger(__name__)
NAME = "ghost-workflows"
SOURCE = Path(__file__).resolve().parent.parent / "hermes_plugins" / NAME
FILES = ("plugin.yaml", "__init__.py")


def install(run_hermes) -> bool:
    """True when the plugin's files changed, so the bot's gateway needs a restart to load them."""
    target = HERMES_HOME / "plugins" / NAME
    changed = False
    try:
        target.mkdir(parents=True, exist_ok=True)
        for name in FILES:
            src, dst = SOURCE / name, target / name
            if not dst.exists() or dst.read_bytes() != src.read_bytes():
                shutil.copyfile(src, dst)
                changed = True
        hub = json.dumps({"url": f"http://127.0.0.1:{PORT}", "token": STATE.token})
        dst = target / "hub.json"
        if not dst.exists() or dst.read_text(encoding="utf-8") != hub:
            dst.write_text(hub, encoding="utf-8")
            dst.chmod(0o600)
            changed = True
        if changed:
            code, out = run_hermes("plugins", "enable", "--no-allow-tool-override", NAME, timeout=60)
            if code:
                log.warning("enabling %s failed: %s", NAME, out[-300:])
    except OSError as exc:
        log.warning("installing %s failed: %s", NAME, exc)
        return False
    return changed
