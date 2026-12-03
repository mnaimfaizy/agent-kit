#!/usr/bin/env bash
# Agent-kit setup preset: Python and Node.js.
# A preset is four Caller inputs, which `agent-kit init --preset mixed` writes:
# sandbox_image, setup_registries, setup_paths and this script as
# `setup_commands`. Your copy is yours to edit; the Kit never overwrites it. An
# empty sandbox_image is the kit's own image, which has Node.js and Python 3.
# sandbox_image:
# setup_registries: registry.npmjs.org pypi.org files.pythonhosted.org
# setup_paths: /root/.local/lib
#
# Through the Launcher (codex, gemini) the script runs in a setup container and
# reaches setup_registries alone; the implementer and verify_commands then run
# with no network in a fresh container that takes the workspace and setup_paths
# alone (ADR 0047). So Python packages go to the user site, /root/.local/lib,
# which setup_paths carries, and node_modules stays in the workspace;
# ~/.local/bin is not carried, so run Python tools as modules: `python -m
# pytest`, not `pytest`. On the claude-code-action path it runs on the runner,
# with the runner's own toolchains, and the inputs above are not used.
set -euo pipefail

# Dependencies. Swap in your own installers.
if [ -f requirements.txt ]; then
  python3 -m pip install --user --disable-pip-version-check -r requirements.txt
fi
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
fi
