# Local publication

**The engine's half is built, dormant.** This page describes how a security audit that the [Orchestrate engine](../factory/engine.md) runs can hand over its result for Confidential delivery ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3), to a publisher under another account of the same computer ([#1208](https://github.com/mnaimfaizy/agent-kit/issues/1208)). The engine seals the report, makes sure that nothing of the sandbox is left, and leaves a request in a folder. Nothing takes the request from there yet: see [Not built yet](#not-built-yet).

The build's stage is `dormant`, so [Reporting eligibility](reporting-eligibility.md) refuses every confidential run before a sandbox or a model starts. No Kit identity and no fact reaches that check on this path either. No example, `init`, `factory setup` or `doctor` uses any of this. For a Consumer without a confidential policy nothing changes, but that the engine reads whether there is one: one to four local `git ls-tree` and `git cat-file` commands before each security Stage. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

## Two accounts

| Account         | Holds                                                         | Never holds                                                |
| --------------- | ------------------------------------------------------------- | ---------------------------------------------------------- |
| the engine's    | the GitHub token, the model keys, Docker, the Host run record | the reporting App's key, an identity that opens a transfer |
| the publisher's | the App's key and the age identities                          | the engine's token, the model keys, Docker                 |

Both are on one Linux computer, in one group that only these two accounts have. They share two folders on one local file system, and each account writes and deletes only in its own:

| Path                                                                            | Owner         | Mode   |
| ------------------------------------------------------------------------------- | ------------- | ------ |
| the spool, and in it one folder `<sha256 of the execution's key>` for a request | the engine    | `2750` |
| the files in it                                                                 | the engine    | `0640` |
| the receipts folder                                                             | the publisher | `2750` |
| the files in it                                                                 | the publisher | `0640` |

**The age binary belongs to root.** Both accounts use it, and `qualifyTransferTool` takes only a binary that belongs to root or to the account that asks, in folders of which the same is true.

### The host's settings

`AGENT_KIT_CONFIDENTIAL_HOST`, in the engine's environment, is the absolute path of a JSON file. It holds no secret. Every key is required and no other is allowed:

| Key         | Value                                                                   |
| ----------- | ----------------------------------------------------------------------- |
| `version`   | `1`                                                                     |
| `publisher` | the publisher's numeric account id: neither root's nor the engine's     |
| `spool`     | the spool's absolute path                                               |
| `receipts`  | the receipts folder's absolute path: neither folder is inside the other |
| `age`       | the age binary's absolute path                                          |

The file is a regular file and no link, at most 64 KiB, belongs to the engine's account or root, and neither its group nor others can write it. The engine checks all of it, with the owner, mode and group of both folders and the age binary, before each confidential audit and again before each request. If something is wrong, it prints one line with the name of the first wrong setting, and no value; a fault of the file itself goes by the variable's name. Then it starts no audit, and the Stage ends with the `reporting-eligibility` refusal. Another system than Linux counts as a file that is not valid. That the two folders are on one file system is not checked.

## The order

1. **The policy.** The engine reads the reporting policy at the default branch's commit that it fetched for this Stage. Without one that is valid and confidential, the audit runs as [the engine page](../factory/engine.md) says. One that cannot be read is refused by the Launcher.
2. **The settings** are checked. A confidential audit gets no Fix pass, and no draft advisory is probed or filed.
3. **The record** is made, and then the [audit's own process](#a-process-of-its-own).
4. **The gate.** The Launcher asks Reporting eligibility, with the word of the engine that the report can be handed over ([where the check is called](reporting-eligibility.md#where-the-check-is-called)). When it refuses, the record's folder is removed.
5. **The [sealed audit](workflow-publication.md#the-sealed-audit)** runs as on the Workflow engine, with the same endings. Its key is `orchestrate:<repository id>:<Claim>`.
6. **The sandbox is torn down**, and its runtime is [asked what is left](#the-sandbox-is-gone-first).
7. **The [hand-over](#the-hand-over).** It comes before the Stage check, and whatever fails in it does not stop the check.
8. **The Stage check** is `failure`, `no audit result`, for every admitted audit that was not cancelled, whatever its word was. So the task is paused as a [Technical hold](../factory/pause.md#a-security-hold). A cancelled one writes no check, as today. The usage goes to the run's `usage.json`, for the release and the Run Record.

## A process of its own

An audit's process is started by `startConfidentialChild` in `cli/src/exec.mjs`, which runs exactly one module of the package, `cli/src/factory/run/confidential-child.mjs`. Its three streams go nowhere. It talks to the engine over a channel alone, and never sends a text: it names one of the engine's own fixed lines, so no output of the audit reaches the engine's log.

- **Its environment** is what the Launcher gets on every Stage, without the GitHub token, and by name a few variables that find Docker, the user's folders, the certificates and the proxy. **The address of a proxy can hold a password.** The process gets it then.
- **Its signals.** It has a process group of its own, so a Ctrl-C in the terminal reaches only the engine, and a running audit ends as in every drain. A cancelled run gets `SIGTERM`. When the channel closes, the process stops as on a `SIGTERM`, and removes its sandbox.
- **Each fact is stored first.** The process tells the engine each fact of its run, and goes on only when the engine has it on the disk. A message that does not follow the one before it ends the run as if cancelled.

## The Host run record

The engine keeps one folder for each confidential audit, `<state dir>/confidential/<Claim>/`, with mode `0700`. It holds `record.json`, the sealed file and the hand-over file, and while the audit runs the private folders `plain/` and `sbx/`. No raw upload or clean-up of run folders takes it. `cli/host-run-record.schema.json` states the record. A field that is not known yet is absent.

| Written                                                        | Fields                                                                                                                                                               |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| before the process starts                                      | the source's id, the key, issue, head, base, harness, Kit version, start time. A Claim with a folder gets no second audit                                            |
| when it runs                                                   | its process id, that process's start time, the id of this boot of the computer                                                                                       |
| on admission, before the audit starts                          | the destination's id, the id of the active Transfer key                                                                                                              |
| before the first resource is made                              | the runtime, the sandbox's id, Docker's own id                                                                                                                       |
| for `sbx`, before the sandbox is created                       | the template's image id                                                                                                                                              |
| for Docker, when the container is there, before its first step | the names of its volumes; an empty list when a run ends and never asked for its container. They are read again before the teardown, and names that are new join them |
| when the engine cancels the run                                | that it is cancelled, before the signal                                                                                                                              |
| at the end                                                     | the teardown's answer, the end time, `ended` or `cancelled`, the word of a hand-over file that is valid and whose ciphertext fits, and whether the plaintext is gone |
| after the hand-over                                            | that it is handed over                                                                                                                                               |

Each write is a new file, flushed and renamed over the old one. The sealed file, the hand-over file and then their folder are flushed before the audit says that it ended, so after a power loss no record vouches for bytes that are gone. A record of a run that was not admitted is removed with its folder. One that cannot be read, or belongs to another account, is touched by nothing: at each start one line names its Claim and says that a person has to look.

## The sandbox is gone first

The audit's agent ran untrusted code, so the publisher may start only once nothing of its sandbox is left. `cli/src/deep-scan/sandbox-left.mjs` asks after the teardown, and holds the one list of the names that a driver gives:

- **Docker:** no container, network or image has the run's label or name, and none of the recorded volumes exists.
- **`sbx`:** the sandbox, its template (by name and by image id), every policy rule that names it, the image it was built from and the driver's private host folder are gone.
- **Both:** the model proxy refuses a connection. Only the audit's own process can ask that.

The answer is `confirmed` only when every question got an answer in its full form and nothing was found, or when no sandbox was ever recorded. A failure, a damaged listing or no answer within 60 seconds gives `unconfirmed`. Every answer has to come from the Docker whose id the record holds; on another one nothing is removed.

**With `unconfirmed`, or with plaintext left, nothing is handed over.** The ciphertext stays in the engine's folder, and one line names the Claim. A usage file that cannot be written holds nothing back: the check and the release follow, and the usage counts as unknown.

## What was interrupted

At every start, before the engine's general clean-up of sandboxes, and at every sweep, the engine goes through the records that are not handed over. It leaves out a Claim whose Stage still runs, and one whose process, or any other process of its group, may still be alive. After another boot of the computer all of them count as gone. It never starts an audit. For each record:

1. Without an admission, it is removed with its folder.
2. `plain/` is removed. A record without an end gets one: `ended` when no cancellation is stored, its hand-over file is valid and the ciphertext fits it, and `cancelled` otherwise.
3. If the container still exists, the names of its volumes are read and stored, since they are gone with it. Then everything of the sandbox is removed by its names, and the question is asked again.
4. Both answers are stored. With `confirmed` and the plaintext gone, the run is handed over; otherwise the record waits for the next time.

Without valid settings only the last step waits. The commands run beside the renewal of the Engine lease, and a first Ctrl-C or a lost lease ends them. After a command that gave no answer within 60 seconds, the same tool is asked nothing more until the next time. Without a record and without a request in the spool, none of this runs a command or prints a line.

**The general clean-up** leaves the sandbox of an open record alone, because it removes a container without its volumes. The records of another repository's engine on the same computer are not read. The clean-up takes every Launcher sandbox on the machine, as before, and the other engine then looks for its volumes by their recorded names.

## The hand-over

Every admitted run that passes the two conditions is handed over, so that its execution can be recorded. The engine makes the request's folder under a name that starts with a dot, sets the group and the modes whatever the umask is, flushes it and renames it. A folder that exists is never changed. When a valid receipt for the run is there already, no request is made.

| File           | What it holds                                                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `facts.json`   | the [Execution facts](confidential-publisher.md#the-execution-facts), with `run` `{ "id": "orc-<Claim>", "attempt": 1 }`                                                                               |
| `transfer.age` | the ciphertext, only when there is one that fits its hand-over file. A cancelled run hands over none, whatever it left                                                                                 |
| `request.json` | `version`, `not_after` and `files`, the SHA-256 of each other file (`cli/local-publication-request.schema.json`). `not_after` is the hand-over's `expires_at`, or 72 hours from now when there is none |

**The current policy** is `policy.json` in the spool, with the exact bytes of the default branch after a fresh fetch. The engine writes it before a request, and again at every start and every sweep while a request is in the spool, so a key revoked since then counts as revoked. When the fetch fails, or the policy is anything but a valid confidential one, the file is removed. The request is made all the same, and stays open until there is a policy again.

## Not built yet

- **The publisher's command**, `agent-kit security publish-local`: its settings, the App's token, the call of the [publisher](confidential-publisher.md) and the receipt. Until then a request stays in the spool.
- **The removal of a delivered request.** It is the engine's task, since each account deletes only its own files: once a run is handed over and both its receipt and the publisher's note that it is done are there, the engine removes the request and its own sealed file.
- **The evidence:** nothing reads the Host run record for a verdict, and nothing builds a `host` item for [Execution authority](execution-authority.md). So no security pass follows from a run on this path.

Setting up the accounts, the group, the folders and the keys is not part of either half.

## The limits

- **Nothing here was shown on a real host.** The suites use made-up account ids, and stand-ins for Docker, `sbx` and GitHub. That the engine's account cannot read the publisher's keys, and that a sandbox is really gone, is left to qualification.
- **The engine is a trusted host** ([ADR 0039](../adr/0039-the-orchestrate-engine-is-a-trusted-host-its-agents-reach-github-through-a-snapshot-and-an-outbox.md)). An account that controls Docker can reach administrator rights ([Docker's documentation](https://docs.docker.com/engine/security/#docker-daemon-attack-surface)). The second account keeps the keys from the agent, the audited code and mistakes, not from a changed engine.
- **A sandbox that could not be removed at the first try** makes the run count as failed, as on the Workflow engine. An incomplete run is then sealed in place of the report, also when a later start removes the sandbox and hands the run over.
- **Without the record's folder there is no evidence.** Nothing else keeps what it holds, so a run whose folder is lost is not handed over, and nothing can be shown of it.
- **Who else is in the shared group is not checked.** The engine compares the group of the two folders and of its own files, not the group's members. Another account in it could read the requests.
- **A record that stays `unconfirmed` for good.** On Docker, an engine that is killed after the sandbox's id is stored and before the names of its volumes are can leave a record whose container is gone. Volumes carry no label, so nothing can show any more that they are gone. That run is never handed over, and a person has to look.
- **A second Docker container of one run.** An audit makes only one, since it takes no setup commands. If a run made a second one whose volumes could not be read, its own answer would be `unconfirmed`, but the record would hold only the names of the first one's, and a later start would ask for those alone.
- **The answers of `sbx` rest on output that its documentation does not describe.** [Its reference](https://docs.docker.com/reference/cli/sbx/) names no fields for the JSON of `template ls` and `policy ls`, and does not say what `ls` prints when there is no sandbox. The questions read the fields that the driver reads, and take any other form for no answer. If the real `sbx` prints a sentence for an empty list, every run on it ends `unconfirmed`. `sbx` documents no id like Docker's either, so only Docker's own id is compared.
- **Volumes of a Kit in `sbx`** survive `sbx rm`. The driver creates its sandbox without such a Kit, and the questions do not look for one.
- **What a runtime still does after its client was killed.** Docker's service or `sbx` could finish making something after the question was answered.
- **The hold can be ended by a new head.** The Technical hold is not a Delivery hold, so a report can still be undelivered when the task goes on. No head gets a pass from that.
- **A revoked key** counts as revoked only from the engine's last fetch on.
- **After a kill of the engine** the usage of that run is not in its Run Record.

## The tests

| Suite                                                                                         | What it holds                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scripts/audit-sealed-engine.int.test.mjs`                                                    | the Launcher's options for the engine, and each ending of a sealed audit on this path                                                                                                                                                      |
| `scripts/sandbox-left.int.test.mjs`, `scripts/sandbox-teardown.int.test.mjs`                  | each question that fails, finds something, gets a damaged answer or none; that the names are those the drivers create                                                                                                                      |
| `scripts/confidential-audit.int.test.mjs`, `scripts/confidential-audit-start.int.test.mjs`    | the audit's process: its environment, its lines, an uncaught error, a cancel, a Ctrl-C, and what starts nothing                                                                                                                            |
| `scripts/confidential-channel.int.test.mjs`                                                   | the messages, and each one that does not follow the one before it                                                                                                                                                                          |
| `scripts/confidential-record.int.test.mjs`                                                    | the record's form and its writes, and when a process counts as gone                                                                                                                                                                        |
| `scripts/confidential-handover.int.test.mjs`, `scripts/confidential-recovery.int.test.mjs`    | the settings, the request, the policy file, and what a start and a sweep finish                                                                                                                                                            |
| `scripts/confidential-kills.int.test.mjs`, `scripts/confidential-kills-recovery.int.test.mjs` | a `SIGKILL` right before each point at which the engine or the audit's process writes, renames, removes or sends, its removals in Docker among them, and what the next start leaves. On the stand-in for Docker only, not on one for `sbx` |
| `scripts/confidential-engine.int.test.mjs`                                                    | whole runs of `factory run`: no difference without the policy, the same outside for every ending, and a stop during the clean-up                                                                                                           |
| `scripts/confidential-engine-outside.int.test.mjs`                                            | an admitted audit through the real sweep, release, teardown and Run Record: the same for every ending, with no Attempt used and no rebuild, and no text of the report, title or error anywhere                                             |
| `scripts/confidential-audit.static.test.mjs`                                                  | who starts the process and imports its module, and that shipped code names no other one                                                                                                                                                    |
| `scripts/confidential-publisher-later-calls.int.test.mjs`                                     | the publisher's later calls: a lost answer for a report too large to file, an App whose reach cannot be shown, and a report changed after its delivery                                                                                     |
