#!/usr/bin/env bash
# Agent-kit setup preset: Python.
# A preset is three Caller inputs, which `agent-kit init --preset python`
# writes: sandbox_image, setup_registries and this script as `setup_commands`.
# Your copy is yours to edit; the Kit never overwrites it.
# sandbox_image: python:3.12-bookworm
# setup_registries: pypi.org files.pythonhosted.org
#
# Through the Launcher (codex, gemini) the script runs in the sandbox, in
# sandbox_image, and reaches setup_registries alone before the network cut; the
# implementer and verify_commands then run there with no network. On the
# claude-code-action path it runs on the runner, with the runner's own Python,
# and the two inputs above are not used.
set -euo pipefail

# Dependencies. Swap in your own installer (uv sync, poetry install, ...).
if [ -f requirements.txt ]; then
  python3 -m pip install --disable-pip-version-check -r requirements.txt
fi
if [ -f requirements-dev.txt ]; then
  python3 -m pip install --disable-pip-version-check -r requirements-dev.txt
fi
