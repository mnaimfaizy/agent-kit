# Every suite runs on this image, locally and in CI's Tests job, so both see
# the same tools. Its pins are in this file, kept in step with .nvmrc and
# .python-version by scripts/test-image.static.test.mjs, apart from
# Playwright's: scripts/test-container.mjs passes package-lock.json's, the one
# Dependabot moves.
#
# Ubuntu 24.04 is ubuntu-latest's release, and its python3 is 3.12, the
# .python-version line, so uv runs on it and downloads no Python.
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS node

FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

ARG UV_VERSION=0.11.32
# apt installs from this snapshot of the Ubuntu archive, so a rebuild gets the
# same bash, git, jq, python3 and Chromium libraries as the image it replaces.
ARG UBUNTU_SNAPSHOT=20261215T000000Z
ARG PLAYWRIGHT_VERSION

ENV DEBIAN_FRONTEND=noninteractive \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy

# The snapshot is served over HTTPS, and the base image has no CA bundle, so
# the live archive's ca-certificates fetches it. The pin above 1000 then moves
# every package, those included, to the snapshot's version. The snapshot has
# no ports archive, so a build whose sources it did not replace stops here.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && sed -Ei "s#https?://(archive|security)\.ubuntu\.com/ubuntu/?#https://snapshot.ubuntu.com/ubuntu/${UBUNTU_SNAPSHOT}/#" \
        /etc/apt/sources.list.d/ubuntu.sources \
    && if grep -E '^URIs:' /etc/apt/sources.list.d/ubuntu.sources | grep -vq 'snapshot\.ubuntu\.com/ubuntu/'; then \
        echo "an apt source is not the snapshot; build for linux/amd64" >&2; exit 1; fi \
    && printf 'Package: *\nPin: origin "snapshot.ubuntu.com"\nPin-Priority: 1001\n' \
        > /etc/apt/preferences.d/snapshot \
    && apt-get update \
    && apt-get dist-upgrade -y --allow-downgrades \
    && apt-get install -y --no-install-recommends --allow-downgrades \
        bash ca-certificates git jq openssh-client python3 python3-venv tar xz-utils \
    && rm -rf /var/lib/apt/lists/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx

RUN python3 -m venv /opt/uv \
    && /opt/uv/bin/pip install --no-cache-dir "uv==${UV_VERSION}" \
    && ln -s /opt/uv/bin/uv /opt/uv/bin/uvx /usr/local/bin/

# The browser and its system libraries, which the Manual QA suites require.
# npm ci later installs the same Playwright, which finds it here.
RUN test -n "${PLAYWRIGHT_VERSION}" \
    && npx -y "playwright@${PLAYWRIGHT_VERSION}" install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/* /root/.npm \
    && chmod -R a+rX /ms-playwright

# age, for the sealed transfer suites, which this image requires. Both the
# release archive and the age binary in it are checked against the digests
# cli/src/security/audit-transfer.mjs pins for linux-amd64, so a moved release
# or a changed archive stops the build.
RUN python3 -c 'import sys, urllib.request; urllib.request.urlretrieve(sys.argv[1], sys.argv[2])' \
        https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz \
        /tmp/age.tar.gz \
    && echo "63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd  /tmp/age.tar.gz" | sha256sum -c - \
    && mkdir /tmp/age \
    && tar -xzf /tmp/age.tar.gz -C /tmp/age --no-same-owner age/age age/age-keygen \
    && echo "6626cb0c408c915ed7a0142e07a372407b7026acc851ae9850bdfed17f5707af  /tmp/age/age/age" | sha256sum -c - \
    && install -m 0755 /tmp/age/age/age /tmp/age/age/age-keygen /usr/local/bin/ \
    && rm -rf /tmp/age /tmp/age.tar.gz
ENV AGENT_KIT_REQUIRE_AGE=1

# Not root: CI's runner user is not, and tests that deny a read by its mode
# would pass as root.
USER ubuntu
WORKDIR /home/ubuntu
