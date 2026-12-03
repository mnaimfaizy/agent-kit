#!/usr/bin/env bash
# Agent-kit setup preset: Python.
# A preset is four Caller inputs, which `agent-kit init --preset python`
# writes: sandbox_image, setup_registries, setup_paths and this script as
# `setup_commands`.
# Your copy is yours to edit; the Kit never overwrites it.
# sandbox_image: python:3.12-bookworm
# setup_registries: pypi.org files.pythonhosted.org
# setup_paths: /root/.local/lib
#
# Through the Launcher (codex, gemini) the script runs in a setup container of
# sandbox_image, and reaches setup_registries alone; the implementer and
# verify_commands then run with no network in a fresh container that takes the
# workspace and setup_paths alone (ADR 0047). So packages go to the user site,
# /root/.local/lib, which setup_paths carries; ~/.local/bin is not carried, so
# run tools as modules: `python -m pytest`, not `pytest`. On the
# claude-code-action path it runs on the runner, with the runner's own Python,
# and the inputs above are not used.
set -euo pipefail

# Dependencies. Swap in your own installer (uv sync, poetry install, ...).
if [ -f requirements.txt ]; then
  python3 -m pip install --user --disable-pip-version-check -r requirements.txt
fi
if [ -f requirements-dev.txt ]; then
  python3 -m pip install --user --disable-pip-version-check -r requirements-dev.txt
fi
