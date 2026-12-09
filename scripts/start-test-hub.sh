#!/bin/sh
# Hermes 1.0 test copy: its own Hermes home, hub state and port, so the live Ghost Bot (port 7430) is untouched.
export HERMES_HOME="$HOME/GhostHermes-test"
export GROOVE_STATE_DIR="$HOME/Library/Application Support/GrooveBot-test"
export GROOVE_HUB_PORT=7431
export PYTHONIOENCODING=utf-8
cd "$(dirname "$0")/../hub" && exec "$HERMES_HOME/hermes-agent/venv/bin/python" -m groove_hub
