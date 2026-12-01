#!/usr/bin/env bash
# Agent-kit setup preset: Python and Node.js.
# A preset is three Caller inputs, which `agent-kit init --preset mixed` writes:
# sandbox_image, setup_registries and this script as `setup_commands`. Your
# copy is yours to edit; the Kit never overwrites it. An empty sandbox_image is
# the kit's own image, which has Node.js and Python 3.
# sandbox_image:
# setup_registries: registry.npmjs.org pypi.org files.pythonhosted.org
#
# Through the Launcher (codex, gemini) the script runs in the sandbox and
# reaches setup_registries alone before the network cut; the implementer and
# verify_commands then run there with no network. On the claude-code-action
# path it runs on the runner, with the runner's own toolchains, and the two
# inputs above are not used.
set -euo pipefail

# Dependencies. Swap in your own installers.
if [ -f requirements.txt ]; then
  python3 -m pip install --disable-pip-version-check -r requirements.txt
fi
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
fi
