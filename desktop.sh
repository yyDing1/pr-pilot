#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "${SCRIPT_DIR}/web/node_modules/.bin/electron" "${SCRIPT_DIR}/desktop/main.cjs" "$@"
