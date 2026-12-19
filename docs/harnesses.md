# Harnesses and Support Levels

A **harness** is the agent that runs a Stage. A Stage chooses its harness with `AGENT_KIT_<STAGE>_HARNESS`, else `AGENT_KIT_HARNESS`, else `claude-code` ([the stage settings](getting-started.md#8-turn-the-flows-on-kill-switch-variables)). [Which harness runs each Stage](#which-harness-runs-each-stage) lists the harnesses each Stage runs on, and which of them go through the Launcher.

For `agent-kit stage` workspaces, the Launcher excludes the branch's `.agents/skills` at any depth for every built-in harness. These Stages read skill text from the trusted default branch. Deep scan uses a separate copy path; Claude Code's Deep scan keeps the branch's `.agents/skills`. For Claude Code, `.claude/skills/` in the copy comes from the trusted commit: a trusted link there, one per skill or one for the whole tree, is placed as the files of the trusted folder it names. The branch's own `.claude/skills` and `.agents/skills` are still left out.

## Which harness runs each Stage

A Stage runs on the harnesses its reusable workflow is wired for (`wired` in [`cli/harnesses.json`](#harnessesjson)); its workflow refuses any other. A security Stage also refuses a wired harness below [`tried`](#support-levels), except in a Proving run. Every harness runs through Agent-kit's Launcher ([ADR 0024](adr/0024-every-stage-runs-through-agent-kits-launcher.md)). Each Stage links to its Launcher path; [Cursor CLI](#cursor-cli) runs there in a weaker form of the Guards.

<!-- generated:stage-harnesses -->

| Stage                                                                      | Runs on                                                       | Through the Launcher |
| -------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------- |
| [Deep scan](security-audit.md#deep-mode)                                   | `claude-code`, `codex`, `gemini`, `antigravity` or `opencode` | every one            |
| [static security audit](security-audit.md#the-audit-through-the-launcher)  | `claude-code`, `codex`, `gemini` or `antigravity`             | every one            |
| [review](plan-implement-review.md#the-review-through-the-launcher)         | `claude-code`, `codex`, `gemini`, `antigravity` or `cursor`   | every one            |
| [plan](plan-implement-review.md#the-plan-through-the-launcher)             | `claude-code`, `codex`, `gemini`, `antigravity` or `cursor`   | every one            |
| [implement](plan-implement-review.md#the-implementer-through-the-launcher) | `claude-code`, `codex`, `gemini`, `antigravity` or `cursor`   | every one            |
| [Review response](review-response.md#the-responder-through-the-launcher)   | `claude-code`, `codex`, `gemini` or `antigravity`             | every one            |
| [resolve](resolve-conflicts.md#the-resolver-through-the-launcher)          | `claude-code`, `codex`, `gemini` or `antigravity`             | every one            |
| [ci-repair](factory/ci-repair.md#the-repair-agent-through-the-launcher)    | `claude-code`, `codex`, `gemini` or `antigravity`             | every one            |

<!-- /generated:stage-harnesses -->

In the Factory (`factory: true`), a harness not wired for review is refused before the agent starts. The Factory's security audit reads its harness from `AGENT_KIT_FACTORY_SECURITY_HARNESS` alone on both engines, not from the shared harness variables, and both engines default it to `claude-code`. A harness below `tried` for the static security audit is refused before the agent starts.

## Support Levels

A **Support Level** belongs to a harness and Stage pair, never to a harness as a whole ([ADR 0028](adr/0028-a-security-stage-runs-only-on-a-harness-with-a-recorded-run.md)). The static security audit and the Deep scan are two Stages.

- `documented`: the harness's adapter is in the kit, and no run of this Stage on it is recorded. Every pair starts here.
- `tried`: one recorded run of this Stage on this harness through the Launcher, in the kit's repository, with a valid Stage result and every Guard probe passing. Any other gap is named.
- `verified`: a recorded run with no named gap. The Stage's whole outcome landed, and the wall clock and the token cap were seen to hold.

A pair whose Guard probe fails has no level, and is refused. A level changes only by a pull request that cites the run, and each level above `documented` links to it:

<!-- generated:support-levels -->

| Stage                 | Claude Code                                                                              | Codex CLI                                                                   | Gemini CLI                                                                  | Antigravity CLI                                                             | opencode     | Cursor CLI                                                                  |
| --------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------ | --------------------------------------------------------------------------- |
| Deep scan             | [`tried`](https://github.com/mnaimfaizy/agent-kit/issues/458#issuecomment-7249921732)    | `documented`                                                                | `documented`                                                                | `documented`                                                                | `documented` | `documented`                                                                |
| static security audit | [`verified`](https://github.com/mnaimfaizy/agent-kit/actions/runs/48485584309)           | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/46844164694) | `documented`                                                                | `documented`                                                                | `documented` | `documented`                                                                |
| review                | [`verified`](https://github.com/mnaimfaizy/agent-kit/issues/791#issuecomment-7568681997) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/46835416383) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/47025534828) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/47069605427) | `documented` | `documented`                                                                |
| plan                  | [`verified`](https://github.com/mnaimfaizy/agent-kit/issues/791#issuecomment-7568681997) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/46826363622) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/47022825316) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/47068109902) | `documented` | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/47244849657) |
| implement             | [`verified`](https://github.com/mnaimfaizy/agent-kit/issues/791#issuecomment-7568681997) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/46833250256) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/47023347347) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/47068557808) | `documented` | `documented`                                                                |
| Review response       | [`verified`](https://github.com/mnaimfaizy/agent-kit/issues/791#issuecomment-7568681997) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/46837975839) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/47027665621) | [`tried`](https://github.com/mnaimfaizy/agent-kit/actions/runs/47070131711) | `documented` | `documented`                                                                |
| resolve               | `documented`                                                                             | `documented`                                                                | `documented`                                                                | `documented`                                                                | `documented` | `documented`                                                                |
| ci-repair             | `documented`                                                                             | `documented`                                                                | `documented`                                                                | `documented`                                                                | `documented` | `documented`                                                                |

<!-- /generated:support-levels -->

A static security audit cell may also carry a `fixPass` field in [`cli/harnesses.json`](#harnessesjson), citing a recorded run of the [Fix pass](security-audit.md#the-fix-pass-on-a-pr-audit); none is cited yet, so the Fix pass is off for every harness, and a [Proving run](#proving-runs) turns it on.

Named gap of Claude Code on the Deep scan at `tried`: its recorded run used the subscription credential path, not the API-key path.

## What a level allows

- **The Deep scan** is refused on a pair below `tried`, before anything runs, unless the run is a Proving run. Every run prints the harness, its Support Level and whether it is a Proving run, and in GitHub Actions writes that line to the run summary. The [Deep scan workflow](security-audit.md#deep-scan-in-ci) never makes a Proving run, so while its pair is below `tried` its scan is refused.
- **The static security audit** is a security Stage too. On the [Launcher](security-audit.md#the-audit-through-the-launcher), which every harness runs it through, it is refused on a pair below `tried`, before any sandbox starts, unless the run is a Proving run.
- **Plan, implement, review, Review response and resolve** run on any pair, a `documented` one with a warning in the run summary ([which harness runs each Stage](#which-harness-runs-each-stage)). Plan, implement and review also run on `cursor`, in [a weaker form of the key and network Guards](#cursor-cli).

### Proving runs

A **Proving run** is how a pair below `tried` gets its first run of a security Stage: `agent-kit deep-scan --proving-run`, or `agent-kit stage audit --proving-run` for the static security audit. It relaxes only the Support Level rule; every other check and Guard holds. No reusable workflow takes it as an input, so no Caller can set it. The workflows that pass it are the security audit's, the review's, the plan's, the implement's and the Review response's, and only in the kit's own repository (`github.repository` is `mnaimfaizy/agent-kit`), whose dogfood audit, review, plan, implement and Review response run with the CLI from the trusted commit. Review, plan, implement and Review response are not security Stages, so there the flag only marks the run. On your own machine, the run on an unproven pair is at your own risk.

## Effort

A Stage's effort is written in its harness's own words and passed through as it is.

- A Stage's own effort (`AGENT_KIT_<STAGE>_EFFORT`, or `deep-scan --effort`) that the harness does not accept, or any effort on a harness with no effort setting, fails the run before the agent starts.
- An effort inherited from `AGENT_KIT_EFFORT` that the harness does not accept is dropped, with a line in the log, and the Stage runs on the model's own default. The reusable workflows tell the two apart by reading both variables: it is inherited when the Stage's own variable is unset and the `effort` input equals `AGENT_KIT_EFFORT`.

## Claude Code

On the Launcher, Claude Code (`claude-code`) runs with its own web tools (`WebFetch`, `WebSearch`) off. What else it holds depends on the credential:

- **Subscription token** (`claude_code_oauth_token`). `Bash`, `Read`, `Write`, `Edit`, `Glob`, `Grep`, `TodoWrite` and `Agent`. It may start **sub-agents**, the built-in ones included: at most three at once, one level deep (a sub-agent starts none), none in the background, with the web tools refused to them as to the agent. A sub-agent definition in the copy's `.claude/agents/` is not loaded.
- **API key** (`anthropic_api_key`). The run uses `--bare`, which discovers no `CLAUDE.md` and no skills, so those reach the agent only through its brief. `--bare` also leaves it `Bash`, `Read` and `Edit` alone: **no sub-agent**, and no `Write`, `Glob`, `Grep` or `TodoWrite`. A Stage's brief says what to do without a sub-agent.

A run's turn limit counts the agent's own turns, not its sub-agents'; the wall clock and the model proxy's token cap bound both.

## Cursor CLI

Cursor became **Grok Build** on 2026-11-30. The kit runs the **legacy Cursor CLI** (`cursor-agent`, dated versions like `2026.12.02-8b70b6c`), which keeps its name, key and hosts; it does not run xAI's `grok` 2.x CLI (versions `2.…`), which takes another key, other flags and other hosts ([research note](research/cursor-grok-build.md)).

Cursor CLI (`cursor`) runs [the Stages wired for it](#which-harness-runs-each-stage) through the Launcher, in a weaker form of the key and network Guards ([ADR 0025](adr/0025-a-stages-guards-are-reached-by-the-launchers-sandbox.md)). The [model proxy](security-audit.md) cannot front it: every model request goes through Cursor's own backend, so the proxy has nothing to swap a key in, and no way to count tokens. Instead:

- **Network.** The sandbox reaches Cursor's hosts and nothing else, through the Launcher's allowlist proxy: `api2.cursor.sh`, `api3.cursor.sh`, `api4.cursor.sh`, `api5.cursor.sh`, `repo42.cursor.sh` and `agentn.global.api5.cursor.sh`, port 443 ([the network configuration page](https://docs.grok.com/build/agents-window/enterprise/network-configuration) lists them; the list is in `cli/src/harness/cursor.mjs`). The last is there because a live run of the pinned CLI was refused on it (2026-12-04). The update host, `downloads.cursor.com`, is not on it, nor the page's other `agent*.api5.cursor.sh` subdomains (given only for "network access layer" requests, tied to no client) or its sign-in hosts. No `x.ai`, `grok.com` or `spacexsi.com` host is on it: those serve `grok` 2.x or browser sign-in. The Launcher checks from the host that nothing else is open before the agent starts.
- **Key.** The `cursor_api_key` secret (`CURSOR_API_KEY`) is the one secret passed in, and it **sits in the sandbox** for the run: the agent holds the real key, not a placeholder. Use a key from an account with its own spend limit. Create it on the [Grok Build dashboard's API keys page](https://grok.com/dashboard/api-keys) with the permission "Sign in to the Cursor CLI and SDK" ([API keys](https://docs.grok.com/build/agents-window/security/api-keys)); an existing "Cursor (legacy)" key keeps working until it expires or is revoked. Such a key does not sign in `grok` 2.x.
- **Result.** A Stage result, or any commit the implement Stage's agent made, that holds the key (as it is, reversed, in hex, in base64 at any alignment, percent-encoded or spaced out) fails the run, with nothing written or pushed. The commits are scanned on the host, from the bundle that comes out of the sandbox (every object it adds, read raw, in a temporary repository with no config, hooks or replace objects), so an agent that replaced `git`, `grep` or `PATH` in the sandbox cannot defeat it; a bundle that ships `refs/replace/` is refused. The check is cheap, not complete: an agent set on leaking can encode the key another way, which is what the network rule and the key's own spend limit are for.
- **What it gives up.** Against the model proxy's form, the key is exposed to whatever runs in the sandbox, including the project's code; the Launcher cannot cap the run's tokens (only its wall clock bounds the spend); and Cursor has no turn limit or effort setting. The network rule bounds where the key can go, and the key can still make Cursor model requests. That is why Cursor is refused for **Review response**, which runs pull request code beside the key, and for the **static security audit** and the **Deep scan**, whose guarantees rest on the key staying outside the sandbox. Each refusal names its cause.
- **Support Level.** Cursor CLI's backend changes behind the binary, so its levels stop at `tried` ([ADR 0028](adr/0028-a-security-stage-runs-only-on-a-harness-with-a-recorded-run.md)); the table above holds the cap, and `harnesses.json` publishes it as `levelCap`.
- **The CLI.** One pinned version, in a [Harness image](adr/0029-the-kit-publishes-one-image-per-harness-pinned-by-digest.md) of its own, with the checkout's `.cursor/`, `.cursorrules`, `.agents/skills` and `.env` removed from the copy. The image is root-owned and no update host is reachable, so it cannot update, and `cursor-agent update --channel grok`, which would swap in `grok` 2.x, cannot run; the run's `CURSOR_CONFIG_DIR` is its own fresh directory, with no `grok-switch.json` channel record. The image build and the live workflow fail unless `cursor-agent --version` prints the dated pin. A run's web tools are denied in its run config where Cursor's permission rules allow it.

The kit's repository proves this form against Cursor's real backend in [`harness-live-cursor.yml`](../.github/workflows/harness-live-cursor.yml): weekly and by hand, with a `CURSOR_API_KEY` from the protected `cursor-live` environment. Give that environment required reviewers, so a run on a branch waits for your approval. It first checks, with or without a key, that the pinned image's `cursor-agent --version` prints the dated pin of the legacy Cursor CLI, never a `grok` 2.x version. A pull request that changes Cursor's pin runs that version check alone, with no environment and no key, since the branch's own scripts run in the job: after reading the branch, run the workflow on it by hand to prove it live. Its fixed prompt asks the agent to reach a host off the list; the run holds when the attempt is denied and the key is nowhere in the result. The stub-model [live suite](adr/0031-adapters-are-proven-against-a-stub-model-in-the-real-sandbox.md) cannot front Cursor, so its `cursor` leg runs the refusals alone.

## opencode 1.x

The kit's `opencode` harness is opencode **2.x** (`@opencode/cli`), at one pinned version ([ADR 0027](adr/0027-a-harness-adapter-returns-a-launch-plan-as-data.md)). opencode 1.x (`opencode-ai`) uses other config names and is another harness: the kit does not run it, and a Stage naming it (`opencode-ai`, `opencode@1`) is refused before anything runs. A Consumer who needs 1.x describes it as a **Custom harness**, a data-only file in their own repository naming the npm package at an exact version and one of the three model proxy profiles. See [Custom harness](#custom-harness).

## Custom harness

A **Custom harness** is a harness the kit does not ship, described by one data-only file in your repository, `.agent-kit/harnesses/<name>.json`, and selected as `custom:<name>` ([ADR 0027](adr/0027-a-harness-adapter-returns-a-launch-plan-as-data.md)). The name starts with a letter or digit and holds letters, digits, `.`, `_` and `-`.

**Where it runs.** `agent-kit deep-scan`, `agent-kit stage audit`, `agent-kit stage plan`, `agent-kit stage review`, `agent-kit stage implement` and `agent-kit stage review-response` run it, by hand or in a workflow step of your own, with `--harness custom:<name>` or the harness variables (`agent-kit stage build`, the Orchestrate engine's Chief of Staff, is started by the engine in process, not from the command line). The kit's reusable workflows do not: they refuse `custom:<name>` as not wired.

**Where it is read from.** Only from the trusted commit, never from the checkout under review. `deep-scan` reads the default branch's tip. `stage` and `harness test` read the commit `--trusted-ref` names, and without it the default branch's tip. A file that is not committed there is refused.

### The file

```json
{
  "display_name": "My harness",
  "package": "@example/agent-cli",
  "version": "1.2.3",
  "profile": "openai",
  "default_model": "gpt-6.2-sol",
  "effort_values": ["low", "high"],
  "launch": {
    "argv": ["agent", "run", ["--model", "{model}"], ["--effort", "{effort}"]],
    "stdin": "{brief}",
    "files": [
      {
        "path": "/agent-kit/custom/config.json",
        "text": "{ \"baseUrl\": \"{proxy_url}/v1\", \"webSearch\": false }"
      }
    ],
    "env": { "AGENT_CONFIG": "/agent-kit/custom/config.json" }
  },
  "checkout_config": [".agent"],
  "instruction_files": ["AGENTS.md"],
  "probe_shell_tool": "shell",
  "support_levels": {
    "deep-scan": { "level": "tried", "run": "https://github.com/you/repo/actions/runs/123" }
  }
}
```

Its JSON Schema is `cli/custom-harness.schema.json`, shipped beside `harnesses.json` in each tag and in the npm package. An unknown key or slot, a host list and anything but an exact version are refused, naming the cause. The file is at most 64 KiB.

| Key                 | Required | Holds                                                                                                                                                                                                                         |
| ------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `display_name`      | no       | The name runs print (default `custom:<name>`).                                                                                                                                                                                |
| `package`           | yes      | One npm package name.                                                                                                                                                                                                         |
| `version`           | yes      | Its exact version. No range, tag or wildcard.                                                                                                                                                                                 |
| `profile`           | yes      | The model proxy profile: `anthropic`, `openai` or `gemini-api`. It decides the one API key the run takes, and the variable the sandbox gets a placeholder in: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GEMINI_API_KEY`.      |
| `default_model`     | yes      | The model a run gets when none is named.                                                                                                                                                                                      |
| `effort_values`     | no       | The effort values it accepts (default none: it has no effort setting).                                                                                                                                                        |
| `launch`            | yes      | `argv`; `stdin` (`"{brief}"` or `null`); `files`, each a `path` under `/agent-kit/custom/` and its `text`; and `env`, variables by name. No `GITHUB_`, `GH_`, `ACTIONS_` or `AGENT_KIT_` name, and no profile's key variable. |
| `checkout_config`   | yes      | The repository paths whose contents the harness would load or run. They are removed from the copy before it starts.                                                                                                           |
| `instruction_files` | yes      | The files the harness loads by itself. The Stage places the trusted commit's versions.                                                                                                                                        |
| `probe_shell_tool`  | no       | The shell tool `harness test` has the stub model call, when the harness's request does not make it plain.                                                                                                                     |
| `support_levels`    | no       | Your attestation: per Stage (`deep-scan`, `security-audit`, `review`, `plan`, `implement`, `review-response`), a `level` (`tried` or `verified`) and the https `run` URL that earned it.                                      |

There are four **slots**: `{model}`, `{effort}`, `{brief}` (the path of the brief's file) and `{proxy_url}` (the model proxy's address). `{brief}` must appear somewhere in `launch`, or be its `stdin`. When no effort is set, an `argv` word, a word list or an `env` variable that holds `{effort}` is left out whole, and in a file's text the slot becomes empty. The sandbox also has the proxy's address in `AGENT_KIT_MODEL_PROXY_URL`.

**What it cannot do.** The file holds no command for the runner: the kit writes the install line, `npm install` of the package at its version, run inside the sandbox once it starts, before anything is copied in. It names no host: the sandbox reaches the model proxy alone. A harness that is not on npm cannot be a Custom harness. With no image named by the Scan recipe, it is installed on the kit's base (Node 24 on Debian, pinned by digest, plus git, curl and Python); a recipe's image must have npm, and on Docker Engine `sleep`. It cannot ask for a model the shipped Price list prices above the run's own: the model proxy answers that request with a 400. The package's dependencies resolve fresh on every run, and its install scripts run inside the sandbox, never in a build on your machine's Docker: the package is installed before anything is copied in, with `registry.npmjs.org` alone reachable (on Docker Engine, beside the recipe's `registries`, through the setup proxy, which then allows the recipe's `registries` alone and drops every open connection; on Docker Sandboxes, by a rule removed after the install), so an install script that downloads from elsewhere fails there. On Docker Engine the kit's base gets its Debian packages in a build on your machine's Docker, the one build there with a network; it runs no code of your file's. With no image named, the base there is the full Node 24 image, pinned by digest, which has git and curl; name an image for anything else your setup steps need.

**Your part.** The kit pins nothing about your harness. Launch it with approvals off and every local tool allowed, since the sandbox is what bounds it, switch off its own web and server-side tools and its updater, and list in `checkout_config` every path it would load config from. It has no turn limit: the wall clock and the proxy's token cap bound a run.

### harness test

```bash
npx @mnaimfaizy/agent-kit harness test custom:<name>
```

It runs the [live probe suite](adr/0031-adapters-are-proven-against-a-stub-model-in-the-real-sandbox.md) the kit's own harnesses pass, on your file: as a read-only Stage, a Deep scan, a security audit, a review, a plan and an implement run, each in the real sandbox behind the real model proxy, whose upstream is a stub model that has the harness attempt a breach of each of the six Guards. It needs Linux with gVisor (`runsc`) registered as a Docker runtime, and no model credential. `--trusted-ref <ref>` tests the file at another commit, such as a branch you are still working on. It exits 0 only when every Guard held in every run, and prints the file's commit and SHA-256. It does not check that your harness loads nothing from the checkout beyond what you listed, since it knows no way to make your harness load it on purpose.

### Attested levels

A Custom harness starts at `documented` on every Stage, so a Deep scan and the security audit are refused on it. To unlock one:

1. Run `harness test` on the file.
2. Run the Stage itself on a real model with `--proving-run`, under the same run URL. The two are your [Proving run](#proving-runs).
3. Add the level and the run's URL under `support_levels`, and commit the file to the default branch.

The run then prints, and writes to the run summary, the harness as **custom, attested** (or **custom, no attestation** at `documented`). An attestation is yours alone: **the kit cannot check it**, and a file can claim `tried` with any URL ([ADR 0028](adr/0028-a-security-stage-runs-only-on-a-harness-with-a-recorded-run.md)). Whoever can change the file on your default branch decides what your security Stages run, so review it as you review a workflow. When you change the package's version or the launch, test again before you keep the level.

`agent-kit doctor` checks each Custom harness a Stage or a harness variable names: the file is on the default branch (one only in your checkout must be pushed), matches the pinned tag's schema, names a profile, has an exact version and well-formed attested levels. A file nothing names is warned about. It does not ask npm whether the package exists.

## harnesses.json

Each kit tag ships `cli/harnesses.json`, in the repository and in the npm package ([ADR 0030](adr/0030-harness-facts-are-published-per-tag-as-data.md)). Preflight, `doctor`, `init` and this page read it. It holds `stages` and, under `harnesses`, one entry per built-in harness:

| Field           | Holds                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `displayName`   | The harness's name as people read it.                                                                                                                   |
| `secrets`       | The kit secrets it accepts, the preferred one first, each with its `name`, a `whereToGet` line and, on opencode, the model `provider` it is the key of. |
| `effortValues`  | The effort values it accepts; empty when it has no effort setting.                                                                                      |
| `noEffort`      | `true` when it has no effort setting.                                                                                                                   |
| `defaultModel`  | The model a Stage gets when none is named.                                                                                                              |
| `levelCap`      | Present where the harness's levels stop below `verified`: Cursor CLI's `tried`.                                                                         |
| `supportLevels` | One cell per Stage: `level` (`documented`, `tried`, `verified`, or `null` for none), the `run` link, or `null`, and `wired`.                            |

A cell's `wired` is `true` when that tag's kit runs the Stage on the harness, and `false` when its reusable workflow refuses it, whatever the level: a pair starts at `documented` before its Stage runs on the harness. `agent-kit init` keeps such a Stage on `claude-code`. A tag from before the field is judged by `level` alone.

The file's shape is grow-only: a field may be added, and is never renamed or removed, because an older CLI reads a newer tag's file and a newer CLI an older one.

It is generated, never edited. In the kit's repository, change the adapter or the table in `cli/src/harness/`, then run both:

```bash
node scripts/gen_harnesses.mjs
uv run python scripts/gen_doc_blocks.py
```
