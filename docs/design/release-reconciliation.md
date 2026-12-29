# Reconciling a prepared release with its candidate

**Partly built, not wired.** `scripts/reconcile-release.mjs` is maintainer tooling. Its command `prepared` compares a candidate with the release-prepared commit made from it, and refuses any difference that is neither a **Prepare transformation**, nor a release text that keeps its shape, nor a change that a person explained ([ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 3). The commands for the published release, `published` and `record`, are not built. Nothing in a release runs the tool, and an ordinary release does not need it. The terms are in the [glossary](../../GLOSSARY.md#what-ships).

**A pass is evidence, never approval.** The tool tags, publishes, uploads and approves nothing. What it writes has no field for an approval, a reviewer or a CI result.

## The order of steps

1. Choose the candidate: a reviewed commit that is on `main` already.
2. Prepare the release as [Cutting releases](../cutting-releases.md) describes, and merge its pull request. From here nothing else merges into `main` until the cut.
3. Take a clean checkout of a reviewed revision of this repository that is neither the candidate nor the prepared commit. The builder and the tool both run from it.
4. Build the [Candidate manifest](candidate-manifest.md) of each of the two commits.
5. Run `prepared`. If it refuses `unexplained`, find out why the path differs. Undo the change on `main`, or [explain it](#explaining-a-change).
6. Read the changelog section, the notes and every explanation. The tool cannot judge them.
7. Cut the release. The cut fetches again and makes its own checks, which stay the last word.

A new commit on `main`, or a corrected release, starts again at step 4. The tool takes no older result as input, so nothing carries over.

## The commands

`<tool>` is the clean checkout of step 3, `<repo>` a full clone, and each `<…-out>` an empty folder outside both.

```bash
git -C <repo> fetch origin main --tags
git -C <repo> switch --detach <candidate>
node <tool>/scripts/candidate-manifest.mjs build --repo <repo> --revision <candidate> --out <candidate-out>
git -C <repo> switch --detach <prepared>
node <tool>/scripts/candidate-manifest.mjs build --repo <repo> --revision <prepared> --out <prepared-out>
sha256sum <candidate-out>/candidate-manifest.json <prepared-out>/candidate-manifest.json <prepared-out>/*.tgz
```

```bash
node <tool>/scripts/reconcile-release.mjs prepared --repo <repo> --tag <tag> --from <previous-tag> \
  --candidate-manifest <file> --candidate-manifest-sha256 <hex> \
  --prepared-manifest <file> --prepared-manifest-sha256 <hex> \
  --archive <file> --archive-sha256 <hex> \
  [--explained <file> --explained-sha256 <hex>] --out <dir>
```

- Every option but the pair `--explained` is required, and each is given once, as `--name value` or `--name=value`.
- `--tag` is the tag the cut will create, `--from` the one whose pins Prepare moved.
- `--repo` is the top folder of a working tree. Nothing is read from its files, only from its Git objects and refs, so it need not be clean, and neither commit has to be checked out. A linked worktree is allowed.
- `--out` is an existing, empty folder outside `--repo` and outside the tool's own checkout.
- Take each SHA-256 from where the file was made or approved, not from beside a copy of it. The tool reads each file once and works on those bytes.

On success it exits 0, writes `preparation.json` to `--out`, and prints the two refs it read with what they held, the number of paths of each class, and the SHA-256 of `preparation.json`. A refusal writes nothing, prints one line `refused: <reason>: <detail>` and exits 1; a usage error does the same and exits 2. The detail names a path or a key, never a file's contents, with control characters written as `\u{…}`. Any other error prints `failed: unexpected error` and exits 1.

## What it runs

The tool runs on Linux and needs `git` 2.41 or later and `python3` 3.10 or later. It starts only those two, each found once in the absolute entries of `PATH`. It opens no connection and reads no token.

- **`git`** runs reading commands alone, with replace refs and `core.fsmonitor` off, and every configured filter driver emptied for `git status`. It keeps the user's own configuration, because the builder's `git` reads it too.
- **The builder's `git`** also runs, because the inventory of both commits comes from the [Candidate manifest builder](candidate-manifest.md). Those calls only read as well, but keep the builder's own environment: the caller's, without its `GIT_` variables and with only the absolute entries of `PATH`. The tool uses no part of the builder that packs.
- **`python3`** runs `scripts/prepare_result.py`, which calls the functions of `scripts/release.py` and holds no rule of its own. The tool writes that file, `release.py` and `verify_release_snapshot.py` from the Git objects of its own revision into a new private folder, runs them there with `-I -S -B -X utf8` and an environment of `PATH` alone, and removes the folder. Only a run that is killed leaves it behind, and it holds nothing but those three files of the repository.

## The checks before the comparison, in order

The first failure is the answer.

| Order | `reason`            | Refused when                                                                                                                                                                                                                                                                                                                                                     |
| ----- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `usage`             | an option is unknown, missing, empty or given twice; `--from` equals `--tag`, or either holds a space or a character that is not printable ASCII; the system is not Linux; `git` or `python3` is missing or too old; `--repo` is no top folder of a working tree, is a shallow or partial clone, or has a `refs/replace/` ref or a grafts file; `--out` is unfit |
| 2     | `tool-unclean`      | the tool does not run as `scripts/reconcile-release.mjs` of a clean checkout, so also a copy in an ignored folder; a file there has the flag `assume-unchanged` or `skip-worktree`, which hide an edit from `git status`; that checkout is a partial clone; or a configured filter driver's name holds `=`                                                       |
| 3     | `usage`             | `--from` is no Release-line tag                                                                                                                                                                                                                                                                                                                                  |
| 4     | `manifest-invalid`  | a manifest does not have its given digest, cannot be read, is over 32 MiB, breaks its schema or is not in canonical bytes                                                                                                                                                                                                                                        |
| 5     | `self-verification` | the tool's own revision is the candidate or the prepared commit                                                                                                                                                                                                                                                                                                  |
| 6     | `manifest-invalid`  | a manifest's object format, commit or tree is not the one Git has                                                                                                                                                                                                                                                                                                |
| 7     | `builder-differs`   | the two manifests do not name the same builder commit, or one names none                                                                                                                                                                                                                                                                                         |
| 8     | `not-descended`     | the candidate is not an ancestor of the prepared commit                                                                                                                                                                                                                                                                                                          |
| 9     | `main-moved`        | `refs/remotes/origin/main` is not exactly the prepared commit                                                                                                                                                                                                                                                                                                    |
| 10    | `tag-exists`        | `--tag` exists in `--repo`, at any object, or Git cannot read that ref                                                                                                                                                                                                                                                                                           |
| 11    | `version-mismatch`  | `--tag` is no Release-line tag; the prepared version is not `--tag` without its `v`; or `--from` is not `v` and the candidate's version, unless that version is `--tag` already                                                                                                                                                                                  |
| 12    | `rules-changed`     | `scripts/release.py` or `scripts/verify_release_snapshot.py` is not the same blob in the candidate, the prepared commit and the tool's own revision                                                                                                                                                                                                              |

An unfit `--repo` is refused before any object is read: in a partial clone Git could fetch a missing object, and a graft or a replace ref would show another history.

## Every difference has one class

The tool computes what Prepare makes of every file of the candidate, in Prepare's order: the pins, then the Status line of `README.md`. Then it lists every path of the whole repository, links and submodules included, whose mode, type or blob differs between the two commits, or that Prepare would change and the prepared commit has unchanged. Each path gets the first class that fits:

| Class            | When                                                                                              |
| ---------------- | ------------------------------------------------------------------------------------------------- |
| `transformation` | the prepared blob is, byte for byte, what Prepare makes, with the same mode                       |
| `release-text`   | it is `CHANGELOG.md` or `release-notes/<tag>.md`, and keeps [the rules below](#the-release-texts) |
| `explained`      | `--explained` holds an entry with exactly this `path`, `old` and `new`                            |

Then, in this order:

| Order | `reason`              | Refused when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 13    | `explanation-invalid` | `--explained` does not have its given digest, cannot be read, is over 32 MiB, breaks its schema, gives a key twice in one object, or names a path twice                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 14    | `package-delta`       | explained or not: a file of the candidate's archive has another mode or type; the builder refuses the prepared commit as `package-rule`, which holds dependency fields, install scripts and [more](candidate-manifest.md#refusals-in-order); or a file in the archive has a path under `package/` at or below a source or destination of `kit-owned-paths.txt`, as either commit has it                                                                                                                                                                                                                                  |
| 15    | `release-text`        | `CHANGELOG.md` or the notes break [the rules below](#the-release-texts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 16    | `unexplained`         | a path has no class                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 17    | `explanation-unused`  | an entry stands for no path of the class `explained`, so also one for a path that is a `transformation` or a `release-text` already                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 18    | `subject-delta`       | a folder's object id differs, or the folder is in one commit only, and no listed path below it changed, which an empty folder can cause; a folder that differs is in the prepared commit with no file below it, even if the deletion of its files is explained; the builder refuses the candidate for any reason, or the prepared commit for a reason other than `package-rule`; or the `subject` of either manifest is not what the builder's own inventory gives for that commit. The detail names the last such folder in byte order, which has no other below it, the builder's reason or the first key that differs |
| 19    | `archive-mismatch`    | the archive does not have its given digest, cannot be read, is over 64 MiB, or does not have the size, digests, contents and modes that the second manifest names                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

A changed image digest or Node version is thus always visible as an explained path. Whether an image may change at all is held open in ADR 0076, and the tool does not decide it.

### The release texts

In `CHANGELOG.md` a section starts at a line that starts with `## [`.

- The bytes up to and including the `## [Unreleased]` line are the candidate's.
- Then come empty lines alone, and then one section whose heading starts with `## [<version>]`.
- The bytes from the next section on are the candidate's, from its own next section on. The candidate has no section of this version.

`release-notes/<tag>.md` is there, except for an alpha, and holds no `TODO(release-notes)`. Notes that the candidate had already are checked and listed too, with `old` equal to `new`.

Both files are regular files with an unchanged mode, `100644` for a new one. Their entries carry `read: "by a person"`.

## Explaining a change

`--explained` is a JSON file in the form of `scripts/release-explanation.schema.json`. This example is made up:

```json
{
  "version": 1,
  "entries": [
    {
      "path": "docs/example.md",
      "old": { "mode": "100644", "blob": "1111111111111111111111111111111111111111" },
      "new": { "mode": "100644", "blob": "2222222222222222222222222222222222222222" },
      "reason": "Corrects a wrong link, merged after the candidate was chosen.",
      "evidence": ["The link check, run again on the prepared commit."]
    }
  ]
}
```

- `old` is the path in the candidate and `new` the path in the prepared commit. Either is `null` where the file is not there. A file that Prepare should have changed and did not has `old` equal to `new`.
- `evidence` lists what was repeated because of the change, and is not empty.
- An entry never saves a `package-delta`, and never stands for `CHANGELOG.md` or the notes.

To get the mode and blob of one path, ask Git for it in each commit. The line gives the mode, the type and the blob; no line means `null`:

```bash
git -C <repo> ls-tree <candidate> -- docs/example.md
git -C <repo> ls-tree <prepared> -- docs/example.md
```

The tool names only the first path without a class. This lists every path that differs, with both modes and both blobs, where a mode of `000000` means `null`:

```bash
git -C <repo> diff --raw --no-abbrev --no-renames <candidate> <prepared>
```

## `preparation.json`

The file has the form of `scripts/release-preparation.schema.json`, in the builder's canonical bytes. It holds:

- `tool.commit`, the tool's own revision;
- `from` and `tag`;
- `candidate` and `prepared`, each with its `commit`, `tree` and `manifest_sha256`;
- `explained_sha256`, or `none`;
- `archive`, with its `sha256` and `sha512`;
- `paths`, the full list above in byte order, each with its `path`, `class`, `old` and `new`.

## Limits

- **A pass judges no text and no explanation.** The tool checks the shape of the changelog and that the notes are finished. Whether they are right, whether an explanation is true and whether its evidence was enough, a person decides.
- **`--from` is not always checked.** When the candidate names `--tag` already, nothing in it says which tag came before. The tool then prints that `--from` was not checked, and a wrong one leaves pins that nobody moved out of the list.
- **Mentions after a stable `--from` are not listed.** Prepare moves only what is shaped like a pin then, and lists the other mentions for a person to check. The tool does not list them. Read Prepare's own output.
- **A stable release after a pre-release always needs an explanation for `README.md`.** Prepare leaves its Status line to a person then, so the file is not what Prepare makes.
- **A `binary` or `diff` attribute is not read.** Prepare finds pins with `git grep -I`, which obeys both. The tool looks only for a NUL byte in the first 8,000 bytes, as Git does without an attribute. This repository sets neither.
- **How Git recorded a file's mode is not compared.** A tree can hold a mode such as `100664`, which Git reads as `100644`. In a folder where nothing else changed, that is a `subject-delta`; beside a listed change it is not seen. The checked-out files are the same either way.
- **A candidate changelog with CRLF line ends is refused.** Prepare writes the whole file with LF, so the older text is no longer the candidate's, byte for byte.
- **A file that is not UTF-8 counts as not rewritten,** though it holds the version. Prepare itself stops there.
- **The refs are what was fetched last.** The tool fetches nothing.
- **A candidate that changes the release scripts** needs a reviewed revision with the same scripts that is neither commit. Without one, choose a later candidate.

## The tests

Each suite makes its releases at test time with the real `prepare`, in a temporary clone of a temporary origin, and runs the tool and the builder from a clean checkout of their own (`scripts/reconcile-release-fixtures.mjs`). `scripts/reconcile-release-fixture.int.test.mjs` checks what `prepare` made. `-usage` covers rows 1 to 3 and planted programs, `-start` rows 4 to 12, `-differences` rows 13, 16 and 17, `-package` rows 14, 15, 18 and 19, `-order` that the earlier reason wins, and `-compare` the releases that pass. `scripts/reconcile-release.static.test.mjs` reads the sources: the programs started, the files needed and both schemas.
