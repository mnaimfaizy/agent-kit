# The CLI package on a local host

**Built, dormant.** `scripts/host-package.mjs` checks the CLI package installed on a Linux host, from a place that only root can change, and only then starts the engine or the publisher from it. It is for [local publication](local-publication.md), where the [Orchestrate engine](../factory/engine.md) and the publisher run under two accounts of one computer. The engine and `publish-local` also run its `check` themselves, [around each audit and each delivery](local-publication.md#the-package-check-on-this-path). That path is dormant in this build. A repository without a confidential policy sees no difference.

An administrator sets a host up by the [host recipe](../factory/host.md#confidential-audits-the-administrators-set-up). The terms are in the [glossary](../../GLOSSARY.md#what-ships).

## The place

One folder, `/opt/agent-kit-confidential/`. No option, setting or variable names another one, so no caller chooses which approval counts.

| Path in it                    | What it holds                                                                                              |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `agent-kit/`                  | a full clone of this repository, clean, its `HEAD` detached at the verifier commit that the approval names |
| `approval/`                   | one [approval](#the-approval), and nothing else                                                            |
| `packages/<expected-sha256>/` | one install for each expected identity, made by the verifier's [`install`](package-verification.md)        |

Any other name in the place, or in `packages/`, is refused.

The tool runs from `agent-kit/` in the place, and refuses when it runs from another checkout. So the program that checks comes from outside the package, from a reviewed commit that is not the package's own. That commit has to hold this tool: an approval that names an earlier one cannot be used on a host.

The commit of the approved package has to be in the clone too, since the comparison with a Consumer reads it.

## Who may change it

**Everything belongs to root, and no other account can write it.**

- The account that checks is not root. In `/proc/self/status` the four numbers of `Uid` are equal and not 0, the four of `Gid` are equal, and `CapInh`, `CapPrm`, `CapEff` and `CapAmb` are zero. `CapBnd` does not count.
- The place, every folder above it, and every file, folder and link in it belong to root. None but a link is writable by its group or by others. A folder with the sticky bit is no exception.
- A path is judged as given and as resolved. The target of a link, and every folder above that target, meet the same rule. Where a link leads to a folder, what that folder holds is judged too. A link to nothing is refused.
- The system also answers that this account cannot write each of them (`access` with `W_OK`). Only the answers `EACCES`, `EPERM` and `EROFS` count as "cannot write".
- Each file is readable, and each folder readable and searchable, for this account.
- `node`, `npm` and `git`, as found in the absolute entries of `PATH`, meet the rule with every folder above them. `git` is 2.41 or later.

What cannot be read or shown is refused. An access control list that gives an account the right to write shows as a writable group in the mode, so it is refused as well.

`verify-cli-package.mjs check --owner root` is [the same rule](package-verification.md#the-option---owner-root) for an install and the verifier's own checkout.

**Git and a clone of another owner.** Git refuses a clone that another account owns. Once the clone has met the rule, each `git` call in it gets `-c safe.directory=<the clone>` on its command line, never `*`, and no call in a Consumer's clone gets it.

**What this does not do.** The engine's account controls Docker, and through it can reach administrator rights ([Docker's documentation](https://docs.docker.com/engine/security/#docker-daemon-attack-surface)). That is the limit of [ADR 0039](../adr/0039-the-orchestrate-engine-is-a-trusted-host-its-agents-reach-github-through-a-snapshot-and-an-outbox.md), and the tool does not refuse it. A publisher's account that can control Docker stays refused, by [`publish-local`](local-publication.md#what-is-asked-before-a-secret-is-opened) itself.

## The approval

`approval/` holds one of two kinds.

**A release:** its [Release approval](release-approval.md)'s set, byte for byte as published, [signed](signed-files.md) or not. The tool judges it with `release-approval.mjs check --without-history`, so by that tool's own rules, except those that need the history. At each start and check the set is judged again this way, without the history, and the tool prints no line about it. It also checks that the five verifier files of the set equal those of the clone. Before the administrator puts a set there, they [compare it with the published one](release-approval.md#taking-a-set-in) from a second, fresh and full clone at `main`: the clone in the place is at an older commit that does not hold the published set. **A signed approval:** the host tool judges neither its signature nor its end date. A renewed one has another `approval_sha256`, so the administrator takes it in while nothing runs, or the check `--after` a use refuses it. It needs a verifier commit that already knows the signed form.

**A candidate:** a **Host candidate approval**. `approval/` then holds exactly `host-candidate.json` and `manifest.json`, the [Candidate manifest](candidate-manifest.md). `host-candidate.json` has the schema `scripts/host-candidate-approval.schema.json`, in canonical bytes (`serialise`), with these keys and no other:

| Key                   | Value                                                                             |
| --------------------- | --------------------------------------------------------------------------------- |
| `version`, `kind`     | `1`, `"host-candidate-approval"`                                                  |
| `manifest_sha256`     | the SHA-256 of `manifest.json`                                                    |
| `verifier_commit`     | a full commit, a proper ancestor of the candidate's                               |
| `approver`            | a GitHub login. The approver did not build the manifest                           |
| `approved`, `expires` | two UTC times, `YYYY-MM-DDTHH:MM:SSZ`, at most 14 days apart, `expires` the later |
| `state`               | `"approved"` or `"revoked"`                                                       |

It is refused before `approved`, and at or after `expires`, by the host's clock. It is no [Candidate admission](cli-resolver.md#candidate-admission) and cannot stand in for one, nor the reverse. It qualifies nothing. No tool here writes one.

**Withdrawing.** An administrator removes the approval, or sets a candidate's `state` to `"revoked"` without changing any other byte. The next check refuses. A withdrawal that is published elsewhere does not reach a host by itself: when an advisory or a note asks for it, the administrator removes the approval.

## The tool

```bash
node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs approve-check
node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs check [--consumer <clone> --consumer-commit <commit>] [--after <approval-sha256>]
node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs engine --environment <file> -- <arguments of factory run>
node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs publisher -- <arguments of security publish-local>
```

It uses Node built-ins and modules of the clone only, and runs on Linux. It never imports or runs a module of the package to judge it. A check needs no secret, writes nothing in the place and reaches no network. It reads `PATH`, and gives the programs it runs for a check `PATH` and an empty `HOME` alone.

`--consumer` is absolute, and it and `--consumer-commit`, a full commit id, come together or not at all. `engine` and `publisher` take neither, nor `--after`, and both need the `--`.

### `approve-check`

It is the administrator's, and may run as root. It judges the approval, a release's set as `release-approval.mjs check` does with the history of this clone, and then the clone, as step 3 of [`check`](#check) does. For a candidate it then asks that the verifier's commit is an ancestor of the candidate's. `check` refuses only the candidate's own commit as the verifier's, and does not ask the ancestry. It does not judge the place or the account, and it is no comparison with the published set. It gives Git no `safe.directory`, so it works for the owner of the clone only, which is root on a host. It prints one line:

```text
host-package: approval <release|candidate> <approval_sha256> judged with the history
```

### `check`

It judges in this order, and gives the first reason that fits:

1. the account, the place and the tools ([who may change it](#who-may-change-it));
2. the approval;
3. the clone: the tool's own, with a `.git` that is a real folder, no `commondir` and no `objects/info/alternates`, not shallow or partial, with no replace refs and no grafts, detached at the verifier commit and clean, and holding the package's commit, tree and object format;
4. the package, with the verifier's `check --owner root`;
5. the Consumer, when it is named: the [comparison of the binding tool](cli-package-binding.md#consumer-compatibility). A candidate has no tag yet, so its trees are read at its commit, and a pin must name `v` and its version. Nothing looks for that tag.

**`--after <approval-sha256>`** is the check after a use. The approval must still be the same file, and every other point is judged but the end date of a candidate's approval.

The result is one line in canonical JSON, with the schema `scripts/host-package-result.schema.json`:

| Key                                  | Value                                                    |
| ------------------------------------ | -------------------------------------------------------- |
| `version`, `kind`                    | `1`, `"host-package"`                                    |
| `archive`                            | `{ "sha256": … }`, the approved archive's digest         |
| `package`                            | `"candidate"` or `"release"`                             |
| `product`                            | `name` and `version`                                     |
| `expected_sha256`, `approval_sha256` | of the expected identity, and of the approval's own file |
| `verifier_commit`                    | the clone's commit                                       |
| `consumer_commit`                    | the commit it was compared with, or `null`               |
| `package_root`                       | the resolved root of the checked package                 |

No value of it comes from the package. The line is kept in the Host run record and the publisher's note, from which the [evidence reader](local-publication.md#what-the-package-proves) takes the archive's digest. [Reporting eligibility](reporting-eligibility.md) takes `sha256:` and `archive.sha256` as `kit.archive`, and gets none from the tool yet.

**Two versions meet here.** The tool comes from the verifier's commit and the package from another one. The result line is their contract, and the CLI holds its own copy of the schema (`cli/host-package-result.schema.json`). A change of the line's form needs a new `version`, and both sides then refuse each other.

### `engine` and `publisher`

Both check first, then start the checked package: `engine` its `factory run`, `publisher` its `security publish-local`, which is dormant in this build and refuses every call.

1. **The environment** must not hold `NODE_OPTIONS`, `NODE_PATH`, `NODE_DEBUG` or a variable whose name starts with `LD_`, even empty. Under `NODE_DEBUG`, Node can print the environment of a program it starts, secrets included. For `engine` it must also hold none of the secrets' names, in any letter case.
2. **The check** of `check`, without a Consumer.
3. **The secrets**, for `engine` only, from the file that `--environment` names by an absolute path. It is a regular file and no link, of this account, with no permission for group or others, of at most 64 KiB, in UTF-8 with LF line ends. A line is empty, starts with `#`, or is `NAME=value` from its first character on. A value is not empty, has no control character, does not start or end with a space, and neither starts nor ends with a quote. The names are these, each once:
   - `AGENT_KIT_GITHUB_TOKEN` and `AGENT_KIT_RECORDS_TOKEN`;
   - the model credentials: `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENCODE_API_KEY`, `CURSOR_API_KEY`;
   - `ORCHESTRATE_S3_ACCESS_KEY_ID` and `ORCHESTRATE_S3_SECRET_ACCESS_KEY`;
   - `OP_SERVICE_ACCOUNT_TOKEN`.

   Settings that are no secret stay in the environment. The publisher's secrets are named in [its own settings](local-publication.md#its-settings).

4. **The start.** The checked `node`, by its absolute path, runs the checked file of the command `agent-kit`, without a shell, never through `npx` or `PATH`. The arguments after `--` follow as they stand. The working folder, the three streams and the environment are the caller's, with the secrets and `AGENT_KIT_HOST_PACKAGE` added. The tool prints nothing of its own.

The exit status is the started program's, or 128 plus the signal's number when a signal ended it. Nothing falls back to another installed CLI, another version or an unchecked start.

**`AGENT_KIT_HOST_PACKAGE`** holds the tool's process id, so the started program knows that the tool started it. It is no proof: a program of the same account can set it.

### Stops

- The started program has a process group of its own, so a Ctrl-C in a terminal reaches the tool alone. It no longer reaches the commands that the engine runs.
- The tool passes on each `SIGTERM`, `SIGINT` and `SIGHUP`, one for one, so a second stop is a second stop: it ends `factory run` at once.
- The tool listens from just before the start, after the secrets are read. A stop before that ends the tool, with nothing started. A stop after the start and before the program listens ends the program by that signal, so the status is 130 or 143.
- A `SIGHUP` ends `factory run` at once, as without the tool: no drain, and its running commands can stay behind. `publish-local` takes it as a stop.
- **A killed tool.** `factory run` and `publish-local` look at their parent process at once and then every two seconds, when `AGENT_KIT_HOST_PACKAGE` is set. When it is no longer the process that the variable names, `factory run` takes that as a first stop, unless it has had one, and `publish-local` as a stop. So both begin to stop within ten seconds, unless a command that blocks the program delays it, as it delays a stop sent to the engine alone.

**Under systemd.** `KillMode=mixed` sends the stop to the unit's main process, which is the tool, and the tool passes it on. The same [`systemd.kill`](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html) page also says that with `mixed`, what remains in the unit is killed once the main process has exited. So under such a unit, expect a killed tool to take the started program with it at once, with no drain: the watch for a killed tool is for a start without that. The page does not say in so many words whether this holds when nobody asked for a stop. No unit was run here.

## The refusals

A refusal prints `host-package: refused <reason>: <detail>` and exits 1. The detail names a key, a path, a digest, a variable or a line's number, never what a file holds. The reasons, in the order in which they are judged:

| Reason             | When                                                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `usage`            | the command, an option or an argument; no Linux                                                                           |
| `environment`      | `engine` and `publisher`: a forbidden variable is set                                                                     |
| `account`          | root, a changed user or group, a capability, or a status that cannot be read. The detail is the line of the status        |
| `place`            | the place breaks the [rule](#who-may-change-it), or holds a name it may not                                               |
| `tools`            | `node`, `npm` or `git` is missing or breaks the rule, or `git` is older than 2.41                                         |
| `approval`         | anything of the approval that the files show by themselves; for `approve-check`, also the history                         |
| `approval-changed` | `--after` names another digest than the approval has                                                                      |
| `clone`            | the clone in the place is not as [`check`](#check) asks                                                                   |
| `package`          | the verifier refused; its own reason is the detail                                                                        |
| `consumer`         | the Consumer's own clone, commit, trees or pins. A fault of the clone in the place is `clone`, also during the comparison |
| `secrets-file`     | `engine`: the file of secrets, or one of its lines                                                                        |
| `not-started`      | the checked program could not be started                                                                                  |
| `internal`         | an unexpected error; none of its text is printed                                                                          |

## What it cannot show

- **That the approval is the right one.** An administrator puts it there. The check shows that no other account changed it.
- **That a withdrawal is known.** See above.
- **What a program of the same account does.** A hostile process of the engine's account can read the engine's memory, change its environment or start another program. The check finds a wrong or changed package. It does not contain an account.
- **What happens between two checks.** An approval that ends or is withdrawn, or a file that changes, is noticed at the next check only: around an audit, before a hand-over, around a delivery, or at a start. Until then the engine's other Stages go on. An engine that runs one sweep for each start (`--once`) is checked at each sweep.
- **An engine that is started without `AGENT_KIT_CONFIDENTIAL_HOST`,** also on a host that is set up. When the tool starts it, it is checked at that start; only without the tool does it run unchecked. It starts no confidential audit either way.
- **What an interrupted run left, while the tool refuses the start.** The engine then does not run, so plaintext and a sandbox can stay until the check passes again. An administrator should repair the package or renew the approval soon.
- **What was changed and changed back** between two checks. Only an administrator could do it.
- **Node.js, npm, Git and the system** beyond their owner and mode. The result does not say that they are the right ones. The other programs that the engine starts, such as `gh`, `op`, `docker` and `sbx`, are not looked at, and some of them get a secret.
- **That the approver did not build the manifest, and that somebody reviewed the verifier's commit.** No file proves either.
- **A real host.** The suites have no second account. They use made-up owners and modes, and real files of root for the simplest cases, and for the checks around a use a made-up tool; one suite also runs the real tool on a made-up place. That two real accounts are kept out, that the engine and `publish-local` can run the tool as their accounts, that the two minutes are enough, that systemd stops and restarts both services as described, and that the set-up and [an update](../factory/host.md#updating-the-package) work on a real host is left to qualification.

## The tests

| Suite                                                                                    | What it shows                                                                                                          |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `scripts/verify-cli-package-root.int.test.mjs`                                           | each point of the rule alone, for both accounts, links and folders, `--owner root` and a clone of another owner        |
| `scripts/host-package.int.test.mjs`, `scripts/host-package-approve.int.test.mjs`         | `check` and `approve-check`: each reason, the order, `--after`, both kinds of approval and the comparison              |
| `scripts/host-approval.test.mjs`                                                         | what the tool makes of the output of `release-approval.mjs`: it has to name the bytes the tool read                    |
| `scripts/consumer-compatibility.test.mjs`                                                | the comparison as a module of its own                                                                                  |
| `scripts/host-package-start.int.test.mjs`                                                | what the started program gets, that no secret is read before the check, each stop with real processes, and no fallback |
| `scripts/host-start.test.mjs`                                                            | the forbidden variables and each form of the file of secrets                                                           |
| `scripts/host-starter.test.mjs`, `scripts/host-starter-commands.int.test.mjs`            | the watch for a killed tool in both commands, and that `factory run` without the variable does what it did             |
| `scripts/host-package.static.test.mjs`, `scripts/consumer-compatibility.static.test.mjs` | the imports, the one path of the place, who uses the test factory, and that the secrets' names match the code's        |
