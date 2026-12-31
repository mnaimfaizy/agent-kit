# Binding a local run to an approved CLI package

**Built, not wired.** `scripts/bind-cli-package.mjs` installs one approved CLI package into a fixed location, checks it with the [package verifier](package-verification.md) right before and right after each run, and starts the CLI from it without `PATH`. It is the caller's part that the verifier leaves open: what holds the prefix between `check` and use, and `PATH` after verification ([ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 6). **Nothing calls it yet.** No Consumer command, workflow, Caller or install site changes, and neither does `scripts/verify-cli-package.mjs`. The terms are in the [glossary](../../GLOSSARY.md#what-ships).

It uses Node built-ins only and runs from a checkout of this repository, never from the package under check. From that checkout it imports:

- `execute`, `checkPrefixPermissions`, `readExpected` and `Refusal` from `scripts/verify-cli-package.mjs`;
- `serialise` from `scripts/candidate-manifest.mjs`;
- `checkConsumer` from `scripts/consumer-compatibility.mjs`.

The comparison with the Consumer is a module of its own, which the [host tool](host-package.md) uses too. It starts no process: its caller gives it the function that runs `git`. From the CLI it imports `parseKitOwnedManifest` (`cli/src/kit-owned-paths.mjs`), `findKitPins` (`cli/src/callers.mjs`), `checkPins` (`cli/src/checks/pins.mjs`), `cliPinsOf` (`cli/src/factory/doctor/files.mjs`) and `versionForTag` (`cli/src/tags.mjs`).

The verifier does not export its `PATH` search, its child environment or its working-tree walk. So the script keeps copies of `TEMP_ROOT`, `SEARCH`, `SEARCH_PATH`, `childEnv`, `onPath` and `inWorkingTree`, and of the verifier's option loop. `scripts/bind-cli-package.static.test.mjs` fails unless each copy equals the verifier's own text.

## The approved location

- **The store** is the absolute folder `--store` names. It has no default and is never read from a variable. It is a real folder, with no link at it or above it, outside any Git working tree, and it passes `checkPrefixPermissions`: the running user owns it, nobody else can write it, and no other user can replace a folder above it.
- **The approved location** is `<store>/<expected-sha256>`: one real folder per expected identity, named by the SHA-256 of the expected file. `prepare` makes it with mode `0700`.
- **Who makes it.** A person or a service unit runs `prepare` from a checkout of this repository at a reviewed revision named apart from the package (ADR 0076 point 6). The CLI and `npx` never make or choose it.
- **What shows it is the approved one** is the verifier's `check`, by content. A folder name or a version string proves nothing.

## The commands

```bash
node scripts/bind-cli-package.mjs prepare --expected <file> --expected-sha256 <hex> --archive <file> --store <dir>
node scripts/bind-cli-package.mjs run --use qualification|recovery --expected <file> --expected-sha256 <hex> --verifier-commit <sha> --store <dir> --consumer <dir> --consumer-commit <sha> --record <file> -- <agent-kit arguments>
node scripts/bind-cli-package.mjs discard --expected-sha256 <hex> --store <dir>
```

Options take the verifier's forms: each is given once, as `--name value` or `--name=value`, and none may be empty. `run` needs `--`, and the other two refuse it. A refusal prints `refused: <reason>: <detail>` on stderr and exits `1`. The detail names an option, a path or a key, never file contents or an environment value.

Every command first refuses `usage` for a platform other than Linux, an `--expected-sha256` that is not 64 lower-case hex characters (it names a folder), and a `--store`, `--consumer` or `--record` that is not absolute. All this comes before anything is read or made.

### `prepare`

1. The store: a link at it or above it refuses `location-link`; absent, not a folder or inside a Git working tree, `usage`; then `checkPrefixPermissions`, which refuses `prefix-permissions`.
2. One `mkdir` of the location, not recursive, with mode `0700`. `EEXIST` refuses `location-exists` and removes nothing, so of two `prepare` at once one wins and the other leaves the winner's folder as it is.
3. The verifier's `install` into it. On success `prepare` prints the verifier's result line.
4. On any failure after the `mkdir`, `prepare` removes the folder it made, and only it: the folder is known by its device and inode, so a folder or a link that has taken its name since is left alone, and so is a link's target.

### `discard`

It removes `<store>/<expected-sha256>` only when that is a real folder in a real store, and prints nothing. A link at the store, above it or at the location refuses `location-link`, and an absent location or one that is not a folder refuses `location-missing`. A link inside the location is removed as a link; its target is never followed.

### `run`

`run` stops at the first failure. **No package code runs before step 7**: steps 2 to 6 read files and Git objects and start only the verifier's tools and `git`.

1. **Arguments, environment, record.** `usage`: any rule above, a `--use` other than `qualification` or `recovery`, or a `--verifier-commit` or `--consumer-commit` that is not a full object id. Then `environment` when `NODE_OPTIONS` is set, even empty: it has already reached this script's own Node. Then `--record`: its folder must exist and lie outside any Git working tree, and the file is created empty with `wx` and mode `0600`, so an existing file refuses. A failure there refuses `usage`. Up to here a refusal writes no record.
2. **The location.** `location-missing` when the store or the location is absent or not a folder, and `location-link` when either is a link or a link is above the store. Then the store's `checkPrefixPermissions` (`prefix-permissions`).
3. **The check.** The verifier's `check` on the location. A verifier refusal passes through with its own reason. Any other error gives `check-error`.
4. **The expected file and the verifier.** The file is read again with `readExpected`, then once more for `tag` and `repository`, which the result line does not carry; both reads must have SHA-256 `--expected-sha256` (otherwise `expected-identity`). Then the result line's verifier: a `null` commit, which a sparse checkout also gives, refuses `verifier-unknown`, `from_expected: true` refuses `self-verification`, and any commit other than `--verifier-commit` refuses `verifier-not-approved`. That commit speaks for the files the verifier loads, not for this script and what else it loads.
5. **The kind.** A `kind` other than `release` refuses `kind-not-supported`.
6. **Consumer compatibility**, below.
7. **The start.** No `agent-kit` command in the result line, or a target outside the package root, gives `start-failed`. Then `run` writes `started` and starts `process.execPath`, which the verifier showed is the `node` it found, on the target of the `agent-kit` command, with the arguments after `--`, in `--consumer`, with no shell and with its own environment. A failed spawn gives `start-failed`.
8. **After use.** Once the CLI exits, `check` runs again. Its line must equal the first, byte for byte. A difference, a refusal or any other error gives `changed-after-use`, with `after: null` when no line came.

The record is opened once, and every write goes through that descriptor: it is emptied, then written whole. So a `run` killed before it ends leaves the record empty or `started`, never `ran`; a write the kill interrupts leaves it empty. A write that comes out short, on a full disk or past a file-size limit, stops `run` with an error, and the part it wrote does not parse.

## The three uses

A CLI started any way but `run` is **ordinary** use, and nothing about it changes. Unattended qualification is `run --use qualification`. Controlled recovery under [ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 4 (not CI recovery) is `run --use recovery`, also for a person at a terminal. Both get steps 2 to 6 before the start and step 8 after it.

`--use` is a label the caller chooses. It is recorded, grants nothing, and is checked the same either way. The CLI cannot tell how it was started, so only whoever holds the credential can enforce a bound use. Later work makes `run` the only thing that hands over a reporting credential, a qualification session or recovery authority, after step 6, and never takes a record or a `use` value as authority (ADR 0075 points 4 and 5 keep how each is authorised). Whether a recovery can read the original delivery stays the delivery code's check (`version-unsupported`, [the audit delivery](audit-delivery.md)).

## Consumer compatibility

`run` reads only Git objects, never a working tree, and never fetches. Replace refs are not applied, so every id names its own content. `git` is found once in the absolute entries of `PATH`, and runs with `-c core.fsmonitor=false`, `--no-replace-objects`, `--literal-pathspecs` and the verifier's child environment: `PATH` and an empty `HOME` in a fresh folder under `/tmp`, removed afterwards. Its only subcommands are `rev-parse`, `cat-file`, `ls-tree` and `config`, none of which runs a filter. It checks, in this order:

1. **The clone.** `--consumer` must be the top folder of a clone (`consumer-incompatible`). A partial clone, either the Consumer's or this checkout, is refused (`consumer-incompatible`, `release-commit-missing`): git fetches a missing object from a promisor remote on demand, and the git environment, held equal to the verifier's, cannot carry the switch that stops it.
2. **Formats.** The Consumer clone, this checkout and `repository.object_format` must name one object format, or `object-format-differs`. `repository.commit` must be present in this checkout with tree `repository.tree`, or `release-commit-missing`.
3. **The Consumer's commit.** `git cat-file -e <id>^{commit}` must accept `--consumer-commit` in the clone, or `consumer-incompatible`.
4. **Kit-owned trees, on both engines.** `parseKitOwnedManifest`, with its defaults, on `kit-owned-paths.txt` at `repository.commit`; a missing or refused file is `consumer-incompatible`. For each entry, the tree id of its source at `repository.commit` must equal the tree id of its destination at `--consumer-commit`. A Portable skill's source differs from its destination (`skills/<name>/` → `.agents/skills/<name>/`). A missing or different tree refuses `consumer-incompatible`, naming the destination. Skill links under a Harness's own folder are not entries and are not compared.
5. **Pins, where there are any.** The Callers are the regular files (mode `100644` or `100755`) directly in `.github/workflows/` at `--consumer-commit` whose names end in `.yml` or `.yaml`, as `listWorkflowFiles` picks them. A `.github/workflows` that is not a folder refuses. In each, every `cliPinsOf` version must equal `product.version`. Where `findKitPins` finds pins, `checkPins` must pass on all of them, its tag must be the expected `tag`, and `versionForTag(tag)` must equal `product.version`. Otherwise `consumer-incompatible`. A Consumer with no pin, such as one on the Orchestrate engine, is compatible on the trees alone.

The tree rule is the comparison `init` uses to find a path that matches the tag (`treeHash` in `cli/src/kit-tag.mjs`). Because it reads the commit, a Consumer whose `.gitattributes` applies `filter`, `ident` or `working-tree-encoding` to a Kit-owned path may store other bytes, and is then refused. Today every Kit-owned file has mode `100644` and LF endings. A tag that ships an executable file or a CR would be refused for a Consumer that commits with `core.filemode=false` or `text=auto`. That `--consumer-commit` is the default branch's tip is the caller's to show; on the Orchestrate engine, later wiring compares it with `trustedRoot` (`cli/src/factory/run/command.mjs`).

## The record

Canonical JSON in the form of `serialise`:

| Key               | What it holds                                                                |
| ----------------- | ---------------------------------------------------------------------------- |
| `version`         | `1`                                                                          |
| `use`             | `qualification` or `recovery`                                                |
| `outcome`         | `refused`, `started`, `ran` or `changed-after-use`                           |
| `reason`          | the refusal's reason, only when `outcome` is `refused`                       |
| `before`, `after` | the verifier's result line of step 3 and of step 8, or `null`                |
| `consumer_commit` | the `--consumer-commit` value                                                |
| `tag`             | the expected file's `tag` once step 4 has read it, otherwise `null`          |
| `status`          | the CLI's exit status, or `null` when it did not exit or a signal stopped it |
| `signal`          | the signal that stopped the CLI, or `null`                                   |

It holds no environment value, argument after `--`, file contents or secret.

| Outcome             | When                                                  | Exit                                            |
| ------------------- | ----------------------------------------------------- | ----------------------------------------------- |
| `refused`           | steps 2 to 7 fail                                     | `1`; the CLI did not start                      |
| `started`           | written before the start; left as it is if `run` dies | none                                            |
| `ran`               | step 8 passes                                         | the CLI's status, or 128 plus the signal number |
| `changed-after-use` | step 8 fails                                          | `1`                                             |

A caller tells `refused` from a CLI that exited `1` by the record. Only `ran` is evidence, and only to the process that started `run` and reads the path it gave: any process of the same user can write a record. An error that is no refusal, before the start, leaves the record empty and exits non-zero.

## Signals

From the moment before it writes `started` until it exits, `run` ignores `SIGINT` and `SIGTERM`, and it never sends the CLI a signal. A Ctrl-C reaches the CLI through the foreground process group ([POSIX 11.1.9](https://pubs.opengroup.org/onlinepubs/9799919799/basedefs/V1_chap11.html)) and a unit's stop through its control group ([systemd.kill](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html)), so `factory run`'s first-Ctrl-C drain keeps working. A signal to `run` alone does not stop the CLI, and `run` outlives it to write the record. Before that moment a signal stops `run` as usual, and no CLI has started. A signal to the process group after the CLI has exited reaches the second check's `git` and gives `changed-after-use`.

## Upgrade and rollback

There is no current-version pointer: the selection is the digest the caller passes. For a Consumer with no pins, a cell that says `consumer-incompatible` holds only when the two releases' Kit-owned trees differ.

| From                               | Step                                        | A run with `<old>`      | A run with `<new>`                                                                            |
| ---------------------------------- | ------------------------------------------- | ----------------------- | --------------------------------------------------------------------------------------------- |
| `<old>` prepared and matching      | `prepare <new>`                             | runs                    | `consumer-incompatible`                                                                       |
| both prepared                      | `agent-kit upgrade --tag <new-tag>`, merged | `consumer-incompatible` | runs                                                                                          |
| both prepared, Consumer at `<new>` | rollback: `upgrade --tag <old-tag>`, merged | runs                    | `consumer-incompatible`                                                                       |
| any                                | `prepare` killed part way                   | unchanged               | refused at step 3 unless the install was complete: content decides, never how `prepare` ended |
| any                                | an `upgrade` not yet merged                 | unchanged               | unchanged                                                                                     |
| `<new>` in use                     | `discard <new>` during a `run`              | unchanged               | `changed-after-use`; a later run, `location-missing`                                          |

A killed `prepare` leaves its folder: a later `prepare` refuses `location-exists` until `discard` removes it.

## `PATH`

`run` never looks up `agent-kit`, `npx` or `npm`. A different `node` first on `PATH` refuses `tool-identity` at step 3. In `prepare`, an npm on `PATH` cannot make a wrong install pass, because the verifier compares the prefix with the expected identity.

## What this cannot show

- **Protection.** Other accounts cannot write the store, but the running user can. A change undone between steps 3 and 8 goes undetected, since Node reads a module when it is first imported, and one found at step 8 is found after the CLI ran. Detection is not protection: nothing secret goes through `run` until later work protects the store from the running user, or the use stays unsupported (ADR 0075 point 3).
- **Approval.** `run` binds to the digest and verifier commit it is given. For a release, the approval is the [Release approval](release-approval.md), and the accepted Publication record is the evidence it names (ADR 0076 points 6 and 7). None exists yet, and `run` reads none. To a Linux host for confidential audits an administrator copies it ([host recipe](../factory/host.md#2-the-approval)); how one reaches another local machine stays open in ADR 0076. An approval can be [withdrawn](release-approval.md#withdrawing-an-approval) where it is published, and whoever checks that copy then sees it refused. `run` does not: a prepared identity stays usable until its location is discarded.
- **The caller.** `run` cannot show who started it, that `--consumer-commit` is trusted, or which `node` started it.
- **Same trees.** Two releases with equal Kit-owned trees both fit a Consumer with no pins. A fork pinned at the same tag passes the pin check.
- **The environment.** Every name except `NODE_OPTIONS` passes to the CLI unchanged, among them `NODE_TLS_REJECT_UNAUTHORIZED`, `NODE_EXTRA_CA_CERTS` and the loader's `LD_*`. They are the caller's ([Node.js CLI](https://nodejs.org/api/cli.html)).
- **The CLI's own tools.** `git`, `gh`, `op` and the sandbox runtimes are still found on the caller's `PATH`; qualifying them is the held clause of ADR 0076 point 4.
- **Other platforms.** On macOS and Windows, `prepare` and `run` refuse `usage`, so local qualification and recovery are unavailable there (ADR 0075 point 3). Ordinary use is unchanged everywhere.

## The tests

Every fixture is made up, every credential is a dummy, and npm runs offline on archives packed at test time. Each suite runs the script from a clean Git checkout of the files it loads, built at test time, so the verifier reads a commit for it, and fetches each fixture release's commit into that checkout.

| Suite                                            | What it shows                                                                                                                                                                                                                                                                            |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/bind-cli-package.static.test.mjs`       | the imports, the environment names read, that only `process.execPath` and `git` start (npm only through the verifier), the git environment, that the script runs no git subcommand of its own, that no signal is sent, the copied helpers equal to the verifier's, and the record's keys |
| `scripts/consumer-compatibility.test.mjs`        | the comparison as a module of its own: what is the Consumer's fault and what the checkout's                                                                                                                                                                                              |
| `scripts/consumer-compatibility.static.test.mjs` | its imports, that it starts no process and reads no environment, and that its git calls only read                                                                                                                                                                                        |
| `scripts/bind-cli-package-run.int.test.mjs`      | a `ran` record with and without Callers; the dummy credential reaching the CLI alone; the CLI's status and signal; what git and fake `agent-kit`, `npx` and `npm` receive; `tool-identity`; `changed-after-use`; a short record write; a killed `run`; signals to the group and to `run` |
| `scripts/bind-cli-package-refusals.int.test.mjs` | every reason of steps 1 to 5 and 7, the record's mode, and a platform other than Linux for each command                                                                                                                                                                                  |
| `scripts/bind-cli-package-consumer.int.test.mjs` | every reason of rule 4, the pin and tree cases, a replaced commit or root tree in either repository, and each row of the upgrade table, with pins and without, and two releases with equal trees                                                                                         |
| `scripts/bind-cli-package-store.int.test.mjs`    | `prepare` and `discard`: the folder each makes or removes, two `prepare` at once, a replaced location, a killed `prepare`                                                                                                                                                                |

Every refusal test checks the exit, the reason, the record, that the CLI did not start and that no temporary folder is left. Waits wait for a file a fixture writes, never for a length of time. The suites cannot show that the CLI receives a signal only once beyond the moment it exits; the static suite shows that `run` sends none.
