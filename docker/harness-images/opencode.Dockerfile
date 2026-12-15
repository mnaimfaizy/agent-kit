# The opencode Harness image (ADR 0029): the kit's base image plus
# /opt/agent-kit, which holds the pinned CLI and the Node it ships beside it.
# Built for amd64 and arm64 by .github/workflows/harness-images.yml with
# `node docker/harness-images/image.mjs publish opencode`, which passes the CLI
# version the adapter pins (cli/src/harness/opencode.mjs); the adapter records
# the digest. It has no build context.
#
# The monthly refresh (harness-images-refresh.yml) moves both FROM digests and
# REFRESHED, so a rebuild takes Debian's current packages and the newest Node 24
# of the node image's tag, for the harness and the project alike.

# The harness: the pinned CLI and a Node of its own, all under /opt/agent-kit,
# off the project's path. A later stage, or a local build on another glibc
# image, copies that one directory. The CLI is opencode 2.x (`@opencode/cli`),
# a native binary in a package of its own for each platform, which the build
# links to directly, past the package's own install script; nothing runs that
# Node today: ADR 0029 puts it there so the harness never leans on the
# project's, and the last check below holds the CLI to that.
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS harness
ARG CLI_VERSION
RUN set -eu; \
  test -n "$CLI_VERSION"; \
  mkdir -p /opt/agent-kit/bin /opt/agent-kit/node/bin; \
  npm install --global --prefix /opt/agent-kit/cli --ignore-scripts --no-audit --no-fund "@opencode/cli@$CLI_VERSION"; \
  cp /usr/local/bin/node /opt/agent-kit/node/bin/node; \
  cd /opt/agent-kit; \
  native="$(find cli -type f -path "*/@opencode/cli-linux-$(node -p process.arch)/bin/opencode")"; \
  test "$(printf '%s\n' "$native" | grep -c .)" = 1; \
  chmod 755 "$native"; \
  ln -s "../$native" bin/opencode

# The kit's base: Debian slim with the tools a Stage and an ordinary Node or
# Python project need, from Debian's own packages, and Node 24 LTS from the
# pinned node image above (ADR 0029: Debian's Node is past its end of life).
FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ARG CLI_VERSION
ARG REFRESHED=2026-12-01
RUN set -eu; \
  echo "packages as of $REFRESHED"; \
  apt-get update; \
  DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends \
    bash ca-certificates curl git python3 python3-pip python3-venv; \
  rm -rf /var/lib/apt/lists/*
# The project's Node 24 and its npm, as the node image lays them out. The
# harness's own copy stays in /opt/agent-kit, off the path.
COPY --from=harness /usr/local/bin/node /usr/local/bin/node
COPY --from=harness /usr/local/include/node /usr/local/include/node
COPY --from=harness /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
  && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
RUN node --version | grep -E '^v24\.' && npm --version && npx --version
# The sandbox is one run's own, so pip may install beside Debian's packages.
ENV OPENCODE_DISABLE_AUTOUPDATE=1 PIP_BREAK_SYSTEM_PACKAGES=1
COPY --from=harness /opt/agent-kit /opt/agent-kit
# The pinned CLI first, as on a layered image: an `opencode` a setup step
# installs never runs in its place. This `bin` holds that CLI alone, never the
# Node.
ENV PATH="/opt/agent-kit/bin:${PATH}"
# The adapter's install layer, as it runs on another image.
RUN ln -sf /opt/agent-kit/bin/opencode /usr/local/bin/opencode \
  && mkdir -p /etc/opencode \
  && printf '%s\n' '{"update":"disable","share":"disabled","websearch":false,"automations":false,"policies":[{"action":"tool.use","resource":"webfetch:*","effect":"deny"},{"action":"tool.use","resource":"websearch:*","effect":"deny"},{"action":"tool.use","resource":"generate_image:*","effect":"deny"},{"action":"tool.use","resource":"generate_video:*","effect":"deny"}]}' > /etc/opencode/opencode.json
# The build fails unless the CLI that runs is the pinned one, and unless it
# runs with nothing on the path, as on a recipe image with no Node.
RUN opencode --version | grep -F "$CLI_VERSION"
RUN env -i PATH=/nonexistent /opt/agent-kit/bin/opencode --version | grep -F "$CLI_VERSION"
WORKDIR /workspace
