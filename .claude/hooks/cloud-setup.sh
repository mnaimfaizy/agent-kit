#!/bin/bash
# Claude Code cloud sessions start from a fresh clone, so the dependencies
# that follow the lockfiles are installed here; a local session already has them.
set -euo pipefail
[ "${CLAUDE_CODE_REMOTE:-}" = "true" ] || exit 0
cd "$CLAUDE_PROJECT_DIR"
uv sync --locked
npm ci --no-audit --no-fund
uv run pre-commit install --install-hooks
# The commit runner's pre-commit hook needs the venv's tools on PATH.
echo "export PATH=\"$CLAUDE_PROJECT_DIR/.venv/bin:\$PATH\"" >> "$CLAUDE_ENV_FILE"
