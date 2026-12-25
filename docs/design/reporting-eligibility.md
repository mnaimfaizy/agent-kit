# Reporting eligibility

**Built, not wired.** `cli/src/security/eligibility.mjs` decides whether one run may use Confidential delivery, before any model or provider is called, and gives one typed result. It is imported only by the dormant publisher, which nothing calls ([design](confidential-publisher.md)): no engine or reusable workflow calls it, so no Consumer sees a change, and it refuses no real run until later work wires it in. It ships in the CLI package dormant ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md), point 5). The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

## The calls

| Export                                                 | What it does                                                                                                                                     |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `reportingEligibility(input)`                          | The result for one run. Synchronous; it never throws, whatever the input.                                                                        |
| `guarded(input, start)`                                | Computes the result and calls `start(result)` only when `outcome` is `not-in-force` or `admitted`. It gives back `{ result, started }`.          |
| `createReportingEligibility({ stage, verifier, now })` | Test only: the same two calls with another stage, verifier or clock. A static test fails if any file outside `scripts/` and the module calls it. |

The module supplies everything else itself: the build's stage (`{ kind: "dormant" }` in this build; later `{ kind: "preview", version }`, and no `general` kind until general opt-in is accepted), a verifier that answers `none` to every question, its own clock, and the running Kit's version, read from `cli/package.json` as `CLI_VERSION` is. The test factory throws on a stage outside those two forms.

## The reporting policy

Reporting settings live only in the reporting policy, a JSON file read at the trusted commit. The work that wires the check names its path, under `.github/agent-kit/`. No repository variable or other Caller setting sets a reporting setting, as [ADR 0072](../adr/0072-consumers-control-ci-recovery-from-the-trusted-base.md) keeps policy apart from enablement; a variable can still turn the audit off ([ADR 0009](../adr/0009-stage-settings-resolve-in-the-caller.md)'s Kill switch). So in a public repository the committed policy shows the Reporting destination's, its owner's and the publisher's numeric ids. Its schema is `cli/reporting-policy.schema.json`, at `version: 1`, in the subset of `cli/src/harness/custom/schema.mjs`.

| Key           | Value                                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `version`     | `1`                                                                                                                          |
| `delivery`    | `private` or `confidential`                                                                                                  |
| `destination` | `{ "id": <positive safe integer> }`: the Reporting destination's numeric repository id. Required with `confidential`.        |
| `source`      | The numeric id, a positive safe integer, of the one repository whose audits deliver there. Required with `confidential`.     |
| `profile`     | `workflow` or `orchestrate`. Required with `confidential`.                                                                   |
| `owner`       | The numeric account id, a positive safe integer, of the Reporting destination's owner. Required with `confidential`.         |
| `publisher`   | The numeric account id, a positive safe integer, of the dedicated reporting App's own account. Required with `confidential`. |

With `delivery: private`, no other key may be present. Any other key or value is refused, and so is an `owner/name` where an id belongs. The code checks three rules the schema subset cannot state: an id is a positive safe integer; every number in the text is written as digits only, since `1.0` or `9007199254740990.6` would read as another number to a reader that keeps the fraction; and no object names a key twice, compared after unescaping, since `JSON.parse` keeps the last one and other readers the first. This holds with `delivery: private` too: `{"version": 1.0, "delivery": "private"}` is `settings-invalid`, not `not-in-force`, so once the check is wired, a policy written that way refuses the audit.

## The input

`reportingEligibility(input)` takes exactly these keys. Any other key, at any level, is refused as `untrusted-override`, so no caller can add a setting, a stage or a qualification under any name. The input and every object in it must be plain data: an array where a list is named, otherwise an object whose prototype is `Object.prototype` or `null`, with only own, enumerable, string-keyed data properties. The module copies the input once, before any check, reading each value from its property descriptor, so no getter or proxy trap runs. An accessor, a symbol key, a non-enumerable key, another prototype, a proxy, a sparse array, an object where the list belongs, or an error while copying is `untrusted-override`.

| Key           | Value                                                                                                                                                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `policy`      | `{ state: "present", text }`, `{ state: "absent" }` or `{ state: "unreadable" }`, as the caller read it at the trusted commit.                                                                                                           |
| `head_policy` | Optional: the same file at the audited head. It is only compared, never read as a setting. When it differs from `policy`, is not one of its forms, or its text does not parse, the result has `proposal: true` and nothing else changes. |
| `run`         | `kind` (`workflow`, `orchestrate` or `cli`), `source` (the audited repository's numeric id, as the Audit envelope's `source.id`), and the booleans `deep_scan`, `fix_pass` and `email`. All five are required.                           |
| `kit`         | The running Kit's `commit` (40 lower-case hex characters) or `archive` digest (`sha256:` and 64 lower-case hex characters: this module's input form until the records of #1133 fix theirs), either, both or neither.                     |
| `facts`       | A list of `{ id, value }` for the `inspected` facts below, each id once, where `value` is `true`, `false` or `"unknown"`.                                                                                                                |

The required facts, from ADR 0075 points 2 and 3:

| Fact                       | Level        | Profiles      |
| -------------------------- | ------------ | ------------- |
| `destination-identity`     | inspected    | both          |
| `destination-private`      | inspected    | both          |
| `destination-readers`      | inspected    | both          |
| `destination-integrations` | inspected    | both          |
| `protection`               | inspected    | both          |
| `publisher-isolation`      | demonstrated | both          |
| `encrypted-transfer`       | demonstrated | `workflow`    |
| `teardown-first`           | demonstrated | `orchestrate` |
| `notification-containment` | demonstrated | both          |

`inspected` facts come only from `facts`, `demonstrated` facts only from a verified qualification session. Levels are not ordered: a fact at one level never meets a requirement at the other. A `demonstrated` id in `facts`, an unknown id or a repeated id is `input-invalid`. A required fact that is not given is `unknown`, and `unknown` never meets a requirement.

## What the check asks the verifier

How a release is shown to be qualified is decided in [#1133](https://github.com/mnaimfaizy/agent-kit/issues/1133); how a qualification session is authorised and bounded stays open under ADR 0075. This module decides neither. It asks its verifier three questions, in this order, each with the frozen `{ version }` of the running Kit, and only once rows 1 to 13 have passed, so a `dormant` build never asks. Each answer is `{ status: "none" }`, `{ status: "unverified" }` or `{ status: "verified", record }`.

| Question        | What the check reads from `record`                                                                                                                                                               |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `qualification` | `tag` (a Release-line tag, and so the version) and `commit`, the release-prepared commit.                                                                                                        |
| `publication`   | `digest`, the published archive's, in the same form, and `unexplained_difference`, whether it differs from the Qualification record in a way no one has explained.                               |
| `session`       | `source`, `destination` (numeric ids), `profile`, `window: { start, end }` (milliseconds since the epoch), and `facts`, a list of `{ id, value }`. A fact that is not `demonstrated` is ignored. |

Any other field is not read. An answer that throws, that is not plain data, or that is `verified` with a field missing or malformed (a window without `start` or `end` included) counts as `unverified`.

## The result

```json
{
  "version": 1,
  "outcome": "not-in-force | admitted | refused",
  "reason": "<an id from the table, or null>",
  "facts": { "inspected": {}, "demonstrated": {} },
  "proposal": false
}
```

`not-in-force` means Private delivery, unchanged. `reason` is `null` unless the outcome is `refused`. `facts` holds each required fact the checks reached, under its level: only `protection` when row 18 refuses, every fact the profile requires from row 19 on. The result is frozen, and never holds a repository name or id, a setting value or a window, as [ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#security-stage-check-authority-amended-2026-12-22) points 6 and 11 require of anything a refusal shows.

## The order

Checks run in this order, and the first failure is returned:

| Order | `reason`                   | Refused when                                                                                                                                                                                                                                                                                                                                                                                        |
| ----- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `untrusted-override`       | the input holds a key the input above does not define, or an object or array in it is not plain data                                                                                                                                                                                                                                                                                                |
| 2     | `trusted-settings-unknown` | the input is not an object, or is an array; or `policy` is missing, `unreadable` or not one of its three forms                                                                                                                                                                                                                                                                                      |
| —     | `not-in-force`             | `policy` is `absent`                                                                                                                                                                                                                                                                                                                                                                                |
| 3     | `unknown-version`          | the policy text is a JSON object whose `version` is missing or not `1`                                                                                                                                                                                                                                                                                                                              |
| 4     | `settings-invalid`         | the policy text is not a JSON object, or breaks a rule of the policy                                                                                                                                                                                                                                                                                                                                |
| —     | `not-in-force`             | `delivery` is `private`                                                                                                                                                                                                                                                                                                                                                                             |
| 5     | `input-invalid`            | `run`, `kit` or `facts` is missing or breaks a rule of the input                                                                                                                                                                                                                                                                                                                                    |
| 6     | `settings-conflict`        | the policy's `destination` id equals its `source`, or its `publisher` equals its `owner`                                                                                                                                                                                                                                                                                                            |
| 7     | `source-not-permitted`     | `run.source` differs from the policy's `source`                                                                                                                                                                                                                                                                                                                                                     |
| 8     | `unsupported-profile`      | the run is `cli`, or `profile` differs from `run.kind`                                                                                                                                                                                                                                                                                                                                              |
| 9     | `deep-scan`                | `run.deep_scan` is true (ADR 0075 point 6)                                                                                                                                                                                                                                                                                                                                                          |
| 10    | `unsupported-combination`  | `run.fix_pass` is true (ADR 0075 points 2 and 6)                                                                                                                                                                                                                                                                                                                                                    |
| 11    | `fallback-configured`      | `run.email` is true (ADR 0075 point 2)                                                                                                                                                                                                                                                                                                                                                              |
| 12    | `dormant`                  | the stage is `dormant`                                                                                                                                                                                                                                                                                                                                                                              |
| 13    | `interim-release`          | the stage is `preview` and the running Kit's version differs from the stage's                                                                                                                                                                                                                                                                                                                       |
| 14    | `preview-unqualified`      | the verifier answers `none`                                                                                                                                                                                                                                                                                                                                                                         |
| 15    | `proof-missing`            | the verifier answers `unverified`                                                                                                                                                                                                                                                                                                                                                                   |
| 16    | `qualification-mismatch`   | the Qualification record's version differs from the running Kit's; neither `kit.commit` nor `kit.archive` is given; `kit.commit`, if given, differs from the Qualification record's commit; `kit.archive`, if given, differs from the Publication record's digest; the Publication record has an unexplained difference; the session's `source`, `destination` or `profile` differs from this run's |
| 17    | `qualification-stale`      | the time is not in `start <= time < end`, or the clock gives no number                                                                                                                                                                                                                                                                                                                              |
| 18    | `protection-missing`       | `protection` is not `true`                                                                                                                                                                                                                                                                                                                                                                          |
| 19    | `capability-missing`       | another fact the profile requires is not `true` at its level                                                                                                                                                                                                                                                                                                                                        |
| —     | `admitted`                 | every check above passed                                                                                                                                                                                                                                                                                                                                                                            |

Rows 14 to 16 are applied to each question in turn: the Qualification record, then the Publication record, then the session, so a `none` or `unverified` answer leaves the later questions unasked. Once the policy is valid and asks for `confidential`, every failure is a refusal: nothing falls back silently to Private delivery. The repeated-key rule means a policy that asks for `confidential` in any reading of its text is never `not-in-force`.

## The guard, and the later wiring

`guarded(input, start)` is how a run is meant to start. Later work calls it on the Orchestrate engine before `ctx.launch` in `auditOn` (`cli/src/factory/run/pipelines.mjs`). On the Workflow engine, later work runs the check in a step that fails the job before the Launcher step and before the `failure()` delivery steps. The first step that reaches a model is, on each path:

| Path               | First provider step                                                                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Workflow engine    | "Run security audit (agent-kit stage audit)" in `.github/workflows/security-audit-reusable.yml`; "Run the deep scan (agent-kit deep-scan)" in `.github/workflows/deep-scan-reusable.yml` |
| Orchestrate engine | `ctx.launch` in `auditOn`, which reaches `runStage` in `cli/src/stage.mjs` through `createLauncher` in `cli/src/factory/run/launch.mjs`                                                  |
| By hand            | `agent-kit stage audit` (`runStage`, from `cli/src/cli.mjs`) and `agent-kit deep-scan` (`runDeepScan`, `cli/src/deep-scan.mjs`)                                                          |

Three rules for that work:

- **A definite read.** Row 2 refuses even where no policy exists, so once wired, an unreadable read refuses the audit of every Consumer, opted in or not. The policy must therefore be read from the local Git objects of the trusted commit, as `readTrusted` in `cli/src/factory/run/command.mjs` and the `git show "$TRUSTED_SHA:…"` lines of `security-audit-reusable.yml` do, so a read is `present` or `absent` whenever the commit is there.
- **Row 11 and email.** ADR 0075 point 2 bans email with finding detail, counts or severity. Row 11 refuses any email only because today's routine notice is counts-only ([the security audit](../security-audit.md)). A later notice without counts or severity is not what the ban covers, so when one exists, row 11 is narrowed for it rather than blocking it by accident.
- **A pull request that edits its own Caller.** On a `pull_request` event the Caller is the pull request's own copy ([ADR 0005](../adr/0005-review-responder-holds-no-write-credential.md)), so a check inside the reusable workflow cannot stop a pull request that edits its own Caller, to call another workflow or none. There, what keeps a report inside the boundary is that the job holds no reporting credential (ADR 0075 point 3), not this check.

The check only compares `kit.commit` and `kit.archive` with the records. That the running package really is that archive is shown by the package verification of #1133, which runs before any secret is reachable.

## The tests

`scripts/reporting-eligibility.test.mjs` (the policy, the input, rows 1 to 13, the production export), `scripts/reporting-eligibility-preview.test.mjs` (a preview stage with a fake verifier: rows 14 to 19 and what alone is admitted), `scripts/reporting-eligibility-fuzz.test.mjs` (many odd inputs from a fixed seed through the production export) and `scripts/reporting-eligibility.static.test.mjs` (the schema, that nothing but the dormant publisher imports the module, and that nothing calls the test factory). Every value in them is synthetic.
