#!/usr/bin/env bash
# Agent-kit setup preset: Node.js.
# A preset is three Caller inputs, which `agent-kit init --preset node` writes:
# sandbox_image, setup_registries and this script as `setup_commands`. Your
# copy is yours to edit; the Kit never overwrites it.
# sandbox_image: node:22-bookworm
# setup_registries: registry.npmjs.org
#
# Through the Launcher (codex, gemini) the script runs in the sandbox, in
# sandbox_image, and reaches setup_registries alone before the network cut; the
# implementer and verify_commands then run there with no network. On the
# claude-code-action path it runs on the runner, with the runner's own Node.js,
# and the two inputs above are not used.
set -euo pipefail

# Dependencies. Swap in your own installer (pnpm, yarn, ...).
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
fi
