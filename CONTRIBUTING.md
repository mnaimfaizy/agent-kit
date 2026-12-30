# Contributing

How to work on Agent-kit itself. To _use_ the kit, see [docs/getting-started.md](docs/getting-started.md). Vocabulary: [GLOSSARY.md](GLOSSARY.md).

## Setup

Requirements: [uv](https://docs.astral.sh/uv/) ≥ 0.9, Node.js ≥ 22 (`.nvmrc` pins the CI version), Git, and optionally Docker (for running actionlint the way CI does).

```bash
uv sync                      # Python 3.12 venv + pytest, pyyaml, ruff, pre-commit
npm ci                       # prettier and playwright (browser setup under Checks)
uv run pre-commit install    # run the lint hooks on every commit
```

On Windows, work in Git Bash. `.gitattributes` forces LF working copies; a CRLF `*.sh` breaks bash on the CI runner and fails CI. The skill tree uses symlinks (`.claude/skills` and each `.agents/skills/<name>`, see [Repository layout](#repository-layout)), so enable them before you clone, or in this clone and then check the links out again: turn on Developer Mode (or run as administrator), then `git config core.symlinks true` and `git checkout -- .claude/skills .agents/skills`.

## Checks

Everything CI runs, locally:

| Check                    | Command                                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Every suite, as CI runs  | `npm run test:container` (needs Docker: the Tests check, in the test image)                                                                  |
| Python contract tests    | `uv run pytest`                                                                                                                              |
| Node contract tests      | `npm test` (also runs every `tests/skills/*/*.test.mjs` and `examples/patterns/*/*.test.mjs` suite)                                          |
| Node suites of one layer | `npm run test:unit` · `npm run test:static` · `npm run test:int`                                                                             |
| Release snapshot paths   | `uv run python scripts/verify_release_snapshot.py`                                                                                           |
| Workflow reference fresh | `uv run python scripts/gen_workflow_reference.py --check`                                                                                    |
| Generated blocks fresh   | `uv run python scripts/gen_doc_blocks.py --check` (also runs under `uv run pytest`)                                                          |
| Python lint / format     | `uv run ruff check .` · `uv run ruff format --check .`                                                                                       |
| Markdown / YAML / JSON   | `npx prettier --check .` (fix: `npm run format`)                                                                                             |
| Shell                    | `shellcheck` on `git ls-files '*.sh'` (pre-commit bundles it)                                                                                |
| Workflows                | `actionlint` (pre-commit bundles it; CI uses the digest-pinned image)                                                                        |
| Workflow security        | `uv run zizmor --offline --config .github/zizmor.yml .github/workflows examples/*-caller.yml examples/factory/*.yml` (pre-commit bundles it) |
| Release approvals        | `node scripts/release-approval.mjs check-all` (needs Linux and, once there is a set, the whole history and `git` 2.41 or later)              |
| Comments, changed lines  | `node skills/comment-audit/gate.mjs --base origin/main` (rules: `comment-audit.config.yml`)                                                  |
| All lint hooks at once   | `uv run pre-commit run --all-files`                                                                                                          |

A Node suite's file name gives its [Test layer](GLOSSARY.md#testing): `*.test.mjs` is unit, `*.static.test.mjs` static (reads tracked files, starts nothing) and `*.int.test.mjs` integration (writes outside the repository, temp folders included, or starts a process). A file takes the heaviest layer of any test in it.

The full suites are slow locally, much slower on Windows than on CI's Linux, because many tests start real `git` processes. While you work, run only the suites your change touches, and leave the full run to CI: `node --test scripts/cli-deep-scan-*.test.mjs`, `node --test --test-name-pattern='<test name>' <file>`, `uv run pytest scripts/<area>-contract.test.py -k <name>`. `node --test` runs files in parallel but the tests within one file one after another, so split a suite that grows into one long file (as the `cli-deep-scan-*` suites share `cli-deep-scan-fixtures.mjs`).

`npm run test:container` runs every suite in the test image, built from [docker/test.Dockerfile](docker/test.Dockerfile), from a copy of your checkout, as [scripts/test-container.mjs](scripts/test-container.mjs) lists them ([ADR 0060](docs/adr/0060-tests-are-written-in-node-and-python-suites-move-by-issue.md)). CI runs the same script in parallel jobs, one per group of suites, and its **Tests** check passes only when every group did. Run one group with `npm run test:container -- <group>`: `python`, `scripts` or `skills`, or a shard such as `scripts:1/3`. That image is the reference platform: a test that passes there and fails on your machine (macOS's bash 3.2, for one) is not an allowed failure. Its tag is a hash of the Dockerfile and Playwright's version in `package-lock.json` ([Action and dependency pins](#action-and-dependency-pins)). [test-image.yml](.github/workflows/test-image.yml) publishes each new tag from `main` to `ghcr.io/mnaimfaizy/agent-kit-test`, a public package, and both CI and a local run pull it from there. When the tag is not there, as on a pull request that changes the image, they build it instead. It is always built for `linux/amd64`, CI's platform, since the snapshot serves no arm64 archive: on Apple Silicon, Docker runs it under emulation, more slowly. Behind a proxy, `TEST_CONTAINER_BUILD_FLAGS` and `TEST_CONTAINER_RUN_FLAGS` add flags to its `docker build` and `docker run`.

The test image holds Playwright's Chromium, and the Portable skill suites require it there. To run all Manual QA suites with the same browser requirement on Linux outside it, run `npx --no-install playwright install --with-deps chromium` after `npm ci`, then run `AGENT_KIT_REQUIRE_CHROMIUM=1 node --test tests/skills/manual-qa/*.test.mjs`.

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) reports three checks on every PR and push to `main`: **Tests**, **Lint and format**, **Internal links**. External links are checked weekly by [links.yml](.github/workflows/links.yml), which opens a tracking issue on failure. The live tier of the Harness adapter tests, [harness-live.yml](.github/workflows/harness-live.yml), reports a **Harness live** check on every PR: it runs each pinned harness against the kit's stub model under gVisor, one parallel job per harness, when a change touches the CLI's source, the Harness images or the live tier itself, and also runs weekly on `main`, where a failure opens an issue ([A failed Guard probe](docs/cutting-releases.md#a-failed-guard-probe)). [cli-os.yml](.github/workflows/cli-os.yml) runs every `scripts/cli-*.test.mjs` suite on Windows and macOS on every push to `main`, not on PRs; a failure there opens an issue. A release needs both green on its commit: the cut and the npm publish each check. When a PR changes how the CLI handles paths, shells or processes, run it on the branch before merging: `gh workflow run cli-os.yml --ref <branch>`. A suite skipped on one OS says why in its `skip:` text.

## The dashboard demo

`npm run demo:dashboards` renders every state of the Factory dashboard (`agent-kit factory dashboard`) and of the Orchestrate pages (the past-runs dashboard and the live run board) into `tmp/dashboard-demo/`, and prints the link to its `index.html`, which lists each scenario and what it shows. The pages come from the real code over the fixtures in `scripts/fixtures/dashboard-demo/`: the Factory's through `readModel()` with a fake tracker and canned `gh` answers, the Orchestrate's through `records.mjs derive`, `board` and `dashboard` over run folders. Nothing reaches GitHub or a Sink, and the clock is fixed, so the same fixtures always give the same pages. A board page's client script still ages its cards against your own clock, so an old fixture's board reads as stale in a browser.

Change a dashboard, run the demo, and look. The coverage tests (`scripts/dashboard-demo-factory.int.test.mjs`, `scripts/dashboard-demo-orchestrate.int.test.mjs`) read the states from the code (the feed kinds, the Run Record's enums, the causes and step kinds, the board's states and columns, the date ranges, and more) and fail when a new one appears in no fixture: add a fixture, or extend one, for each new state. The Orchestrate fixtures are listed in [their README](scripts/fixtures/dashboard-demo/orchestrate/README.md); each Factory fixture says what it shows in its own `shows` field. The few states a fixture cannot reach (a Sink's records, the served board's controls) are listed, with the reason, in a comment in each builder, `scripts/dashboard-demo/factory.mjs` and `scripts/dashboard-demo/orchestrate.mjs`.

## Repository layout

| Path                                                   | What                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/*-reusable.yml`                     | The product: reusable job bodies Consumers reference.                                                                                                                                                                                                                                                                     |
| `.github/workflows/dogfood-*.yml`                      | This repository as its own Caller (off by default).                                                                                                                                                                                                                                                                       |
| `.github/workflows/ci.yml`, `links.yml`                | This repository's CI.                                                                                                                                                                                                                                                                                                     |
| `.github/workflows/test-image.yml`                     | Publish the test image from `main`.                                                                                                                                                                                                                                                                                       |
| `.github/workflows/cli-os.yml`                         | Run the CLI suites on Windows and macOS, on `main`.                                                                                                                                                                                                                                                                       |
| `.github/workflows/publish-cli.yml`                    | Creates the GitHub Release and publishes `cli/` to npm on each Release tag.                                                                                                                                                                                                                                               |
| `.github/workflows/harness-images*.yml`                | Build and push the Harness images on a pin change, and open the monthly refresh pull request.                                                                                                                                                                                                                             |
| `docker/harness-images/`                               | The Harness images' Dockerfiles, and the script both workflows run.                                                                                                                                                                                                                                                       |
| `docker/test.Dockerfile`, `scripts/test-container.mjs` | The test image, the reference platform the suites run on, and `npm run test:container`, which runs them in it locally and in CI's test jobs.                                                                                                                                                                              |
| `.github/workflows/harness-live.yml`                   | Prove each pinned harness against the stub model in the real sandbox, and report a failed weekly run.                                                                                                                                                                                                                     |
| `.github/harness-live/`                                | The scripts that workflow runs: which changes need the suite, and the weekly failure's issue.                                                                                                                                                                                                                             |
| `cli/src/harness-live/`                                | The live suite: the probes of each Guard and the host-side checks that judge them, on each adapter and on a fixture Custom harness (`harness test`'s).                                                                                                                                                                    |
| `.github/agent-*`, `.github/security-audit/`           | Runtime files Consumers copy (except `agent-kit/`, below).                                                                                                                                                                                                                                                                |
| `.github/agent-kit/`                                   | This repository's pull request config, which the Kit-owned runner reads: allowed labels and irreversible cases.                                                                                                                                                                                                           |
| `.github/CODEOWNERS`                                   | Review owners for kit-critical paths.                                                                                                                                                                                                                                                                                     |
| `skills/`                                              | Portable skills' source, which Consumers copy into `.agents/skills/` (linked from `.claude/skills/` for Claude Code), so each folder holds only what its skill runs; its `*.test.mjs` suites and fixtures live in `tests/skills/<name>/` ([ADR 0051](docs/adr/0051-skill-suites-live-in-tests-skills.md)), which CI runs. |
| `.agents/skills/`, `.claude/skills`                    | This repository's skill tree: a link to each Portable skill, and Maintainer skills as real folders; `.claude/skills` links here ([ADR 0049](docs/adr/0049-portable-skills-live-in-skills-and-maintainer-skills-in-dot-agents-skills.md)).                                                                                 |
| `kit-owned-paths.txt`                                  | The Kit-owned paths Consumers replace whole on upgrade.                                                                                                                                                                                                                                                                   |
| `cli/`                                                 | The `@mnaimfaizy/agent-kit` npm CLI (`init`, `doctor`, `upgrade`, `deep-scan`, `stage`, `pr open`; a CI Stage: `cli/src/stage/`).                                                                                                                                                                                         |
| `docs/patterns/`, `examples/patterns/`                 | Pattern guides and their skeletons: docs Consumers adapt, not Kit-owned paths ([ADR 0012](docs/adr/0012-pattern-guides-are-docs-a-consumer-adapts.md)).                                                                                                                                                                   |
| `examples/`                                            | Caller templates, setup presets, Threat pack skeletons, QA config and Hazard pack templates, and an `orchestrate` config.                                                                                                                                                                                                 |
| `scripts/*.test.py`, `*.test.mjs`                      | Contract tests.                                                                                                                                                                                                                                                                                                           |
| `scripts/gen_workflow_reference.py`                    | Generates `docs/reference.md` from the workflows.                                                                                                                                                                                                                                                                         |
| `scripts/gen_doc_blocks.py`, `doc-facts.mjs`           | Write the Generated blocks in the docs from their Doc facts ([how](#docs-that-are-generated-and-how-to-add-one)).                                                                                                                                                                                                         |
| `skills/comment-audit/`, `comment-audit.config.yml`    | The `comment-audit` Portable skill (comment detector, changed-lines gate, audit and ledger commands) and this repository's rules for it. The `comment-audit` pre-commit hook and a CI step run its gate.                                                                                                                  |
| `security/`                                            | This repository's own Threat pack (dogfood audit).                                                                                                                                                                                                                                                                        |
| `.security/`, `security/deep-scan/`                    | This repository's own Scan recipe, and the test-only shims and fixtures it names (dogfood Deep scan).                                                                                                                                                                                                                     |

## Code comments

A code comment must be a [**Reason comment**](GLOSSARY.md#comment-audit): it says why the code is as it is, or names a constraint the code cannot express, and no doc page already holds it. Anything else is an **Avoidable comment**: leave it out.

- No issue, pull request, ADR or spec numbers in comment prose. A file header may have one `See ADR NNNN` line.
- No history: what the code used to do belongs in the commit message.
- No copies of doc pages.
- A file header is 8 lines or fewer.
- No divider lines (`// -----`).
- `@param {…}` types only on exported functions.

The comment gate checks some of these on the lines you add or change, with the rules in [comment-audit.config.yml](comment-audit.config.yml); the others are for review. Its command is the "Comments, changed lines" row under [Checks](#checks).

## Contract tests

The tests are contracts, not unit tests: they pin behavior a Consumer depends on (inputs, gates, the Public-log rule, doc promises). When you change a workflow or doc:

- If a test fails, decide whether the contract changed. If it did, update the test **and** the CHANGELOG `[Unreleased]` section, and classify the bump per [docs/releases.md](docs/releases.md).
- New test files follow the existing shape: `scripts/<area>-contract.test.py`, plain `assert`s, and an `if __name__ == "__main__":` block calling each test so the file also runs with plain `python`.
- `readme-freshness-contract.test.py` keeps the root README in step with the repository: the status line's stage and the Quickstart tag (from `cli/package.json`), a link to every `docs/*.md` page, to `docs/adr/` and to `cli/README.md`, a "What ships" row for every Kit-owned path and the other shipped paths, a "The CLI" row for every command, and a real file behind every workflow badge and local image. It checks that a row exists, not what the row says, so re-read the row when you change what a path does.
- `scripts/workflow-rules.static.test.mjs` holds the rules every workflow, Caller and Factory blueprint keeps, in one table ([ADR 0061](docs/adr/0061-rules-every-workflow-keeps-are-checked-once-from-one-table.md)). Don't copy those rules into a workflow's own suite. An exception is a table entry naming the rule, the file, the step and why. zizmor runs beside it; a finding is fixed, or allowed with its reason in `.github/zizmor.yml` or in a `# zizmor: ignore[...]` comment beside the step it allows.
- `scripts/cli-install-sites.static.test.mjs` checks the inventory `scripts/cli-install-sites.json`: every place a tracked file obtains, packs, publishes or starts the CLI, with its forms, runs, profile and exception ([ADR 0076](docs/adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md), point 1), and every line that only looks like one, with its reason. The author of a change that adds, moves or removes a site, or changes such a line, updates the inventory by hand in the same pull request; no command writes it. The detector cannot see a command built at run time from pieces where none is an indicator, code or images fetched at run time, an image not built from a tracked Dockerfile, a remote composite action, a Consumer's own files, a listed install's options and environment, shell forms it does not parse (a here-document, `eval`, an alias, separators inside nested quoting), Markdown that tells someone to run the CLI, the files it skips (tests, fixtures, the suite and the inventory), and what a Kit-owned path does at run time. Nor does it see install, publish or run forms beyond the ones it names (npm's other verb spellings, `yarn global`, `pnpm`, `yarn` or `bun publish`, a `node` option that takes a value, `bun` as a runner), a URL tarball, or a `COPY` of the whole tree.
- `scripts/cli-resolver.mjs` writes and checks every Resolver region ([The CLI resolver](docs/design/cli-resolver.md)): all 27 workflow pins, each with its profile's template, and the four regions that check the installed CLI in `security-confidential-reusable.yml`. `node scripts/cli-resolver.mjs check` passes on every merged tree. The inventory suite checks that a form on the resolver lies inside its region and holds what `check` writes, that no workflow pin is off the resolver, and where each region's job places credentials, with a list of the earlier steps given one (`scripts/workflow-credentials.mjs` reads the words). A new earlier step given a secret, or a write-capable job token, needs an entry there in the same pull request. `scripts/publisher-job.mjs` holds a confidential publisher job to its install rules, and the inventory suite calls it for every such site. The suites are `scripts/cli-resolver.test.mjs`, `scripts/cli-resolver.static.test.mjs`, `scripts/cli-resolver-{pin,snapshot,install}.int.test.mjs`, `scripts/publisher-job.test.mjs`, `scripts/factory-callers-resolver.int.test.mjs` and, for the confidential workflow, `scripts/security-confidential-checks.static.test.mjs` and `scripts/security-confidential-package*.int.test.mjs`. Four workflow suites leave the marker lines out when they compare install scripts: `scripts/implement-launcher-workflow-contract.test.py`, `scripts/factory-record-workflow-contract.test.py`, `scripts/factory-qa-workflow-contract.test.py` and `scripts/factory-security-workflow-contract.test.py`.
- `workflow-validity-contract.test.py` covers what GitHub rejects at load time but actionlint misses (reserved secret names, undeclared secrets, invalid permission scopes, Caller/reusable mismatches). Keep it passing; a failure there means Consumers get "Invalid workflow file".
- Changed a reusable workflow's inputs, secrets, or permissions? Regenerate the reference:

  ```bash
  uv run python scripts/gen_workflow_reference.py && npx prettier --write docs/reference.md
  ```

- New shipped path? Add it to `scripts/release-snapshot-manifest.txt`.

## Docs that are generated, and how to add one

A list or table in the docs that has one source in code (a **Doc fact**, such as the Review response protected paths, the Trigger labels `init` prints, or each Stage's variables in the example Callers) is a **Generated block** ([ADR 0010](docs/adr/0010-doc-facts-are-generated-and-renames-are-registered.md)). It sits inside the page that explains it, between two markers that name the fact, and the prose around it stays hand-written:

```markdown
<!-- generated:<fact> -->

(written by the generator; do not edit by hand)

<!-- /generated:<fact> -->
```

Changed a Doc fact's source? Regenerate every block with one command. It rewrites only the text between markers, then runs prettier on the pages it changed:

```bash
uv run python scripts/gen_doc_blocks.py
```

`generated-blocks-contract.test.py` runs the same script with `--check` under `uv run pytest`, so a stale block fails the Tests job and names the page, the block and that command. The script reads the gated docs: `README.md`, `CONTRIBUTING.md`, `GLOSSARY.md`, `AGENTS.md`, `cli/README.md`, and the Markdown under `docs/` and `examples/` apart from `docs/adr/`, `docs/research/` and `docs/agents/`.

To add a new kind of Doc fact, in the pull request that introduces the list:

1. Write a renderer in [scripts/gen_doc_blocks.py](scripts/gen_doc_blocks.py) that returns the block's Markdown, and add it to `FACTS` under the fact's name (lowercase words and hyphens). Write output prettier leaves as it is.
2. Read the source where it lives. A fact held in a JavaScript constant goes in [scripts/doc-facts.mjs](scripts/doc-facts.mjs), which imports the module and prints the constants as JSON (it can read a constant the module does not export; the module must do no work at import time beyond defining things and reading its own files, as `cli/src/tags.mjs` reads `cli/package.json`); the renderer reads it from `sources.js`. A fact in another file, such as YAML, is read in Python: add a reader to `Sources`, as `Sources.stages` reads the example Callers. Never parse JavaScript from Python.
3. Put the empty markers where the list belongs, replacing any hand-written copy, and run the command above.
4. Add a case to `generated-blocks-contract.test.py` that changes the source in a temporary copy and asserts the check fails, like the protected-paths case. Add the source to the test's `FACT_SOURCES`, with any file it reads when it loads, so the copy holds it.

The check also fails, naming the page, on an unknown fact name, a mistyped marker, a marker with no partner or one block opened inside another, and on a fact in `FACTS` that no page holds. Running the generator does not fix those, and it writes no page until they are gone: correct the marker by hand.

## Action and dependency pins

- Every `uses:` in `.github/workflows/` is pinned to a full commit SHA with a `# vX.Y.Z` comment. Dependabot bumps them weekly.
- The actionlint image in `ci.yml` is pinned by digest; update the tag and digest together.
- Each Harness image ([ADR 0029](docs/adr/0029-the-kit-publishes-one-image-per-harness-pinned-by-digest.md)) is pinned by digest in its adapter (`cli/src/harness/`), with the hash of its inputs beside it. To bump the CLI version or change the Dockerfile: push the change on a branch of this repository and open its pull request, which builds the image without pushing it. Once you have read the branch's `docker/harness-images/` and `cli/src/harness/` changes, run [harness-images.yml](.github/workflows/harness-images.yml) on the branch by hand (`gh workflow run harness-images.yml --ref <branch>`): that run pushes the image, and its check fails and prints the digest. Write the `IMAGE_DIGEST` line it prints into the adapter, and push again. The `Tests` check fails until the recorded inputs match the Dockerfile and version. A pull request's own run never pushes, whoever opened it, because the branch's own scripts run in it; so a maintainer does the bump.
- [harness-images-refresh.yml](.github/workflows/harness-images-refresh.yml) moves the base digests monthly and opens the pull request through the Kit-owned runner. That needs the repository setting **Allow GitHub Actions to create and approve pull requests**; without it the run fails after pushing its branch.
- The QEMU and BuildKit images in both Harness image workflows are pinned by digest and bumped by hand, in both files together.
- The test image, [docker/test.Dockerfile](docker/test.Dockerfile): Dependabot moves its `node` and `ubuntu` base digests monthly; their majors change by hand, with `.nvmrc` and `.python-version`. Playwright's version comes from `package-lock.json`, so Dependabot's npm bump moves the image's browser too. Bump `UV_VERSION` and `UBUNTU_SNAPSHOT` (a timestamp of [snapshot.ubuntu.com](https://snapshot.ubuntu.com), which fixes every apt package) by hand. Any change to the Dockerfile builds a new image, which `test-image.yml` publishes once it is on `main`.
- Keep `.pre-commit-config.yaml` hook versions in step with `uv.lock` (ruff, zizmor) and CI.

## Dogfood flows

`dogfood-security-audit.yml`, `dogfood-agent-pipeline.yml`, `dogfood-review-response.yml`, `dogfood-resolve-conflicts.yml` and `dogfood-comment-audit.yml` run this repository's own reusable workflows from the same commit (`uses: ./…`), so changes are exercised before they are tagged. All five stay off until you enable them.

One-time setup:

```bash
# Secrets (paste values when prompted)
gh secret set CLAUDE_CODE_OAUTH_TOKEN              # from `claude setup-token`; or ANTHROPIC_API_KEY
gh secret set AGENT_KIT_ADVISORIES_TOKEN           # fine-grained PAT: Repository security advisories RW
gh secret set AGENT_KIT_SECURITY_FIX_TOKEN         # fine-grained PAT: Contents RW; the audit of a PR pushes its fix with it
gh secret set AGENT_KIT_DEPENDABOT_ALERTS_TOKEN    # optional; fine-grained PAT: Dependabot alerts R
gh secret set OPENAI_API_KEY                       # only for a security audit, a plan or a review on codex
gh secret set GEMINI_API_KEY                       # only for a plan or a review on gemini
```

The Trigger labels, the same ones `agent-kit init` prints for a Consumer:

<!-- generated:trigger-labels -->

```bash
gh label create "agent:plan"           --color 1D76DB --description "Agent-kit: plan this issue"
gh label create "agent:implement"      --color 0E8A16 --description "Agent-kit: implement the Verified plan"
gh label create "agent:review"         --color 5319E7 --description "Agent-kit: review this PR"
gh label create "agent:address-review" --color FBCA04 --description "Agent-kit: answer the review on this PR"
```

<!-- /generated:trigger-labels -->

Conflict resolution has its own label, and also needs your GitHub App (the variable `AGENT_KIT_APP_ID` and the secret `AGENT_KIT_APP_PRIVATE_KEY`) and `AGENT_KIT_RESOLVE_ENABLED` set to `true`:

<!-- generated:resolve-label -->

```bash
gh label create "agent:resolve-conflicts" --color D93F0B --description "Agent-kit: resolve merge conflicts on this PR"
```

<!-- /generated:resolve-label -->

The [weekly comment audit](docs/comment-audit.md) runs on Mondays, or by hand, once `AGENT_KIT_COMMENT_AUDIT_ENABLED` is `true`. It needs no secret, only the `needs-triage` label:

```bash
gh variable set AGENT_KIT_COMMENT_AUDIT_ENABLED --body true
gh workflow run dogfood-comment-audit.yml
```

The dogfood audit also runs on a pull request when it gets `agent:audit`, a label only this repository uses ([dogfood-security-audit.yml](.github/workflows/dogfood-security-audit.yml)):

```bash
gh label create "agent:audit" --color B60205 --description "Agent-kit: security audit this PR"
```

To have it audit every push to a pull request too, the one its own Fix pass makes included, set the repository variable `AGENT_KIT_SECURITY_AUDIT_ON_PUSH` to `true`.

Then turn the flows on:

```bash
gh variable set AGENT_KIT_SECURITY_AUDIT_ENABLED --body true
gh variable set AGENT_KIT_AGENT_FLOW_ENABLED --body true
gh variable set AGENT_KIT_REVIEW_RESPONSE_ENABLED --body true

# Optional: harness, model and effort for every dogfood run, from
# AGENT_KIT_HARNESS, AGENT_KIT_MODEL and AGENT_KIT_EFFORT (unset: claude-code;
# claude-opus-5-5, which the reusable workflow fills in; no --effort). A
# per-Stage override is AGENT_KIT_<STAGE>_HARNESS, _MODEL or _EFFORT, with
# PLAN, IMPLEMENT, REVIEW, REVIEW_RESPONSE, SECURITY_AUDIT or RESOLVE. The harnesses
# each Stage runs on: docs/harnesses.md#which-harness-runs-each-stage.
# AGENT_KIT_<STAGE>_ENABLED=false turns one Agent flow Stage off.
# Another harness needs its provider's key, and no Claude model in that
# Stage's _MODEL (such as the security audit's below). In this repository its
# claude-code runs also go through the Launcher, as Proving runs, under gVisor
# with the CLI from the trusted commit, once the trusted commit holds the Stage.
gh variable set AGENT_KIT_MODEL --body claude-opus-5-5
gh variable set AGENT_KIT_SECURITY_AUDIT_MODEL --body claude-fable-5-2
gh variable set AGENT_KIT_PLAN_EFFORT --body low

# Optional: auto mode (needs AGENT_KIT_REVIEW_RESPONSE_ENABLED=true as well: the
# review's handoff does not check it, so without it each review with findings
# dispatches a run that skips). A dogfood review that leaves findings hands off
# to dogfood-review-response.yml, at most two rounds per PR. Unset is manual:
# apply agent:address-review yourself.
gh variable set AGENT_KIT_REVIEW_RESPONSE_MODE --body auto
```

See [getting-started §7](docs/getting-started.md#7-prepare-the-security-audit) for the audit. Review [security/threat-model.md](security/threat-model.md) before the first audit; it is a draft.

The dogfood implement and Review response Callers also pass [your own GitHub App's](docs/plan-implement-review.md#your-own-github-app-optional) settings (`AGENT_KIT_APP_ID`, `AGENT_KIT_APP_PRIVATE_KEY`). Unset, the job token makes their pushes; set both or neither.

A dogfood Deep scan runs on your machine, not in CI: `npx @mnaimfaizy/agent-kit deep-scan` from a checkout of `main` reads [.security/scan-recipe.yml](.security/scan-recipe.yml) and the Threat pack in `security/` (see [Running a deep scan](docs/security-audit.md#running-a-deep-scan)). Its entry points use the test-only shims and fixtures in [security/deep-scan/](security/deep-scan/README.md); run one with `node security/deep-scan/drive.mjs <fixture>`. When you change a guard, a delivery script or the CLI, update its fixture cases.

The dogfood Review response runs on the Launcher on [every harness it runs on](docs/harnesses.md#which-harness-runs-each-stage): set `AGENT_KIT_REVIEW_RESPONSE_HARNESS` (or `AGENT_KIT_HARNESS`) and the matching secret, as for the implement Caller. Its `setup_commands` run in a setup container on the kit's image, with `setup_registries` naming the hosts they reach, and the agent runs in a fresh container that takes only the workspace and `setup_paths` (the Python uv downloads, which `.venv/` links to). `uv`, which setup installs system-wide, stays behind, so the checks call `.venv/bin` directly, and the suites that need `jq` run in `ci_workflow`.

The Allowlist in every dogfood Caller is `mnaimfaizy`; edit it to add maintainers. For Review response, also edit `response_allowlist_actors` in `dogfood-agent-pipeline.yml`'s review job, so it stays equal to `dogfood-review-response.yml`'s `allowlist_actors`.

The dogfood Review response refuses many of this repository's pull requests, by design. Its gate refuses one that changes a protected path:

<!-- generated:review-response-protected-paths -->

- Files named `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`, `.mcp.json`, `.claude.json` or `.gitmodules`, at any depth.
- Anything under `.claude/`, `.agents/skills/` or `.husky/`, at any depth.
- Anything under `.github/agent-runtime/`, from the repository root.
- Every Kit-owned path, from the repository root: `.agents/skills/code-review/`, `.agents/skills/security-audit/`, `.agents/skills/security-finding-triage/`, `.agents/skills/security-response/`, `.agents/skills/explainer/`, `.agents/skills/instruction-drift-audit/`, `.agents/skills/comment-audit/`, `.agents/skills/qa-plan/`, `.agents/skills/manual-qa/`, `.agents/skills/plain-prose/`, `.agents/skills/orchestrate/`, `.agents/skills/address-pr-review/`, `.agents/skills/resolve-merge-conflicts/`, `.agents/skills/fix-ci/`, `.github/agent-runtime/`, `.github/agent-pipeline/`, `.github/security-audit/`, `.github/agent-review-response/` and `.github/agent-factory/`.

<!-- /generated:review-response-protected-paths -->

The list is generated from `PROTECTED_FILES`, `PROTECTED_DIRS_ANY_DEPTH`, `PROTECTED_ROOT_DIRS` and `KIT_OWNED_PATHS` in [review-response.mjs](.github/agent-review-response/review-response.mjs) ([how](#docs-that-are-generated-and-how-to-add-one)); `KIT_OWNED_PATHS` is kept equal to the destinations [kit-owned-paths.txt](kit-owned-paths.txt) lists (the path after `->` on a mapped line). On top of that list, `dogfood-review-response.yml` passes `extra_protected_paths: skills`, so the dogfood round also refuses any pull request that changes a skill's source in `skills/`. The agent also cannot change `.github/workflows`, so it declines a finding that needs one. Rounds here mostly cover docs, `cli/`, `scripts/` and `examples/` pull requests; a refusal is not a bug. The round reads its trusted script and skill from `main`, so a change to them is exercised only after it merges.

## Branch protection

Two rulesets keep any GitHub App's token away from `main` and the release tags. Only the Admin role bypasses them, so `cut-release.sh` still tags. Run once; needs admin.

The `main branch` ruleset (id `23917207`) blocks deletion and force pushes, and requires a pull request and green CI (`Tests`, `Lint and format`, `Internal links`, `Harness live`, each pinned to GitHub Actions so another app cannot report a check under the same name). Its `update` rule lets only the Admin bypass change `main`, so the App cannot merge its own pull request. The maintainer merges every pull request, Dependabot's included, with the bypass, and waits for CI first: the bypass skips the required checks too. Approvals stay at zero: while `@mnaimfaizy` is the sole owner in [.github/CODEOWNERS](.github/CODEOWNERS), a required review would block the maintainer's own PRs, since GitHub never counts a PR author as a reviewer.

```bash
gh api -X PUT repos/mnaimfaizy/agent-kit/rulesets/23917207 --input - <<'EOF'
{"name":"main branch","target":"branch","enforcement":"active",
 "conditions":{"ref_name":{"include":["~DEFAULT_BRANCH","refs/heads/main"],"exclude":[]}},
 "rules":[{"type":"deletion"},{"type":"non_fast_forward"},
  {"type":"update","parameters":{"update_allows_fetch_and_merge":false}},
  {"type":"pull_request","parameters":{"required_approving_review_count":0,"dismiss_stale_reviews_on_push":false,"require_code_owner_review":false,"require_last_push_approval":false,"required_review_thread_resolution":false}},
  {"type":"required_status_checks","parameters":{"strict_required_status_checks_policy":true,"do_not_enforce_on_create":false,
   "required_status_checks":[{"context":"Tests","integration_id":15368},{"context":"Lint and format","integration_id":15368},{"context":"Internal links","integration_id":15368},{"context":"Harness live","integration_id":15368}]}}],
 "bypass_actors":[{"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"always"}]}
EOF
```

The `release tags` ruleset blocks creating, moving, or deleting a `v*` tag:

```bash
gh api -X POST repos/mnaimfaizy/agent-kit/rulesets --input - <<'EOF'
{"name":"release tags","target":"tag","enforcement":"active",
 "conditions":{"ref_name":{"include":["refs/tags/v*"],"exclude":[]}},
 "rules":[{"type":"creation"},{"type":"update"},{"type":"deletion"}],
 "bypass_actors":[{"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"always"}]}
EOF
```

## Pull requests

- Branch from `main`; commit with the [commit-change skill](.agents/skills/commit-change/SKILL.md) and `node cli/bin/agent-kit.mjs commit --message-file <path>`. Stage paths by name. Use Conventional Commit types `fix`, `feat`, `docs`, `test`, `chore`, `refactor`, `style` or `ci`; a `fix` also needs an `Introduced by #<n>` or `Introduced by unknown: <why>` line. Install hooks with `uv run pre-commit install` first.
- Open and update them with the Kit-owned runner ([Opening a pull request](#opening-a-pull-request)). Add an `[Unreleased]` CHANGELOG line for anything a Consumer would notice.
- Security issues: never in a public PR or issue. See [SECURITY.md](SECURITY.md).
- Changes under the paths in [.github/CODEOWNERS](.github/CODEOWNERS) — everything in `.github/workflows/`, the runtime files, Portable skills, and Caller templates Consumers copy, `scripts/`, the npm CLI (`cli/`), this repository's Threat pack and Scan recipe (`.security/`) and pull request config (`.github/agent-kit/`), and the review/dependency routing files — request review from the maintainer once the PR is marked ready for review (draft PRs, including every pipeline PR, request no one until then).

### Opening a pull request

Open and update a pull request with the Kit-owned runner ([ADR 0050](docs/adr/0050-pull-requests-go-through-one-kit-owned-runner.md)). Commit on your branch, write the body to a file, then:

```bash
git fetch origin main
git merge-base origin/main HEAD
node cli/bin/agent-kit.mjs pr open --title "<title>" --body-file <path> --merge-base <sha> --draft
```

`<sha>` is what the second command prints. The Kit-owned runner pushes the branch and opens its pull request, or updates the one already open for it. On an update of a body the kit wrote, it keeps a person's text and replaces only the kit's managed blocks; `--replace-body` sends the new body whole. It refuses:

- a merge base that is not the branch's;
- a body without the [template](.github/pull_request_template.md)'s sections in order: Why, Summary, Changes, optionally Evidence (Before and After), Issues, optionally Decisions, Test plan, Merge risk;
- a Merge risk section that does not end with `**Reversible:** yes|no — <reason>`;
- an update whose kept text no longer fits the body's sections (fix the text, or add `--replace-body`);
- a `--label` that [.github/agent-kit/pull-request.yml](.github/agent-kit/pull-request.yml) does not list.

Say `no` for each case under `irreversible:` in that file. A reviewer is requested only with `--reviewer <login>`. After a rebase, add `--force-with-lease`. An agent follows the [create-pull-request skill](.agents/skills/create-pull-request/SKILL.md), which drafts the body and runs the same command.

## Releasing

See [docs/cutting-releases.md](docs/cutting-releases.md). In short, two steps. First the release-prep pull request, from a clean working tree:

```bash
bash scripts/prepare-release.sh --tag v1.0.0-beta.25   # branch, pins, CHANGELOG, notes template
```

Fill in `release-notes/<tag>.md`, then re-run with `--open-pr`: it commits and opens the pull request through the [Kit-owned runner](#opening-a-pull-request). Once it is merged:

```bash
git switch main && git pull --ff-only
bash scripts/cut-release.sh --tag v1.0.0-beta.25                     # dry run
bash scripts/cut-release.sh --tag v1.0.0-beta.25 --apply --publish   # tag and push
```

The tag push runs [publish-cli.yml](.github/workflows/publish-cli.yml), which creates the GitHub Release from `release-notes/<tag>.md` and then publishes the npm CLI after you approve the `npm` deployment. If a cut fails part-way, re-run the same command: it finishes the steps left or says what is left.
