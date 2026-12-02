#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

export PYTHONPATH="${SCRIPT_DIR}:${PYTHONPATH:-}"
PORT_NUM="${PR_PILOT_PORT:-8765}"
HOST_ADDR="${PR_PILOT_HOST:-127.0.0.1}"

if [[ -x "${SCRIPT_DIR}/.venv/bin/python" ]]; then
  PYTHON_BIN="${SCRIPT_DIR}/.venv/bin/python"
else
  PYTHON_BIN="python3"
fi

exec "$PYTHON_BIN" -m pr_pilot --host "$HOST_ADDR" --port "$PORT_NUM" "$@"
