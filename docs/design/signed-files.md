# Signed files

**Built, not in use.** The maintainer signs two files: a [Qualification session](../../GLOSSARY.md#what-ships), the permission to try Confidential delivery for a short time, and a [Release approval](release-approval.md). This page holds the signature, both forms, the maintainer's tool and the whole way of using it. **Nothing admits a run with either file yet.** No Launcher, publisher or workflow reads a signature, the build's [eligibility](reporting-eligibility.md) stage is `dormant`, and the build holds no public key yet, so no file counts as signed.

An ordinary release and a Consumer without a confidential policy see none of this.

## The signature

The signature is the one that OpenSSH's `ssh-keygen -Y sign` makes with an Ed25519 key. It counts for one purpose, its namespace, which is signed with the bytes:

| File                  | Namespace                            |
| --------------------- | ------------------------------------ |
| Qualification session | `agent-kit-qualification-session-v1` |
| Release approval      | `agent-kit-release-approval-v1`      |

- **The signed bytes** are the file's canonical bytes (`serialise` of `scripts/candidate-manifest.mjs`) with `signature` set to `null`. The file then carries, in `signature`, the base64 of OpenSSH's signature file without its first and last line and without line breaks: 272 characters for a session, 268 for an approval. `version` and `kind` are among the signed bytes.
- **The check** is `cli/src/security/ssh-signature.mjs`. It uses Node built-ins alone, starts no program and reaches no network. It accepts `SSHSIG` version 1, `ssh-ed25519`, `sha512`, an empty reserved field, the one public key of the build and the namespace that the caller expects, with nothing left over.
- **The public key** is a constant of that module. No option, setting, variable, policy or file gives another one.

The check refuses with the first of these:

| Reason      | When                                                               |
| ----------- | ------------------------------------------------------------------ |
| `namespace` | the caller asks for a namespace that is not one of the two         |
| `no-key`    | the build holds no public key                                      |
| `form`      | the text is no canonical base64 of one signature of the form above |
| `namespace` | the signature was made for another purpose                         |
| `key`       | the signature is by another key                                    |
| `signature` | the signature does not fit the bytes                               |

## The two forms

### Qualification session

The schema is `cli/qualification-session.schema.json`. The file has these keys and no other:

| Key                     | Value                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `version`, `kind`       | `1`, `"qualification-session"`                                                                                       |
| `package`               | `kind` (`"candidate"` or `"release"`), the CLI's `version`, and the `sha256` of its archive                          |
| `commit`                | the full commit of the release-prepared revision or of the release                                                   |
| `candidate`             | for a candidate the manifest's `sha256`, and on `workflow` and `standalone` also `copy_commit`; for a release `null` |
| `path`                  | `workflow`, `standalone` or `local`                                                                                  |
| `source`, `destination` | the two numeric repository ids, which differ                                                                         |
| `subject`               | `{"kind":"model"}`, or `{"kind":"fixed-report","case":…}` with `findings`, `clean` or `incomplete`                   |
| `shown`, `under_test`   | two sorted lists of facts, no fact in both, together all that the path requires. With a model, `under_test` is empty |
| `start`, `end`          | `YYYY-MM-DDTHH:MM:SSZ`, a real moment from 2000 to 2099; `end` is after `start` and at most 14 times 24 hours later  |
| `runs`                  | the planned number of runs, from 1                                                                                   |
| `approver`              | a GitHub login                                                                                                       |
| `signature`             | `null` until it is signed                                                                                            |

The facts of `workflow` and `standalone` are `publisher-isolation`, `encrypted-transfer` and `notification-containment`. Those of `local` are `publisher-isolation`, `teardown-first` and `notification-containment`.

**The test copy.** A candidate runs on a workflow path from a commit that differs from the release-prepared one only in what the [CLI resolver](cli-resolver.md) writes for one Candidate admission. `copy_commit` names it.

### Release approval

The keys are on [its own page](release-approval.md#the-form). `signature`, `expires` and `use` are all `null`, or all set: `use` is `"test"` or `"general"`, and `expires` is a time as above. An approval with three `null` stays valid for the package check and admits no audit. A `withdrawn` approval counts for nothing, whatever its signature says.

### Reading

`cli/src/security/signed-files.mjs` reads both, with one function for each kind. Its result is `signed`, with the values and the SHA-256 of the file, or the first of these:

| Result          | When                                                                        |
| --------------- | --------------------------------------------------------------------------- |
| `too-large`     | over 64 KiB                                                                 |
| `not-utf-8`     | not UTF-8                                                                   |
| `not-json`      | not JSON                                                                    |
| `form`          | a key or a value breaks the form; the result names the place, never a value |
| `not-canonical` | not in canonical bytes, as with a key that is named twice                   |
| `withdrawn`     | an approval whose `state` is `withdrawn`; no signature is looked at         |
| `unsigned`      | an approval with `null` in all three keys                                   |
| `signature`     | the check above refuses, with its reason                                    |

No reading judges whether a time has come or passed. Admission, which is not built, does that.

## The maintainer's tool

`scripts/signed-files.mjs` is maintainer tooling, no part of the CLI. It reads no secret, no private key and no variable but `PATH`, reaches no network and runs no `ssh-keygen`. It starts only `git` and, for an approval set, `release-approval.mjs`. It has no option for another key, another clock or a check to leave out.

```bash
node scripts/signed-files.mjs session make <options>
node scripts/signed-files.mjs approval make --set <folder> --use <test|general> --expires <time> --approver <login> --out <file>
node scripts/signed-files.mjs attach --kind <session|approval> --file <file> --signature <file.sig> --out <file>
node scripts/signed-files.mjs show <file>
```

- **`make`** writes the canonical bytes with `signature` `null`, so the maintainer signs the file as it is. An approval in that state is a mixture, which no reader takes. It prints what `show` prints and the command for `show`.
- **`attach`** writes a third file, and only when the signature passes the check with the build's key. For an approval it judges the end again, as `approval make` does: one that has passed or lies more than 184 times 24 hours ahead is refused, and `show` says so on a file that is still to be signed. It ends with the command that shows the new file.
- **`show`** says first what state the file is in, then every value. For a file that is still to be signed it ends with the `ssh-keygen` command, unless it says `DO NOT SIGN`: then it prints no command. Of a withdrawn approval it says only that it allows nothing.
- **Output** is one line for each value. Control characters and characters that turn the reading direction are written as `\u{…}`.
- **What each needs.** `approval make` and `session make --set` need Linux and `git` 2.41 or later, and `session make` for a test copy needs that `git`. By the code, `show`, `attach` and `session make` on `local` need neither; only Linux has been tried.
- **Any other error** prints `failed: unexpected error` and no more.
- **Files.** No command writes over a file that exists or follows a link as its output, and a write that fails leaves nothing. A process that is killed while it writes can leave part of a file, which no reader takes.

| Exit | Meaning                                                   |
| ---- | --------------------------------------------------------- |
| 0    | done; for `show`, the file has a good signature           |
| 1    | refused; for `show`, a file that counts for nothing as is |
| 2    | `usage`                                                   |
| 3    | `show` of a file that is still to be signed               |

### What `session make` takes

Every session takes `--path`, `--source`, `--destination`, `--subject` (`model`, `findings`, `clean` or `incomplete`), `--shown`, `--under-test` (names with commas between, or `''`), `--start`, `--end`, `--runs`, `--approver` and `--out`. The subject of the session comes from one of these:

| Package                                   | Options                                                             | What the tool checks                                                                                                                                                                                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a candidate on `workflow` or `standalone` | `--candidate`, `--admission`, `--admission-sha256`, `--copy-commit` | the manifest and its archive; the resolver reads the same manifest; the tool's own clone stands at the manifest's commit and holds every tracked file byte for byte; the copy differs from that commit in exactly what the resolver writes, by Git's objects: no file is added or removed, and no mode differs |
| a candidate on `local`                    | `--candidate`                                                       | the manifest and its archive                                                                                                                                                                                                                                                                                   |
| a published release                       | `--set`                                                             | `release-approval.mjs check` accepts the folder with the history, and its approval is signed, has not ended and is not withdrawn                                                                                                                                                                               |

For a test copy, `--candidate` is the folder as `cli-resolver.mjs check` takes it: untracked, in the tool's own clone, at the same path as when the copy was written. The clone is not shallow or partial and has no replaced objects and no grafts.

### What it refuses

A refusal is one line on stderr, `refused: <reason>: <detail>`, and writes nothing. The first that fits, in each command's order:

| Command         | Reasons, in order                                                                                                                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `session make`  | `usage`; with `--set`: `unreadable`, `set`, `approval`; with a candidate: `unreadable`, `manifest`, `archive`, and for a test copy `history`, `clone`, the resolver's own, `copy`; then `form`, `out` |
| `approval make` | `usage`, `unreadable`, `set`, `form`, `expires` (it has passed, or lies more than 184 times 24 hours ahead), `out`                                                                                    |
| `attach`        | `usage`, `unreadable`, the reading of `--file` as a file to be signed, `expires` (an approval's end), `unreadable`, `signature`, `out`                                                                |
| `show`          | `usage`, `unreadable`, `too-large`, `not-json`, `kind`, and the reading's `form` or `not-canonical`                                                                                                   |

A `detail` names an option, a place or a path, never what a signature holds.

## The maintainer's way

Nothing of this is needed for an ordinary release. The steps are in order. **Signing works once a build holds the public key.**

### First, end everything else

**Before the key is made, and each time before the medium is connected or the password manager unlocked,** end every agent session and every program that was not started for this. One of them could read the key file, ask the SSH agent for a signature on a file of its own while you approve yours, or change the file that you sign. They stay ended until the medium is removed or the password manager is locked.

### Make the key, once

The private key must be out of the reach of every agent and workflow. Choose one of two ways. In both, `<folder>` is a new, empty folder of your own outside every clone.

- **A file with a passphrase on a medium of its own,** which is connected only to make the key and to sign:

  ```bash
  ssh-keygen -t ed25519 -a 100 -C agent-kit-signing -f <medium>/agent-kit-signing
  ```

  Give a passphrase when asked. The medium must keep the key file readable by its owner alone, or `ssh-keygen` refuses it.

- **A password manager whose SSH agent asks for each single signature.** Make an Ed25519 key in it, and save its public key line as `<folder>/agent-kit-signing.pub`. Such a prompt does not show what is signed, so `show` is the only look at it. Refuse a prompt that you did not start.

Then read the public key and its fingerprint. With a medium:

```bash
cat <medium>/agent-kit-signing.pub
```

```bash
ssh-keygen -l -f <medium>/agent-kit-signing.pub
```

With a password manager:

```bash
cat <folder>/agent-kit-signing.pub
```

```bash
ssh-keygen -l -f <folder>/agent-kit-signing.pub
```

The second field of the key's line is the public key. It goes into `cli/src/security/ssh-signature.mjs` by a reviewed change, whose test names the fingerprint. Confirm that the fingerprint there is the one that you read. Then remove the medium, or lock the password manager.

### Write the file to be signed

From a full, up-to-date clone. `<folder>` is a new, empty folder each time. With a password manager, save the public key line in it again.

**An approval.** First [publish it](release-approval.md#publishing-an-approval) with three `null`. **Its verifier commit has to know the signed form already:** a host runs the tool from a clone at that commit, and an older one refuses a signed approval. The tool cannot see this. Then:

```bash
node scripts/signed-files.mjs approval make --set release-approvals/<version> --use test \
  --expires <time> --approver <login> --out <folder>/to-sign.json
```

**A session** for a test copy, with the candidate's folder in the clone, which stands at the release-prepared commit:

```bash
node scripts/signed-files.mjs session make --path workflow --candidate <candidate-folder> \
  --admission <admission-file> --admission-sha256 <hex> --copy-commit <commit> \
  --source <id> --destination <id> --subject model \
  --shown publisher-isolation,encrypted-transfer,notification-containment --under-test '' \
  --start <time> --end <time> --runs 3 --approver <login> --out <folder>/to-sign.json
```

The output must begin with `NOT SIGNED` and name the kind that you meant.

### End every other program again

[As above](#first-end-everything-else), before you read the file. From here to the signature, nothing else may change it.

### Read it with `show` from a fresh clone

The tool that shows the file is then not one that a work clone could have changed. Clone a commit that holds this tool and the key: one of `main` once `main` has both, and until then one of the branch `feature/private-security-reporting`. `<fresh>` is a path that does not exist yet.

```bash
git clone https://github.com/mnaimfaizy/agent-kit.git <fresh>
```

```bash
git -C <fresh> checkout --detach <commit>
```

```bash
node <fresh>/scripts/signed-files.mjs show <folder>/to-sign.json
```

It must say `NOT SIGNED` first, and no line may say `DO NOT SIGN`. **Read every line:** the versions, commits and digests, the ids, the facts, the times and the approver. The key's fingerprint must be yours. Exit status 3.

### Connect the medium or unlock, and sign that same file where it lies

Run the command that `show` printed last, with your key file in place of `<your key file>`:

```bash
ssh-keygen -Y sign -f <medium>/agent-kit-signing -n <namespace> <folder>/to-sign.json
```

With a password manager, `<folder>/agent-kit-signing.pub` stands in place of the key file. With another system's `ssh-keygen` the command is the same, and the file's path is written as that system names it. It writes `<folder>/to-sign.json.sig`.

### Remove the medium, or lock

Do this as soon as the signature is written. Nothing below needs the key.

### Attach, and show again

```bash
node <fresh>/scripts/signed-files.mjs attach --kind approval --file <folder>/to-sign.json \
  --signature <folder>/to-sign.json.sig --out <folder>/signed.json
```

For a session it is `--kind session`. Then run the command that `attach` printed, with the tool of the fresh clone:

```bash
node <fresh>/scripts/signed-files.mjs show <folder>/signed.json
```

It must say `SIGNED by the key of this build` first, with the values that you read before. Exit status 0. This is what now counts.

### Publish an approval

In a branch from `main`:

```bash
cp <folder>/signed.json release-approvals/<version>/approval.json
```

```bash
node scripts/release-approval.mjs check release-approvals/<version>
```

```bash
node scripts/signed-files.mjs show release-approvals/<version>/approval.json
```

Open a pull request into `main`. The reviewer saves the pull request's `approval.json` to a file and shows that file with the tool of a fresh clone of `main`, or of the branch named above until `main` has the tool and the key, never of the pull request's own branch. They compare the values. A Consumer then [takes the set in](release-approval.md#taking-a-set-in). No place that admission reads a session from is built yet, so a signed session is only kept.

### Renew, or go from tests to general use

Run `approval make` again with the published set, a new `--expires` and, for general use, `--use general`, then the same steps. The new file replaces the published one. Its digest differs, so a host takes it in [while nothing runs](host-package.md#the-approval).

### Withdraw

A withdrawal needs no key: [change the `state`](release-approval.md#withdrawing-an-approval). A session is withdrawn by removing it from where it was put. **Whoever can change the file can put the approved one back,** and its signature is good again until it ends. The review of that change guards it.

### A lost key

Released versions stay as they are, and what was signed stays valid until it ends. Nothing new can be signed until a release holds another key. Make a new key and put its public part into the next release. A release that holds the old key accepts no signature of the new one, so its approvals cannot be renewed. Withdrawing stays possible as above.

### A stolen key

Every released version that holds its public part accepts what the thief signs, until the Consumer updates. Make a new key, release with it, and publish a security advisory that asks Consumers to update and, until then, to remove `.github/agent-kit/approved-release/`, any session, and on a host the set in `/opt/agent-kit-confidential/approval/`. Withdraw the published approvals. A release with the old key accepts no signature of the new one, so its approvals cannot be renewed after the change of key.

## What stays unproven

- **The tool does not know whether a fact was shown,** whether the tests passed, or how many runs there were. It records what the person says, and no program counts the runs.
- **This computer is trusted.** A program that has already changed the shell, `git`, `node` or `ssh-keygen` can show one file and sign another.
- **The signature shows who approved, not that the build is unchanged.** Whoever changes the code can remove the check.
- **The tool's own files are compared with a commit only for a test copy.** For a set and for `local`, reading with `show` from a fresh clone is the check.
- **Nothing admits a run with these files,** so no run has tried them on GitHub or on a host.
- The signature of an SSH agent and of another system's `ssh-keygen` has not been tried.

## Suites

`scripts/ssh-signature.int.test.mjs` and `scripts/ssh-signature.static.test.mjs` (the check, its imports and who may name the factories), `scripts/signed-files.test.mjs` and `scripts/signed-files.int.test.mjs` (the forms and their reading), and `scripts/signed-files-tool*.test.mjs` (the tool, in a made-up clone whose constant holds a key made for the run).
