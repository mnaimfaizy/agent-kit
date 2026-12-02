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
# package holds its own runtime. Cursor documents no switch for its updater:
# the files are root-owned, and the sandbox's egress allowlist leaves
# downloads.cursor.com out.
#
# The monthly refresh (harness-images-refresh.yml) moves the FROM digest and
# REFRESHED, so a rebuild takes Debian's current packages.

# The harness: the pinned package, off the project's path.
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS harness
ARG CLI_VERSION
ARG TARGETARCH
RUN set -eu; \
  test -n "$CLI_VERSION"; \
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
FROM node:24-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4 AS node
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG CLI_VERSION
ARG REFRESHED=2026-11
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
# The build fails unless the CLI that runs is the pinned one.
RUN cursor-agent --version | grep -F "$CLI_VERSION"
WORKDIR /workspace
