# Cursor is now Grok Build: what changes for the `cursor` harness

Research for the kit's Cursor CLI harness (`cli/src/harness/cursor.mjs`, [harnesses.md § Cursor CLI](../harnesses.md#cursor-cli)): what the rebrand of Cursor to Grok Build, announced on 2026-11-30, does to the CLI the harness runs, its install, its key, its hosts and its flags.

- **Read on:** 2026-12-03. The docs.grok.com pages carry no publish date, so a fact from a docs page is dated by the read. Changelog entries and the announcement carry their own dates. Install scripts and HTTP headers were read on 2026-12-03 with `curl` as text; no script was run and no package was downloaded (`curl -I` only).
- **Where the adapter is.** `cli/src/harness/cursor.mjs`, `docker/harness-images/cursor.Dockerfile` and `.github/workflows/harness-live-cursor.yml` are on `main` (built in #603). On the read date they pinned `cursor-agent` `2026.12.02-5c6ebdc`. (An earlier draft of this note said they were not on `main`; it was checked against a stale local checkout.)
- **Re-checked on 2026-12-04** against the network configuration, API keys, network controls and What's new pages and cursor.com/install: the facts below still hold. The network configuration page gives the `agent*.api5.cursor.sh` subdomains only under `api5.cursor.sh`'s "network access layer (NAL) requests", ties them to no client, and defines NAL nowhere. The pin follow-up moved the pin to `2026.12.02-8b70b6c` and added the `--version` checks (see What agent-kit would have to change).
- **Sources:** primary only for facts:
  - the announcement, [Cursor is now Grok Build](https://grok.com/news/cursor-is-now-grok-build) (2026-11-30, no author named, © SpaceX Super Intelligence LLC);
  - the [Grok Build changelog](https://grok.com/product/build/changelog) (entries 1.0.88 to 2.0.7, 2026-11-16 to 2026-12-02);
  - docs.grok.com: [What's new](https://docs.grok.com/build/whats-new), [Terminal UI overview](https://docs.grok.com/build/overview.md), [Headless and scripting](https://docs.grok.com/build/cli/headless-scripting), [CLI reference](https://docs.grok.com/build/cli/reference), [Enterprise](https://docs.grok.com/build/enterprise), [Network configuration](https://docs.grok.com/build/agents-window/enterprise/network-configuration), [API keys and service tokens](https://docs.grok.com/build/agents-window/security/api-keys.md), [Network controls](https://docs.grok.com/build/agents-window/security/network-controls.md), [Grok Build Router](https://docs.grok.com/build/agents-window/cursor-router.md);
  - the install scripts [cursor.com/install](https://cursor.com/install), [x.ai/cli/unified/install.sh](https://x.ai/cli/unified/install.sh) and [x.ai/cli/install.sh](https://x.ai/cli/install.sh), and the feed file `https://x.ai/cli/unified/latest`;
  - `curl -I` on `downloads.cursor.com` and on the old cursor.com docs URLs.
- **Secondary, for leads only:** [enjoy.dev](https://enjoy.dev/blog/cursor-is-now-grok-build/), [alternativeto](https://alternativeto.net/news/2026/12/spacex-rebrands-cursor-as-grok-build/), [corveil/crow#1571](https://github.com/corveil/crow/issues/1571). A claim resting on one of these alone says so.
- **Not reached:** x.ai/changelog/build (HTTP 403). cursor.com/changelog has no entry after 2026-11-06, only a banner "Cursor is now Grok Build →". No cursor.com blog post covers the rebrand; the announcement is on grok.com.
- **UNCONFIRMED** marks anything no primary source states. Every one is listed again under [Open questions](#open-questions).

## The shape of the change

Two products now share the name Grok Build:

- **Grok Build, the desktop app** (the "Agents Window"): what the Cursor editor became. "Cursor becomes the Grok Build desktop app" ([announcement](https://grok.com/news/cursor-is-now-grok-build), 2026-11-30).
- **Grok Build TUI, the terminal product: the `grok` binary.** This is xAI's (SpaceXSI's) earlier Grok Build CLI, which reached 2.0 on the same day: "Grok Build 2.0 unifies the Grok Build terminal interface with Cursor's upgraded agent harness" ([changelog 2.0.5](https://grok.com/product/build/changelog), 2026-11-30). The announcement: "The Grok Build TUI becomes its companion terminal product, now with Cursor's agent harness and third-party models built in."

The Cursor CLI the kit runs, `cursor-agent`, is **not renamed**. The docs now call it "the legacy Cursor CLI (`cursor-agent`)" ([Network controls](https://docs.grok.com/build/agents-window/security/network-controls.md), read 2026-12-03), and it is still published from downloads.cursor.com under its own version scheme (see 1). A user moves from it to the `grok` 2.x binary by choice, with `cursor-agent update --channel grok`.

## 1. Is `cursor-agent` renamed or replaced? Channels, and the pinned package

**Confirmed:**

- **Two channels, chosen by the CLI's updater.**
  - Switch from the legacy Cursor CLI to Grok Build 2.0: `cursor-agent update --channel grok` ([What's new](https://docs.grok.com/build/whats-new), read 2026-12-03; [changelog 2.0.5](https://grok.com/product/build/changelog), 2026-11-30).
  - Return: "Legacy Cursor CLI: `cursor-agent update --channel cursor`" ([What's new](https://docs.grok.com/build/whats-new), FAQ).
  - Organization-managed teams need an admin to "unify plans" first, and should ask before rolling back ([What's new](https://docs.grok.com/build/whats-new)).
  - The legacy xAI CLI moves with `grok update --channel unified` ([What's new](https://docs.grok.com/build/whats-new)).
- **The switch rewrites the shared command names.** It is recorded in a `grok-switch.json` file in the Cursor CLI's config dir: `CURSOR_CONFIG_DIR`, else `$XDG_CONFIG_HOME/cursor`, else `~/.cursor` ([cursor.com/install](https://cursor.com/install), lines 79 to 85, read 2026-12-03).
  - The xAI unified installer reads that file as a switch "for an object whose schema is the number 1 … and whose state is "pending" or "active"" ([x.ai/cli/unified/install.sh](https://x.ai/cli/unified/install.sh), lines 225 to 229, read 2026-12-03).
  - While a switch is pending or active, that installer leaves the `grok` and `agent` links to the Cursor CLI. Without one, it takes `grok` and `agent`, and also links `~/.local/bin/cursor-agent` to its own `agent-host` binary "where nothing has that name". Its comment says this build answers to `cursor-agent` (lines 20 to 24 and 598 to 607).
  - Cursor's installer runs `cursor-agent --version` once when a record is left behind: "A record left behind is ended by the next cursor-agent start" (lines 86 to 89).
- **Names on disk.** Cursor's installer still makes `~/.local/bin/agent` and `~/.local/bin/cursor-agent`, with the comment "agent is the primary command; cursor-agent is the legacy name" (lines 73 to 77). The xAI unified installer makes `grok`, `agent` and `agent-host`, and `cursor-agent` when that name is free. So **`agent` and `cursor-agent` can each be either product** on a machine with both.
- **Telling them apart.** "A version starting with `2.` means you're on the new CLI" (`grok --version`, [What's new](https://docs.grok.com/build/whats-new) FAQ). The legacy CLI's versions are dated, like `2026.12.02-8b70b6c` ([cursor.com/install](https://cursor.com/install)).
- **The pinned package is post-rebrand, and a legacy-channel Cursor CLI build.**
  - `https://downloads.cursor.com/lab/2026.12.02-5c6ebdc/linux/{x64,arm64}/agent-cli-package.tar.gz` answers 200, `Last-Modified: Wed, 02 Dec 2026 03:15:59 GMT` (x64, 177,755,148 bytes) and `03:16:01 GMT` (arm64, 176,245,363 bytes) (`curl -I`, 2026-12-03). That is two days after the 2026-11-30 rebrand.
  - It is already superseded. On the read date, cursor.com/install installs `2026.12.02-8b70b6c` (`Last-Modified` 2026-12-02 21:27:41 GMT), says "Installing Cursor CLI 2026.12.02-8b70b6c…", fetches only from downloads.cursor.com, and carries the `grok-switch.json` handling above.
  - Its dated version form and its `lab/` path place it on the Cursor channel, not the `grok` 2.x line.
- **Support period.** No source gives an end date for the legacy Cursor CLI or its channel. The docs call it "legacy" without dates ([Network controls](https://docs.grok.com/build/agents-window/security/network-controls.md)). The changelog describes both migration paths with no sunset ([changelog](https://grok.com/product/build/changelog), through 2026-12-02).

**Open:**

- Whether the pinned package's `cursor-agent` (`5c6ebdc` on the read date, `8b70b6c` since the pin follow-up) contains the switch code (reads `grok-switch.json`, offers `update --channel`): **UNCONFIRMED**. The package was not downloaded. The installer's handling makes it likely for any build from 2026-12-02.
- **Secondary only:** a 2026-11-19 Cursor CLI build "reportedly" pulled a Grok Build 2.0 prerelease from a shared update channel without the user choosing ([enjoy.dev](https://enjoy.dev/blog/cursor-is-now-grok-build/), citing a TeslaNorth report of 2026-11-21; [crow#1571](https://github.com/corveil/crow/issues/1571) marks it "not first-party, verify"). No primary source confirms it. The kit's image cannot update (its files are root-owned and no update host is on the allowlist), so this matters only for how the image is built.

## 2. Does the install or download host change?

**Confirmed:**

- **Legacy Cursor CLI: no.** The install script still fetches `https://downloads.cursor.com/lab/<version>/<os>/<arch>/agent-cli-package.tar.gz` and contacts no other host ([cursor.com/install](https://cursor.com/install), line 47, read 2026-12-03). The pinned version is still served there (see 1).
- **Grok Build 2.x (`grok`): x.ai.**
  - `curl -fsSL https://x.ai/cli/unified/install.sh | bash` ([Terminal UI overview](https://docs.grok.com/build/overview.md); [What's new](https://docs.grok.com/build/whats-new), read 2026-12-03).
  - It downloads `agent-host-<version>-<platform>` from `https://x.ai/cli/unified`, with fallback `https://storage.googleapis.com/grok-build-public-artifacts/cli/unified`. It checks each binary against a published `.sha256` ([unified install.sh](https://x.ai/cli/unified/install.sh), lines 193 to 194 and 565 to 575).
  - `https://x.ai/cli/unified/latest` read `2.0.9` on 2026-12-03. The changelog's newest entry is 2.0.7 (2026-12-02): a feed ahead of the changelog, not a conflict.
  - The Enterprise page lists `x.ai` ("CLI binary downloads through the `curl | bash` installer and in-app `grok update`") and `storage.googleapis.com` (fallback CDN) ([Enterprise](https://docs.grok.com/build/enterprise), read 2026-12-03).
- **xAI's pre-unification installer.** `https://x.ai/cli/install.sh` installs the 1.x "Grok CLI" (channels `stable|alpha|enterprise`, `GROK_DEPLOYMENT_KEY`) (read 2026-12-03). **Conflict:** enjoy.dev (secondary) gives this script as the 2.0 install command. The primary docs give `x.ai/cli/unified/install.sh`.
- **The docs moved.** Every old Cursor CLI docs URL tried answers `308` to docs.grok.com (`curl -I`, 2026-12-03):
  - `/docs/cli/headless` → `/build/cli/headless-scripting`;
  - `/docs/cli/overview` → `/build/overview`;
  - `/docs/cli/reference/authentication` → `/build/enterprise#authentication`;
  - `/docs/cli/reference/parameters` → `/build/agents-window/cloud-agent/self-hosted/worker-reference`;
  - `/docs/cli/reference/output-format` → `/build/cli/headless-scripting#output-formats`;
  - `/docs/cli/installation` → `/build/overview#install`;
  - `/docs/cli/changelog` → `/build/overview#update`;
  - `/docs/enterprise/network-configuration` → `/build/agents-window/enterprise/network-configuration`.

  The targets document `grok`, not `cursor-agent`. **No primary page now documents the legacy Cursor CLI's flags, output formats or changelog.**

## 3. Does `CURSOR_API_KEY` keep working? Where are keys made now?

**Confirmed** ([API keys and service tokens](https://docs.grok.com/build/agents-window/security/api-keys.md), read 2026-12-03):

- **Where keys are made.** Keys are created only in the dashboard, at `grok.com/dashboard/api-keys`, under the User or Team tab. There is no API for creating personal or team keys. `cursor.com/dashboard` now sends an anonymous request to Cursor's login (`307`, 2026-12-03), so whether it still shows the key page or forwards there is **UNCONFIRMED**.
- **Keys the legacy CLI accepts.** A personal or team key with the permission "Sign in to the Cursor CLI and SDK" lets the legacy `cursor-agent` CLI and the SDK sign in with that key. The page: "This key does not authenticate the Grok Build Terminal UI (`grok`)."
- **Existing keys.** Older keys show as "Legacy API Keys", type "Cursor (legacy)". They "keep working until they expire or are revoked" and cannot be rotated. To replace one, create a fine-grained key with the permissions needed.
- **The env var.** The docs name no env var for the legacy CLI's key; `CURSOR_API_KEY` appears on no docs.grok.com page read. Whether the legacy CLI still reads `CURSOR_API_KEY` is **UNCONFIRMED** by a current page, though nothing says it changed.
- **`grok` 2.x signs in differently.** It signs in with `grok login`, `grok login --device-auth`, or `XAI_API_KEY` ("CI and scripts: `export XAI_API_KEY="xai-..."`") ([Terminal UI overview](https://docs.grok.com/build/overview.md)). Credential order: `model.api_key`, `model.env_key`, the session token, then `XAI_API_KEY`. API keys are not refreshable ([Enterprise](https://docs.grok.com/build/enterprise)). 2.0.5 adds "login import" from the Cursor CLI ([changelog](https://grok.com/product/build/changelog), 2026-11-30); that is an interactive sign-in carried over, not a key.

**Conflict.** The announcement says "Command-line and API automations calling `agent` will keep working as written" ([announcement](https://grok.com/news/cursor-is-now-grok-build), 2026-11-30). That holds for the legacy CLI. If `agent` has been switched to `grok` 2.x, a Cursor CLI key "does not authenticate" it ([API keys](https://docs.grok.com/build/agents-window/security/api-keys.md)), and its flags differ (see 5). Read together, "as written" holds only while the machine stays on the Cursor channel.

## 4. Do the backend hosts change? Is the network page updated?

**Confirmed:**

- **The legacy Cursor CLI's hosts are still the `cursor.sh` hosts.** The moved network page still lists them ([Network configuration](https://docs.grok.com/build/agents-window/enterprise/network-configuration), read 2026-12-03):
  - `api2.cursor.sh` (most API requests);
  - `api5.cursor.sh` (agent requests and "network access layer" requests);
  - `api3.cursor.sh` (Tab, HTTP/2);
  - `api4.cursor.sh`, and `us-asia.gcpp.cursor.sh`, `us-eu.gcpp.cursor.sh` and `us-only.gcpp.cursor.sh` (Tab, by location);
  - `repo42.cursor.sh` (codebase search);
  - `downloads.cursor.com`, `cursor-cdn.com`, `marketplace.cursorapi.com` and `anysphere-binaries.s3.us-east-1.amazonaws.com` (updates).
- **The page is updated for the transition, and adds hosts the kit does not allow:**
  - Network access layer subdomains: `agent.api5.cursor.sh`, `agentn.api5.cursor.sh`, `agent.us.api5.cursor.sh`, `agentn.us.api5.cursor.sh`, `agent.global.api5.cursor.sh` and `agentn.global.api5.cursor.sh`.
  - Sign-in hosts: `accounts.spacexsi.com` ("new sign-in page"), and `accounts.x.ai` and `authenticator.cursor.sh` "during the transition". Also `authenticate.cursor.sh`, `prod.authentication.cursor.sh` and `authentication.cursor.sh`.
  - `grok.com` (dashboard) in the SSL-inspection list.
  - The page gives no dates. It does not separate the desktop app's hosts from the CLI's.
- **`grok` 2.x calls xAI hosts** ([Enterprise](https://docs.grok.com/build/enterprise), read 2026-12-03, egress for the TUI, port 443):
  - required: `cli-chat-proxy.grok.com` (inference proxy and settings) and `auth.x.ai` (OAuth2/OIDC);
  - also: `api.x.ai` (the direct API-key path), `code.grok.com` (session sync and relay), `assets.grok.com`, `x.ai` and `storage.googleapis.com` (binaries).
  - None of these is a `cursor.sh` host.
- **Sandbox network settings in the dashboard** apply to "commands agents run in Grok Build and the legacy Cursor CLI (`cursor-agent`)", and do not configure `grok` ([Network controls](https://docs.grok.com/build/agents-window/security/network-controls.md)). This confirms the legacy CLI is still a supported, separate client.

**Open:**

- Whether the `2026.12.02` legacy CLI calls any of the `agent*.api5.cursor.sh` subdomains: **UNCONFIRMED**. If it does, the kit's exact-name allowlist (no wildcard) blocks them. The live Cursor workflow would show it as a failed run, not a leak.
- Whether a headless `-p` run with `CURSOR_API_KEY` needs a sign-in host (`accounts.spacexsi.com`, `accounts.x.ai`, `authentication.cursor.sh`): **UNCONFIRMED**. The page says those hosts serve the sign-in page, which an API-key run should not open.

## 5. Do the headless flags, output formats, config dir and model ids change?

**For the legacy `cursor-agent`:** no source says they change. No primary page documents them any more (see 2), so **the kit's `-p --force --trust --output-format text --model <id>` and `CURSOR_CONFIG_DIR` can only be checked against the binary itself.**

- `CURSOR_CONFIG_DIR` is still the Cursor CLI's config dir ("The Cursor CLI's getConfigDir(): CURSOR_CONFIG_DIR, else $XDG_CONFIG_HOME/cursor, else ~/.cursor", [unified install.sh](https://x.ai/cli/unified/install.sh) line 214; also [cursor.com/install](https://cursor.com/install) lines 79 to 85).
- `grok-switch.json` now lives in that dir. The kit points `CURSOR_CONFIG_DIR` at a fresh per-run directory, so no switch record can be present.

**For `grok` 2.x, they differ** ([Headless and scripting](https://docs.grok.com/build/cli/headless-scripting); [CLI reference](https://docs.grok.com/build/cli/reference); both read 2026-12-03):

| Kit uses (legacy)                      | `grok` 2.x                                                                                                                                                                                                |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-p <prompt>`                          | `-p, --single <PROMPT>` (1.0.91: `-p` accepts flags and stdin)                                                                                                                                            |
| `--force`                              | `--always-approve` (alias `--yolo`). 2.0.5 adds a `-f` alias ([changelog](https://grok.com/product/build/changelog)); what it maps to is not stated                                                       |
| `--trust`                              | not documented                                                                                                                                                                                            |
| `--output-format text`                 | `plain`, `json`, `streaming-json` (headless page). The changelog adds `stream-json` (2.0.6, 2026-12-01) and speaks of "text and json headless runs" (2.0.7). **Conflict**; `text` is not on the docs page |
| `--model <id>`                         | `-m, --model <MODEL>`                                                                                                                                                                                     |
| none                                   | `--effort <LEVEL>`, `--max-turns <N>`, `--disable-web-search`, `--deny <RULE>`, `--sandbox <PROFILE>`, `--no-auto-update`                                                                                 |
| `CURSOR_CONFIG_DIR`, `cli-config.json` | `~/.grok/config.toml` (`GROK_HOME`, per the [unified install.sh](https://x.ai/cli/unified/install.sh) line 208); `[cli] auto_update = false` turns off updates                                            |
| `CURSOR_API_KEY`                       | `XAI_API_KEY`                                                                                                                                                                                             |

The 2.0.5 Cursor CLI compatibility aliases are named in full as `resume`, `ls`, `about`, `upgrade`, `-f`, `--workspace`, `--plan` and `--list-models`, plus login import and resuming Cursor CLI chats ([changelog](https://grok.com/product/build/changelog), 2026-11-30). `--force`, `--trust` and `--output-format text` are not among them.

**Model ids.** The SDKs expose Grok Build Router as `auto-smart` ([Grok Build Router](https://docs.grok.com/build/agents-window/cursor-router.md), read 2026-12-03). Whether the legacy CLI's `auto` still resolves, or was renamed, is **UNCONFIRMED**. `grok` 2.x lists models with `grok models` or `/model`, and the changelog names vendors, not ids.

## 6. Is xAI's earlier Grok Build CLI the same product?

**It is the same binary line, now merged; it is not the Cursor CLI renamed.**

- xAI's `grok` CLI shipped 1.x releases up to 1.0.96 (2026-11-30). 2.0.5 the same day "unifies the Grok Build terminal interface with Cursor's upgraded agent harness" ([changelog](https://grok.com/product/build/changelog)).
- "The new Grok Build CLI combines the Grok CLI and the Cursor CLI. It keeps the Grok terminal interface and runs an improved version of Cursor's agent harness underneath" ([What's new](https://docs.grok.com/build/whats-new), summary of the page).
- So `grok` 2.x is xAI's TUI with Cursor's harness inside. It authenticates with `XAI_API_KEY` or `grok login`, not a Cursor CLI key.
- The legacy `cursor-agent` is a separate, still-published client on downloads.cursor.com, with its own keys and hosts (sections 1 to 4).
- The earlier secondary lead that "the CLI became the Grok Build TUI/CLI" is true of the brand. It is not true of the `cursor-agent` binary, which keeps its name, channel and versioning until the user switches.

## 7. Deprecation and cut-over dates

- **2026-11-30:** rebrand announced; Grok Build 2.0.5 released ([announcement](https://grok.com/news/cursor-is-now-grok-build); [changelog](https://grok.com/product/build/changelog)).
- **2026-12-07:** "If you currently tag `@Cursor` in Slack, GitHub, Linear, Jira, or other apps, switch to `@Build` starting December 7" ([announcement](https://grok.com/news/cursor-is-now-grok-build)). This does not touch the CLI.
- **Sign-in hosts** `accounts.x.ai` and `authenticator.cursor.sh` serve sign-in "during the transition", with no date ([Network configuration](https://docs.grok.com/build/agents-window/enterprise/network-configuration)).
- **Legacy Cursor CLI, legacy keys and the `cursor` channel:** no end date in any primary source read. Legacy keys "keep working until they expire or are revoked" ([API keys](https://docs.grok.com/build/agents-window/security/api-keys.md)).

## Open questions

1. Does the pinned `2026.12.02-8b70b6c` package's `cursor-agent` contain the switch code, and does a headless run with a fresh `CURSOR_CONFIG_DIR` and no update host ever try to switch? Check by running `cursor-agent --version` and `cursor-agent update --help` in the built image, or by the live workflow.
2. Does the legacy CLI still read `CURSOR_API_KEY`? No current page names it.
3. Does the legacy CLI need any of the new `agent*.api5.cursor.sh` subdomains, or a sign-in host, for a headless API-key run?
4. Do `--force`, `--trust` and `--output-format text` still work on the legacy CLI? No current page documents them. And does `--model auto` still resolve?
5. How long is the legacy channel served from downloads.cursor.com?
6. Does `cursor.com/dashboard` still create keys, or forward to `grok.com/dashboard/api-keys`?
7. Secondary only: did a Cursor CLI build switch itself to Grok Build 2.0 from a shared update channel (2026-11-19 report)?

## What agent-kit would have to change

None of this is forced today: the pinned package is a legacy-channel Cursor CLI build, still served, and a Cursor CLI key still signs it in. The changes below keep the harness honest now, then prepare for the end of the legacy channel.

**Now:**

- **`cli/src/harness/cursor.mjs`**
  - **`HOSTS`:** keep the five names, but point the source comment at the new URL (`https://docs.grok.com/build/agents-window/enterprise/network-configuration`). Note that the page now also lists `agent*.api5.cursor.sh` subdomains and transition sign-in hosts, which are left out on purpose unless the live run shows a need (Open question 3).
  - **`FACTS.secrets[0].whereToGet`:** keys are now made at `https://grok.com/dashboard/api-keys`, as a personal or team key with the permission "Sign in to the Cursor CLI and SDK". An existing "Cursor (legacy)" key keeps working.
  - **`FACTS.displayName`:** consider "Cursor CLI (legacy)" or "Cursor CLI (Grok Build legacy channel)", so users do not take it for `grok`.
  - **Header comment:** say the binary is the legacy Cursor-channel CLI, that `cursor-agent update --channel grok` would replace it with a different product, and why the image cannot do that (root-owned files, no `downloads.cursor.com`, `x.ai` or `storage.googleapis.com` on the allowlist, and a fresh `CURSOR_CONFIG_DIR`, so no `grok-switch.json`).
  - **`VERSION`:** `2026.12.02-5c6ebdc` is post-rebrand and still served. `2026.12.02-8b70b6c` is what cursor.com/install now installs. A bump is optional and goes through the usual pin PR. **Done** in the pin follow-up: the pin is `2026.12.02-8b70b6c`, and the Dockerfile and the live workflow check its dated `--version`.
- **`docker/harness-images/cursor.Dockerfile`**
  - Keep the `downloads.cursor.com/lab/...` fetch.
  - Strengthen the version check so a `grok` 2.x binary can never pass: `cursor-agent --version` must match the dated `YYYY.MM.DD-hash` form and must not start with `2.` or `grok`.
  - Update the comment: the installer's channel and `grok-switch.json`.
- **`docs/harnesses.md` § Cursor CLI**
  - The network link now redirects to docs.grok.com; use the new URL.
  - The dashboard link → `grok.com/dashboard/api-keys` and the key permission.
  - One line that Cursor is now Grok Build and the kit runs the legacy Cursor CLI, not the `grok` TUI.
- **`security/threat-model.md`**
  - The Cursor bullets: the source URL for the hosts.
  - A watch item: the image's CLI switched to the `grok` channel, or `x.ai` / `*.grok.com` / `storage.googleapis.com` on the allowlist.
  - The update host list grows: `downloads.cursor.com`, `x.ai`, `storage.googleapis.com`.
- **The `cursor_api_key` secret name:** keep it. The legacy CLI still takes a Cursor CLI key, and the name matches the binary. Only the where-to-get line changes.
- **`.github/workflows/harness-live-cursor.yml`:** add a step that asserts the binary is the legacy CLI (`--version` form). Run it once now, by hand, to settle Open questions 1 to 4 on the real backend.

**Later, when the legacy channel ends** (no date yet): a `grok` harness would be a different harness, not a pin bump.

- binary `grok`, from `x.ai/cli/unified` with a published `.sha256`, which the Dockerfile can check (unlike the Cursor package);
- `XAI_API_KEY` and a new secret;
- flags `-p`, `--always-approve`, `--output-format plain|json`, `-m`, `--no-auto-update`, `--deny`, `--disable-web-search`;
- `config.toml` in place of `cli-config.json`;
- hosts `cli-chat-proxy.grok.com`, `auth.x.ai`, and possibly `api.x.ai`;
- an effort setting and `--max-turns`, which the kit could then use.

It would need its own ADR, Support Level evidence and live workflow. Whether the model proxy could front it (`api.x.ai` is the "direct API-key path") is a question for that work.

## What can stay

- The binary name `cursor-agent`, the `lab/<version>` package from `downloads.cursor.com`, and `/opt/agent-kit`. Nothing renames or removes them on the read date.
- The headless argv `-p --force --trust --output-format text --model <id>`. No source changes it for the legacy CLI (to be confirmed by the live run, Open question 4).
- `CURSOR_API_KEY` as the env var, and `CURSOR_CONFIG_DIR` with its per-run `cli-config.json`. `CURSOR_CONFIG_DIR` is still the CLI's config dir, and a fresh one also keeps any `grok-switch.json` away.
- The five `cursor.sh` hosts and the exclusion of update hosts.
- The weaker Guard form (ADR 0025), the refusals for Review response, the audit and the Deep scan, and the `tried` cap (ADR 0028). The rebrand adds one more way the backend can change behind the pin, which is what the cap is for.
- No effort setting, `turnLimit: false`, and `defaultModel: "auto"`, unless the live run shows `auto` no longer resolves.
