"""Image and video steps for workflows (KHA-69). Run by the hub with the Hermes venv's Python and HERMES_HOME set, so it
uses the same image and video providers Hermes' own tools use (ChatGPT sign-in, OpenRouter, xAI, fal ...), never a key
of its own. A JSON request comes on stdin, one JSON line goes to stdout:

  {"action": "list"}  ->  {"image": [{"id", "name", "ready", "models": [{"id", "name"}]}], "video": [...]}
  {"action": "make", "kind": "image"|"video", "provider", "model", "prompt", "sources": [paths or links],
   "aspect": "16:9", "duration": 5, "out": folder}  ->  {"path": saved file} or {"error": reason}
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.request
from pathlib import Path
from typing import Any

DOWNLOAD_TIMEOUT = 300


def _registries():
    sys.path.insert(0, str(Path(os.environ["HERMES_HOME"]) / "hermes-agent"))
    from hermes_cli.plugins import _ensure_plugins_discovered
    _ensure_plugins_discovered(force=True)
    from agent import image_gen_registry, video_gen_registry
    return {"image": image_gen_registry, "video": video_gen_registry}


def _safe(call, default):
    try:
        return call()
    except Exception:  # noqa: BLE001 - a broken plugin shouldn't hide the others
        return default


def _listing() -> dict:
    out: dict[str, list] = {}
    for kind, reg in _registries().items():
        rows = []
        for p in reg.list_providers():
            models = _safe(p.list_models, []) or []
            rows.append({"id": p.name, "name": _safe(lambda: p.display_name, p.name), "ready": bool(_safe(p.is_available, False)),
                         "models": [{"id": str(m.get("id")), "name": str(m.get("display") or m.get("id"))}
                                    for m in models if isinstance(m, dict) and m.get("id")][:40]})
        out[kind] = sorted(rows, key=lambda r: (not r["ready"], r["name"].lower()))
    return out


def _keep(result: str, out: Path, kind: str) -> str:
    """The provider's file, or its link downloaded into the run's folder."""
    out.mkdir(parents=True, exist_ok=True)
    if result.startswith(("http://", "https://")):
        ext = ".mp4" if kind == "video" else ".png"
        tail = Path(result.split("?")[0]).suffix.lower()
        if tail in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".mov", ".webm"}:
            ext = tail
        dst = out / f"{kind}-{time.strftime('%H%M%S')}{ext}"
        with urllib.request.urlopen(result, timeout=DOWNLOAD_TIMEOUT) as resp:  # noqa: S310 - the provider's own link
            dst.write_bytes(resp.read())
        return str(dst)
    src = Path(result).expanduser()
    if not src.is_file():
        raise ValueError("The model returned no file.")
    dst = out / src.name
    if src.resolve() != dst.resolve():
        dst.write_bytes(src.read_bytes())
    return str(dst)


def _make(req: dict) -> dict:
    kind = req.get("kind")
    reg = _registries().get(kind)
    if reg is None:
        return {"error": "Unknown kind."}
    provider = reg.get_provider(req.get("provider") or "") if req.get("provider") else None
    if provider is None:
        provider = next((p for p in reg.list_providers() if _safe(p.is_available, False)), None)
    if provider is None or not _safe(provider.is_available, False):
        return {"error": f"No {kind} model is set up. Pick one that shows as ready, or add its key in Settings."}
    prompt = str(req.get("prompt") or "").strip()
    if not prompt:
        return {"error": "Write what to make."}
    sources = [str(s) for s in req.get("sources") or [] if str(s).strip()]
    if sources:
        from tools.image_generation_tool import _inline_local_sources
        sources = _inline_local_sources(sources)
    kwargs: dict[str, Any] = {"aspect_ratio": req.get("aspect") or ("16:9" if kind == "video" else "1:1")}
    if req.get("model"):
        kwargs["model"] = req["model"]
    if sources:
        kwargs["image_url"] = sources[0]
        if sources[1:]:
            kwargs["reference_image_urls"] = sources[1:]
    if kind == "video" and req.get("duration"):
        kwargs["duration"] = int(req["duration"])
    result = provider.generate(prompt=prompt, **kwargs)
    if not isinstance(result, dict) or not result.get("success"):
        return {"error": str((result or {}).get("error") or "The model said no.")[:500]}
    made = result.get(kind) or result.get("image") or result.get("video")
    if not made:
        return {"error": "The model returned nothing."}
    return {"path": _keep(str(made), Path(req["out"]), kind), "provider": provider.name, "model": result.get("model")}


def main() -> None:
    req = json.loads(sys.stdin.read() or "{}")
    try:
        out = _listing() if req.get("action") == "list" else _make(req)
    except Exception as exc:  # noqa: BLE001 - the step shows the reason
        out = {"error": f"{type(exc).__name__}: {exc}"[:500]}
    sys.stdout.write("\n" + json.dumps(out) + "\n")


if __name__ == "__main__":
    main()
