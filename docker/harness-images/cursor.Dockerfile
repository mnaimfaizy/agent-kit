# The Cursor CLI Harness image (ADR 0029): the kit's base image plus
# /opt/agent-kit, which holds the pinned CLI package. Built for amd64 and arm64
# by .github/workflows/harness-images.yml with
# `node docker/harness-images/image.mjs publish cursor`, which passes the CLI
# version the adapter pins (cli/src/harness/cursor.mjs); the adapter records
# the digest. It has no build context.
#
# Cursor CLI is not on npm: its installer (https://cursor.com/install) fetches
# `agent-cli-package.tar.gz` of one version from downloads.cursor.com, which
# this does with the version pinned, so a rebuild never takes a newer CLI. The
# package holds its own runtime. Cursor became Grok Build on 2026-11-30: this
# is the legacy Cursor CLI, whose versions are dated (2026.12.02-8b70b6c), not
# xAI's grok 2.x CLI, whose versions start with 2. and which
# `cursor-agent update --channel grok` would install
# (docs/research/cursor-grok-build.md). The files are root-owned, the
# sandbox's egress allowlist leaves every update host out, and both stages
# below fail unless the version is the dated pin.
#
# The monthly refresh (harness-images-refresh.yml) moves the FROM digest and
# REFRESHED, so a rebuild takes Debian's current packages.

# The harness: the pinned package, off the project's path.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS harness
ARG CLI_VERSION
ARG TARGETARCH
RUN set -eu; \
  printf '%s\n' "$CLI_VERSION" | grep -Eqx '[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9a-f]{7,}'; \
  apt-get update; \
  DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends ca-certificates curl; \
  case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) echo "unsupported arch $TARGETARCH" >&2; exit 1 ;; esac; \
  mkdir -p /opt/agent-kit/bin /opt/agent-kit/cursor; \
  curl -fsSL "https://downloads.cursor.com/lab/$CLI_VERSION/linux/$arch/agent-cli-package.tar.gz" \
    | tar --strip-components=1 -xzf - -C /opt/agent-kit/cursor; \
  test -x /opt/agent-kit/cursor/cursor-agent; \
  ln -s ../cursor/cursor-agent /opt/agent-kit/bin/cursor-agent

# The kit's base: Debian slim with the tools a Stage and an ordinary Node or
# Python project need, and Node 24 LTS from the pinned node image (ADR 0029:
# Debian's Node is past its end of life).
FROM node:24-trixie-slim@sha256:fc3d17e5f2086c620cceb5410af6a7b1e44e6e3079865fbd991101784c896fe6 AS node
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ARG CLI_VERSION
ARG REFRESHED=2027-01-01
RUN set -eu; \
  echo "packages as of $REFRESHED"; \
  apt-get update; \
  DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends \
    bash ca-certificates curl git python3 python3-pip python3-venv; \
  rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/include/node /usr/local/include/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
  && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
RUN node --version | grep -E '^v24\.' && npm --version && npx --version
# The sandbox is one run's own, so pip may install beside Debian's packages.
ENV PIP_BREAK_SYSTEM_PACKAGES=1
COPY --from=harness /opt/agent-kit /opt/agent-kit
# The pinned CLI first, as on a layered image.
ENV PATH="/opt/agent-kit/bin:${PATH}"
# The adapter's install layer, as it runs on another image.
RUN ln -sf /opt/agent-kit/bin/cursor-agent /usr/local/bin/cursor-agent
# The build fails unless the CLI that runs is the pinned legacy Cursor CLI,
# never a grok 2.x binary.
RUN set -eu; \
  out="$(cursor-agent --version)"; \
  echo "$out"; \
  printf '%s\n' "$out" | grep -qF "$CLI_VERSION"; \
  if printf '%s\n' "$out" | grep -Eqi '^(grok[^ ]* +)?v?2\.[0-9]'; then echo "a grok 2.x CLI, not Cursor CLI" >&2; exit 1; fi
WORKDIR /workspace
