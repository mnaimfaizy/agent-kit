# Every suite runs on this image, locally and in CI's Tests job, so both see
# the same tools; its pins are in this file alone, and
# scripts/test-image.static.test.mjs keeps them in step with .nvmrc,
# .python-version and package.json.
#
# Ubuntu 24.04 is ubuntu-latest's release, and its python3 is 3.12, the
# .python-version line, so uv runs on it and downloads no Python.
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS node

FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

ARG UV_VERSION=0.11.32
ARG PLAYWRIGHT_VERSION=1.65.2

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash ca-certificates git jq python3 python3-venv tar xz-utils \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

RUN python3 -m venv /opt/uv \
    && /opt/uv/bin/pip install --no-cache-dir "uv==${UV_VERSION}" \
    && ln -s /opt/uv/bin/uv /opt/uv/bin/uvx /usr/local/bin/

# The browser and its system libraries, which the Manual QA suites require
# (ADR 0008). npm ci later installs the same Playwright, which finds it here.
RUN npx -y "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm \
    && chmod -R a+rX /ms-playwright

# Not root: CI's runner user is not, and tests that deny a read by its mode
# would pass as root.
USER ubuntu
WORKDIR /home/ubuntu
