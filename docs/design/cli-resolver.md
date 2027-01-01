# The CLI resolver

**27 sites and four checks, maintainer tooling.** `scripts/cli-resolver.mjs` writes and checks every [Resolver region](../../GLOSSARY.md#what-ships): a marked part of a workflow step's script whose text the resolver writes, while the rest of the file stays hand-written. Each run produces one identity and writes it into every region that installs, so an install site carries the resolver's generated output and no hand-written identity ([ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 1). All 27 workflow pins of `scripts/cli-install-sites.json` are on it: 12 execution sites, one confidential publisher and 14 operational record sites ([The sites](#the-sites-and-why)). Two of them, in the confidential workflow, install only [an approved release](#an-approved-release), and four more regions check there what they installed. No workflow runs the resolver: its output is committed as readable text. It is outside the CLI archive and every Kit-owned path, and `init`, `upgrade` and `doctor` neither call nor import it.

## The commands

```bash
node scripts/cli-resolver.mjs generate
node scripts/cli-resolver.mjs check
node scripts/cli-resolver.mjs generate --candidate <dir> --admission <file> --admission-sha256 <hex>
node scripts/cli-resolver.mjs check --candidate <dir> --admission <file> --admission-sha256 <hex>
```

`generate` writes every region and prints one line per region, `written` or `unchanged`. `check` writes nothing, prints `<region>: ok`, and in approved snapshot mode a held region's line ends in ` (held)`. `check` exits 1 with `refused: region-drift: <regions>` when a region differs from what `generate` would write. Only the command line chooses the mode:

| Mode              | Inputs                                                                                             | The one identity                                                                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordinary pin      | `name` and `version` in `cli/package.json`                                                         | `{ mode: "pin", name, version }`                                                                                                                                                                                                       |
| Approved snapshot | `--candidate <dir>`, relative to the repository root, and the Candidate admission with its SHA-256 | `{ mode: "candidate", manifest_sha256, verifier_commit, verifier_blobs }`: the admission's two values, and each verifier file's blob id at `verifier_commit`. Only the regions the admission names take it; every other region is held |

The approved snapshot identity also carries the `--candidate` folder, since the region reads the snapshot from that path at the trusted commit.

The resolver reads tracked `.yml` and `.yaml` files (`git ls-files`) for markers, `cli/package.json` and `scripts/cli-install-sites.json`. It uses Node built-ins and only `parseYamlSubset`, `manifestProblem`, `serialise` and `problems`. It reads no environment variable but `PATH`, and runs `git` as the verifier does, with replacement objects off: from the absolute entries of `PATH`, with `PATH` and an empty `HOME` alone, `--no-replace-objects` and `-c core.fsmonitor=false`, and only to read (`ls-files`, `rev-parse`, `cat-file`, `hash-object` without `-w`, `merge-base`).

### Templates by profile

The resolver picks a region's template by the `profile` of its site in the inventory. The inventory suite already checks that profile against the file.

| Profile                | Ordinary pin                                                                         | A region the admission names, in approved snapshot mode |
| ---------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| execution              | three lines: `cd "$RUNNER_TEMP"`, the `npm install` line and the quoted package spec | the snapshot text below                                 |
| operational records    | two lines: the `npm install` line, with the prefix `$RUNNER_TEMP/kit`, and the spec  | none: such a region is always held                      |
| confidential publisher | as execution                                                                         | as execution                                            |
| publisher, internal    | none                                                                                 | none                                                    |

A profile with no template, missing or unknown, is refused in either mode (row 15).

A site of the first or the third profile whose form in the inventory is `approved-fetch` takes the text of [an approved release](#an-approved-release) as its ordinary pin. A region of the inventory's list `checks` takes the profile and the form of the one install site of its job, and a check's text in either mode.

### Ordinary pin

A region of a step that was there before the resolver holds the lines the step held then, byte for byte, but for the Deep scan, which also gains `cd "$RUNNER_TEMP"`. `bump_pins` in `scripts/release.py` moves `cli/package.json` and all 27 pins together and leaves `scripts/` alone, so `check` passes after a release bump. At 25 of the 27 sites this mode verifies nothing: that needs an expected identity whose approval comes from outside the package (ADR 0076 point 6). The other two hold the next text.

### An approved release

The two install sites of `security-confidential-reusable.yml` have a text that installs only what a [Release approval](release-approval.md) names, and four regions hold a second text that checks the install ([#1210](https://github.com/mnaimfaizy/agent-kit/issues/1210)). No Caller uses the workflow, and no approval exists, so both would refuse in every run.

**The install,** in this order:

1. names the pin, `name@version`, the one line that a release bump moves, and makes the empty prefix and the folders `package-check` and `package-archive` under `$RUNNER_TEMP`;
2. reads the seven files of the approval set from the Git objects of `$TRUSTED_SHA`, folder `.github/agent-kit/approved-release/`, with replacement objects off. The folder must hold exactly these seven, each a regular file;
3. judges `approval.json` with `jq`. It takes the values that may differ, checks the form of each, writes the whole approval again from them with every fixed value, and compares the bytes. `signature`, `expires` and `use` must be all `null`, or all set in [their form](release-approval.md#the-form); the step judges neither the signature nor whether the end has passed. So an unknown key, a key given twice, a mixture of the three and any other byte are refused at once. Then it refuses a state that is not `approved`, and a verifier commit that is the release's;
4. compares the digest of `expected.json` with the approval, and that file's kind, commit, product and tag;
5. compares the digest of each verifier file, where it will run. **Nothing of the set has run before this;**
6. compares the approved product and version with the pin;
7. leaves the checkout, so that no `.npmrc` there counts, and fetches the archive with `npm pack`. Exactly one file must have come. No digest that the registry gives is read;
8. runs the [verifier](package-verification.md)'s `install` from the set, with the approved digest.

**The check** repeats steps 2 to 5 in a `package-check` folder that it makes anew, and runs the verifier's `check` on the prefix. It knows neither the pin nor anything an earlier step wrote. It reads the same commit as the install, which compared the pin. So the check's text alone would also take an approved set of another version. What a passed check still trusts is on [the workflow's page](workflow-publication.md#the-checks-of-the-cli).

#### The refusals of an approved release

One line on stderr, `refused: approved-release: <word>`, with at most the path of one of the seven files after it. It never repeats what a file holds. The first that fits:

| Word                                      | What it means, and what to do                                                                                                                                              |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `absent`                                  | The trusted commit has no set. [Take one in](release-approval.md#taking-a-set-in) by a reviewed change                                                                     |
| `pin`                                     | The set is for another version than the workflow installs, as between an update of the Kit and the set that fits it. Take in the set of the version that the workflow pins |
| `withdrawn`                               | The approval says so. Remove the set, and wait for an approved release                                                                                                     |
| `commit`                                  | Git cannot read the trusted commit, as when a job stopped before its checkout. The first failed step says more                                                             |
| `set-files`                               | A file is missing or too many, or is a link                                                                                                                                |
| `approval`                                | `approval.json` has another key, value or byte than its form allows, as after a formatter ran over it                                                                      |
| `verifier-commit`                         | The verifier's commit is the release's own                                                                                                                                 |
| `digest: expected.json`, `digest: <file>` | The file is not the approved one                                                                                                                                           |
| `expected-identity`                       | `expected.json` is not of a release, or is of another commit, product or tag than the approval                                                                             |
| `fetch`                                   | `npm pack` failed, or did not leave exactly one file                                                                                                                       |

The table starts with the three that a person will mostly meet. The text judges in another order: `commit`, `absent`, `set-files`, `approval`, `withdrawn`, `verifier-commit`, the digest of `expected.json`, `expected-identity`, the digests of the verifier files, `pin`, `fetch`. After these the verifier gives refusals of its own, with other words.

**Beside `release-approval.mjs check`** the text gives the same verdict, but for four things: it knows the pin; it cannot see whether the verifier's commit comes before the release's; it has no limit on a file's size; and it leaves the rest of the expected identity to the verifier. The tool gives one refusal another word: a product of another name is `approval-invalid` there.

### Approved snapshot

The snapshot folder holds `manifest.json` (a [Candidate manifest](candidate-manifest.md)), `cli.tgz` (its archive) and `verifier/`, a copy of five files at their repository paths: `scripts/verify-cli-package.mjs`, `scripts/cli-package-expected.schema.json`, `scripts/candidate-manifest.mjs`, `scripts/candidate-manifest.schema.json` and `cli/src/harness/custom/schema.mjs`. `scripts/cli-resolver.static.test.mjs` fails if that list differs from what the verifier and the builder import or read. The region, in order:

1. creates the empty prefix, and one folder each for the manifest, the archive and the verifier, under `$RUNNER_TEMP`;
2. reads each verifier file from the Git objects of `$TRUSTED_SHA`, never from the working tree, and stops unless its blob id is the one recorded in the region;
3. reads `manifest.json` and `cli.tgz` from the same Git objects;
4. runs the [verifier](package-verification.md)'s `install`, with `--expected-sha256` set to the admitted `manifest_sha256`.

The region relies on the step's `set -e`. Each of the 11 execution sites runs under `shell: bash` with `set -euo pipefail`. Any failure exits non-zero, so no later step that holds the model key starts. The 14 `record` steps set neither: with no `shell`, the runner starts them under `bash -e`. They never hold the snapshot text. The resolver never reads, hashes or compares the archive, and reads the manifest only to refuse it. A calling repository in another object format stops at step 2.

**A `null` verifier commit is accepted.** The verifier reports its own commit only when it runs from a clean checkout ([all conditions](package-verification.md#the-result-line)); the copy under `$RUNNER_TEMP` is not one, so it reports `null`. The blob ids in the region pin its files, and row 11 refuses self-verification.

**A candidate is based on the verifier commit.** `verifier_commit` must be a proper ancestor of the manifest's `subject.repository.commit`. When the verifier commit moves, the candidate is rebased onto it and built again.

**The check of a candidate,** in the four check regions, reads the five verifier files and `manifest.json` from the same Git objects into a `package-check` folder that it makes anew, compares the blob ids as the install does, and runs the verifier's `check` with the admitted digest. It never needs the archive.

**Before a qualification run,** the last step is `check` with the same options as `generate`: committed output does not notice that an admission has expired or was revoked.

### Held regions

In approved snapshot mode every region the admission does not name is **held**. Its text is:

```bash
echo "refused: region-held: <name>" >&2
exit 1
```

So in a calling repository a held site installs nothing, never falls back to the registry, and starts no later step that needs the CLI. To later jobs a held step is an ordinary install failure, and they report it as one. Only the install step's own line says "held".

**Two regions go together.** `implement-launch-cli` and `implement-verify-cli` belong to one run: the second checks the branch the first makes. An admission names both or neither (row 16).

**Records are always held.** The snapshot text reads Git objects at `TRUSTED_SHA`, and a `record` job has no checkout and gains none. Its install step keeps `continue-on-error`, so "Write the Run Record" says that no Run Record was kept, and the run does not fail. That line's cause is then not the real one, and a green `record` job shows nothing about its region. A snapshot for a job without a checkout needs work of its own.

**Evidence belongs to one region.** What a run shows for one region says nothing about another, even one of the same profile. A held region counts as not covered.

## Where snapshot output runs

Approved snapshot output is never merged. It is generated only on a ref of this repository made for one qualification. There, `check` without options, `scripts/cli-install-sites.static.test.mjs`, and workflow suites that read the install commands, such as `test_the_installs_are_the_reviews_own` in `scripts/plan-launcher-workflow-contract.test.py`, all fail, as intended. The region reads the snapshot folder from the Git objects at `TRUSTED_SHA`, so the commit it names must hold it; for the plan job that is the calling repository's default branch.

**In this repository, the ten sites with a `git-archive` form never reach their region**: that form ends the step first, when `KIT_REPOSITORY` is true. A run here is no evidence for an admitted or a held region of theirs. The Deep scan and the 14 `record` sites have no such form.

A qualification binds the workflow bytes it ran (ADR 0076 point 5). If they still hold the ordinary pin text, for example after a refused `generate`, the candidate path did not run.

## Candidate admission

A [Candidate admission](../../GLOSSARY.md#what-ships) is a file, schema `scripts/candidate-admission.schema.json`, with these keys and no other: `version` (`1`), `kind` (`"candidate-admission"`), `manifest_sha256`, `verifier_commit` (a full commit, named apart from the candidate), `regions` (sorted and unique), `approver` (a GitHub login), `expires` (`YYYY-MM-DDTHH:MM:SSZ`, a real moment) and `state` (`"admitted"` or `"revoked"`). It is in canonical bytes (`serialise`). The person who approves the manifest writes it and must not be its builder (ADR 0076 point 2); no tool here writes one. The caller passes the file and its SHA-256, taken from the approval. `regions` names the regions that take the candidate; every other region is held. It is evidence of approval, never authority to publish (ADR 0076 point 8). A published release's approval is the [Release approval](release-approval.md), not an admission; the accepted Publication record is the evidence it names.

`expires` is a UTC time, compared once with the clock of the machine that runs `generate` or `check`; no time appears in the output. The inventory's `expires` is a different thing: a Release line version at which an install-site exception lapses, compared with `cli/package.json`, and no clock is read.

A refusal writes nothing, prints no region, and never falls back to ordinary pin mode, another version, a registry `latest` or the last generated text.

## Markers

Markers are whole comment lines inside one step's `run: |` script, at the script's indentation:

```text
          # generated:cli-resolver:<name>
          # /generated:cli-resolver:<name>
```

`<name>` is lowercase words and hyphens. Every file is checked before any is written, only the text between markers is rewritten, every byte outside them stays, and a line that looks like a marker but is not one is refused, never skipped or repaired. A second `generate` writes nothing. `generate` overwrites whatever lies between the markers, so a closing marker moved down takes the `echo "bin=…"` and `--version` lines, and `test_the_installs_are_the_reviews_own` fails.

Each mode's template declares how many times each placeholder occurs; a different count, or output that still holds a placeholder, is refused. The rendered text may not hold a line below the marker's indentation or an empty line, a tab, a CR or a byte-order mark, `${{` ([ADR 0061](../adr/0061-rules-every-workflow-keeps-are-checked-once-from-one-table.md)), `secrets.`, `GITHUB_ENV`, `GITHUB_PATH`, `GITHUB_OUTPUT`, `GITHUB_STATE`, a line starting with `::` or `echo "::`, or a marker. No list proves what a script does: the templates stay hand-written code.

The generator never adds a step, a job or a checkout. A region in a job with no checkout holds only literal text in ordinary pin mode. In approved snapshot mode it is held, and an admission that names it is refused (rows 16 and 17).

## The refusals

The first check that fails gives the reason. Row 2 runs in ordinary pin mode only; rows 3 to 11, 16 and 17 in approved snapshot mode only. Row 15 runs in both, for every region, held ones included. A refusal prints `refused: <reason>: <detail>` and exits 1; the detail names a file, a region, a key or a digest, never an approver, a time or file contents.

| Order | Reason                | Refused when                                                                                                                                                                                                                                                                                                                    |
| ----- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `usage`               | an unknown command or option, or one given twice; a snapshot option without `--candidate`; `--admission` without `--admission-sha256`, or the reverse; a `--candidate` folder that does not match `^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*$` or has a `..` part                                                                     |
| 2     | `pin-source`          | `cli/package.json` is missing or not a JSON object; its `name` is not `@mnaimfaizy/agent-kit`; or its `version` does not match `PIN_VERSION` of `scripts/cli-install-sites.static.test.mjs`                                                                                                                                     |
| 3     | `admission-absent`    | `--candidate` is given with no `--admission`, or the file is missing or is not a regular file                                                                                                                                                                                                                                   |
| 4     | `admission-digest`    | `--admission-sha256` is not 64 lower-case hex characters, or not the SHA-256 of the file's bytes                                                                                                                                                                                                                                |
| 5     | `admission-invalid`   | the file is not valid against its schema or not in canonical bytes; `expires` does not name a real moment; `approver` does not match that suite's `LOGIN`; `regions` is not sorted and unique                                                                                                                                   |
| 6     | `admission-revoked`   | `state` is `"revoked"`                                                                                                                                                                                                                                                                                                          |
| 7     | `admission-stale`     | `expires` is at or before the clock                                                                                                                                                                                                                                                                                             |
| 8     | `snapshot`            | `manifest.json`, `cli.tgz` or a verifier file is missing; `verifier_commit` is not a commit in the repository; or a verifier file's blob differs from that path's blob at `verifier_commit`                                                                                                                                     |
| 9     | `admission-mismatch`  | `manifest_sha256` is not the SHA-256 of the snapshot's `manifest.json`                                                                                                                                                                                                                                                          |
| 10    | `manifest-invalid`    | `manifest.json` fails `manifestProblem`, or is not its own canonical bytes                                                                                                                                                                                                                                                      |
| 11    | `self-verification`   | `verifier_commit` is not a proper ancestor of the manifest's `subject.repository.commit`: they are equal; the candidate is an ancestor of `verifier_commit`; the histories are unrelated or have diverged; or the repository cannot answer (the candidate commit is missing, the clone is shallow, or a grafts file is present) |
| 12    | `region-markers`      | a malformed marker; a region opened inside another; a closing marker with no opening one, or the reverse; a name used twice anywhere; a CR or a byte-order mark in a file that holds a marker                                                                                                                                   |
| 13    | `region-inventory`    | a form or a check that the inventory puts on the resolver has no region, a region is one the inventory does not name, one name stands there twice, or its `checks` are not a list of entries with a `key` and a `resolver`                                                                                                      |
| 14    | `region-misplaced`    | the two markers are not inside the `run` script of the step the inventory's key names, at its indentation: the step's own `run` key, as `parseYamlSubset` also reads it, never a `run` key nested under another of its keys                                                                                                     |
| 15    | `region-profile`      | the `profile` of the region's site is missing, not text, unknown, or has no template (`publisher` and `internal`), or none for the site's form; or a check's job does not have exactly one install site on the resolver, or one with no check's text                                                                            |
| 16    | `admission-scope`     | `regions` names a region that does not exist, one whose profile has no snapshot text (an operational record region), one of `implement-launch-cli` and `implement-verify-cli` without the other, or some but not all of the six regions of `security-confidential-reusable.yml`                                                 |
| 17    | `no-trusted-checkout` | an admitted region's job has no `actions/checkout` step before the region's step, or neither the step's `env` nor the job's sets `TRUSTED_SHA` (presence only: the blob ids and manifest digest pin the content). A held region is not checked                                                                                  |
| 18    | `template-invalid`    | the rendered text breaks a template rule                                                                                                                                                                                                                                                                                        |

The job's `env` counts for row 17 because two sites set `TRUSTED_SHA` there: `launch` in `agent-resolve-conflicts-reusable.yml` and in `agent-review-response-reusable.yml`.

Snapshot files and their folders must be real files and folders, not links.

## The sites, and why

A site is reached when a workflow of this repository, or a reusable workflow or blueprint the tag ships, can start its step. All 27 workflow pins are reached, two of them only through [a workflow that no Caller uses](workflow-publication.md#the-workflow). Each has one region, whose name is used once in the repository, so that an admission names exactly one site or check.

**Execution**, 12 sites in `.github/workflows/`, step `cli`:

| File                                   | Job              | Region                            |
| -------------------------------------- | ---------------- | --------------------------------- |
| `agent-plan-reusable.yml`              | `plan`           | `plan-cli`                        |
| `agent-implement-reusable.yml`         | `launch`         | `implement-launch-cli`            |
| `agent-implement-reusable.yml`         | `verify`         | `implement-verify-cli`            |
| `agent-implement-reusable.yml`         | `recovery-plan`  | `implement-recovery-cli`          |
| `agent-resolve-conflicts-reusable.yml` | `launch`         | `resolve-conflicts-cli`           |
| `agent-review-response-reusable.yml`   | `launch`         | `review-response-cli`             |
| `agent-review-reusable.yml`            | `review`         | `review-cli`                      |
| `factory-ci-repair-reusable.yml`       | `repair`         | `factory-ci-repair-cli`           |
| `factory-resolve-reusable.yml`         | `resolve`        | `factory-resolve-cli`             |
| `security-audit-reusable.yml`          | `security_audit` | `security-audit-cli`              |
| `deep-scan-reusable.yml`               | `deep_scan`      | `deep-scan-cli`                   |
| `security-confidential-reusable.yml`   | `audit`          | `security-confidential-audit-cli` |

Each job has a checkout before the step, and the step's or the job's `env` sets `TRUSTED_SHA`.

**Confidential publisher**, one site: job `publish`, step `cli`, in `security-confidential-reusable.yml`, with the region `security-confidential-publish-cli`.

**Checks**, four in the same file, two in each of the jobs `audit` and `publish`: the steps `before` and `after`, with the regions `security-confidential-audit-before`, `-audit-after`, `-publish-before` and `-publish-after`. They install nothing, so they are no sites: the inventory lists them under `checks`, each with its `key` and its `resolver`. **An admission names all six regions of that file or none of them,** so that no job checks a candidate against a release.

**Operational records**, 14 sites, job `record`, step "Install the pinned CLI", in `factory-<stage>.yml` for the stages `build`, `ci-repair`, `plan`, `qa`, `resolve`, `review` and `security`. The region is `record-<stage>` in `.github/workflows/` and `example-record-<stage>` in `examples/factory/`. A `record` job has no checkout, `statuses: read` alone, and `continue-on-error` on the install step.

At each site that was there before the resolver, the change is two marker lines around the pin lines. The Deep scan also gains the template's `cd "$RUNNER_TEMP"` and an `env` on the step with `TRUSTED_SHA: ${{ github.sha }}`, which its snapshot text needs. Its other lines stay. Four suites compare install scripts between sites whose region names differ, so they leave out the marker lines and stay as strict otherwise: `scripts/implement-launcher-workflow-contract.test.py` (`verify` against `launch`), `scripts/factory-record-workflow-contract.test.py` (each example's `record` job against its copy, for all seven stages), and `scripts/factory-qa-workflow-contract.test.py` and `scripts/factory-security-workflow-contract.test.py` (the whole Caller against the blueprint). `commands` in `scripts/plan-launcher-workflow-contract.test.py` drops comment lines, so `test_the_installs_are_the_reviews_own` still passes.

In `scripts/cli-install-sites.json` each site's `registry-pin` form carries `"resolver": "<region>"`, and so does the form `approved-fetch` of the two confidential sites. That form is two lines, whole: the pin, and the one `npm pack` that takes it. Two identity forms stay exceptions, with their owner and expiry:

- **The `git-archive` form** of the ten execution sites that have one, with the reason "the git-archive form is not on the resolver yet". Only this repository's own runs reach it, and its equivalence to the archive is open in ADR 0076.
- **`registry-exec` in `scripts/factory-live-run-wizard.sh`**, with the reason "a maintainer's wizard no workflow starts; its version is the tag it tests".

The Deep scan and the 14 record sites have `exception: none`, with the reason "its one identity form, the pin, is on the resolver". So have the two sites of `security-confidential-reusable.yml`, whose form is the fetch of an approved release. The other nine sites (`publish-cli.yml` and eight internal ones) obtain no package identity.

The inventory suite asks for an exception only when an identity form has no `resolver`. A form with `resolver` must lie inside the region of that name, and the region must hold its profile's ordinary pin text for the version in `cli/package.json`. In a workflow site, an identity form other than `git-archive` with no `resolver` fails as "not on the resolver", even with an exception. The lines of a check region are accounted for only while it holds exactly the resolver's text. The suite also asks that a check's step is given no secret and no job token, comes after the install, and that the first check of a job has no condition and the last one is its last step, with `always()`. The suite's report prints, for each form on the resolver, the site, profile, region and `name@version`.

**Consumers.** `init --factory` copies the marker lines with a Factory Caller, as plain comments that nothing in a Consumer's repository reads. `upgrade` moves the two kinds of pin and no other byte, and `doctor` reads the pins alone, with or without the markers. Nothing under `cli/` reads them.

## Where the text places credentials

For each job that holds an install region, the inventory suite checks the workflow's text ("the region's step" is the install's):

- the region's step, the workflow's `env`, and the job's `env`, `container` and `services` are given no secret and no job token (`credential in the install`, `credential in the job`);
- every step given a model secret, and every step that runs the installed CLI, comes after the region's step (`model secret before the install`, `run before the install`);
- every checkout before the region's step sets `persist-credentials: false` (`checkout keeps credentials`);
- in a job whose token is write-capable, any other action before the region's step fails until the suite says whether it takes the token (`action may take the token`);
- each earlier step given another secret, or a write-capable job token, has an entry on `CREDENTIAL_LIST` in the suite (`credential not listed`). An entry names the file, the job, the step, and each credential with the place it is given. An entry that no longer matches fails (`credential entry stale`), and so do two earlier steps of one job with the same name (`step name repeated`).

A step is named by its `id`, else its `name`, else its place and action, such as `step 1, actions/checkout`. The list holds 20 entries, in five jobs: `plan` 4, `recovery-plan` 2, `review` 6, `security_audit` 7 and `deep_scan` 1. Secret names are kept as written.

**Records stay isolated.** All 14 `record` jobs have no checkout, exactly `statuses: read`, `continue-on-error` on the install step, and `AGENT_KIT_RECORDS_TOKEN` in "Write the Run Record" alone (`record not isolated`).

The words, as `scripts/workflow-credentials.mjs` reads them:

- **Given a secret**: an expression refers to the `secrets` context in any form and any case, such as `secrets.x`, `secrets['x']` or `toJSON(secrets)`. Only a comparison of one named secret with `''` does not count. In a step, `env`, `with` and `run` are read.
- **A model secret**: its name, in any case, is in `CREDENTIAL_VARS` (`cli/src/deep-scan/credential-names.mjs`), or ends in `_` and such a name. A reference that names no single secret counts as one.
- **Given the job token**: an expression refers to `github.token` or `github['token']`, passes the whole `github` context, or reads `github` by a key that is not a literal; or the step uses `actions/checkout` or `actions/setup-node`, which take the token by default.
- **Write-capable**: the job's `permissions`, or the workflow's where the job has none, hold a `write`, are `write-all`, are an expression, or neither is set.

**A form the reader cannot read fails** (`credential unreadable`). `parseYamlSubset` resolves no YAML anchor, alias, merge key or tag, and drops some values it cannot read. So the check fails on any of these outside a block scalar: an open `${{`; an anchor, alias, merge key or tag; a `\x`, `\u` or `\U` escape in a double-quoted value; and a count of `${{` in the text outside comments that differs from the count in the parsed values. A step that is not a mapping fails too. Keys are not read for credentials, so a `${{` in a key fails by the count.

The checks read text. They do not see a secret that reaches a step through an input, an output, a file or `GITHUB_ENV`, what an action does with its inputs, a secret in a step key other than `env`, `with` and `run` (such as `if` or `working-directory`), or a token that `actions/checkout` or `actions/setup-node` stop taking by default. `secrets.GITHUB_TOKEN` counts as a secret, not as the job token, so it needs an entry in any job. In a read-only job another action before the install passes. A job with `id-token: write` gives every step, the region's included, the means to ask for an OIDC token, with no expression in the text; the checks do not see it. No job that holds a region has that permission today. The suite does not show the order of ADR 0076 point 6 for any job; that is decided with a region's qualification.

## The install rules for a publication job

A **confidential publisher** is a workflow site whose job runs `agent-kit security publish` from its install. The inventory suite tests for this profile before any other. There is one, the `publish` job of `security-confidential-reusable.yml`; what it does is on [its own page](workflow-publication.md#what-publish-does).

`publisherJobProblems(text, jobId, checkRegions)` in `scripts/publisher-job.mjs` takes the workflow's text, the job's id and the names of the regions that the inventory lists under `checks`, and returns each rule the job breaks, as `{ rule, message }`. It reads the text with the same reading check as above, so an unreadable form is a problem of its own. The inventory suite calls it for every site with the profile, and each broken rule fails as `publisher job rule <n>`.

1. The job runs the installed CLI once, as `security publish`: from one `env` value of the install step's `bin` output, read nowhere else in the step. A step that runs the [verifier](package-verification.md)'s `check` and nothing else is no run of the CLI. The form accepted is `node "$RUNNER_TEMP/…/scripts/verify-cli-package.mjs" check` with `--expected`, `--expected-sha256` and `--prefix`, each once, in any order, each with one quoted value: `--expected` and `--prefix` a path under `$RUNNER_TEMP`, and `--expected-sha256` 64 lower-case hex digits or one shell variable. The verifier's path may not name the CLI. Any other form that names the CLI is a use. A step's `name`, `id` and `uses` run nothing and are not searched for the CLI's name, but every other string of the step is, so a policy path that names `agent-kit` fails. In the publish step's `run`, every whole-word use of the `env` key counts as a read of the path, such as `printenv AGENT_KIT` or `${!n}` after `n=AGENT_KIT`. Three texts that name the CLI are accepted, each in exactly this form, and the first two only once:
   - in the publish step, right after `security publish`: `--policy-file "$GITHUB_WORKSPACE/.github/agent-kit/reporting-policy.json"`;
   - in the step with the id `facts`, alone on its line: `git show "$TRUSTED_SHA:.github/agent-kit/reporting-policy.json" > "$RUNNER_TEMP/admitted-policy.json"`;
   - in the install step, alone on its line: `"$prefix/bin/agent-kit" --version > "$RUNNER_TEMP/kit-version"`.
2. Its first step is `actions/checkout` with `ref: ${{ github.event.repository.default_branch }}`, no `repository`, and `persist-credentials: false`.
3. Its install step holds a Resolver region of its own and no `git-archive` form, and the step's own `env` sets `TRUSTED_SHA`. It is the first step with a region, and that region is no check: neither listed as one nor with a check's text. Each later one is a check that the inventory lists: `set -euo pipefail`, then one region that holds exactly a check's text of the resolver (of a release, of a candidate, or held), then at most the line `echo "checked=true" >> "$GITHUB_OUTPUT"`. Continued lines are joined before the search for `git … archive`.
4. No step up to and including the install step, nor the workflow's `env`, nor the job's `env`, `container` or `services`, is given a secret, and the job token is not write-capable. A step that mints an App token is given a secret, so it comes later.
5. `AGENT_KIT_REPORTING_TOKEN` and `AGENT_KIT_TRANSFER_IDENTITIES` are in the publish step's `env` alone, and that step is given no Factory credential name ([the publisher's step 2](confidential-publisher.md)), in any case, from its own keys or through the workflow's `env`, the job's `env` or its `container`'s `env`, and not the job token, from its own keys or through the workflow's `env` or the job's `env`, `container` or `services`. Each secret those two names read is referred to nowhere else in the workflow, in any case or form, another key of the publish step's own `env` included. One declaration is accepted: the key `AGENT_KIT_TRANSFER_IDENTITIES` under `on.workflow_call.secrets`, once, with `required: false`.
6. Neither the job nor its install, check or publish step sets `continue-on-error`, to any value, and no step given a secret has an `if:` with `always()`, `failure()` or `cancelled()`, in any case.

These rules read text, as rule 5's checks do. They do not see:

- an `if:` on the checkout or install step;
- a Factory credential name that the publish step's own `run`, or an earlier `GITHUB_ENV` write, sets (the publisher's step 2 refuses it at run time);
- a path to the CLI spelled with a glob or built at run time;
- a publisher credential that another step reads through a step output, such as the minted token, or that another job reads with no single name, such as `toJSON(secrets)`;
- a `run` that ignores the publish command's exit status, such as `|| true`.

They do not show that a platform keeps these things apart (ADR 0075, "Open mechanisms"). They also do not ask that a check is there: the confidential workflow's own suite holds that. An ordinary pin of any other site stays unverified until its region checks the package against an approved identity (ADR 0076 point 6).

## What stays unproven

- Who wrote the admission, or whether file and digest came from one person; whether the approver built the manifest (`approver` is unchecked text, and nothing records the builder); whether a newer copy revokes it.
- That `verifier_commit` is a protected revision, beyond row 11's ancestry: an unreviewed earlier commit on the candidate's own branch passes it.
- Expiry and revocation are tested only when `generate` or `check` runs, on that machine's clock: committed output keeps running until `check` runs again. Authentication waits on ADR 0076's open mechanism for records in transit.
- Whether a GitHub runner's `$RUNNER_TEMP` and checkout meet the verifier's prefix and Git-object needs is not documented, and is left for a later check on the platform.
- Neither text of an approved release has run on a runner, and no real approval exists. The suites use a made-up release and a stand-in for the registry.
- No snapshot output has run on a runner, at any site, or with a `runner` a caller chooses. The suites run regions under `bash` on fixtures alone.
- A `record` region is always held, and a green `record` job shows nothing about it.
- In this repository the ten sites with a `git-archive` form end the step before their region.
- The credential and publication rules read text, within the limits above.

## The suites

- `scripts/cli-resolver.test.mjs` (unit): `render` with every template rule and a hostile template for each, placeholder counts, the records and held texts, the profile map, `rewrite` and the marker rules.
- `scripts/cli-resolver.static.test.mjs`: the admission schema, the resolver's imports, its single environment read, its `git` environment and subcommands, the one clock read, the two copied patterns, the five verifier files, and that nothing under `cli/` imports it.
- `scripts/cli-resolver-pin.int.test.mjs`: ordinary pin mode on this tree and on copies of it: each of the 31 regions at its place, job and profile, a version moved by `bump_pins` at all 27 pins, a pin left behind, a list of `checks` that is not whole, row 15, and each refusal it can reach, with every file unchanged.
- `scripts/cli-resolver-snapshot.int.test.mjs`: approved snapshot mode on a copy with a made-up history: admissions of `plan-cli` alone, of the two implement regions, of the six confidential ones and of the 11 other execution regions, and each admission of only some of the six, with every other region held; each admission state, each snapshot and ancestry refusal (a shallow clone included), rows 16 to 18, the table's order, and that `check` without options and the plan workflow's install contract then fail.
- `scripts/cli-resolver-install.int.test.mjs`: each of the 25 ordinary install scripts under `bash` with a stand-in `npm`; the snapshot region with a candidate the builder made and the real verifier; a held execution region, which exits 1 before a stand-in for `launch` reads a dummy credential; and a held `record` job, which ends with the "no Run Record was kept" line and a status of 0.
- `scripts/security-confidential-package*.int.test.mjs`: the six regions of the confidential workflow as written, [listed on its page](workflow-publication.md#tests).
- `scripts/cli-install-sites.static.test.mjs`: the inventory, the regions' profile text, and where each region's job places credentials, with a fixture that breaks each statement.
- `scripts/publisher-job.test.mjs`: `publisherJobProblems` on a fixture job that keeps the six rules, a fixture that breaks each clause alone, and the accepted texts with their near misses.
- `scripts/factory-callers-resolver.int.test.mjs`: `init --factory`, `upgrade` and `doctor` with the real blueprints and their marker lines.
- `scripts/cli-resolver-fixtures.mjs` holds their shared fixtures. Each expected region text is written by hand in the suites, never taken from the templates.
