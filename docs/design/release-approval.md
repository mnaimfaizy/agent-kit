# The Release approval

**Built, not in use.** A [Release approval](../../GLOSSARY.md#what-ships) is the file by which the maintainer approves one published release for confidential use. `scripts/release-approval.mjs` is maintainer tooling that writes one, with the files it names, and checks one. **One workflow reads an approval, the [confidential audit](workflow-publication.md#the-checks-of-the-cli). No Caller uses that workflow, and no approval exists.** A second workflow, the [check before a merge](#the-check-before-a-merge), compares a set that a pull request proposes with the published one. No Consumer uses it either ([#1210](https://github.com/mnaimfaizy/agent-kit/issues/1210)).

The maintainer can sign an approval for tests or for general use, with an end ([Signed files](signed-files.md)). **A signature admits nothing yet,** and the build holds no public key.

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
| `signature`, `expires`, `use` | all three `null`, or all three set, as below                                                                         |

- **All three `null`:** the approval is for the package check alone, and admits no audit.
- **All three set:** `use` is `"test"` or `"general"`; `expires` is `YYYY-MM-DDTHH:MM:SSZ`, a real moment; `signature` is 268 characters of base64, the maintainer's [signature](signed-files.md#the-signature) over the file with `signature` set to `null`.

Any mixture or other form is refused, for a `withdrawn` approval too. **`check` judges the form only.** It does not verify the signature, because a later commit may hold another public key, and it does not judge `expires`, so an approval that has ended still passes: a finished report must stay deliverable. The [host tool](#a-copy-on-a-local-host), the resolver's texts and the evidence reader do the same. Admission, which is not built, will judge both.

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
| `verifier-commit`   | the verifier's commit is the record's candidate, or row 7 below refuses it                                                                                                                                                                                                                                                                          |
| `verifier-file`     | that commit lacks one of the five files                                                                                                                                                                                                                                                                                                             |
| `approval-invalid`  | the release's version is not in the form of the Release line's                                                                                                                                                                                                                                                                                      |

`check` cannot see that a verifier's commit is the candidate, because the approval does not name the candidate. Only `make` refuses that.

### `check`

`check` judges one set. The first reason that fits is the one it gives:

| #   | Reason              | When                                                                                                                                                                                                                                                                                                                                                                        |
| --- | ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | `usage`             | a wrong option or folder; no Linux; no `git` 2.41 or later, where one is needed                                                                                                                                                                                                                                                                                             |
| 2   | `set-files`         | a file is missing or extra, a folder is extra, even an empty one, a name is a link or no regular file or is not UTF-8, or a file is over its limit: 64 KiB for `approval.json`, 32 MiB for any other                                                                                                                                                                        |
| 3   | `approval-invalid`  | `approval.json` is not UTF-8 or JSON, not of the schema or not in canonical bytes; `signature`, `expires` and `use` are a mixture or of another form (`approval-invalid: approval.json: signature, expires, use`); `approver` is no login; `product` is not this package at a version of the Release line; or `verifier.files` are not the five paths, each once and sorted |
| 4   | `withdrawn`         | `state` is not `"approved"`                                                                                                                                                                                                                                                                                                                                                 |
| 5   | `digest`            | `expected.json` or a verifier file has another SHA-256 than the approval names                                                                                                                                                                                                                                                                                              |
| 6   | `expected-identity` | the verifier's own reader refuses `expected.json`, it is not of the kind `release`, or its product, commit or tag is not the approval's                                                                                                                                                                                                                                     |
| 7   | `verifier-commit`   | the verifier's commit is the release's. Then, after `history` for a clone that cannot answer: one of the two is no commit in this clone, the clone's object format or the release's tree is not what `expected.json` says, or the verifier's commit is no proper ancestor of the release's. So a release never checks itself                                                |
| 8   | `verifier-file`     | a file is not, byte for byte, the regular file at its path in the verifier's commit. So an approval cannot name a good commit and carry other files                                                                                                                                                                                                                         |
| 9   | `published`         | with `--published` only: the two sets are not equal, byte for byte                                                                                                                                                                                                                                                                                                          |

The execute bit of a file is not judged. `<folder>` itself may be a link; nothing in it may be one.

- **`--published <folder>`** compares the set with another one. That one is judged first, by rows 2 to 8, and its details start with `--published: `, so a withdrawn publication refuses. The two folders may not be the same one or lie in each other. Both paths are printed. The tool does not know where a folder came from.
- **`--without-history`** starts no program. It checks neither that the two commits exist, nor the release's tree, nor the ancestry, nor that the verifier files are those of the verifier's commit. It still refuses equal commits. It prints a line for each thing it left out, and its last line says that this was not a full check. A set that lies in this clone is refused `usage` with it, because the clone's history can answer.

### `check-all`

`check-all` judges every entry of `release-approvals/` in this clone: that its name is its approval's version, and rows 2 to 8. A withdrawn set is judged on every row but 4. An entry of another name or a link is refused `set-files`, and so is a `release-approvals` that is a link or a file. It prints a line for each set with its state, or that there is no published set. **It stops at the first refusal and prints that one line alone,** so correct it and run the command again to see whether there is another.

The job **Lint and format** of `ci.yml` runs it on every pull request, from a fork too, and on every push to `main`. That job has the whole history. The step comes before any package is installed.

`check-all` judges the sets as they are now. It does not compare them with an earlier version: a deleted set, a withdrawal that is taken back, and a change of several files that fit together show only in the review.

## Publishing an approval

After a release that confidential use relies on, once its Publication record is [accepted](release-reconciliation.md#after-the-cut):

1. In a full, up-to-date clone, make a branch from `main` and an empty folder `release-approvals/<version>`. `<version>` is the tag without its `v`.
2. Choose `<commit>`: a reviewed commit whose verifier you accept, and a proper ancestor of the release's commit. The tool cannot see whether it was reviewed. **An approval that is to be signed needs a commit that already knows the signed form:** a host runs the tool from a clone at this commit, and an older one refuses a signed approval. The tool cannot see this either.
3. Run `make`, with the record's SHA-256 taken from its acceptance, not from beside a copy of the file:

   ```bash
   node scripts/release-approval.mjs make --record <file> --record-sha256 <hex> \
     --expected <file> --verifier-commit <commit> --approver <login> --out release-approvals/<version>
   ```

4. Run `node scripts/release-approval.mjs check release-approvals/<version>`.
5. Open a pull request into `main`. **The one that adds the first approval also adds `/release-approvals/` to `.github/CODEOWNERS`.**
6. The reviewer compares the record's digest, the approver, the verifier's commit and the printed digests with the accepted record. That review is the approval.

If another release holds `main` at that time, the merge starts that release's qualification again (ADR 0076 point 3).

**A version has one published approval at a time.** A reviewed pull request into `main` may replace `approval.json` by one that differs only in `use`, `expires`, `approver`, `signature` and `state`: this is how an approval is [signed and renewed](signed-files.md#the-maintainers-way). Every other file of a published set never changes. A replaced approval is another file with another digest, so a Consumer takes it in again, and a host [while nothing runs](host-package.md#the-approval). `prepare` leaves `release-approvals/` alone, and so do Git's line-end conversion, the formatter, the commit hooks, the comment gate, the inventory of install sites and the two suites that look for retired names. Each skips that one folder at the top of the repository and nothing wider.

## Withdrawing an approval

Withdrawing needs no key: the old signature stays and counts for nothing. Whoever can change the file can put the approved one back, and its signature is good again until it ends; the review of that change guards it. The tool has no command for it. `approval.json` is one line without spaces and without a line break at its end. In a reviewed pull request, change the one word of its `state`, from the top folder of the clone:

```bash
sed -i 's/"state":"approved"/"state":"withdrawn"/' release-approvals/<version>/approval.json
node scripts/release-approval.mjs check-all
```

`check-all` must print `release-approvals/<version>: withdrawn`. An editor that adds a line break at the end of the file makes it `approval-invalid`, because the bytes are then not the canonical ones. The command adds none.

From then on `check` refuses the set `withdrawn`, and so does every comparison with it through `--published`. `check-all` still passes and prints the state.

**A withdrawal does not reach a Consumer who has taken the set in.** Their copy still says `"approved"`. So the maintainer then also publishes a security advisory, or a note, that asks Consumers to remove `.github/agent-kit/approved-release/`. A signed approval also has an end, which only admission, not built yet, will judge.

## Taking a set in

A Consumer copies the published folder, byte for byte, to `.github/agent-kit/approved-release/` in a reviewed change. Where the repository has the [check before a merge](#the-check-before-a-merge), that compares it. For the first set, for any set before the check is there, and in a repository without the check, a person does, from a fresh and full clone of this repository at its `main`:

```bash
git clone https://github.com/mnaimfaizy/agent-kit.git <clone>
node <clone>/scripts/release-approval.mjs check <their-repository>/.github/agent-kit/approved-release \
  --published <clone>/release-approvals/<version>
```

It must exit 0, and the second path it prints must be the clone's. This runs neither the package nor any file of the set.

**A formatter or a hook in the Consumer's repository may rewrite the files,** and Git may convert their line ends. Every such change is refused. Exclude the folder there, for example with `/.github/agent-kit/approved-release/** -text` in `.gitattributes` and an entry in the formatter's ignore file.

### A copy on a local host

The [host tool](host-package.md), which only the dormant [local publication](local-publication.md#the-package-check-on-this-path) calls, judges a set that an administrator copies to `/opt/agent-kit-confidential/approval/` on a Linux host. Compare it with the published one first, as above. The tool runs this file's `check --without-history` on it at each start and check, and runs from a clone detached at the set's verifier commit. So that commit has to hold `scripts/host-package.mjs`: a set that names an earlier one cannot be used on a host.

## The check before a merge

A reusable workflow, `release-approval-check-reusable.yml`, compares the set that a pull request proposes with the published one, before the merge. **It is built and not in use: no Consumer calls it.** `init` and `upgrade` do not add it, and `doctor` does not ask for it. A repository without a confidential policy needs none of this. Neither does the Orchestrate engine's own path, which reads no approval set from the repository, only [the one on its host](local-publication.md#the-package-check-on-this-path); below, the confidential path is the one of the workflow.

It reads the pull request's files as data through GitHub's API, with a token that may only read. It holds no secret, takes no input, checks nothing out, and runs nothing from the pull request.

### What a public repository must allow

**Since 2 December 2026 GitHub blocks `pull_request_target` in public repositories, unless an Actions policy of the repository, the organisation or the enterprise allows it.** A policy can name one workflow file. Private and internal repositories are not affected ([GitHub's text](https://docs.github.com/en/actions/how-tos/administer/control-workflow-execution)). So a public repository allows exactly its one Caller file of this check, and no other.

`pull_request` is no way out. A pull request could then change its own check, and the check refuses that event.

What a check that a rule demands shows while the event is blocked is not known.

### The Caller

Add this file by hand, for example as `.github/workflows/release-approval-check.yml`, in a pull request that a person reviews:

<!-- prettier-ignore -->
```yaml
name: release-approval-check

on:
  pull_request_target:
    types: [opened, reopened, synchronize, edited]
    # This must be the repository's default branch.
    branches: [main]

permissions:
  contents: read

concurrency:
  group: release-approval-check-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  check:
    uses: mnaimfaizy/agent-kit/.github/workflows/release-approval-check-reusable.yml@v1.0.0-beta.25
```

- **The tag must be a release that holds this workflow.** Look for the file at that tag before you add the Caller; an older release does not have it. `agent-kit upgrade` then moves the tag with the other pins.
- **`branches` must name the default branch.** The filter keeps a second pull request with the same head, into another branch, from putting a green result beside a refusal. If the default branch gets another name, change it here too. With a wrong name no run starts, and nobody sees that unless a rule demands the check.
- **After the set-up, look whether the next pull request shows a run.**
- **The check stops a merge only where rules demand it.** The repository's own rules must demand the check, and they must also demand that a branch is up to date before merging ("Require branches to be up to date before merging"). Without that, a green check says nothing of the merged result. Protect the workflow files by a review of code owners as well.

The pull request that adds the Caller is not checked by it, and neither is a set that comes before it or with it. A person compares that one, [with the command above](#taking-a-set-in).

### What it compares

It compares the merge base of the pull request and the default branch with the pull request's head, at three places: the Caller, `.github/workflows/factory-security.yml` and `.github/agent-kit/approved-release/`. If neither the set nor the called version changes, there is nothing to compare. Otherwise it reads the published set at the tip of `main` of this repository, which it knows by its name and its numeric ID, and compares every file byte for byte.

**The line that counts** is the one in `factory-security.yml` that calls the confidential audit, in this form and with nothing after it:

```yaml
uses: mnaimfaizy/agent-kit/.github/workflows/security-confidential-reusable.yml@v<version>
```

Any other line that names that file is refused: a branch, a commit, another repository, quotes, a comment behind the tag, a second call. A comment line of its own may name it, unless it holds a carriage return before its end or one of the line breaks U+0085, U+2028 and U+2029, behind which a call could hide.

### What it refuses

A refusal is one line, `refused: <word>`, as an error of the run and in its summary, and the run fails. The first word that fits is the one it gives. It prints no file name and no content.

| Word          | When                                                                                                                                                                             | What to do                                                                                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `unpublished` | no set is published for the version that the proposed `approval.json` names                                                                                                      | Do not merge the set. Take one of a version in `release-approvals/`, or wait until this one is published                                                                               |
| `differs`     | a file is not the published one, byte for byte                                                                                                                                   | Copy the published folder again. If a formatter, a hook or Git's line ends changed it, [exclude the folder](#taking-a-set-in). If neither explains it, treat the set as forged         |
| `version`     | the set is the published one, but `factory-security.yml` calls another version                                                                                                   | Take the set of the called version, or move the line in the same pull request                                                                                                          |
| `withdrawn`   | the published approval was withdrawn, whatever the proposed copy says                                                                                                            | Do not merge it. Remove the set, and wait for another approved release                                                                                                                 |
| `set-files`   | the set is not exactly the [seven files](#the-set), each a regular file within its limit, or a link stands in place of its folder or of one above it                             | Copy the published folder whole, with nothing beside it                                                                                                                                |
| `approval`    | the proposed `approval.json` names no version of the Release line                                                                                                                | Copy the published folder again                                                                                                                                                        |
| `pin`         | `factory-security.yml` is a link, no regular file or over 1 MiB, or a line in it names the confidential audit in another form                                                    | Write the one line as above                                                                                                                                                            |
| `caller`      | the pull request changes the Caller of this check in more than its tag, removes or renames it, or makes it a link or larger than 64 KiB                                          | Leave the Caller as it is. A repository that wants another Caller, or none, merges that change with its own bypass, after a person has read it                                         |
| `published`   | the published set itself is not whole, or its approval names another version or an unknown state                                                                                 | Nothing in your repository is wrong. Do not merge the set, and tell the maintainer                                                                                                     |
| `event`       | the run was not started by `pull_request_target` for a pull request into the default branch, or the Caller does not lie in this repository's `.github/workflows/` at that branch | Compare the Caller with the text above, first its event and its `branches`                                                                                                             |
| `read`        | GitHub gave no whole answer, or a program of the runner failed                                                                                                                   | The word gives no cause. Repeat the run once. If it stays, look at [GitHub's status](https://www.githubstatus.com), and then at the size and the form of the files at the three places |

The rows are sorted by how likely a person meets them. The check itself goes in this order: `event`, `caller`, `pin`, `set-files`, `approval`, `unpublished`, `published`, `withdrawn`, `differs`, `version`. `read` can come at any place.

The rows from `set-files` on apply when the set changes, and also to an unchanged set when a line that calls the confidential audit is new or moves, unless that set is for another version: such a merge would switch the set on.

### What passes

| When                                                                              | What the run says                                                                                                        |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| neither the set nor the called version changes                                    | a note: there is nothing to compare                                                                                      |
| the proposed set is the published one and has the called version                  | a note with the version and the commit of `main` at which it was read                                                    |
| the same, but no line calls the confidential audit                                | also a note that the version was not compared                                                                            |
| the line that called the confidential audit is gone                               | a note: no confidential audit is called from there                                                                       |
| the set is removed, or a line is new or moves and no set is there                 | a warning: the confidential path refuses until a set is there                                                            |
| only the line is new or moves, and the set there is for another version           | a warning with both versions: the confidential path refuses until the set of the new version is there. It may come later |
| the Caller of the check moves to another release tag, and changes in nothing else | a warning with both versions: nothing compared the new version of the check. The rest is then judged as above            |

A warning does not fail the run. Read it before the merge.

### What a green check does not say

- **It compares the head commit, not the merged result.** A merge can bring a change into the set without a conflict. For example, the default branch has moved a folder to the set's place, and an older branch changes the files in the old folder: the check finds nothing to compare, and Git puts the changes into the set. Something like it can happen where two branches have more than one merge base. Files that fit together then pass the run's own checks too. Once the branch has taken in the tip of the default branch, the check sees the change. So the rules must demand [a branch that is up to date](#the-caller).
- **It sees nothing that comes after it was green:** a withdrawal, or a moved `main`.
- **It does not say that a version is the newest.** An older approved set passes.
- **It reads one line in one file.** A call from another workflow file passes as "no line". So does a line that YAML reads but this text does not show, for example with an escape inside a quoted value, or in a file in another text encoding. A person reads every change of a workflow file.
- **A rule names a check by its name.** A person who may push a branch can add a workflow whose job has the same name. That is why workflow files need the review of code owners.
- **Two pull requests can share one head commit, and results stand on the commit.** The `branches` filter keeps another base from giving a green one.
- **A move of the check to another release takes any tag of the right form,** also an older one, or one that does not hold this workflow. The warning names both versions; a person looks at the direction.
- **A merge queue starts no `pull_request_target`.** A repository that uses one cannot demand this check.

## What the workflow does with a set

Both jobs of the confidential audit that run the CLI read the set from the Git objects of the trusted commit, at each install and at each check. What they judge, in which order and with which words is on [the resolver's page](cli-resolver.md#an-approved-release).

**What a run cannot check.** It has no history of this repository: not that the two commits exist, nor their order, nor that the verifier files are those of the verifier's commit. It cannot see that the set is the published one, or that a published approval was withdrawn since. So the comparison before the merge, by the [check](#the-check-before-a-merge) or by a person, is what stands between a forged set and a run.

**A reader takes the approval at a commit.** Where a result of the confidential path is [judged](security-evidence.md), `cli/src/factory/security/trusted-reads.mjs` reads `approval.json` alone over the API, at the commit of a run or at the default branch, and checks it by the same rules as this tool: its form, `state` `approved`, the three `null` fields, and a verifier commit that is not the release's. The run has judged the whole set itself. One table of cases holds the two checks equal. So once the folder is removed from the default branch, no result of a workflow run counts, and an audit under an earlier approved version still counts while another approval stands there. A newer approval does not show that an older version was withdrawn after the audit. No sweep or gate asks yet.

**Between an update of the Kit and the set that fits it, the confidential path refuses.** An update moves the version that the workflow installs, and the set names one version. Until the matching set is taken in, every run stops with `pin`; without any set it stops with `absent`. Both stop before any secret of the job that installs, although the job `start` has by then used the start key and asked for an identity token. Nothing else of the Kit is affected. The set may come in a later change than the update, or in the same one.

## What stays unproven

- **That the set is the published one.** A pass without `--published` does not show it. A forged set with the real tag, commit and tree and with other archive digests passes. With `--published`, the tool knows only that two folders are equal, not where the second came from.
- **The archive's digests, the record's digest and `approver`.** Nothing in the set or the clone proves them. `approver` is text; the review of the pull request into `main` is what counts.
- **That the record is accepted.** The person who runs `make` says so.
- **That the release's commit is on `main`, or that a tag points at it.** The clone only has to hold the commit, and the clone of a pull request's CI run also holds that pull request's own commits. The accepted record and the review of the pull request show it.
- **That the verifier's commit was reviewed.** An ancestor of the release need not have been. The person who approves looks at that.
- **The check before a merge, on GitHub.** Its script ran as written against a stand-in for `gh` with made-up repositories. Not shown: a run that an event started, a real approval, and a public repository with the policy set. Also not shown: that `GITHUB_WORKFLOW_REF` names the Caller, that a Consumer's token reads this repository and the head of a fork, that the `branches` filter follows a changed base, which result a rule takes when a commit has several, and how a check that a rule demands behaves. Nor is it shown that GitHub's own merge does what two of the tests show with Git, and that its rule for an up-to-date branch holds such a pull request back until a run on the updated head.
- **That a withdrawal is known.** See [above](#withdrawing-an-approval).
- **What `--without-history` leaves out.** A made-up commit passes there.
- **That a damaged clone is named as such.** A damaged schema that the tool reads itself ends in `failed: unexpected error`. A file that a module parses or imports as it loads, such as `scripts/candidate-manifest.schema.json`, ends in Node's own message, before the tool can print anything. Both exit 1, and neither is a pass.
- **A real release.** No Publication record and no approval exists. Every one in the suites is made up.
- **A run on GitHub.** The workflow's texts ran against made-up releases and a stand-in for the registry only ([what only GitHub can show](workflow-publication.md#what-only-github-can-show)).

## The tests

Every release, record, approval and commit is made up, and no test reaches a network. The clone is a temporary repository that holds the tool's files.

| Suite                                                     | What it shows                                                                                                                                                                                                                |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/release-approval.static.test.mjs`                | what the tool loads, that `git` is its only program and only reads, its copies of other modules' rules, the five paths, the schema, and that nothing under `cli/` names a set                                                |
| `scripts/release-approval-check.int.test.mjs`             | the usage of `check`, what a pass prints and what it does not show                                                                                                                                                           |
| `scripts/release-approval-files.int.test.mjs`             | row 2                                                                                                                                                                                                                        |
| `scripts/release-approval-form.int.test.mjs`              | rows 3 and 4: each key changed, missing and added alone                                                                                                                                                                      |
| `scripts/release-approval-identity.int.test.mjs`          | rows 5 and 6                                                                                                                                                                                                                 |
| `scripts/release-approval-history.int.test.mjs`           | rows 7 and 8, each unfit clone, and `--without-history`                                                                                                                                                                      |
| `scripts/release-approval-published.int.test.mjs`         | row 9 and the forged sets                                                                                                                                                                                                    |
| `scripts/release-approval-order.int.test.mjs`             | where two rows fit, the earlier one wins                                                                                                                                                                                     |
| `scripts/release-approval-make.int.test.mjs`              | `make`: each reason, and that a refusal leaves nothing                                                                                                                                                                       |
| `scripts/release-approval-check-all.int.test.mjs`         | `check-all`                                                                                                                                                                                                                  |
| `scripts/release-approval-planted.int.test.mjs`           | planted programs and files that never run, and the fixed words of an unexpected error                                                                                                                                        |
| `scripts/release-approval-release.int.test.mjs`           | the whole way, from a made-up release through `published`, `record` and `make` to `check`                                                                                                                                    |
| `scripts/release-approval-consumer.int.test.mjs`          | that `init`, `doctor` and `upgrade` neither name nor write a set, the workflow that reads one or the check, that no example or Factory Caller names them, and that `upgrade` moves the tag of a check that was added by hand |
| `scripts/release-approval-compare.static.test.mjs`        | the check before a merge: its form, its rights, its programs, that the pull request's files are only read as data, and that its paths, limits and version form are the tool's                                                |
| `scripts/release-approval-compare-set.int.test.mjs`       | which proposed sets it refuses, by which word, and which word wins                                                                                                                                                           |
| `scripts/release-approval-compare-line.int.test.mjs`      | the two lines it reads: the Caller's own and the confidential audit's                                                                                                                                                        |
| `scripts/release-approval-compare-passes.int.test.mjs`    | what passes and what the run says, and the order of merges                                                                                                                                                                   |
| `scripts/release-approval-compare-merges.int.test.mjs`    | merges that bring a change into the set without a conflict: what the check says before and after the branch is up to date                                                                                                    |
| `scripts/release-approval-compare-failures.int.test.mjs`  | each answer of GitHub that is missing, cut or of another form                                                                                                                                                                |
| `scripts/release-approval-compare-programs.int.test.mjs`  | each program that fails, at each of its starts                                                                                                                                                                               |
| `scripts/release-approval-compare-hostile.int.test.mjs`   | that nothing of a hostile pull request is printed or run, and that only two repositories are read                                                                                                                            |
| `scripts/release-approval-compare-caller.int.test.mjs`    | the Caller's text on this page, and that the check takes it                                                                                                                                                                  |
| `scripts/security-confidential-package-sets.int.test.mjs` | good and bad sets, each by the workflow's text and by `check`, and where the two differ                                                                                                                                      |
| `scripts/release-approval-exceptions.int.test.mjs`        | who leaves the published sets alone, and that the folders beside them are still checked                                                                                                                                      |

`scripts/release-tooling-contract.test.py` runs a release bump over a made-up set and finds every byte unchanged, and holds the CI step in its place.
