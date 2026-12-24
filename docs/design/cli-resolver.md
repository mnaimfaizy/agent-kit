# The CLI resolver

**One site, maintainer tooling.** `scripts/cli-resolver.mjs` writes and checks every [Resolver region](../../GLOSSARY.md#what-ships): a marked part of a workflow step's script whose text the resolver writes, while the rest of the file stays hand-written. Each run produces one identity and writes it into every region, so an install site carries the resolver's generated output and no hand-written identity ([ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 1). Today one site is on it: the step `cli` of job `plan` in `.github/workflows/agent-plan-reusable.yml`. No workflow runs the resolver: its output is committed as readable text. It is outside the CLI archive and every Kit-owned path, and `init`, `upgrade` and `doctor` neither call nor import it.

## The commands

```bash
node scripts/cli-resolver.mjs generate
node scripts/cli-resolver.mjs check
node scripts/cli-resolver.mjs generate --candidate <dir> --admission <file> --admission-sha256 <hex>
node scripts/cli-resolver.mjs check --candidate <dir> --admission <file> --admission-sha256 <hex>
```

`generate` writes every region and prints one line per region, `written` or `unchanged`. `check` writes nothing, prints `<region>: ok`, and exits 1 with `refused: region-drift: <regions>` when a region differs from what `generate` would write. Only the command line chooses the mode:

| Mode              | Inputs                                                                                             | The one identity                                                                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ordinary pin      | `name` and `version` in `cli/package.json`                                                         | `{ mode: "pin", name, version }`                                                                                                                             |
| Approved snapshot | `--candidate <dir>`, relative to the repository root, and the Candidate admission with its SHA-256 | `{ mode: "candidate", manifest_sha256, verifier_commit, verifier_blobs }`: the admission's two values, and each verifier file's blob id at `verifier_commit` |

The approved snapshot identity also carries the `--candidate` folder, since the region reads the snapshot from that path at the trusted commit.

The resolver reads tracked `.yml` and `.yaml` files (`git ls-files`) for markers, `cli/package.json` and `scripts/cli-install-sites.json`. It uses Node built-ins and only `parseYamlSubset`, `manifestProblem`, `serialise` and `problems`. It reads no environment variable but `PATH`, and runs `git` as the verifier does, with replacement objects off: from the absolute entries of `PATH`, with `PATH` and an empty `HOME` alone, `--no-replace-objects` and `-c core.fsmonitor=false`, and only to read (`ls-files`, `rev-parse`, `cat-file`, `hash-object` without `-w`, `merge-base`).

### Ordinary pin

The region holds today's three lines, byte for byte: `cd "$RUNNER_TEMP"`, the `npm install` line and the quoted package spec. `bump_pins` in `scripts/release.py` moves `cli/package.json` and the pin together and leaves `scripts/` alone, so `check` passes after a release bump. This mode verifies nothing: that needs an accepted Publication record (ADR 0076 point 6), which nothing produces yet.

### Approved snapshot

The snapshot folder holds `manifest.json` (a [Candidate manifest](candidate-manifest.md)), `cli.tgz` (its archive) and `verifier/`, a copy of five files at their repository paths: `scripts/verify-cli-package.mjs`, `scripts/cli-package-expected.schema.json`, `scripts/candidate-manifest.mjs`, `scripts/candidate-manifest.schema.json` and `cli/src/harness/custom/schema.mjs`. `scripts/cli-resolver.static.test.mjs` fails if that list differs from what the verifier and the builder import or read. The region, in order:

1. creates the empty prefix, and one folder each for the manifest, the archive and the verifier, under `$RUNNER_TEMP`;
2. reads each verifier file from the Git objects of `$TRUSTED_SHA`, never from the working tree, and stops unless its blob id is the one recorded in the region;
3. reads `manifest.json` and `cli.tgz` from the same Git objects;
4. runs the [verifier](package-verification.md)'s `install`, with `--expected-sha256` set to the admitted `manifest_sha256`.

The region relies on the step's `set -e`: every site on the resolver runs under `shell: bash` with `set -euo pipefail`. Any failure exits non-zero, so `launch`, which holds the model key, does not start. The resolver never reads, hashes or compares the archive, and reads the manifest only to refuse it. A calling repository in another object format stops at step 2.

**A `null` verifier commit is accepted.** The verifier reports its own commit only when it runs from a clean checkout; the copy under `$RUNNER_TEMP` is not one, so it reports `null`. The blob ids in the region pin its files, and row 11 refuses self-verification.

**A candidate is based on the verifier commit.** `verifier_commit` must be a proper ancestor of the manifest's `subject.repository.commit`. When the verifier commit moves, the candidate is rebased onto it and built again.

## Where snapshot output runs

Approved snapshot output is never merged. It is generated only on a ref of this repository made for one qualification. There, `check` without options, `scripts/cli-install-sites.static.test.mjs` and `test_the_installs_are_the_reviews_own` in `scripts/plan-launcher-workflow-contract.test.py` all fail, as intended. The calling repository must hold the same snapshot folder at its default branch, which the plan job checks out. In this repository the region is never reached: the `KIT_REPOSITORY` branch exits first.

A qualification binds the workflow bytes it ran (ADR 0076 point 5). If they still hold the ordinary pin text, for example after a refused `generate`, the candidate path did not run.

## Candidate admission

A [Candidate admission](../../GLOSSARY.md#what-ships) is a file, schema `scripts/candidate-admission.schema.json`, with these keys and no other: `version` (`1`), `kind` (`"candidate-admission"`), `manifest_sha256`, `verifier_commit` (a full commit, named apart from the candidate), `regions` (sorted and unique), `approver` (a GitHub login), `expires` (`YYYY-MM-DDTHH:MM:SSZ`, a real moment) and `state` (`"admitted"` or `"revoked"`). It is in canonical bytes (`serialise`). The person who approves the manifest writes it and must not be its builder (ADR 0076 point 2); no tool here writes one. The caller passes the file and its SHA-256, taken from the approval. It is evidence of approval, never authority to publish (ADR 0076 point 8). A published release's approval is the accepted Publication record, not an admission.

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

The generator never adds a step, a job or a checkout. A region in a job with no checkout holds only literal text in ordinary pin mode, and is refused in approved snapshot mode.

## The refusals

The first check that fails gives the reason. Row 2 runs in ordinary pin mode only; rows 3 to 11, 15 and 16 in approved snapshot mode only. A refusal prints `refused: <reason>: <detail>` and exits 1; the detail names a file, a region, a key or a digest, never an approver, a time or file contents.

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
| 13    | `region-inventory`    | a form the inventory puts on the resolver has no region, or a region is one the inventory does not name                                                                                                                                                                                                                         |
| 14    | `region-misplaced`    | the two markers are not inside the `run` script of the step the inventory's key names, at its indentation: the step's own `run` key, as `parseYamlSubset` also reads it, never a `run` key nested under another of its keys                                                                                                     |
| 15    | `admission-scope`     | a region is not in the admission's `regions`, or `regions` names a region that does not exist                                                                                                                                                                                                                                   |
| 16    | `no-trusted-checkout` | the job has no `actions/checkout` step before the region's step, or the step's `env` sets no `TRUSTED_SHA` (presence only: the blob ids and manifest digest pin the content)                                                                                                                                                    |
| 17    | `template-invalid`    | the rendered text breaks a template rule                                                                                                                                                                                                                                                                                        |

Snapshot files and their folders must be real files and folders, not links.

## The site, and why

The site is an execution site like all 11 in reusable workflows: a checkout, `TRUSTED_SHA` from step `path`, the model key in the later `launch`, `contents: read` and `issues: write`, and no release, publish or delivery path. What changes there is two marker lines around the three pin lines. `commands` in `scripts/plan-launcher-workflow-contract.test.py` drops comment lines, so `test_the_installs_are_the_reviews_own` still passes.

In `scripts/cli-install-sites.json` the site's `registry-pin` form carries `"resolver": "plan-cli"`. Its `git-archive` form is still a hand-written identity in this repository's own runs, so the site keeps its exception. The inventory suite asks for an exception only when an identity form has no `resolver`; a form with `resolver` must lie inside the region of that name, and the region must hold what `check` writes in ordinary pin mode.

## What stays unproven

- Who wrote the admission, or whether file and digest came from one person; whether the approver built the manifest (`approver` is unchecked text, and nothing records the builder); whether a newer copy revokes it.
- That `verifier_commit` is a protected revision, beyond row 11's ancestry: an unreviewed earlier commit on the candidate's own branch passes it.
- Expiry and revocation are tested only when `generate` or `check` runs, on that machine's clock: committed output keeps running until `check` runs again. Authentication waits on ADR 0076's open mechanism for records in transit.
- Whether a GitHub runner's `$RUNNER_TEMP` and checkout meet the verifier's prefix and Git-object needs is not documented, and is left for a later check on the platform.

## The suites

- `scripts/cli-resolver.test.mjs` (unit): `render` with every template rule and a hostile template for each, placeholder counts, `rewrite` and the marker rules.
- `scripts/cli-resolver.static.test.mjs`: the admission schema, the resolver's imports, its single environment read, its `git` environment and subcommands, the one clock read, the two copied patterns, the five verifier files, and that nothing under `cli/` imports it.
- `scripts/cli-resolver-pin.int.test.mjs`: ordinary pin mode on this tree and on copies of it, and each refusal it can reach, with every file unchanged.
- `scripts/cli-resolver-snapshot.int.test.mjs`: approved snapshot mode on a copy with a made-up history: each admission state, each snapshot and ancestry refusal (a shallow clone included), the table's order, and that `check` without options and the plan workflow's install contract then fail.
- `scripts/cli-resolver-install.int.test.mjs`: the snapshot region under `bash` with a candidate the builder made and the real verifier; a stand-in for `launch` reads a dummy credential only after it exits 0.
- `scripts/cli-resolver-fixtures.mjs` holds their shared fixtures. Each expected region text is written by hand in the suites, never taken from the templates.
