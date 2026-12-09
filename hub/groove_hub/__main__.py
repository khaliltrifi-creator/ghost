"""Run the hub:  <hermes venv python> -m groove_hub   (from the hub/ folder)."""
from __future__ import annotations

import logging
import os
import socket
import sys
from contextlib import ExitStack

import uvicorn

from .config import HOST, PORT, STATE


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    from .errors import install as keep_recent_errors
    keep_recent_errors()
    if "--print-token" in sys.argv:
        print(STATE.token)
        return
    from .app import create_app
    lan_host = os.environ.get("GROOVE_LAN_HOST")
    if lan_host and lan_host != HOST:
        config = uvicorn.Config(create_app(), log_level="warning", ws="websockets")
        with ExitStack() as stack:
            listeners = []
            for host in (HOST, lan_host):
                listener = stack.enter_context(socket.socket(socket.AF_INET, socket.SOCK_STREAM))
                # A restart while phones still hold connections left the port in TIME_WAIT ("Address already in use").
                listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                listener.bind((host, PORT))
                listeners.append(listener)
            uvicorn.Server(config).run(sockets=listeners)
        return
    uvicorn.run(create_app(), host=HOST, port=PORT, log_level="warning", ws="websockets")


if __name__ == "__main__":
    main()
