# The Release approval

**Built, not in use.** A [Release approval](../../GLOSSARY.md#what-ships) is the file by which the maintainer approves one published release for confidential use. `scripts/release-approval.mjs` is maintainer tooling that writes one, with the files it names, and checks one. **One workflow reads an approval, the [confidential audit](workflow-publication.md#the-checks-of-the-cli). No Caller uses that workflow, nothing compares an approval before a merge by itself, and none exists.** The comparison before a merge is later work of [#1210](https://github.com/mnaimfaizy/agent-kit/issues/1210).

An ordinary release needs none of this, and a Consumer without a confidential policy sees none of it.

- **What it approves.** One release, by its version, its commit and the digest of its expected identity. The accepted [Publication record](release-reconciliation.md) is the evidence that it names. That record alone approves nothing for this use.
- **What it is not.** It grants no authority to publish or to turn on Confidential delivery ([ADR 0076](../adr/0076-a-release-is-qualified-by-an-accepted-record-and-its-publication-is-checked-against-it.md) point 8).

## The form

`approval.json` has the schema `scripts/release-approval.schema.json`, these keys and no other, in canonical bytes (`serialise` of `scripts/candidate-manifest.mjs`):

| Key                           | Value                                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `version`, `kind`             | `1`, `"release-approval"`                                                                                            |
| `product`                     | `name` and `version` of the CLI package                                                                              |
| `release_commit`              | the full commit of the release                                                                                       |
| `expected_sha256`             | the SHA-256 of `expected.json`, as the accepted Publication record names it                                          |
| `publication_record_sha256`   | the SHA-256 of that record                                                                                           |
| `verifier`                    | `commit`, a full commit, and `files`: the `path` and the `sha256` of each of the five verifier files, sorted by path |
| `approver`                    | a GitHub login                                                                                                       |
| `state`                       | `"approved"` or `"withdrawn"`                                                                                        |
| `signature`, `expires`, `use` | `null`                                                                                                               |

`signature`, `expires` and `use` are kept for later work. Until that work is merged, any other value than `null` in one of them is refused. Nothing ignores them.

## The set

An approval travels with what it names. One folder, the **approval set**, holds exactly these seven files:

```text
approval.json
expected.json
verifier/cli/src/harness/custom/schema.mjs
verifier/scripts/candidate-manifest.mjs
verifier/scripts/candidate-manifest.schema.json
verifier/scripts/cli-package-expected.schema.json
verifier/scripts/verify-cli-package.mjs
```

`expected.json` is the release's [expected identity](package-verification.md#the-expected-identity), and `verifier/` holds the [package verifier](package-verification.md) at the verifier's commit.

| Where                                                            | What                                                                                                                               |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `release-approvals/<version>/` in this repository                | **published**, by a reviewed pull request into `main`, after the release                                                           |
| `.github/agent-kit/approved-release/` in a Consumer's repository | **taken in**, by a reviewed change of theirs. It holds one set, for the version that the confidential workflow there is to install |

A set is outside the CLI archive and is not a Kit-owned path. `init`, `upgrade` and `doctor` do not write, move or read it. A repository may update the Kit first and take the set in afterwards.

**The five paths and today's form of `expected.json` belong to version 1 of the approval.** The tool holds the paths as a list of its own. If the verifier's files change, the approval gets a new version and the tool still reads version 1. A later change of the expected identity must also keep today's form readable. Otherwise every published set would fail `check-all` from that day on.

## The commands

The tool needs Linux and `git` 2.41 or later, and uses Node built-ins and modules of this repository. It reads no secret, reaches no network and changes nothing on GitHub. It reads a set as data and runs nothing from it.

```bash
node scripts/release-approval.mjs make --record <file> --record-sha256 <hex> \
  --expected <file> --verifier-commit <commit> --approver <login> --out <dir>
node scripts/release-approval.mjs check <folder> [--published <folder>] [--without-history]
node scripts/release-approval.mjs check-all
```

Each option is given once, as `--name value` or `--name=value`. A pass exits 0. A refusal prints one line on stderr, `refused: <reason>: <detail>`, and exits 1; `usage` exits 2. A detail names an option, a key or a path, never what a file holds, with control characters written as `\u{…}`. Any other error prints `failed: unexpected error` and exits 1.

**The repository is the tool's own clone,** the one that `scripts/release-approval.mjs` lies in. No option names another. It has to be able to answer: a clone that is shallow or partial, that has a ref under `refs/replace/` or a grafts file, is refused `history`, because Git could then fetch from the network or show another history. So is one where Git cannot read a commit it needs to compare the two.

### `make`

`make` writes a set from an accepted Publication record, its expected identity and a verifier commit. The five files come from Git's objects of `--verifier-commit`, never from working files. `--out` is an existing, empty folder and may lie in this clone. `make` judges the finished set as `check` does and writes it only then, all of it or nothing.

**The person who runs it says that the record is accepted.** The tool cannot know that, and prints so. It also prints which verifier commit each of the record's two installs used, or `none`. They may differ from `--verifier-commit`; compare them. A commit there that is the release's own or its candidate's is a reason not to approve: the package was then checked by its own revision.

| Reason              | When, in this order                                                                                                                                                                                                                                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `usage`             | a wrong option; an `--approver` that is no login; a `--verifier-commit` that is not written in full; an `--out` that is no empty folder; no Linux; no `git` 2.41 or later                                                                                                                                                                           |
| `history`           | the clone cannot answer                                                                                                                                                                                                                                                                                                                             |
| `record-invalid`    | `--record` does not have its given digest, the form of `scripts/release-publication-record.schema.json` or canonical bytes; its `publication_sha256` is not the digest of its own `publication`; or one of its two installs is not of the kind `release`, or names another expected digest, archive, package or version than the rest of the record |
| `expected-identity` | `--expected` does not have the digest that the record names, is no release's identity, or its tag, commit, tree, archive digests or product are not the record's                                                                                                                                                                                    |
| `verifier-commit`   | the verifier's commit is the record's candidate, or row 8 below refuses it                                                                                                                                                                                                                                                                          |
| `verifier-file`     | that commit lacks one of the five files                                                                                                                                                                                                                                                                                                             |
| `approval-invalid`  | the release's version is not in the form of the Release line's                                                                                                                                                                                                                                                                                      |

`check` cannot see that a verifier's commit is the candidate, because the approval does not name the candidate. Only `make` refuses that.

### `check`

`check` judges one set. The first reason that fits is the one it gives:

| #   | Reason              | When                                                                                                                                                                                                                                                                                                                         |
| --- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `usage`             | a wrong option or folder; no Linux; no `git` 2.41 or later, where one is needed                                                                                                                                                                                                                                              |
| 2   | `set-files`         | a file is missing or extra, a folder is extra, even an empty one, a name is a link or no regular file or is not UTF-8, or a file is over its limit: 64 KiB for `approval.json`, 32 MiB for any other                                                                                                                         |
| 3   | `later-field`       | `signature`, `expires` or `use` is there and is not `null`                                                                                                                                                                                                                                                                   |
| 4   | `approval-invalid`  | `approval.json` is not UTF-8 or JSON, not of the schema or not in canonical bytes; `approver` is no login; `product` is not this package at a version of the Release line; or `verifier.files` are not the five paths, each once and sorted                                                                                  |
| 5   | `withdrawn`         | `state` is not `"approved"`                                                                                                                                                                                                                                                                                                  |
| 6   | `digest`            | `expected.json` or a verifier file has another SHA-256 than the approval names                                                                                                                                                                                                                                               |
| 7   | `expected-identity` | the verifier's own reader refuses `expected.json`, it is not of the kind `release`, or its product, commit or tag is not the approval's                                                                                                                                                                                      |
| 8   | `verifier-commit`   | the verifier's commit is the release's. Then, after `history` for a clone that cannot answer: one of the two is no commit in this clone, the clone's object format or the release's tree is not what `expected.json` says, or the verifier's commit is no proper ancestor of the release's. So a release never checks itself |
| 9   | `verifier-file`     | a file is not, byte for byte, the regular file at its path in the verifier's commit. So an approval cannot name a good commit and carry other files                                                                                                                                                                          |
| 10  | `published`         | with `--published` only: the two sets are not equal, byte for byte                                                                                                                                                                                                                                                           |

The execute bit of a file is not judged. `<folder>` itself may be a link; nothing in it may be one.

- **`--published <folder>`** compares the set with another one. That one is judged first, by rows 2 to 9, and its details start with `--published: `, so a withdrawn publication refuses. The two folders may not be the same one or lie in each other. Both paths are printed. The tool does not know where a folder came from.
- **`--without-history`** starts no program. It checks neither that the two commits exist, nor the release's tree, nor the ancestry, nor that the verifier files are those of the verifier's commit. It still refuses equal commits. It prints a line for each thing it left out, and its last line says that this was not a full check. A set that lies in this clone is refused `usage` with it, because the clone's history can answer.

### `check-all`

`check-all` judges every entry of `release-approvals/` in this clone: that its name is its approval's version, and rows 2 to 9. A withdrawn set is judged on every row but 5. An entry of another name or a link is refused `set-files`, and so is a `release-approvals` that is a link or a file. It prints a line for each set with its state, or that there is no published set. **It stops at the first refusal and prints that one line alone,** so correct it and run the command again to see whether there is another.

The job **Lint and format** of `ci.yml` runs it on every pull request, from a fork too, and on every push to `main`. That job has the whole history. The step comes before any package is installed.

`check-all` judges the sets as they are now. It does not compare them with an earlier version: a deleted set, a withdrawal that is taken back, and a change of several files that fit together show only in the review.

## Publishing an approval

After a release that confidential use relies on, once its Publication record is [accepted](release-reconciliation.md#after-the-cut):

1. In a full, up-to-date clone, make a branch from `main` and an empty folder `release-approvals/<version>`. `<version>` is the tag without its `v`.
2. Choose `<commit>`: a reviewed commit whose verifier you accept, and a proper ancestor of the release's commit. The tool cannot see whether it was reviewed.
3. Run `make`, with the record's SHA-256 taken from its acceptance, not from beside a copy of the file:

   ```bash
   node scripts/release-approval.mjs make --record <file> --record-sha256 <hex> \
     --expected <file> --verifier-commit <commit> --approver <login> --out release-approvals/<version>
   ```

4. Run `node scripts/release-approval.mjs check release-approvals/<version>`.
5. Open a pull request into `main`. **The one that adds the first approval also adds `/release-approvals/` to `.github/CODEOWNERS`.**
6. The reviewer compares the record's digest, the approver, the verifier's commit and the printed digests with the accepted record. That review is the approval.

If another release holds `main` at that time, the merge starts that release's qualification again (ADR 0076 point 3).

**A published set never changes,** but for its `state`. `prepare` leaves `release-approvals/` alone, and so do Git's line-end conversion, the formatter, the commit hooks, the comment gate, the inventory of install sites and the two suites that look for retired names. Each skips that one folder at the top of the repository and nothing wider.

## Withdrawing an approval

The tool has no command for it. `approval.json` is one line without spaces and without a line break at its end. In a reviewed pull request, change the one word of its `state`, from the top folder of the clone:

```bash
sed -i 's/"state":"approved"/"state":"withdrawn"/' release-approvals/<version>/approval.json
node scripts/release-approval.mjs check-all
```

`check-all` must print `release-approvals/<version>: withdrawn`. An editor that adds a line break at the end of the file makes it `approval-invalid`, because the bytes are then not the canonical ones. The command adds none.

From then on `check` refuses the set `withdrawn`, and so does every comparison with it through `--published`. `check-all` still passes and prints the state.

**A withdrawal does not reach a Consumer who has taken the set in.** Their copy still says `"approved"`. So the maintainer then also publishes a security advisory, or a note, that asks Consumers to remove `.github/agent-kit/approved-release/`. An end date is later work.

## Taking a set in

A Consumer copies the published folder, byte for byte, to `.github/agent-kit/approved-release/` in a reviewed change. Nothing compares it before the merge by itself, so a person does, from a fresh and full clone of this repository at its `main`:

```bash
git clone https://github.com/mnaimfaizy/agent-kit.git <clone>
node <clone>/scripts/release-approval.mjs check <their-repository>/.github/agent-kit/approved-release \
  --published <clone>/release-approvals/<version>
```

It must exit 0, and the second path it prints must be the clone's. This runs neither the package nor any file of the set.

**A formatter or a hook in the Consumer's repository may rewrite the files,** and Git may convert their line ends. Every such change is refused. Exclude the folder there, for example with `/.github/agent-kit/approved-release/** -text` in `.gitattributes` and an entry in the formatter's ignore file.

## What the workflow does with a set

Both jobs of the confidential audit that run the CLI read the set from the Git objects of the trusted commit, at each install and at each check. What they judge, in which order and with which words is on [the resolver's page](cli-resolver.md#an-approved-release).

**What a run cannot check.** It has no history of this repository: not that the two commits exist, nor their order, nor that the verifier files are those of the verifier's commit. It cannot see that the set is the published one, or that a published approval was withdrawn since. So the comparison above, by a person, is what stands between a forged set and a run.

**Between an update of the Kit and the set that fits it, the confidential path refuses.** An update moves the version that the workflow installs, and the set names one version. Until the matching set is taken in, every run stops with `pin`; without any set it stops with `absent`. Both stop before any secret of the job that installs, although the job `start` has by then used the start key and asked for an identity token. Nothing else of the Kit is affected. The set may come in a later change than the update, or in the same one.

## What stays unproven

- **That the set is the published one.** A pass without `--published` does not show it. A forged set with the real tag, commit and tree and with other archive digests passes. With `--published`, the tool knows only that two folders are equal, not where the second came from.
- **The archive's digests, the record's digest and `approver`.** Nothing in the set or the clone proves them. `approver` is text; the review of the pull request into `main` is what counts.
- **That the record is accepted.** The person who runs `make` says so.
- **That the release's commit is on `main`, or that a tag points at it.** The clone only has to hold the commit, and the clone of a pull request's CI run also holds that pull request's own commits. The accepted record and the review of the pull request show it.
- **That the verifier's commit was reviewed.** An ancestor of the release need not have been. The person who approves looks at that.
- **That a withdrawal is known.** See [above](#withdrawing-an-approval).
- **What `--without-history` leaves out.** A made-up commit passes there.
- **That a damaged clone is named as such.** A damaged schema that the tool reads itself ends in `failed: unexpected error`. A file that a module parses or imports as it loads, such as `scripts/candidate-manifest.schema.json`, ends in Node's own message, before the tool can print anything. Both exit 1, and neither is a pass.
- **A real release.** No Publication record and no approval exists. Every one in the suites is made up.
- **A run on GitHub.** The workflow's texts ran against made-up releases and a stand-in for the registry only ([what only GitHub can show](workflow-publication.md#what-only-github-can-show)).

## The tests

Every release, record, approval and commit is made up, and no test reaches a network. The clone is a temporary repository that holds the tool's files.

| Suite                                                     | What it shows                                                                                                                                                                 |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/release-approval.static.test.mjs`                | what the tool loads, that `git` is its only program and only reads, its copies of other modules' rules, the five paths, the schema, and that nothing under `cli/` names a set |
| `scripts/release-approval-check.int.test.mjs`             | the usage of `check`, what a pass prints and what it does not show                                                                                                            |
| `scripts/release-approval-files.int.test.mjs`             | row 2                                                                                                                                                                         |
| `scripts/release-approval-form.int.test.mjs`              | rows 3 to 5: each key changed, missing and added alone                                                                                                                        |
| `scripts/release-approval-identity.int.test.mjs`          | rows 6 and 7                                                                                                                                                                  |
| `scripts/release-approval-history.int.test.mjs`           | rows 8 and 9, each unfit clone, and `--without-history`                                                                                                                       |
| `scripts/release-approval-published.int.test.mjs`         | row 10 and the forged sets                                                                                                                                                    |
| `scripts/release-approval-order.int.test.mjs`             | where two rows fit, the earlier one wins                                                                                                                                      |
| `scripts/release-approval-make.int.test.mjs`              | `make`: each reason, and that a refusal leaves nothing                                                                                                                        |
| `scripts/release-approval-check-all.int.test.mjs`         | `check-all`                                                                                                                                                                   |
| `scripts/release-approval-planted.int.test.mjs`           | planted programs and files that never run, and the fixed words of an unexpected error                                                                                         |
| `scripts/release-approval-release.int.test.mjs`           | the whole way, from a made-up release through `published`, `record` and `make` to `check`                                                                                     |
| `scripts/release-approval-consumer.int.test.mjs`          | that `init`, `doctor` and `upgrade` neither name nor write a set or the workflow that reads one, and that no example or Factory Caller names them                             |
| `scripts/security-confidential-package-sets.int.test.mjs` | good and bad sets, each by the workflow's text and by `check`, and where the two differ                                                                                       |
| `scripts/release-approval-exceptions.int.test.mjs`        | who leaves the published sets alone, and that the folders beside them are still checked                                                                                       |

`scripts/release-tooling-contract.test.py` runs a release bump over a made-up set and finds every byte unchanged, and holds the CI step in its place.
