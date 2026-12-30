# Reconciling a release

**Built, not wired.** `scripts/reconcile-release.mjs` is maintainer tooling with three commands, for the two comparisons that [ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) asks for:

| Command     | Compares                                                                                                                                                                                                                   | Writes                              |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `prepared`  | a candidate with the release-prepared commit made from it. It refuses any difference that is neither a **Prepare transformation**, nor a release text that keeps its shape, nor a change that a person explained (point 3) | `preparation.json`                  |
| `published` | the archive that npm serves with the prepared release (point 7)                                                                                                                                                            | `expected.json`, `publication.json` |
| `record`    | two installs of the published archive with `expected.json`                                                                                                                                                                 | `publication-record.json`           |

Nothing in a release runs the tool, and an ordinary release does not need it. The terms are in the [glossary](../../GLOSSARY.md#what-ships).

**A pass is evidence, never approval.** The tool tags, publishes, uploads and approves nothing. What it writes has no field for an approval, a reviewer or a CI result.

## The order of steps

These are the steps for a release that [the rules bind](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md#which-releases-the-rules-bind).

### Before the cut

1. Choose the candidate: a reviewed commit that is on `main` already.
2. Prepare the release as [Cutting releases](../cutting-releases.md) describes, and merge its pull request. From here nothing else merges into `main` until the cut.
3. Take a clean checkout of a reviewed revision of this repository that is neither the candidate nor the prepared commit. The builder and the tool both run from it.
4. Build the [Candidate manifest](candidate-manifest.md) of each of the two commits.
5. Run `prepared`. If it refuses `unexplained`, find out why the path differs. Undo the change on `main`, or [explain it](#explaining-a-change).
6. Read the changelog section, the notes and every explanation. The tool cannot judge them.
7. Cut the release. The cut fetches again and makes its own checks, which stay the last word.

A new commit on `main`, or a corrected release, starts again at step 4. `prepared` takes no older result as input, so nothing carries over.

### After the cut

8. Wait until the publishing run has finished. Fetch the tag into `<repo>`.
9. Fetch the archive, the registry's answer for the version, and the answer with its attestations.
10. Save the trusted roots with a `gh` that you checked against its release's checksums.
11. Run `published`. If it refuses `digest-unexplained`, find out why the archive has another digest and run it again with `--digest-reason`.
12. Run the [verifier](package-verification.md)'s `install` on the fetched archive, in an empty prefix. Fill a second empty prefix with an ordinary install from the registry, and run the verifier's `check` on it. Save both lines. No secret and no write token is in reach of either.
13. Run `record`, with the digest of the accepted Qualification record.
14. A reviewer who did not make the release repeats the fetch with their own `gh` and trusted roots, and verifies the record. The maintainer accepts it.

**`publication-record.json` counts for nothing until step 14 is done.** Before that, the two runs of step 12 are the only use of `expected.json`, and they are evidence, not an approval. For a release that confidential use relies on, the step after the accepted record is to publish its [Release approval](release-approval.md), which names the record as its evidence.

**If a genuine install fails `check`, stop.** Do not explain it away or record it in public. Report it privately, as [SECURITY.md](../../SECURITY.md) says.

## The commands before the cut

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
- `<candidate>` and `<prepared>` are full commit ids. The archive of `--archive` is the only `.tgz` file in `<prepared-out>`.
- `--repo` is the top folder of a working tree. Nothing is read from its files, only from its Git objects and refs, so it need not be clean, and neither commit has to be checked out. A linked worktree is allowed.
- `--out` is an existing, empty folder outside `--repo` and outside the tool's own checkout.
- Take each SHA-256 from where the file was made or approved, not from beside a copy of it. The tool reads each file once and works on those bytes.

On success it exits 0, writes `preparation.json` to `--out`, and prints the two refs it read with what they held, the number of paths of each class, and the SHA-256 of `preparation.json`. A refusal, of any command, writes nothing, prints one line `refused: <reason>: <detail>` and exits 1; a usage error does the same and exits 2. The detail names a path or a key, never a file's contents, with control characters written as `\u{…}`. Any other error prints `failed: unexpected error` and exits 1.

## The commands after the cut

`<tool>`, `<repo>` and `<prepared-out>` are those from before the cut. `<fetched>`, `<work>`, `<published-out>` and `<record-out>` are empty folders outside every Git working tree and outside each other. Give every path in full, because some commands change the folder. `<gh>` is the full path of `gh` 2.102.0 or later.

**The tag** (step 8). Git refuses to replace a local tag with another one:

```bash
git -C <repo> fetch origin refs/tags/<tag>:refs/tags/<tag>
```

**The archive and the registry's two answers** (step 9). npm gets an empty configuration and only your `PATH`, so no personal setting can name another registry:

```bash
mkdir <work>/npm <work>/empty
touch <work>/npm/user <work>/npm/global
cd <fetched> && env -i PATH="$PATH" HOME=<work>/npm npm pack @mnaimfaizy/agent-kit@<version> \
  --userconfig=<work>/npm/user --globalconfig=<work>/npm/global --cache=<work>/npm/cache
curl --disable --fail --silent --show-error --output <work>/registry.json \
  'https://registry.npmjs.org/@mnaimfaizy%2fagent-kit/<version>'
curl --disable --fail --silent --show-error --output <work>/attestations.json \
  'https://registry.npmjs.org/-/npm/v1/attestations/@mnaimfaizy%2fagent-kit@<version>'
```

**The trusted roots** (step 10):

```bash
mkdir <work>/gh-home <work>/gh-config
env -i HOME=<work>/gh-home GH_CONFIG_DIR=<work>/gh-config GH_TELEMETRY=0 GH_NO_UPDATE_NOTIFIER=1 \
  <gh> attestation trusted-root > <work>/trusted_root.jsonl
```

**The comparison** (step 11):

```bash
node <tool>/scripts/reconcile-release.mjs published --repo <repo> --gh <gh> \
  --preparation <file> --preparation-sha256 <hex> \
  --prepared-manifest <prepared-out>/candidate-manifest.json --prepared-manifest-sha256 <hex> \
  --prepared-archive <prepared-out>/mnaimfaizy-agent-kit-<version>.tgz --prepared-archive-sha256 <hex> \
  --published-archive <fetched>/mnaimfaizy-agent-kit-<version>.tgz \
  --registry <work>/registry.json --attestations <work>/attestations.json \
  --trusted-root <work>/trusted_root.jsonl --out <published-out>
```

- There is no `--tag`: it comes from `preparation.json`.
- `--digest-reason '<text>'` is added only when the published archive has another digest than the prepared one. It is one line of 1 to 1,000 printable characters, at least one of them not white space, and not the word `none` alone, which `publication.json` writes when there is no reason.
- The four fetched files have no digest option, because nobody has one from elsewhere. The tool computes each SHA-256 and records it.
- On success it prints the tag's object and commit, `same` or `differs` for the digest, the publishing run's URL, and the name and SHA-256 of both files.

**The two installs** (step 12). The verifier refuses an `expected.json` in the folder of the archive, a prefix in the folder of either, and a prefix that others can write:

```bash
umask 022
mkdir <work>/archive-prefix <work>/registry-prefix
env -i PATH="$PATH" node <tool>/scripts/verify-cli-package.mjs install \
  --expected <published-out>/expected.json --expected-sha256 <hex> \
  --archive <fetched>/mnaimfaizy-agent-kit-<version>.tgz \
  --prefix <work>/archive-prefix > <work>/install-line.json
cd <work>/empty && env -i PATH="$PATH" HOME=<work>/npm npm install --global \
  --prefix <work>/registry-prefix --ignore-scripts @mnaimfaizy/agent-kit@<version> \
  --userconfig=<work>/npm/user --globalconfig=<work>/npm/global --cache=<work>/npm/cache
env -i PATH="$PATH" node <tool>/scripts/verify-cli-package.mjs check \
  --expected <published-out>/expected.json --expected-sha256 <hex> \
  --prefix <work>/registry-prefix > <work>/check-line.json
```

**The record** (step 13):

```bash
node <tool>/scripts/reconcile-release.mjs record \
  --publication <published-out>/publication.json --publication-sha256 <hex> \
  --expected <published-out>/expected.json --expected-sha256 <hex> \
  --install-line <work>/install-line.json --check-line <work>/check-line.json \
  --qualification-sha256 <hex> --out <record-out>
```

- `--qualification-sha256` is the digest of the accepted Qualification record. The tool stores it and does not read that record, whose form is not decided.
- On success it prints the name and SHA-256 of `publication-record.json`.

## What it runs

The tool runs on Linux and needs `git` 2.41 or later. `prepared` also needs `python3` 3.10 or later. Both are found once in the absolute entries of `PATH`. `published` also starts the `gh` that `--gh` names. It starts nothing else, opens no connection itself and reads no token.

- **`git`** runs reading commands alone, with replace refs and `core.fsmonitor` off, and every configured filter driver emptied for `git status`. It keeps the user's own configuration, because the builder's `git` reads it too.
- **The builder's `git`** also runs, because the inventory of both commits comes from the [Candidate manifest builder](candidate-manifest.md). Those calls only read as well, but keep the builder's own environment: the caller's, without its `GIT_` variables and with only the absolute entries of `PATH`. The tool uses no part of the builder that packs.
- **`python3`** runs `scripts/prepare_result.py`, which calls the functions of `scripts/release.py` and holds no rule of its own. The tool writes that file, `release.py` and `verify_release_snapshot.py` from the Git objects of its own revision into a new private folder, runs them there with `-I -S -B -X utf8` and an environment of `PATH` alone, and removes the folder. Only a run that is killed leaves it behind, and it holds nothing but those three files of the repository.
- **`gh`** runs twice, for its version and for the verification, in a new private folder that holds the archive, the one bundle, the trusted roots and two empty folders. Its environment names those two folders as `HOME` and `GH_CONFIG_DIR`, switches off usage data, the search for a new version, prompts and colour, and holds nothing of the caller's: no `PATH` and no token. Each call has two minutes and may print 32 MiB. The tool resolves the path once, records the SHA-256 of that file and starts that same path. The folder is always removed, unless the run is killed.

**`gh` has to be 2.102.0 or later.** Until 2.101.0 `--signer-workflow` was a prefix ([GHSA-wjmr-j3rp-mh2g](https://github.com/cli/cli/security/advisories/GHSA-wjmr-j3rp-mh2g)) and `--source-ref` ignored case ([GHSA-4mq3-hpgx-9cx8](https://github.com/cli/cli/security/advisories/GHSA-4mq3-hpgx-9cx8)), so another workflow or another tag could pass.

## `prepared`: the checks before the comparison, in order

The first failure is the answer.

| Order | `reason`            | Refused when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `usage`             | an option is unknown, missing, empty or given twice; `--from` equals `--tag`, or either holds a space or a character that is not printable ASCII; the system is not Linux; `git` or `python3` is missing or too old; `--repo` is no top folder of a working tree, is a shallow or partial clone, or has a `refs/replace/` ref or a grafts file; `--out` is unfit                                                                                                                                                                                                                |
| 2     | `tool-unclean`      | the tool does not run as `scripts/reconcile-release.mjs` of a clean checkout, so also a copy in an ignored folder; a file there has the flag `assume-unchanged` or `skip-worktree`, which hide an edit from `git status`; a file that a run loads, other than the three Python files, which are taken from Git ([above](#what-it-runs)), is missing or is not, byte for byte, the one that the tool's commit holds, which an ignored file, an attribute or a restored file time can also hide; that checkout is a partial clone; or a configured filter driver's name holds `=` |
| 3     | `usage`             | `--from` is no Release-line tag                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 4     | `manifest-invalid`  | a manifest does not have its given digest, cannot be read, is over 32 MiB, breaks its schema or is not in canonical bytes                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 5     | `self-verification` | the tool's own revision is the candidate or the prepared commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 6     | `manifest-invalid`  | a manifest's object format, commit or tree is not the one Git has                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 7     | `builder-differs`   | the two manifests do not name the same builder commit, or one names none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 8     | `not-descended`     | the candidate is not an ancestor of the prepared commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 9     | `main-moved`        | `refs/remotes/origin/main` is not exactly the prepared commit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 10    | `tag-exists`        | `--tag` exists in `--repo`, at any object, or Git cannot read that ref                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 11    | `version-mismatch`  | `--tag` is no Release-line tag; the prepared version is not `--tag` without its `v`; or `--from` is not `v` and the candidate's version, unless that version is `--tag` already                                                                                                                                                                                                                                                                                                                                                                                                 |
| 12    | `rules-changed`     | `scripts/release.py` or `scripts/verify_release_snapshot.py` is not the same blob in the candidate, the prepared commit and the tool's own revision                                                                                                                                                                                                                                                                                                                                                                                                                             |

An unfit `--repo` is refused before any object is read: in a partial clone Git could fetch a missing object, and a graft or a replace ref would show another history.

## `prepared`: every difference has one class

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
| 14    | `package-delta`       | explained or not: a file of the candidate's archive has another mode or type, or a path of the prepared archive has another mode or type in the candidate's commit, or was a file there and is a folder now; the builder refuses the prepared commit as `package-rule`, which holds dependency fields, install scripts and [more](candidate-manifest.md#refusals-in-order); or a file in the archive has a path under `package/` at or below a source or destination of `kit-owned-paths.txt`, as either commit has it                                                                                                   |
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

## `published`: the checks, in order

The first failure is the answer. Rows 1 and 2 are those of `prepared`, with these differences: `python3` is not needed, `--gh` is an absolute path to a regular file that can be run, and `--digest-reason` has the form above. Every given file but `gh` is read once, before row 3, and may hold 32 MiB, or 64 MiB for an archive. `gh` is read in row 8 and may hold 256 MiB. A file that cannot be read, or is larger, is refused in its own row.

| Order | `reason`                | Refused when                                                                                                                                                                                                                                                                                                     |
| ----- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `usage`                 | as above                                                                                                                                                                                                                                                                                                         |
| 2     | `tool-unclean`          | as for `prepared`                                                                                                                                                                                                                                                                                                |
| 3     | `preparation-invalid`   | `preparation.json` does not have its given digest, breaks its schema or is not in canonical bytes                                                                                                                                                                                                                |
| 4     | `self-verification`     | the tool's own revision is the candidate or the prepared commit that `preparation.json` names                                                                                                                                                                                                                    |
| 5     | `preparation-invalid`   | the manifest or the prepared archive does not have its given digest, or is not the one that `preparation.json` names; the manifest is not well formed, names another commit or tree, or one that Git does not have; its version is not the tag without its `v`; or the archive's contents are not the manifest's |
| 6     | `tag-mismatch`          | the tag is missing, cannot be read or is not annotated; it points at anything but the prepared commit, so also at another tag; or the tag object holds another name than its ref                                                                                                                                 |
| 7     | `registry-mismatch`     | the registry's answer is no JSON object, gives a key twice, names another package or version, or has a `dist.integrity` that is not exactly the one SHA-512 of the fetched archive                                                                                                                               |
| 8     | `provenance-unverified` | the provenance does not verify under [the rules below](#the-provenance)                                                                                                                                                                                                                                          |
| 9     | `contents-differ`       | a path, type, mode or file digest of the fetched archive differs from the manifest's `archive_expected`, beyond its `archive_transformations`. No reason ever helps against it                                                                                                                                   |
| 10    | `digest-unexplained`    | the archive's digest is not the prepared one and there is no `--digest-reason`; or the digest is the same and there is one, which would explain a difference that is not there                                                                                                                                   |

`published` does not look at `origin/main`, which may have moved on since the cut.

### Why the published digest can be trusted

A digest from beside the archive is no identity ([ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 6), so row 7 only finds an inconsistency. Two things that do not depend on the registry carry the trust: the contents equal those of the archive that was packed from the prepared commit (row 9), and the provenance is a signed statement about the archive's SHA-512 (row 8).

### The provenance

The registry's answer holds more than one statement. The tool takes the only one labelled `https://slsa.dev/provenance/v1` and refuses none or two. The label proves nothing: `gh` checks the type in the signed statement. The trusted roots have to end with a line break, because `gh` skips a last line without one. Then it runs, in the private folder:

```bash
gh attestation verify package.tgz --bundle bundle.json \
  --custom-trusted-root trusted_root.jsonl --hostname github.com \
  --repo mnaimfaizy/agent-kit --digest-alg sha512 \
  --predicate-type https://slsa.dev/provenance/v1 \
  --signer-workflow mnaimfaizy/agent-kit/.github/workflows/publish-cli.yml \
  --source-ref refs/tags/<tag> --source-digest <prepared> \
  --deny-self-hosted-runners --format json
```

**Exit 0 alone is not enough.** The output has to be a list of exactly one entry that gives no key twice. The tool reads only its `verificationResult`, which is what `gh` verified, and never the bundle's own text beside it. Each value is compared whole and with its case:

| Key                                            | Value                                                                                                |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `signature.certificate.subjectAlternativeName` | `https://github.com/mnaimfaizy/agent-kit/.github/workflows/publish-cli.yml@refs/tags/<tag>`          |
| `signature.certificate.issuer`                 | `https://token.actions.githubusercontent.com`                                                        |
| `signature.certificate.sourceRepositoryURI`    | `https://github.com/mnaimfaizy/agent-kit`                                                            |
| `signature.certificate.sourceRepositoryRef`    | `refs/tags/<tag>`                                                                                    |
| `signature.certificate.sourceRepositoryDigest` | the prepared commit                                                                                  |
| `signature.certificate.runnerEnvironment`      | `github-hosted`                                                                                      |
| `signature.certificate.runInvocationURI`       | `https://github.com/mnaimfaizy/agent-kit/actions/runs/<number>/attempts/<number>`, which is recorded |
| `statement.predicateType`                      | `https://slsa.dev/provenance/v1`                                                                     |
| `statement.subject`                            | exactly one entry, whose `digest.sha512` is the fetched archive's, in hex                            |

A `gh` that cannot be read, is over 256 MiB, is too old, does not start, fails, runs into a limit or prints anything else is `provenance-unverified`. The detail names an option or a key, and nothing that `gh` printed is repeated.

## `record`: the checks, in order

`record` has no `--repo`, and needs `git` only to know the tool's own revision. So it cannot tell that `--out` lies in the clone of an earlier step.

| Order | `reason`              | Refused when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1     | `usage`               | as for `prepared`, without what it says of tags, `python3` and `--repo`; or `--qualification-sha256` is not 64 lower-case hex characters                                                                                                                                                                                                                                                                                                                                                               |
| 2     | `tool-unclean`        | as for `prepared`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 3     | `publication-invalid` | `publication.json` does not have its given digest, cannot be read, is over 32 MiB, breaks its schema or is not in canonical bytes                                                                                                                                                                                                                                                                                                                                                                      |
| 4     | `self-verification`   | the tool's own revision is one of the two commits that `publication.json` names                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 5     | `publication-invalid` | `digest` or `reason` in `publication.json` is not what its two archives' digests give; or row 3 for `expected.json`; or it is not the one that `publication.json` names, or has another tag, commit, tree or archive digest                                                                                                                                                                                                                                                                            |
| 6     | `install-unverified`  | a line is missing, cannot be read or is over 1 MiB; it is not exactly the verifier's one line; it is not of the kind `release`, or is for another `expected.json`, package, version or archive; its verifier commit is not known, or is the candidate or the prepared commit; its `prefix` is not a plain absolute path, or its `package_root` is not the one of that prefix and package; or the two lines have the same prefix, one prefix lies inside the other, or `installed` or `commands` differ |

## The files it writes

Each is in the builder's canonical bytes and has a schema that allows no other key. `published` writes both of its files or none.

### `preparation.json`

The file has the form of `scripts/release-preparation.schema.json`, in the builder's canonical bytes. It holds:

- `tool.commit`, the tool's own revision;
- `from` and `tag`;
- `candidate` and `prepared`, each with its `commit`, `tree` and `manifest_sha256`;
- `explained_sha256`, or `none`;
- `archive`, with its `sha256` and `sha512`;
- `paths`, the full list above in byte order, each with its `path`, `class`, `old` and `new`.

### `expected.json`

The identity that the [verifier](package-verification.md#the-expected-identity) takes for a published release, in the form of `scripts/cli-package-expected.schema.json`. The product, the repository, the contents and the transformations are the second manifest's, and the digests are the fetched archive's. That form has no place for the tool's own revision.

### `publication.json`

The file has the form of `scripts/release-publication.schema.json`. It has no field that says "passed", because it exists only then. It holds:

- `tool.commit`; `tag`, with its `name` and the tag `object`; and `candidate` and `prepared`, each with its `commit` and `tree`;
- `prepared_archive` and `published_archive`, each with its `sha256` and `sha512`, and for the second the `modes` that packing changed;
- `digest`, `same` or `differs`, and `reason`, or `none`;
- `run_url`, and the `version` and `sha256` of `gh`;
- the SHA-256 of the registry's two answers, the trusted roots, `preparation.json`, the prepared manifest and `expected.json`, so that a reviewer can repeat each step.

### `publication-record.json`

The file has the form of `scripts/release-publication-record.schema.json`. It holds `tool.commit`, all of `publication.json` as `publication`, its digest, the two lines as `archive_install` (from `--install-line`) and `registry_install` (from `--check-line`), and `qualification_sha256`.

## Limits

- **A pass judges no text and no explanation.** The tool checks the shape of the changelog and that the notes are finished. Whether they are right, whether an explanation is true and whether its evidence was enough, a person decides.
- **`--from` is not always checked.** When the candidate names `--tag` already, nothing in it says which tag came before. The tool then prints that `--from` was not checked, and a wrong one leaves pins that nobody moved out of the list.
- **Mentions after a stable `--from` are not listed.** Prepare moves only what is shaped like a pin then, and lists the other mentions for a person to check. The tool does not list them. Read Prepare's own output.
- **A stable release after a pre-release always needs an explanation for `README.md`.** Prepare leaves its Status line to a person then, so the file is not what Prepare makes.
- **A `binary` or `diff` attribute is not read.** Prepare finds pins with `git grep -I`, which obeys both. The tool looks only for a NUL byte in the first 8,000 bytes, as Git does without an attribute. This repository sets neither.
- **A new `bin` entry can make a packed file executable.** npm gives a `bin` file its execute bit at install. `prepared` compares the modes that Git has in the two commits, so there it shows only as a change of `cli/package.json`, which a person explains.
- **How Git recorded a file's mode is not compared.** A tree can hold a mode such as `100664`, which Git reads as `100644`. In a folder where nothing else changed, that is a `subject-delta`; beside a listed change it is not seen. The checked-out files are the same either way.
- **A candidate changelog with CRLF line ends is refused.** Prepare writes the whole file with LF, so the older text is no longer the candidate's, byte for byte.
- **A file that is not UTF-8 counts as not rewritten,** though it holds the version. Prepare itself stops there.
- **The refs and the fetched files are what was fetched last.** The tool fetches nothing, and cannot tell that a file is fresh.
- **A candidate that changes the release scripts** needs a reviewed revision with the same scripts that is neither commit. Without one, choose a later candidate.
- **No record of a real release exists yet.** The suites use made-up releases.
- **How a prefix was filled is not shown.** The verifier's line does not say which command printed it or where the install came from. The person who ran the ordinary install states it.
- **That the Qualification record is the right one is not shown.** The reviewer checks that its digest is the accepted record's, for this commit, tag and `preparation.json`.
- **Reproducible packing is not shown.** The tool records `same` or `differs` for one release. Whether a reason for `differs` is good, a person decides.
- **The provenance rests on GitHub's and Sigstore's signing services.**
- **A `gh` replaced in place is not seen.** The tool hashes the file and then starts it by the same resolved path. Another file written to that path between the two is not noticed.
- **Only `gh` itself is stopped at the time limit,** not a program that it may have started.
- **A module that does not load is not `tool-unclean`.** If a JavaScript file that the tool imports is missing or broken, or the schema that the [builder](candidate-manifest.md) parses for itself, `scripts/candidate-manifest.schema.json`, Node stops with its own message before the tool can compare anything. It exits 1 and writes nothing.
- **A tool that is killed between its two writes** can leave `expected.json` alone in `--out`. Without `publication.json` it is no result: empty the folder and run `published` again.

## The tests

Each suite makes its releases at test time with the real `prepare`, in a temporary clone of a temporary origin, and runs the tool and the builder from a clean checkout of their own (`scripts/reconcile-release-fixtures.mjs`). `scripts/reconcile-release-fixture.int.test.mjs` checks what `prepare` made. `-usage` covers rows 1 to 3 and planted programs, `-start` rows 4 to 12, `-differences` rows 13, 16 and 17, `-package` rows 14, 15, 18 and 19, `-order` that the earlier reason wins, and `-compare` the releases that pass. `-own-files` covers edits that `git status` does not notice, for all three commands.

For `published`, `-published-usage` covers rows 1 and 2, `-published` rows 3 to 7, `-published-provenance` row 8, `-published-result` rows 9 and 10 and what is written, and `-published-order` that the earlier reason wins. A stand-in plays `gh`: it records its arguments, environment and files, and answers what a test tells it. No test starts a real `gh` or reaches a registry. `-record` runs the real verifier from the clean checkout and records its own lines. It fills the second prefix offline from the archive, because a test cannot use the registry.

`scripts/reconcile-release.static.test.mjs` reads the sources: the programs started, the files needed and the schemas.
