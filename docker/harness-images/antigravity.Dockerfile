# The Antigravity CLI Harness image (ADR 0029): the kit's base image plus
# /opt/agent-kit, which holds the pinned CLI and a Node of its own. Built for
# amd64 and arm64 by .github/workflows/harness-images.yml with
# `node docker/harness-images/image.mjs publish antigravity`, which passes the
# CLI version the adapter pins (cli/src/harness/antigravity.mjs); the adapter
# records the digest. It has no build context.
#
# The monthly refresh (harness-images-refresh.yml) moves both FROM digests and
# REFRESHED, so a rebuild takes Debian's current packages and the newest Node 24
# of the node image's tag, for the harness and the project alike.

# The harness: the pinned CLI and a Node of its own, all under /opt/agent-kit,
# off the project's path. A later stage, or a local build on another glibc
# image, copies that one directory. `agy` is a native binary Google ships as an
# archive: the vendor's manifest names the newest version only, so the pin is
# the archive's own address, which holds the version and a build number, and
# its SHA-512 (docs: https://antigravity.google/cli/install.sh). A pin bump
# changes the version in the adapter and the two lines per platform here.
FROM node:24-trixie-slim@sha256:83079001d4ca6bf276035aa1c7b819b9542fc87a858a4fdc52ccc014bbf92143 AS harness
ARG CLI_VERSION
ARG TARGETARCH
ARG CLI_BUILD=6722198040346624
ARG CLI_SHA512_AMD64=18f3e9fde2aa605762b1b0950915fa6675ec19c2fbc207119ef20b1e8ff02ff6a85e5c7b90e3db44004127dc32bd0b5da717284624d339b7c559a143a30f2f4c
ARG CLI_SHA512_ARM64=03b1ead36217ab57eb10ab7ddeb2957133da12011b8b579786419a35c51a94757a66240af2cbd0e6de20a29020f9c8447d46baf8e812330f3f351e247f3755df
RUN set -eu; \
  test -n "$CLI_VERSION"; \
  case "$TARGETARCH" in \
    amd64) archive=linux-x64/cli_linux_x64.tar.gz; sum="$CLI_SHA512_AMD64" ;; \
    arm64) archive=linux-arm/cli_linux_arm64.tar.gz; sum="$CLI_SHA512_ARM64" ;; \
    *) echo "no Antigravity CLI build for $TARGETARCH" >&2; exit 1 ;; \
  esac; \
  mkdir -p /opt/agent-kit/bin /opt/agent-kit/node/bin /tmp/agy; \
  node -e 'const [u, f] = process.argv.slice(1); fetch(u).then(async (r) => { if (!r.ok) throw new Error(`${r.status} for ${u}`); require("node:fs").writeFileSync(f, Buffer.from(await r.arrayBuffer())); }).catch((e) => { console.error(e.message); process.exit(1); });' \
    "https://storage.googleapis.com/antigravity-public/antigravity-cli/$CLI_VERSION-$CLI_BUILD/$archive" /tmp/agy.tar.gz; \
  echo "$sum  /tmp/agy.tar.gz" | sha512sum --check --strict -; \
  tar -xzf /tmp/agy.tar.gz -C /tmp/agy antigravity; \
  install -m 755 /tmp/agy/antigravity /opt/agent-kit/bin/agy; \
  rm -rf /tmp/agy /tmp/agy.tar.gz; \
  cp /usr/local/bin/node /opt/agent-kit/node/bin/node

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
ENV PIP_BREAK_SYSTEM_PACKAGES=1
COPY --from=harness /opt/agent-kit /opt/agent-kit
# The pinned CLI first, as on a layered image: an `agy` a setup step installs
# never runs in its place. This `bin` holds that CLI alone, never the Node.
ENV PATH="/opt/agent-kit/bin:${PATH}"
# The adapter's install layer, as it runs on another image.
ENV AGY_CLI_DISABLE_AUTO_UPDATE=true
RUN ln -sf /opt/agent-kit/bin/agy /usr/local/bin/agy
# The build fails unless the CLI that runs is the pinned one, and unless it
# runs with nothing on the path, as on a recipe image with no Node.
RUN agy --version | grep -F "$CLI_VERSION"
RUN env -i PATH=/nonexistent HOME=/tmp /opt/agent-kit/bin/agy --version | grep -F "$CLI_VERSION"
WORKDIR /workspace
