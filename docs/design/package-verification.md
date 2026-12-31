# The CLI package verifier

**Built, not in use.** `scripts/verify-cli-package.mjs` checks one CLI archive against one approved expected identity, installs it into an empty isolated prefix with install scripts off, and checks the installed files against the same expected identity. Its exit status is the gate before any secret: a caller makes a model key, a reporting credential, or a publish or write token reachable only after it exits 0 ([ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 6). **One workflow runs it, the [confidential audit](workflow-publication.md#the-checks-of-the-cli), which no Caller uses.** There the [CLI resolver](cli-resolver.md#an-approved-release) writes its `install` at two sites and its `check` at four places, from the approval set in the Consumer's repository, and none exists yet. No other Caller, install site or Consumer command uses it. In approved snapshot mode the resolver can also write a call to it for a candidate, output that is never merged. The schema of a published release's expected identity is `scripts/cli-package-expected.schema.json`. The terms are in the [glossary](../../GLOSSARY.md#what-ships).

## The commands

```bash
node scripts/verify-cli-package.mjs install --expected <file> --expected-sha256 <hex> --archive <file> --prefix <dir>
node scripts/verify-cli-package.mjs check --expected <file> --expected-sha256 <hex> --prefix <dir> [--owner root]
```

- `install` checks the archive, installs it into `--prefix` and checks the install. `check` checks an install already in `--prefix` again, so a caller can repeat the check right before a secret becomes reachable.
- `--prefix` is an absolute path. For `install` it is an existing empty folder. For both it is outside any Git working tree (any `.git` entry at or above it), and outside the resolved folders of `--archive` and `--expected`.
- Without [`--owner root`](#the-option---owner-root), `--prefix` is owned by the running user and is not writable by group or others. Each folder above it is owned by that user or root, and is not writable by others unless it has the sticky bit.
- No option takes a digest for the archive, a path to skip, a registry or a component to substitute. An option is given once, as `--name value` or `--name=value`.
- It reaches no network and reads no registry, GitHub or GHCR. It does not fetch the archive: the caller fetches it, as a Consumer would, and passes the file.
- It runs on Linux. It reads and holds no secret. Apart from `PATH`, it reads no environment variable. So its temporary folders are made under a fixed `/tmp`, never `TMPDIR`.
- It uses Node built-ins only. From the builder it imports `readArchive`, `compareArchive`, `manifestProblem` and `serialise`, and from the CLI it imports only `problems` in `cli/src/harness/custom/schema.mjs`, which has no imports of its own. It never imports or runs code from the archive or the install.

The issue lets the verifier import only `readArchive`, `compareArchive`, `manifestProblem` and `serialise` from the builder. The builder exports neither `DEP_FIELDS` nor `HOOKS`, and it does not export its emptying of filter drivers before `git status`. So the verifier keeps its own copies of both lists, and writes the driver parse and the emptying in full. `scripts/verify-cli-package.static.test.mjs` parses both sources and fails unless the lists are equal, or if it cannot find or parse either one.

## The option `--owner root`

`check --owner root` is for a [local host](host-package.md), where the install belongs to no account that runs it. It takes no other value, and `install` has no such option. Without it nothing below changes.

With it, step 1 uses another rule in place of "owned by the running user": the account is an ordinary one that holds no capability, and `--prefix`, the verifier's own checkout and the found `node`, `npm` and `git`, with every folder above them and all that a folder holds, belong to root and cannot be written by this account ([who may change it](host-package.md#who-may-change-it)). A breach is `prefix-permissions`. Where the checkout meets the rule, `git` gets `-c safe.directory=<the checkout>` for it. The result line has no new key.

## The expected identity

The caller passes the file with `--expected`, and `--expected-sha256` is the SHA-256 of that file's exact bytes. The caller takes that digest from the approval of the file. How the approval reaches the caller is outside this verifier. The confidential audit workflow takes it from a [Release approval](release-approval.md) at its trusted commit; for any other caller it stays open in ADR 0076. The file is read once, and the bytes that matched the digest are the bytes parsed.

- **A candidate:** a **Candidate manifest** as `scripts/candidate-manifest.mjs build` writes it. It must pass `manifestProblem` and equal its own canonical bytes. The archive digests are `build.archive.sha256` and `build.archive.sha512`. The expected contents are `subject.archive_expected` with `subject.archive_transformations`.
- **A published release:** a file of `scripts/cli-package-expected.schema.json` version `1`, `kind: "release"`. It holds:
  - `product`: `name`, `version`, and `engines` as `{ name, range }` pairs;
  - `tag`;
  - `repository`: `object_format`, `commit`, `tree`;
  - `archive`: `sha256`, and `sha512` in npm's `integrity` form;
  - `archive_expected` and `archive_transformations`, in the Candidate manifest's shapes.

  A caller takes these from the accepted **Publication record**. `scripts/reconcile-release.mjs published` writes the file ([Reconciling a release](release-reconciliation.md)). Once that record is accepted, the [Release approval](release-approval.md) names the file's digest for confidential use. The file holds no approval, reviewer, acceptance or result field, and the schema allows no other key at any level. Code checks that `version` is `1`, that every size is a whole number, and that the bytes are canonical.

- For both, an `archive_expected` path that repeats, or that has an empty, `.` or `..` part, refuses, because `check` maps each path under the package root.

**A neighbouring checksum is never an expected identity.** A digest from the same place as the archive (the registry's own metadata, a file beside the archive, or the package's own output) is not one: whoever can change the archive there can change it too (ADR 0076 points 6 and 8). So the verifier reads no file but `--expected` and `--archive`. It refuses an `--expected` at or below the archive's folder, and never takes a digest from the archive, its folder, the registry or the package. A changed archive with a matching `<archive>.sha256` beside it refuses `archive-digest`.

## The order

Each step runs only after the one before it has passed, and the first failure is the one returned.

1. The options and the prefix, its permissions, the expected identity, then the tools.
2. The archive digest: the SHA-256 and SHA-512 of the bytes read once from `--archive` equal the expected ones.
3. The archive check on those same bytes, then the package rule.
4. The install of those same bytes.
5. The installed-content check, its dependency rule first.

`check` runs steps 1 and 5.

### Tools

- `node` is found once in the absolute entries of `PATH`, as the builder finds it. Its resolved path must be the resolved path of the Node running the verifier, because npm and every command link start `node` from `PATH`. The version must satisfy the expected `engines.node`, which is read only as `>=X`, `>=X.Y` or `>=X.Y.Z`.
- **This rule refuses a version-manager shim on `PATH` on purpose.** A shim is a different file from the Node it starts, so it cannot be shown to be the same Node.
- `npm` is found the same way. Its version is read from its own `package.json`, as the builder reads it, and recorded. No npm version is required.

## The archive check

This is the builder's own `compareArchive`, run on the bytes from step 2 against the expected contents ([the archive check](candidate-manifest.md#the-archive-check)):

- every regular file matches by path, size and SHA-256;
- every file has its archive mode, except that a `bin` path may gain all three execute bits;
- a folder entry is allowed only where it holds an expected file.

Then the package rule: `package/package.json` from those bytes must be present and parse as a JSON object, and its `name`, `version` and `engines` must equal `product`. It must declare no dependency field, no install hook, and no `man` or `directories` field. No path may have a `node_modules` part.

## The install

- The verifier writes the checked bytes to `package.tgz` in a fresh temporary folder `/tmp/verify-cli-package-<pid>-*`, and installs that file, so what npm installs is what was checked.
- It runs `npm install --global --prefix <prefix> --ignore-scripts --offline --no-audit --no-fund --no-update-notifier --userconfig=<empty file> --globalconfig=<another empty file> --cache=<temporary folder>/cache --logs-max=0 <that file>`, with these settings:
  - the temporary folder as its working folder;
  - umask `022`, set in the verifier and restored after;
  - an environment of `PATH` (absolute entries only) and a `HOME` inside the temporary folder alone: the child's environment holds only these names, whatever the caller sets;
  - ten minutes to finish.
- npm's own output is not printed. The temporary folder is removed afterwards, on success and on refusal.

## The installed-content check

This check reads the prefix itself and compares it with the expected identity, never with the archive. So an archive and an install that were changed in the same way still fail. The **package root** is `<prefix>/lib/node_modules/<product.name>`.

- **Dependencies, first.** These are the only entries allowed:
  - the prefix holds only `bin` and `lib`, and `lib` only `node_modules`;
  - `<prefix>/lib/node_modules` holds only the package root, or its scope folder, which holds only the root.

  Anything else is an unexpected dependency, such as another package, `share` from a `man` field, or a `.package-lock.json`. So is any `node_modules` part under the root.

- **Package root and resources.** `lib`, `lib/node_modules`, the scope folder and the root are real folders, not links. Every regular file under the root is one expected file, `package/<p>` installed at `<root>/<p>`, with its size and SHA-256 and exactly one link. Every expected file is present: the code, `package.json`, and resources such as `harnesses.json`. Nothing under the root is a link or a file of another type. Every folder under it holds an expected file. A name that is not valid UTF-8 refuses.
- **Modes.** A file has mode `0755` when its expected archive mode has an execute bit or it is a `bin` target, and `0644` otherwise. Every folder the install wrote has `0755`. These are npm's modes under umask `022`, whatever the caller's umask.
- **Commands.** The command names come from the `bin` field of the installed `package.json`, read only once its bytes have matched the expected digest. A string `bin` gives the package's name without its scope. `<prefix>/bin` is a real folder holding exactly one entry per command. Each entry is a link whose own target is exactly `../lib/node_modules/<product.name>/<bin path>`, and that bin path is an expected file. A bin path is used as written: `./` or another form npm normalises refuses.

## Source equivalence

The bytes of a file never change between the source, the archive and the install. Only these differences are allowed:

| From                                                   | To          | Allowed difference                                                                                                                                                                                                 | Why                                                                                                                                                                                             |
| ------------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The commit's `cli/`                                    | the archive | the files `files`, `bin`, `package.json` and the top-level `README`, `COPYING`, `LICENSE` and `LICENCE` select, under `package/`; the archive mode from the Git mode; a `bin` path may gain the three execute bits | npm decides what it packs and which files it marks executable ([the inventory](candidate-manifest.md#the-inventory-version-1) and [the archive check](candidate-manifest.md#the-archive-check)) |
| The archive                                            | the install | `package/<p>` at `<root>/<p>`; the modes above; one link per command in `<prefix>/bin`; nothing else                                                                                                               | npm marks every `bin` file executable when it installs, links each command, and applies the umask                                                                                               |
| The commit's Git objects, installed without an archive | —           | not accepted: no option takes a tree in place of an archive                                                                                                                                                        | ADR 0076 point 6 and its open mechanisms leave this equivalence unshown                                                                                                                         |

## The result line

On success, `install` and `check` print one line, the same for both: the canonical JSON, in the form of `serialise`, of these keys.

| Key               | What it holds                                                                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`         | `1`                                                                                                                                                                                               |
| `expected_sha256` | the `--expected-sha256` value                                                                                                                                                                     |
| `kind`            | `candidate` or `release`                                                                                                                                                                          |
| `product`         | `name` and `version`                                                                                                                                                                              |
| `archive`         | the expected `sha256`                                                                                                                                                                             |
| `prefix`          | the resolved prefix                                                                                                                                                                               |
| `package_root`    | the package root                                                                                                                                                                                  |
| `commands`        | each command as `{ name, link, target }`, `link` relative to the prefix                                                                                                                           |
| `installed`       | the SHA-256 of the canonical bytes of the installed inventory: each file as `{ path, mode, sha256, size }` and each link as `{ path, target }`, paths relative to the prefix, in code-point order |
| `tools`           | `node` as `{ path, version, sha256 }` and `npm` as `{ path, version }`                                                                                                                            |
| `verifier`        | `commit`, the script's own commit or `null`; `from_expected`, whether it equals the expected identity's commit                                                                                    |

**`verifier` is recorded, not refused.** Its `commit` is read from the verifier's own checkout and is `null` when it cannot be read safely, for example:

- the checkout is not clean, or a file in it has the flag `assume-unchanged` or `skip-worktree`, which hide an edit from `git status`; a sparse checkout sets the second one;
- the script does not run as `scripts/verify-cli-package.mjs` of that checkout, so also from a copy in an ignored folder;
- a file that it loads has other bytes than that commit holds, or the commit does not hold it;
- `git` is absent;
- a configured filter driver's name holds `=`, which `-c` cannot carry.

`git` runs with an environment of `PATH` and an empty `HOME` folder only, whatever the caller sets, with `-c core.fsmonitor=false` and `--no-replace-objects`, and with every configured filter driver emptied for `status`. So no program named in that checkout's configuration runs. A verifier commit equal to the expected identity's commit is self-verification: the candidate checks itself. The caller must refuse it (ADR 0076 point 6).

A refusal prints `refused: <reason>: <detail>` and exits 1. The detail names a path, a key or a digest, never file contents or an environment value. `install` writes only into the prefix and its own temporary folder. On a refusal after the install has started, it leaves the prefix as it is, for the caller to discard.

## Refusals, in order

| Order | `reason`                    | Refused when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `usage`                     | an unknown command or option (such as `--archive` given to `check`), or one given twice; a required option missing or empty; `--prefix` not absolute, not an existing folder, not readable, not empty (`install`), inside a Git working tree, or in the resolved folder of `--archive` or `--expected`; a platform other than Linux                                                                                                                                                                                                     |
| 2     | `prefix-permissions`        | `--prefix` not owned by the running user, or writable by group or others; a folder above it owned by another user than the running user or root, or writable by others without the sticky bit                                                                                                                                                                                                                                                                                                                                           |
| 3     | `expected-identity`         | `--expected` absent, not a regular file, or over 32 MiB; `--expected-sha256` not 64 lower-case hex characters, or not the SHA-256 of the file's bytes; `--expected`, as given or resolved, in the folder of `--archive`; the file neither a Candidate manifest that passes `manifestProblem` and equals its canonical bytes, nor a `release` file valid against its schema and its code checks, in canonical bytes; an `archive_expected` path repeated or with an empty, `.` or `..` part                                              |
| 4     | `tool-identity`             | `node` or `npm` not found in the absolute entries of `PATH`; the found `node` not the one running the verifier; a version that cannot be read; a Node version outside the expected `engines.node`, or an `engines.node` not in a form the verifier reads                                                                                                                                                                                                                                                                                |
| 5     | `archive-digest`            | `--archive` absent, not a regular file, or over 64 MiB; its SHA-256 or SHA-512 not the expected one                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 6     | `archive-content-differs`   | the archive breaks a rule of the archive check                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 7     | `archive-dependency`        | `package/package.json` missing or not a JSON object, or its `name`, `version` or `engines` other than `product`; a dependency field, an install hook, a `man` or `directories` field; a path with a `node_modules` part                                                                                                                                                                                                                                                                                                                 |
| 8     | `install-failed`            | the temporary folder or file cannot be created or written; `npm install` exits non-zero or does not end within ten minutes                                                                                                                                                                                                                                                                                                                                                                                                              |
| 9     | `installed-dependency`      | an entry of the prefix, `lib`, `lib/node_modules` or the scope folder outside the shape above, or a `node_modules` part under the root                                                                                                                                                                                                                                                                                                                                                                                                  |
| 10    | `installed-content-differs` | any other rule of the installed-content check is broken: a link at or above the root, or under it; a missing, extra, changed or differently typed file under the root, or one with more than one link; an empty folder or a name that is not valid UTF-8 under the root; an installed `package.json` that is not a JSON object; a `product.name` that is not a package name; a mode; `<prefix>/bin` not a real folder, a command link missing or with another target, a bin path that is not an expected file, or any other entry there |

`check` runs rows 1 to 4, 9 and 10. Row 3 is checked before row 4, so a run with a wrong expected identity and no `npm` gives `expected-identity`.

## One install and one check

The candidate was `feature/private-security-reporting` at `be249b95e76e1653ed952defd5e278928ad48b1c`, built with `candidate-manifest.mjs build` from one clean clone. The manifest and the archive were moved into folders of their own. `install`, then `check`, ran from a second clean clone holding the verifier at `6ae8e0ef`, with an environment of `PATH` alone, Node 22.23.5 and npm 10.9.9.

- The archive was `mnaimfaizy-agent-kit-1.0.0-beta.23.tgz`, `sha256` `fe76cc12e1c543ff0b837e23d02f590aeba6446a74891ac700faf127cc398dd5`.
- The manifest's SHA-256 was `0cb5860fa821880b8d5b4d475a2029119236526dc06c04a76caae9e317702f30`.
- Both exited 0 and printed the same line.
- The prefix then held only `bin/agent-kit` and `lib/node_modules/@mnaimfaizy/agent-kit`.

Below, the local paths are shown as `<prefix>`, `<node>` and `<npm>`:

```json
{
  "archive": { "sha256": "fe76cc12e1c543ff0b837e23d02f590aeba6446a74891ac700faf127cc398dd5" },
  "commands": [
    {
      "link": "bin/agent-kit",
      "name": "agent-kit",
      "target": "../lib/node_modules/@mnaimfaizy/agent-kit/bin/agent-kit.mjs"
    }
  ],
  "expected_sha256": "0cb5860fa821880b8d5b4d475a2029119236526dc06c04a76caae9e317702f30",
  "installed": "6920197dfb5fa9c4f365b034204b904b7d0243a52c80423da810ac8576295808",
  "kind": "candidate",
  "package_root": "<prefix>/lib/node_modules/@mnaimfaizy/agent-kit",
  "prefix": "<prefix>",
  "product": { "name": "@mnaimfaizy/agent-kit", "version": "1.0.0-beta.23" },
  "tools": {
    "node": {
      "path": "<node>",
      "sha256": "2f822d544601dfff107f57d945b649d15c5bf6302595735a6bd9cdc7ee9669bd",
      "version": "v22.23.5"
    },
    "npm": { "path": "<npm>", "version": "10.9.9" }
  },
  "verifier": { "commit": "6ae8e0efb7364eeff7ad54dbc91120f0b2dffe77", "from_expected": false },
  "version": 1
}
```

## The tests

Every fixture is made up, every credential is a dummy, and npm runs offline on archives packed at test time. No test reaches the network.

| Suite                                               | What it shows                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/verify-cli-package.static.test.mjs`        | the schema allows no undefined key and has no approval field; the verifier's imports, its single environment read, its copied lists, and that it starts only `npm install` with the options above and `git`                                                                                                                                                                                          |
| `scripts/verify-cli-package-install.int.test.mjs`   | genuine installs of a Candidate manifest and a release file; `check` gives the same line; umask `077` and `022` give the same result; a string and a two-command `bin`; an executable file outside `bin`; a postinstall that writes no marker; the exact environment and arguments npm and git receive; a stand-in for the privileged step that reads a dummy credential only after both runs exit 0 |
| `scripts/verify-cli-package-refusals.int.test.mjs`  | every condition of rows 1 to 4, and the first failure returned when two rows fail                                                                                                                                                                                                                                                                                                                    |
| `scripts/verify-cli-package-archive.int.test.mjs`   | every condition of rows 5 to 8, one test per dependency field and install hook                                                                                                                                                                                                                                                                                                                       |
| `scripts/verify-cli-package-mutations.int.test.mjs` | rows 9 and 10: each change to an install after `install` makes `check` refuse, and row 9 comes first                                                                                                                                                                                                                                                                                                 |
| `scripts/verify-cli-package-commit.int.test.mjs`    | a filter driver and an fsmonitor program in the verifier's own checkout never run; `verifier.commit` is `null`, and the run still passes, when it cannot be read safely                                                                                                                                                                                                                              |
| `scripts/verify-cli-package-root.int.test.mjs`      | `check --owner root`: each point of the rule alone, with made-up owners, and a checkout of another owner                                                                                                                                                                                                                                                                                             |

Each refusal test checks the exit, the reason, that the prefix holds no package root after rows 1 to 7, that no temporary folder of the verifier is left, and that the dummy credential in the verifier's environment appears in no output.

## What stays unproven

- **The caller's part.** How an approved digest reaches a caller is open in ADR 0076, but for the workflow named above. Open for every caller is what protects the prefix between `check` and use, and `PATH` after verification: the command link starts `node` from `PATH` at run time. [Binding a local run](cli-package-binding.md) takes up both for local qualification and recovery: it checks the prefix right before and after use, which detects a change but does not prevent one, and says what it cannot show.
- **Published bytes.** The verifier checks the file it is given. That the registry serves those bytes is the caller's fetch.
- **Platforms and credentials.** Whether each platform keeps credentials apart from installers and caches, and other platforms than Linux.
- **Other npm versions.** The recorded run used npm 10.9.9, and the suites run on the npm of the test image. Another npm may lay out an install differently, which is a refusal to bring back, never a rule to widen.
- **The caller's environment.** `NODE_OPTIONS` and other variables reach the verifier's own Node before any of its code runs.
- **Other routes.** Whether the `git archive` install equals the packed archive, and whether packing is reproducible.
