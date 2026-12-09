"""Lets bots message teammates from threads (KHA-75): copies hermes_plugins/ghost-threads into every bot's Hermes
home and enables it there. Runs at hub start; a changed plugin is copied again."""
from __future__ import annotations

import logging
import shutil
from pathlib import Path

from .config import HERMES_HOME

log = logging.getLogger(__name__)
NAME = "ghost-threads"
SOURCE = Path(__file__).resolve().parent.parent / "hermes_plugins" / NAME
FILES = ("plugin.yaml", "__init__.py")


def homes(root: Path = HERMES_HOME) -> list[tuple[str, Path]]:
    """(profile, home) for the main bot and every profile folder."""
    found = [("default", root)]
    profiles = root / "profiles"
    if profiles.is_dir():
        found += [(p.name, p) for p in sorted(profiles.iterdir()) if (p / "config.yaml").is_file()]
    return found


def copy_into(home: Path, source: Path = SOURCE) -> bool:
    """True when a file was new or different."""
    target = home / "plugins" / NAME
    target.mkdir(parents=True, exist_ok=True)
    changed = False
    for name in FILES:
        src, dst = source / name, target / name
        if not dst.exists() or dst.read_bytes() != src.read_bytes():
            shutil.copyfile(src, dst)
            changed = True
    return changed


def install(run_hermes) -> bool:
    """True when any bot got new files, so the gateway needs a restart to load them."""
    changed_any = False
    for profile, home in homes():
        try:
            if not copy_into(home):
                continue
            changed_any = True
            code, out = run_hermes("--profile", profile, "plugins", "enable", "--no-allow-tool-override", NAME, timeout=60)
            if code:
                log.warning("enabling %s for %s failed: %s", NAME, profile, out[-300:])
        except OSError as exc:
            log.warning("installing %s for %s failed: %s", NAME, profile, exc)
    return changed_any
