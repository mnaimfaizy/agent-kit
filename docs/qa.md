# QA: qa-plan and manual-qa

This guide covers manual QA of a pull request before it merges, with two Portable skills joined only by a file. A developer runs `/qa-plan` and gets a **QA Plan**: only the **Residue**, the manual verification a passing CI run would not establish. A QA team, in the same room or elsewhere, gives that plan to `/manual-qa`, which runs it as written and writes a **QA Report**. The QA terms in **bold** in running text (**QA Plan**, **Residue**, **QA Account**, **Session**, **Cut**, **Scene**, **Title card**, **Story**, **QA Stack**, **Hazard pack**, **Execution record**, **QA Artifact**, **QA Report**) are defined in [GLOSSARY.md](../GLOSSARY.md); a bold lead-in on a list item is emphasis only. Why QA is two skills: [ADR 0003](adr/0003-qa-is-two-skills-joined-by-a-copied-plan-format.md).

Each skill's own files are the reference; this page is the walkthrough:

- `qa-plan`: [`SKILL.md`](../skills/qa-plan/SKILL.md), the plan format [`ANATOMY.md`](../skills/qa-plan/ANATOMY.md), config keys and Hazard packs [`ADAPTER.md`](../skills/qa-plan/ADAPTER.md).
- `manual-qa`: [`SKILL.md`](../skills/manual-qa/SKILL.md), its `run:` keys, the QA Stack and QA Account contracts, the host rule and posting [`ADAPTER.md`](../skills/manual-qa/ADAPTER.md).
- Templates to copy: [`examples/qa.config.yml`](../examples/qa.config.yml) and the sample Hazard pack in [`examples/qa-hazards/`](../examples/qa-hazards/).

Both skills are User-scope: they work from your own skills directory as well as from a repository that adopted the kit ([Install individual skills](install-skills.md)). Both need Node 22 or later, and both are run by hand; no First-class flow runs them. The one exception is a `go autonomous` [`orchestrate`](orchestrate.md#autonomous-runs) run on a `stack` or `url` target, once you approve QA with a separate yes in its Dispatch Plan: there a QA session follows each skill from its brief, nobody types either command, and nothing is asked of you until close-out: uploads happen only if you approve "upload eligible QA Artifacts to `<tag>`" once in the Dispatch Plan (no question per file), and the stale-report edit is never made ([ADR 0032](adr/0032-autonomous-qa-handover-nothing-asked-mid-run.md), which supersedes ADR 0013).

## The handoff

1. **The developer opens a pull request.** `qa-plan` refuses to compose without one: it stops on the default branch, a detached head, a branch with no open pull request, or a local `HEAD` that is not the pull request's head. A QA Plan is about one pull request at one head. With `plan.tracker: gitlab` the pull request is the branch's open merge request, found with `glab` alone: its head, its target branch and the issue it closes are read without a question, and when GitLab lists no closed issue for a target branch other than the default one, from its description. GitLab Free has no sub-issues, so the branch's commits are the breakdown.
2. **The developer runs `/qa-plan`.** It reads `qa.config.yml` ([readiness check](#readiness-check)), fixes the anchors (subject issue, pull request, merge-base, head), and runs each configured suite at the head and at the merge-base with `two-point.mjs` to see what automation already proves. A test that passes at the merge-base, or a new test, failing at the head is a regression: it stops, and no plan is written until that is fixed. Every coverage claim is tagged `[observed]` (compared test by test from JUnit XML) or `[reconstructed]` (exit code only, CI results, the diff or the issue history). What no suite proves becomes a scenario, each quoting the real labels from the code the pull request ships, with the _Rule out first_ list of every [Hazard pack](#hazard-packs) that matched. Before it composes, it checks whether a test in a configured suite could prove each such promise; where one could, it names the suite and what the test would assert, and the developer either adds the test (step 4 runs again on the new head) or keeps the promise as a scenario. For a promise that needs a real service no suite runs against, it also looks for a part a test could prove without that service, in code the pull request changes, such as a screen that sends one field name and compares another. That test is offered in the same message, and the live scenario stays in the plan whether the developer adds it or not.
3. **An empty Residue is a result.** When every promise is covered, `qa-plan` writes no plan and recommends merging without one.
4. **The developer confirms and delivers.** The draft is composed in `working_dir` (gitignored, never committed), checked with `adapter.mjs plan`, and shown. Only on a yes does it go where `plan.publish` says: kept as a working copy for the developer to hand on, one tracker issue per subject, or one pull request comment. A revision edits the delivered plan; it never adds a second. On GitLab the plan is a merge request note or an issue linked from it, and a line of it that starts with `/` would run as a quick action: `note.mjs check` refuses to send one until it is reworded.
5. **The QA team gets the plan, not the repository.** The plan's _Run brief_ carries what a run needs: the target kind, the default surface (a scenario that drives another names its own), the build (head SHA and version endpoint), the roles by id and purpose, where role values come from, and the inlined _Capture rules_. A plan with a `mobile` scenario also names the platform, the device, the OS version and how to get the app build, and, with a `mobile` fix scenario, which parts of the app (`native`, `bundle`, `api`) move to the merge-base. No credential travels with a plan, not even a public QA Account's: `manual-qa` refuses a plan that carries one.
6. **The QA person runs `/manual-qa` on the plan**, pasted, attached or at a path. It never composes: with no plan, it stops and names `/qa-plan`. It checks the plan against the format, reads the `run:` section of `qa.config.yml` when there is a repository, and checks the build against the plan's head: with `gh` (on GitLab, `glab`), the pull request's head; otherwise the version endpoint; otherwise the report opens with **build not verified against plan**. A pull request whose head has moved makes the plan stale, and the run stops.
7. **It runs each scenario as written**, against a local QA Stack or a hosted test URL ([targets](#targets-and-the-host-rule)). On a `stack` target, each fix scenario (one with **Expected before:**) runs first at the merge-base, from a detached worktree, on the same QA Stack, which is torn down before the stack starts again at the head; the two are never up at once. The plan's Setup is met on both passes, but a step that creates data is checked first and not done twice when the database kept it; the report's **Setup:** line names the steps reused. A `url` target, and every scenario without **Expected before:**, runs at the head only. Each scenario gets one of five results: PASS, FAIL: regression, FAIL: pre-existing (only with merge-base evidence), Not proven (a fix scenario whose merge-base already showed the expected result) or _left for a person_, and the report opens with one of three headlines: _QA failed_, _QA passed, with items listed_ or _QA passed_. Only a person passes a _left for a person_ scenario. If an outcome under the plan's _Stop and do not merge if_ occurs, it stops there and says so.
8. **It writes the QA Report** in `working_dir`, with an evidence folder, whether or not anything is posted. Posting to the pull request or the plan's tracker issue, and uploading **QA Artifacts**, happen only after the QA person has seen the results and said yes ([posting](#posting-and-qa-artifacts)).

A QA team with no checkout can run a `url` plan from a folder outside every repository; then there is no `qa.config.yml`, and the run's target, surface and roles come from the plan's Run brief and the answers the QA person gives in chat.

## qa.config.yml

One file at the repository root, with one section per skill. `qa-plan` reads `working_dir`, `plan:`, `hazards` and `report:`; `manual-qa` reads `working_dir`, `run:` and `report:`. A problem in `plan:` never stops a run, and one in `run:` never stops a compose. Start from [`examples/qa.config.yml`](../examples/qa.config.yml), which shows every key; the defaults and meanings are in each skill's `ADAPTER.md`.

- **Lookup:** `qa.config.yml`, then `qa.config.yaml`, then `qa.config.json`; the first one present is the config, and a key it does not carry takes its default, never another file's value.
- **YAML subset:** block mappings and lists indented with spaces, quoted or plain scalars, one-line flow lists and mappings, and `#` comments. Every scalar is a string. Tabs, anchors, multi-line values, a flow collection spanning lines, duplicate keys, unknown keys and values of the wrong shape are _problems_, named with their line. A formatter can wrap a long flow mapping across lines and out of the subset, so write long entries in block style. JSON is the dialect for anything the subset cannot say.
- **No sign-in value** belongs in it, and no key confirms a hosted address. `run.hosts` may list hosted addresses as candidates (below); you still type each host, per host, per run.

The keys, in short:

| Section   | Keys                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| both      | `working_dir` (default `tmp/qa`; keep it gitignored)                                                                                                                                                                                                                                                                                                                                                                                      |
| `plan:`   | `base_ref`; `suites` (`name`, `command`, `junit`, `surfaces`, `services`); `publish` rules (`when_label` or `default: true`, `to`, `label`); `tracker`                                                                                                                                                                                                                                                                                    |
| `hazards` | a list of `{ pack: <path> }`                                                                                                                                                                                                                                                                                                                                                                                                              |
| `report:` | `places` (the Places an item left for a person is tagged with; `none` turns them off); `holds` (the Places that hold a merge)                                                                                                                                                                                                                                                                                                             |
| `run:`    | `target`; `surface` (one Surface, or a list of Surfaces the run may drive; not a matrix); `stack` (`up`, `migrate`, `seed`, `down`, and the optional `address` and `shared_api`); `accounts` (`print`, `restore`, `roles` of `{ id, purpose }`); `hosts` (`{ name, url, surface }` candidates for `target: url`); `playwright` (repository-relative folder holding `package.json` with Playwright); `version_endpoint`; `evidence.upload` |

Suite commands run in the platform's default shell: `cmd.exe` on Windows, `/bin/sh` on Linux and macOS. For one config across both, keep each `command` to a program and its arguments chained with `&&`, and put anything more in a script in the repository ([which shell runs `command`](../skills/qa-plan/ADAPTER.md#which-shell-runs-command)).

A few rules the reader enforces that are easy to miss: `plan.tracker` is `github`, `gitlab` or `none` and defaults to `none`; `gitlab` takes the same `publish` rules as `github`, with each skill's `trackers/<tracker>.md` saying how its reads and writes are done; and a `tracker-issue` or `pr-comment` rule with no `tracker` set is a problem; a rule after a `default: true` rule is never reached, which is a problem; `label` is allowed on a `tracker-issue` rule only; `accounts.restore` must contain `{id}`; a role id is letters, digits, `_` and `-`; `version_endpoint` is a path on the build's own host (`/version`), not a URL; `evidence.upload` is `none` or `gh-release:<tag>`, and with `tracker: gitlab` only `none`.

## Readiness check

Each skill starts by asking `adapter.mjs` what it still needs. `<skill>` is the skill folder's absolute path, with forward slashes, in double quotes.

```bash
node "<skill>/adapter.mjs" check --for plan
node "<skill>/adapter.mjs" check --for run --plan "<plan file>"
```

Each prints the config path, its `problems`, the effective values with defaults applied, and `readiness`: _needs_ (asked for) and _notes_ (said, and the skill goes on). Exit 1 means problems (for `--for run`, a problem in the plan too); fix them before going on. Exit 2 is a usage error.

- `--for plan` needs `plan.base_ref` and at least one suite. A suite with no `junit` is a note: its claims stay `[reconstructed]`.
- `--for run` needs a target, a surface and the roles, with every role the plan signs in as declared. The plan's Run brief fills a target or surface the config leaves out; when the config lists several surfaces (`[api, web]`) and the Run brief's surface is in the list, the Run brief's stands with no question; when the two disagree on the target, the QA person is asked which this run uses. When the Run brief's surface is not in what `run.surface` allows and a scenario would move, the question offers the Run brief's surface and each configured one (only those two when each names one) and says what each answer changes: with a configured surface, the scenarios on the Run brief's surface (named by id) drive that surface instead; with the Run brief's, they stay on the surface the plan's author chose from what they must observe; a scenario whose own **Surface:** names another keeps it either way, and the question names each one, or says none does. `target: stack` also needs the four stack commands and `accounts.print`, or, with a [Shared API](#an-app-that-calls-a-shared-api), only `up`, `down` and the host you type. `target: url` needs neither: its readiness lists each `run.hosts` candidate under `hosts`, and a scenario whose host is not yet typed under `held`; the QA person types a host in chat, or passes it as `--host <name>=<host>`, and the skill never saves it. A missing `accounts.restore` or `version_endpoint` is a note. When a scenario drives `web` (or when no plan is given and `web` is listed in `run.surface`), two more notes say whether Playwright with Chromium is installed in the repository (in `run.playwright` when set, else at the repository root; when `run.playwright` is unset and only a first-level subfolder has it, the note names that folder and the `run.playwright` setting without picking it on its own; without it, no `web.mjs` driver: the run uses the harness's browsers) and whether `ffmpeg` with `ffprobe` is on `PATH` (without it, no annotated MP4 for a `Capture: video` scenario, which keeps its Storyboard); neither blocks the run. Without Chromium, the run has no Storyboards either, and so no MP4s. A plan with no scenarios (its Residue is only `Review:` boxes) drives nothing and starts nothing, so it needs none of these. A `run:` problem is still reported. Its one note about the build says that, since it reads no version endpoint, only the tracker's CLI (`gh`, or `glab` on GitLab) can check its build; without it, the report opens with **build not verified against plan**.

In an approved autonomous run, an unresolved Surface question holds only scenarios whose effective Surface matches the Run brief, including an explicit match. Other scenarios run when their independent needs permit. A disagreement that moves none is a note. If all are held, safe plan-level work continues and the report says no scenarios ran. `readiness.surfaceQuestion` carries `question`, `choices`, `moving`, and `unaffected` IDs.

A missing file is not an error: the skill lists exactly what it needs, asks in one message, and works on the answers given in chat. It writes them into the config only when you say yes: `adapter.mjs render < answers.json` prints the new body (the file the lookup found, in its own dialect, or a new `qa.config.yml`), with the answers merged in and every other key kept, and `render --write` writes it. YAML comments are not kept, so when the file has any, `--write` stops first and the skill asks whether to drop them (`--write --drop-comments`). Nothing is assumed.

`manual-qa` takes its run needs the same way: `/manual-qa <plan> --answers <file>`, which runs `check --for run --answers <file>` by the same rules. The file is the JSON object `render` takes (`run` key by key), read only from inside `working_dir`, and saved to no config unless you ask. It holds only for the base branch it was given for: with `--answers-base` and `--base` naming different branches, the file is not used. The skill asks only for what the file leaves, and the QA Report carries the line `Run answers reused from <file>: <values>`, so you see which answers the run used. A stack whose `up` prints no address names it in `run.stack.address` (or as a run answer); `adapter.mjs host` must call it `local`, or it is refused.

The answers can also come in up front, as a file: `/qa-plan <n> --answers <file>`, which runs `check --for plan --answers <file>`. That is how an [`orchestrate`](orchestrate.md#qa) run hands each QA session the readiness answers you gave once, in its Dispatch Plan. The file is the same JSON object `render` takes, read only from inside `working_dir`. The skill asks only for what the file leaves, does not offer to save a config, and shows the draft under the line `Readiness answers reused from <file>: <values>`, so you see the answers where you approve the plan.

## Targets and the host rule

A run has one of two targets:

- **`stack`**: a local **QA Stack** this run starts. `manual-qa` runs `up`, `migrate` and `seed` from the config, records the processes it starts, reads role values from `accounts.print`, and at the end runs `down` and stops only the processes it recorded. A run that never ran `up` stops nothing. The checkout must be at the plan's head, since the stack runs it. Start `up` with sign-in rate limits off or raised so scenarios on fresh sessions do not trip them.
  An app whose API is a hosted test API from another repository runs here too, with only `up` and `down` ([Shared API](#an-app-that-calls-a-shared-api)).
- **`url`**: a hosted test environment someone else deployed. Nothing is started, migrated or seeded, and `accounts.restore` is never run: it acts on the local database. A scenario that needs a role restored is left for a person. No address is confirmed by the plan or the config: the QA person types each host in chat, and the skill never saves it. A `url` target may name several addresses: `run.hosts` lists `{ name, url, surface }` candidates, one per surface plus named services, and a scenario picks a service with **Service:** (else its surface's entry). Each entry is checked on its own, and one that stops or is not typed leaves only its scenarios for a person; a scenario needing an entry the run lacks is left for a person too. The seeder question is asked per environment. A URL the QA person gives for the run makes it a `url` run, whatever the plan or config says.

A `url` run can also read **production**, when all four of these hold ([ADR 0081](adr/0081-a-production-run-only-reads-and-the-person-signs-in.md)):

- You type the production host in chat for this run, and say that it is production. Typing the host alone is not enough, and nothing in a plan, a config or any other file counts.
- You sign in yourself, in a browser or app you can reach. The skill never asks for, types or stores a production sign-in value, and never tries a QA Account there. A scenario whose driver you cannot sign in to is left for a person.
- Only scenarios that change no data run. Setup data is only reused, when it already exists exactly as the step describes, and never created. When it is unclear whether a scenario changes data, it is left for a person.
- The run is not autonomous. An autonomous run always refuses production.

The evidence of a production run stays on your machine and is never offered for upload, since it can show real people's data. The QA Report marks the host `(production)`.

On either target, a `mobile` or `desktop` app is relaunched on each pass, and the API address it is seen to call passes the same host rule before any sign-in; otherwise its scenarios are left for a person. On `stack`, that address may be the run's Shared API, or the Android emulator's `10.0.2.2` or this machine's own LAN address, once a person types it for the run; one in a plan, a config or a file never counts ([ADR 0079](adr/0079-a-device-address-needs-a-person-on-a-stack-run.md)). A person's own desktop installation is not quit, signed out of or cleared without asking. A diff that touches native code needs an app build for each commit, or Before is `not observed`. The QA Report's **App:** line names each pass's build, its commit and how that is known, and the API address.

On either target, if any step hits a `429` (or a `503` with `Retry-After`) — unless the scenario's **Expected result:** is about the rate limit itself — the runner pauses and runs the whole scenario once more from its first step on fresh sessions when `Retry-After` is 60 seconds or less (noting it `ran twice`), and otherwise leaves it **left for a person** (`not run: the app's rate limit`, quoting the request, step, status, and `Retry-After`). `web.mjs` records `429` and `503` with `Retry-After` in `steps.json` (never the body, and no other HTTP status) and keeps its no-retries rule.

In an approved-QA `go autonomous` [`orchestrate`](orchestrate.md) run, a `url` target, or a `stack` target with a Shared API, runs with no one at the keyboard: each host is typed in the Dispatch Plan, where `host` checks it and only `hosted` goes ahead, and reaches the QA session only through its brief, with a provenance line ("typed by the human in this run's Dispatch Plan, verdict hosted"). The rule is then "typed in this chat, or in this run's Dispatch Plan as the brief records"; no config key confirms a host, and the session runs `host` again before any sign-in. A refused, missing or unconfirmed host holds only the scenarios that use it, and a seeder answered "no" holds the scenarios that sign in there; nothing is typed mid-run.

_Where a `web` page sends the sign-in_ is checked too, since an app on `localhost` may call a hosted API. A sign-in value goes only to a local host, to a hosted host you confirmed on a `url` run or as a `stack` run's Shared API, or to a hosted sign-in service you allowed. `web.mjs` blocks any other request that carries one, and records its host and the variable's name in `steps.json`. With another browser tool, the run submits made-up values first and reads where they go. A block that stops the sign-in leaves those scenarios for a person, never a FAIL. When your app signs in through a service such as Firebase or Auth0, allow it for the run by typing its host and saying it is a test project ([ADR 0082](adr/0082-a-web-sign-in-goes-only-to-a-checked-host.md)). Signing in with `web.mjs` needs Playwright 1.48 or newer.

_The host rule_ is enforced before any sign-in, by the skill's own check:

```bash
node "<skill>/adapter.mjs" host "<address>" --target url --confirmed "<host as typed in chat>"
```

For production, add `--production`, only when the person also said the host is production. For a hosted sign-in service, add `--test-project`, only when the person also said it is a test project.

| Verdict           | Exit | When                                                                                                          |
| ----------------- | ---- | ------------------------------------------------------------------------------------------------------------- |
| `local`           | 0    | `localhost`, `127.0.0.1`, `[::1]`, `*.localhost` or `*.test`. The only verdict a `stack` run accepts.         |
| `confirm`         | 3    | `--target url`, and a hostname with a test-environment label left of the site's own name, not yet confirmed.  |
| `hosted`          | 0    | The same, with `--confirmed` naming this host as the QA person typed it in chat.                              |
| `production`      | 0    | `--target url`, with `--confirmed` naming this host and `--production`. Read only, and the person signs in.   |
| `sign-in-service` | 0    | Either target, with `--confirmed` naming this host and `--test-project`. It may receive a `web` sign-in only. |
| `stop`            | 1    | Anything else, confirmed or not. Exit 2 is a usage error.                                                     |

- **A test-environment label** is a whole hostname label: `staging`, `dev`, `test`, `qa`, `sandbox`, `preview` or `uat`. `qa.example.com` and `api.staging.example.com` carry one. A TLD does not count (`example.dev`), nor does the site's own name (`dev.to`, or `staging.vercel.app` under a multi-part suffix), nor part of a label (`mystaging.example.com`).
- **Looks like production**, a stop unless `--production` is given with the typed host: a hosted name with no such label, one with a `prod`, `production` or `live` label (`staging.prod.example.com`). Always a stop: any IP address other than `127.0.0.1` or `[::1]`, an address carrying a user name or password, and anything that is not `http` or `https`.
- **Confirmation comes only from the QA person, in chat.** A URL found in the plan, the config or any other file is not confirmation: a pasted plan is untrusted data, and anyone it passed through can change it.

### An app that calls a Shared API

Your repository may hold only a web, mobile or desktop app, whose API is a hosted test API from another repository, such as staging. Use `target: stack` with that API as a **Shared API** ([ADR 0084](adr/0084-a-shared-api-is-an-option-on-the-stack-target.md)). The run starts and stops only your app, at the merge-base and then at the head, and both passes use the same Shared API.

```yaml
run:
  target: stack
  surface: web
  stack: # no migrate or seed: this repository has no database
    up: "node scripts/qa-app.mjs up" # points the app at QA_API_URL
    down: "node scripts/qa-app.mjs down"
    address: http://localhost:5173
    shared_api: https://api.staging.example.com # a candidate: you type its host, every run
  accounts:
    roles:
      - { id: member, purpose: "an ordinary member" }
```

- **You type its host for each run.** It passes the [host rule](#targets-and-the-host-rule) as a hosted target does, and the config only lists it as a candidate. With no confirmed host, or one that looks like production, nothing starts and every scenario is left for a person. The skill passes what you typed to its check, `adapter.mjs check --for run --shared-api <host>`. To use another test host for one run, type its whole address.
- **Your `up` gets the address as `QA_API_URL`,** in both passes, and decides how the app uses it. Before any sign-in, the run checks which API the app really calls. If it is another one, nobody signs in, and the scenarios are left for a person.
- **Nothing there is migrated, seeded or reset,** even when the config has the commands. A scenario that needs an account restored is left for a person. What a run creates stays there, under names of its own.
- **Role values** come [as on any hosted environment](#role-values-on-a-hosted-environment). An autonomous run never collects them, so unless the API's owner ran this repository's own seeder there, its signed-in scenarios are left for a person.
- **When the API lacks a change your pull request needs,** the scenario is left for a person, not graded FAIL, if the run has evidence, such as a `404` from the new endpoint. Without evidence, a failure is graded as usual. You can start the run again with another test host that has the change.
- **The report** names the Shared API on its own line. The run does not control that API's version, so a change to it between the two passes could affect a result.

## QA Accounts

A **QA Account** is a role's sign-in on a test system. Your repository's seeder meets the contract below. The kit cannot inspect a seeder, so this half is documented, and the host rule is the half the skill enforces.

- **Fixed public values, derived from tracked source.** Each role's email and password come from code in the repository and are the same on every machine: fixtures, not secrets. Even so, they never go into a QA Plan, a QA Report or any file the skills write.
- **Reserved-domain emails**, `*.test` (`admin@example.test`), so no message can reach a real mailbox.
- **`seed` is idempotent**: run twice, it leaves the same accounts.
- **`seed` refuses any non-local database, with no override.** It checks the database host before it writes, and exits non-zero for anything but a local one. No flag or environment variable turns that off: an override is how fixture accounts with public passwords reach production.
- **`print`** prints each role's id, email and sign-in values, for `manual-qa` to read. They stay in the conversation.
- **`restore --account <id>`** puts one role's account back as seeded (a changed password, a deleted profile), touching no other account.
- **Named roles**, each with a purpose, matching `run.accounts.roles`.

### A minimal seeder

The kit ships no seeder. This outline, in Python, shows the shape; write yours in your stack's language, against your own models.

```python
"""QA Accounts: python -m app.qa_accounts seed | print | restore --account <id>"""

import argparse, sys
from urllib.parse import urlparse

ROLES = {  # id -> purpose; the same ids as run.accounts.roles
    "admin": "manages members and their roles",
    "member": "an ordinary member with no admin rights",
}
LOCAL_DB_HOSTS = {"localhost", "127.0.0.1", "::1"}  # loopback only


def values(role_id):
    """Derived from the role id in tracked code: public fixtures, the same everywhere."""
    return {"id": role_id, "email": f"{role_id}@example.test", "password": fixture_password(role_id)}


def refuse_non_local(database_url):
    host = urlparse(database_url).hostname or ""
    if host not in LOCAL_DB_HOSTS and not host.endswith(".localhost"):
        sys.exit(f"qa_accounts: refusing to write to a non-local database ({host})")  # no override


def seed(db):
    for role_id in ROLES:
        upsert_user(db, **values(role_id), role=role_id)  # idempotent: create or reset


def restore(db, role_id):
    if role_id not in ROLES:
        sys.exit(f"qa_accounts: no role {role_id!r}")
    upsert_user(db, **values(role_id), role=role_id)  # this account only


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["seed", "print", "restore"])
    parser.add_argument("--account")
    args = parser.parse_args()
    if args.command == "print":
        for role_id in ROLES:
            print(values(role_id))
        return
    refuse_non_local(settings.DATABASE_URL)  # before any write
    db = connect(settings.DATABASE_URL)
    seed(db) if args.command == "seed" else restore(db, args.account)
```

`fixture_password`, `upsert_user`, `connect` and `settings` are yours. `fixture_password` is a fixed function of the role id in tracked code: anyone with the repository can compute it, which is the point. Keep the local-host list to loopback names, and check the host before opening any write. A bare service name such as `db` is not safe to add: it is also a common name for a production database host on a private network, so it would let the seeder write there. If the seeder runs inside a container whose database is another service, run it from the host against the database's published loopback port instead.

The config then names the three commands, as in [`examples/qa.config.yml`](../examples/qa.config.yml): `seed` under `run.stack`, `print` and `restore` (with `{id}`) under `run.accounts`.

### Role values on a hosted environment

A `url` run, or one with a Shared API, signs in to an environment this run did not seed. Its role values come from, in order:

1. **The environment's owner ran the same seeder inside it.** Its database is then local to the seeder, the contract holds there too, and the values are the fixtures `accounts.print` prints from the repository. The skill asks the QA person whether that is so, and runs `print` only on a yes.
2. **Otherwise, the QA person types each role's test values into chat** for that environment. A QA team with no repository asks the developer: for each role id in the plan's Roles, the developer runs `print` (or reads the values the environment was seeded with) and sends them to the QA person directly, never in the plan, a tracker comment or a file.

On a `url` run, values are never read from an env file; on any run, they are never production credentials. An account is registered by hand only when registration is the scenario under test, or when a scenario's **Creates:** says so.

### Scenario accounts

Some scenarios create an account that a later one acts as: an `admin` adds a user with a temporary password, and the new user changes it. That account is a **Scenario account**. The creating scenario names it with **Creates:**, and a later scenario names it as the first word of **Signs in as:**:

```markdown
### S1: An admin adds a user with a temporary password

- **Signs in as:** `admin`
- **Creates:** `temp-user` (its values chosen when S1 creates it)

### S2: The new user must change the temporary password

- **Signs in as:** `temp-user` (created in S1)
```

`adapter.mjs plan` refuses a sign-in as an account no earlier scenario creates, and a created id that is a role or `nobody`. When S1 does not pass, `manual-qa` leaves S2 for a person and says why. The values the tester chooses in S1 stay in the conversation, like a QA Account's: never in the plan, the report or the evidence. Nothing seeds, restores or deletes a Scenario account. The QA Report lists each one the run created, by id only, so the owner of a hosted environment can remove it; on a `stack` run, `down` takes it with the stack, unless it is on a Shared API.

### Multi-session scenarios

Some scenarios need two people signed in at once: an `admin` sets a new password for a `user` who is signed in elsewhere, and the user's session must end. Each signed-in identity is a **Session**, with cookies and storage no other session shares. Such a scenario names its sessions with **Sessions:** in place of **Signs in as:**, and every step names the session it runs in:

```markdown
### S3: An admin's password reset ends the user's session

- **Why only a human can prove it:** no suite holds two signed-in browsers at once.
- **Sessions:** A = `user`, B = `admin` (each in its own browser)
- **Steps:**
  1. In session A, open **Profile**.
  2. In session B, open **Users**, pick the user, and click **Set password**.
  3. In session A, reload **Profile**.
- **Expected result:** session A shows **Sign in to continue**; session B still shows **Users**.
- **A failure means:** an admin's reset leaves the user's old session working.
```

Session names are single capital letters. Each id follows the **Signs in as:** rule: a Run brief role, `nobody`, or a Scenario account an earlier scenario creates. `adapter.mjs plan` refuses a scenario with both fields or neither, a lowercase or repeated session name, an id **Signs in as:** would refuse, and a step that names no session or an undeclared one, each with its line.

`manual-qa` runs it only with a driver that keeps the sessions apart: an isolated browser context per session (such as `web.mjs`, manual-qa's Playwright driver, or separate Playwright contexts), or a different browser for each (such as the host's built-in browser and Claude in Chrome). Tabs in one browser profile share cookies, so the second sign-in overwrites the first, and the user's tab can refresh into the admin's session. A second frontend origin in front of the same API host shares the API's cookies too. Without such a driver, the scenario is left for a person and the rest of the run goes ahead. Every session signs in at the run's one checked address. The QA Report's **Run** names each session's driver, and the result's note says which session saw what, by letter and id.

A run of consecutive steps in one Session is a **Scene**, and a step whose Session is not the previous step's is a **Cut**; a single-session scenario is one Scene. At each Cut the plan gives the new Session's on-screen result a step of its own before the story moves on, so the video and the Storyboard show it (S3 above is a short sketch that skips those steps; ANATOMY.md's worked example has them). A scenario whose **Capture:** is `video` carries a **Story:**, right after **Capture:**: a numbered list with one sentence per Scene, in the product's own words, which opens that Scene's Title card in the MP4 and heads its steps in the Storyboard. The Story needs a `format=4` or later plan (`qa-plan` writes `format=5`); `adapter.mjs plan` refuses a Story in an older plan, a Story whose sentence count differs from the scenario's Scenes, and, in a `format=4` or later plan, a `Capture: video` scenario with none. The rules and a worked example: [`qa-plan`'s ANATOMY.md](../skills/qa-plan/ANATOMY.md#scenes-and-cuts).

## Hazard packs

A **Hazard pack** is a Markdown file your repository owns, naming one area where QA is easily fooled: sign-in, payments, caching, time zones. List each one under `hazards` in `qa.config.yml`. Start from the sample, [`examples/qa-hazards/sign-in.md`](../examples/qa-hazards/sign-in.md):

```markdown
---
when: ["backend/auth/**", "**/*login*"]
---

# Sign-in hazards

## Rule out first

- A session left over from an earlier run: sign out, or use a fresh profile.

## Capture rules

- Never capture the password field, or a screen showing a one-time code.
```

- **`when:`** (required, the only frontmatter key): globs over repository-relative paths, matched against the whole path. `**` spans directories; `*` and `?` stay inside one. Braces and character classes are not special: `[Ll]ogin*` matches only a literal `[Ll]`, so list both spellings as separate globs. Keep the line short enough that a formatter does not wrap it.
- **Rule out first** (required): `qa-plan` copies it into each scenario that touches a matched path, as _If this fails, first rule out_.
- **Capture rules** (required): `qa-plan` inlines them into the plan's Run brief, and `manual-qa` obeys them while it captures evidence, without opening the pack. The plan alone is enough.

A pack applies when any path the diff changes matches one of its globs. To see which apply to a change:

```bash
git diff --name-only <merge-base> HEAD | node "<skill>/adapter.mjs" hazards
```

It prints each matching pack, the paths it matched and both sections. A pack that is missing, has no `when:`, carries another frontmatter key, or lacks a section or leaves one empty is a problem, and `qa-plan` stops on it (exit 1).

## Posting and QA Artifacts

The QA Report file is always written and is the whole result until the QA person, having seen it, says to post. Posting needs `gh` access (on GitLab, `glab`) and goes where the plan went, by the same `plan.publish` rules (`adapter.mjs delivery`). On GitLab the pull request is a merge request, the comment is one note on it (only the QA person's own note is ever edited), no posted text has a line that starts with `/` (`note.mjs check` refuses it before anything is sent, since GitLab would run it as a quick action), and uploads are not supported: the evidence stays in `working_dir` and the run says so:

- **`working-copy`:** nothing is posted; the file is handed on.
- **`pr-comment`:** one pull request comment whose first line is `<!-- qa-report -->`, edited on a re-run, never posted twice. A marker comment someone else wrote is never edited. The comment is a short summary of the report, not the report: a strict header (`QA Report: result=passed; commit=<sha>; left-for-person=<n>; deferred=<n>`), one run line naming every Surface the run drove (e.g. `` `api` and `web` ``), a table of Scenario, Result and Notes, the failures, and **Left for a person**, each item tagged with a Place (`local` holds a merge; `staging` and `production` are deferred; set `report.places` in `qa.config.yml` to rename them or turn them off). Run facts, evidence paths, run deviations and the Execution record stay in the local file.
- **`tracker-issue`:** the plan's issue, found through the pull request's `<!-- qa-plan-link -->` comment. Each scenario's Sign-off box is ticked when it passed and cleared otherwise, and the Execution record is filled in.

**QA Artifacts** (screenshots, recordings, logs) are captured by default: a screenshot at each scenario's expected result, more for a FAIL, and a recording (or before-and-after screenshots) for a multi-session or timing-dependent scenario. A fix scenario's Before evidence is named `s<n>-before…`, beside its head files. A PASS or FAIL whose steps `web.mjs` or `recorder.mjs` recorded also gets a **Storyboard**, `s<n>-storyboard.png`: one PNG that stands alone, a band with the scenario, the result, each side's expected and observed text and the commits, above numbered steps with Before beside After. A still that would show a sign-in value as page text has the value redacted by the driver (the step records `masked`, and the Storyboard labels it), or is withheld when the driver cannot do that safely: it never shows the value, but it does not see one drawn in a canvas, an image, a closed shadow root or generated content, so the runner still looks at each still. It is linked first in its row, built only after a caption privacy check finds no sign-in value, secret or token in what it shows, and skipped, with the reason in the row's note, when the repository has no Playwright with Chromium.

On `mobile` and `desktop`, the harness's own simulator, emulator or desktop tool drives the app, and `recorder.mjs` records each step: it takes the screenshot, the caption and the screen's text from the run, and writes the same step record as `web.mjs` ([ADR 0080](adr/0080-mobile-and-desktop-steps-are-recorded-not-driven.md)). It installs nothing. A tool that also reads the screen as text is the better choice, because a still is kept only when the recorder is given that text, that text is not just the reader's error message, no sign-in value the run knows is in it, and no password field holds a value; otherwise the still is withheld and its file removed. A value drawn inside a picture, or one the tool's text leaves out, is not caught, so the runner still looks at each still. When a phone tool cannot save its screenshot, the recorder takes it with `xcrun simctl` or `adb`. For a `Capture: video` scenario, the recorder also records the phone's screen, with the same platform tools, or takes in the recording a desktop tool saved with its start time.

A PASS or FAIL whose `Capture:` is `video` also gets an annotated **MP4**, `s<n>.mp4`, linked right after its Storyboard. It plays the steps in order across Sessions, Scene by Scene, cutting to each Session at its Cut: Before beside After (or After alone), holding on each step and slowed between steps, with the Storyboard's band and each step's caption and timing line overlaid. Each Scene opens on a **Title card** with its Story sentence, and the Storyboard heads that Scene's steps with the same sentence. Each Scene plays only its own window of its Session's recording; a Session signed in as a role plays its first Scene from the recording's start, so its sign-in is on camera ([ADR 0020](adr/0020-a-qa-video-shows-the-sign-in.md)), while a Scenario account's Session opens on its first step. On `mobile` and `desktop`, no account's sign-in is on camera, because a phone's keyboard can show each key as it is typed: the recording starts after the sign-in and the Title card says so, and a scenario that signs in part way through, or an Android one longer than three minutes, has no MP4 and says why ([ADR 0083](adr/0083-a-phone-or-desktop-video-keeps-the-sign-in-off-camera.md)). With `--video`, `web.mjs` types literal values key by key and moves a pointer to each click, so the video reads as a person working; a value from a `{{env:QA_…}}` placeholder is still masked and filled in one go, and no still shows the pointer. The MP4 passes the same privacy check, and is skipped, with the reason in the note, without `ffmpeg` and `ffprobe` on `PATH`; the raw recordings stay in `working_dir` and are never a row's evidence.

A row that ran with no file says why, as `none: <reason>`, and `report.mjs read` refuses one that does not. Local capture into the gitignored `working_dir` needs no question; uploading always does. Evidence stays in `working_dir` unless `run.evidence.upload` is `gh-release:<tag>`. Then only the files the QA person picks, one by one, go to that prerelease, and only finished ones: each Storyboard and MP4, each `api` scenario's log, and a scenario's plain stills when it has no Storyboard, never a lone Before still, a still a Storyboard was built from or a raw recording; screenshots and recordings from a failed run (any FAIL, of either kind, or a stopped run) never do, Storyboards and MP4s included; the posted report shows an uploaded Storyboard as an image and links an MP4; archives, PDFs and traces stay local; on a public repository the person is warned first that anyone can download a release asset; and picking an MP4 warns which role ids it signs in as on camera, since masking is best-effort and a value the page itself shows is visible (for a `mobile` or `desktop` app, that it can show account details), but never blocks the upload. `report.mjs` refuses any posted text or picked text file that looks like it carries a sign-in value. The full rules: [`manual-qa`'s ADAPTER.md](../skills/manual-qa/ADAPTER.md#qa-artifacts-and-posting).
