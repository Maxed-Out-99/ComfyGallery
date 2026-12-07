#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMFYUI_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

VENV_PY="$COMFYUI_ROOT/.venv/bin/python"
PORTABLE_PY="$COMFYUI_ROOT/../python_embeded/python"

if [[ -x "$VENV_PY" ]]; then
  PYTHON="$VENV_PY"
elif [[ -x "$PORTABLE_PY" ]]; then
  PYTHON="$PORTABLE_PY"
else
  PYTHON="${PYTHON:-python3}"
fi

exec "$PYTHON" -s "$SCRIPT_DIR/comfy_gallery.py" --comfyui-path "$COMFYUI_ROOT" --host 127.0.0.1 --port 8190 "$@"
