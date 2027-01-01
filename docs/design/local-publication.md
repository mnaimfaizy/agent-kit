# Local publication

**Built, dormant.** This page describes how a security audit that the [Orchestrate engine](../factory/engine.md) runs can hand over its result for Confidential delivery ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md) point 3), to a publisher under another account of the same computer ([#1208](https://github.com/mnaimfaizy/agent-kit/issues/1208)). The engine seals the report, makes sure that nothing of the sandbox is left, and leaves a request in a folder. Both accounts [check the installed package](#the-package-check-on-this-path) before they use a secret, and again afterwards. The [publisher's command](#the-publishers-command) takes it from there, delivers it and leaves a receipt, and a [reader](#the-evidence) turns both sides into evidence. Nothing starts that command, and [Security evidence](security-evidence.md) alone calls the reader: the engine's sweep asks it, and no gate does yet.

The build's stage is `dormant`, so [Reporting eligibility](reporting-eligibility.md) refuses every confidential run before a sandbox or a model starts, and the publisher's command refuses every call before it opens a key. No Kit identity and no fact reaches that check on this path either. No example, `init`, `factory setup` or `doctor` uses any of this. For a Consumer without a confidential policy and without the host's setting `AGENT_KIT_CONFIDENTIAL_HOST` nothing changes, but that the engine reads whether there is one: one to four local `git ls-tree` and `git cat-file` commands before each security Stage, and one read of the policy [over the API](security-evidence.md#the-reads-over-the-api) in each sweep: one request where the folder or the file is not there, two where the file is, each tried up to three times. If GitHub does not answer, that sweep starts no security Stage. With the setting, `factory run` also has to be [started by the host's tool](#the-engine-on-a-host-that-is-set-up). The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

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

| Key         | Value                                                                                |
| ----------- | ------------------------------------------------------------------------------------ |
| `version`   | `1`                                                                                  |
| `publisher` | the publisher's numeric account id on this computer: neither root's nor the engine's |
| `spool`     | the spool's absolute path                                                            |
| `receipts`  | the receipts folder's absolute path: neither folder is inside the other              |
| `age`       | the age binary's absolute path                                                       |

The file is a regular file and no link, at most 64 KiB, belongs to the engine's account or root, and neither its group nor others can write it. The engine checks all of it, with the owner, mode and group of both folders and the age binary, before each confidential audit and again before each request. If something is wrong, it prints one line with the name of the first wrong setting, and no value; a fault of the file itself goes by the variable's name. Then it starts no audit, and the Stage ends with the `reporting-eligibility` refusal. Another system than Linux counts as a file that is not valid. That the two folders are on one file system is not checked.

## The order

1. **The policy.** The engine reads the reporting policy at the default branch's commit that it fetched for this Stage. Without one that is valid and confidential, the audit runs as [the engine page](../factory/engine.md) says. One that cannot be read is refused by the Launcher.
2. **The settings** are checked. A confidential audit gets no Fix pass, and no draft advisory is probed or filed.
3. **The package** is [checked](#around-an-audit). When the check fails, no record is made and no process starts, and the Stage ends with the `reporting-eligibility` refusal.
4. **The record** is made, and then the [audit's own process](#a-process-of-its-own).
5. **The gate.** The Launcher asks Reporting eligibility, with the word of the engine that the report can be handed over ([where the check is called](reporting-eligibility.md#where-the-check-is-called)). When it refuses, the record's folder is removed.
6. **The [sealed audit](workflow-publication.md#the-sealed-audit)** runs as on the Workflow engine, with the same endings. Its key is `orchestrate:<repository id>:<Claim>`.
7. **The sandbox is torn down**, and its runtime is [asked what is left](#the-sandbox-is-gone-first).
8. **The package is checked again,** once the process has ended, however it ended, also when the gate refused it. The record of an admitted run says how it went.
9. **The [hand-over](#the-hand-over).** It comes before the Stage check, and whatever fails in it does not stop the check. A failed package check does not hold it back.
10. **The Stage check** is `failure`, `no audit result`, for every admitted audit that was not cancelled, whatever its word was. An admitted audit has a Host run record, so the sweep does not go by `no audit result`: the [security evidence decides](../factory/pause.md#under-confidential-delivery). A cancelled one writes no check, as today. The usage goes to the run's `usage.json`, for the release and the Run Record.

A cancel that comes during step 8 changes nothing of the audit: its record keeps how it ended. The Stage still counts as cancelled, so it writes no check and hands nothing over itself; a later sweep [does](#what-was-interrupted). The check runs after a cancel too, so a cancelled Stage can end up to two minutes later.

## A process of its own

An audit's process is started by `startConfidentialChild` in `cli/src/exec.mjs`, which runs exactly one module of the package, `cli/src/factory/run/confidential-child.mjs`. Its three streams go nowhere. It talks to the engine over a channel alone, and never sends a text: it names one of the engine's own fixed lines, so no output of the audit reaches the engine's log.

- **Its environment** is what the Launcher gets on every Stage, without the GitHub token, and by name a few variables that find Docker, the user's folders, the certificates and the proxy. **The address of a proxy can hold a password.** The process gets it then.
- **Its signals.** It has a process group of its own, so a Ctrl-C in the terminal reaches only the engine, and a running audit ends as in every drain. A cancelled run gets `SIGTERM`. When the channel closes, the process stops as on a `SIGTERM`, and removes its sandbox.
- **Each fact is stored first.** The process tells the engine each fact of its run, and goes on only when the engine has it on the disk. A message that does not follow the one before it ends the run as if cancelled.

## The Host run record

The engine keeps one folder for each confidential audit, `<state dir>/confidential/<Claim>/`, with mode `0700`. It holds `record.json`, the sealed file and the hand-over file, and while the audit runs the private folders `plain/` and `sbx/`. No raw upload or clean-up of run folders takes it. `cli/host-run-record.schema.json` states the record. A field that is not known yet is absent.

| Written                                                        | Fields                                                                                                                                                                        |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| before the process starts                                      | the source's id, the key, issue, head, base, harness, Kit version, start time, and `package.result`, the line of the passed check. A Claim with a folder gets no second audit |
| when it runs                                                   | its process id, that process's start time, the id of this boot of the computer                                                                                                |
| on admission, before the audit starts                          | the destination's id, the id of the active Transfer key                                                                                                                       |
| before the first resource is made                              | the runtime, the sandbox's id, Docker's own id                                                                                                                                |
| for `sbx`, before the sandbox is created                       | the template's image id                                                                                                                                                       |
| for Docker, when the container is there, before its first step | the names of its volumes; an empty list when a run ends and never asked for its container. They are read again before the teardown, and names that are new join them          |
| when the engine cancels the run                                | that it is cancelled, before the signal                                                                                                                                       |
| at the end                                                     | the teardown's answer, the end time, `ended` or `cancelled`, the word of a hand-over file that is valid and whose ciphertext fits, and whether the plaintext is gone          |
| after the process has ended                                    | `package.after`: `passed` or `failed`. A start or a sweep writes `missing` where an earlier engine stored neither                                                             |
| after the hand-over                                            | that it is handed over                                                                                                                                                        |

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
2. `plain/` is removed. A record with a `package` and no `after` gets `missing`. A record without an end gets one: `ended` when no cancellation is stored, its hand-over file is valid and the ciphertext fits it, and `cancelled` otherwise.
3. If the container still exists, the names of its volumes are read and stored, since they are gone with it. Then everything of the sandbox is removed by its names, and the question is asked again.
4. Both answers are stored.

That is done for every record first, **without a package check,** since none of it needs a secret. Then the runs that are ready, with `confirmed`, the plaintext gone and valid settings, are handed over, after **one [package check](#around-an-audit) for the whole pass**. A pass with nothing ready makes none. When it fails, only the hand-over waits for the next time.

While no record can be written, as on a full disk, `plain/` is removed all the same and nothing is handed over. The writes of step 2 and of step 3 come before the removal of the sandbox, so it can stay until a write works.

Without valid settings only the hand-over waits. The commands run beside the renewal of the Engine lease, and a first Ctrl-C or a lost lease ends them. It does not end a package check that runs; after it nothing is handed over. After a command that gave no answer within 60 seconds, the same tool is asked nothing more until the next time. Without a record and without a request in the spool, none of this runs a command or prints a line.

**The general clean-up** leaves the sandbox of an open record alone, because it removes a container without its volumes. The records of another repository's engine on the same computer are not read. The clean-up takes every Launcher sandbox on the machine, as before, and the other engine then looks for its volumes by their recorded names.

## The hand-over

Every admitted run that passes the two conditions is handed over, so that its execution can be recorded. The engine makes the request's folder under a name that starts with a dot, sets the group and the modes whatever the umask is, flushes it and renames it. A folder that exists is never changed. When a valid receipt for the run is there already, no request is made.

| File           | What it holds                                                                                                                                                                                          |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `facts.json`   | the [Execution facts](confidential-publisher.md#the-execution-facts), with `run` `{ "id": "orc-<Claim>", "attempt": 1 }`                                                                               |
| `transfer.age` | the ciphertext, only when there is one that fits its hand-over file. A cancelled run hands over none, whatever it left                                                                                 |
| `request.json` | `version`, `not_after` and `files`, the SHA-256 of each other file (`cli/local-publication-request.schema.json`). `not_after` is the hand-over's `expires_at`, or 72 hours from now when there is none |

**The current policy** is `policy.json` in the spool, with the exact bytes of the default branch after a fresh fetch. The engine writes it before a request, and again at every start and every sweep while a request is in the spool, so a key revoked since then counts as revoked. When the fetch fails, or the policy is anything but a valid confidential one, the file is removed. The request is made all the same, and stays open until there is a policy again.

**A delivered request is removed by the engine,** since each account deletes only its own files. At a start and at a sweep the engine takes each run that is handed over and whose Stage does not run. Once its receipt fits the run and the publisher's notes `<name>.package` and `<name>.done` are there, all with the owner and mode of the table above, the engine renames the request to a dot name, removes it, and then removes its own sealed file. The record and the hand-over file stay. What a kill left is removed the next time, and whatever fails waits for the next sweep, like settings that are not valid. A run that is cleaned up costs no command, no write and no line any more.

## The publisher's command

`agent-kit security publish-local --settings <file> [--request <name>]` is `cli/src/security/local-publisher.mjs`: internal and dormant, like `security publish`, and in this build it refuses every call. The host's service manager starts it under the publisher's account, never the engine. It tries the open requests one after the other and ends, or stops at the first whose [package check after use](#around-a-delivery) failed. With `--request`, which only a person uses, it tries that one alone.

### Its settings

`--settings` is the absolute path of a JSON file of at most 64 KiB. It names the files of the secrets and holds none. Every key is required and no other is allowed; an id is a positive integer and a path is absolute:

| Key                     | Value                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------ |
| `version`               | `1`                                                                                  |
| `source`, `destination` | the numeric ids of the two repositories                                              |
| `owner`, `publisher`    | the numeric GitHub account ids, as in the reporting policy                           |
| `app`, `installation`   | the reporting App's id, and the id of its installation                               |
| `engine_account`        | the engine's numeric account id on this computer                                     |
| `key`, `identities`     | the files of the App's private key and of the age identities                         |
| `age`                   | the age binary                                                                       |
| `spool`, `receipts`     | the two shared folders                                                               |
| `checkpoints`           | the publisher's [Checkpoint folder](confidential-publisher.md#the-checkpoint-folder) |
| `working`               | a private folder for the lock, the notes and the copies                              |

**`publisher` means two things.** Here it is an account on GitHub; in the engine's settings it is an account of this computer.

### What is asked before a secret is opened

In this order. The first row that fails ends the call with `security publish-local: refused <reason>` and exit 1:

| Reason               | Refused when                                                                                                                                                                                                                                                                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `usage`              | an option or a setting is missing, unknown, given twice or malformed, the settings cannot be read, or the system is not Linux                                                                                                                                                                                                                                              |
| `factory-credential` | the environment holds a Factory credential by name, as [the publisher](confidential-publisher.md#the-order) defines it                                                                                                                                                                                                                                                     |
| `dormant`            | the build's stage is `dormant`: **every call of this build ends here at the latest**                                                                                                                                                                                                                                                                                       |
| `account`            | it runs as root or as the engine's account, or it can write to Docker's default socket or the one that `DOCKER_HOST` names, or `DOCKER_HOST` is no `unix://` path                                                                                                                                                                                                          |
| `settings-unsafe`    | the settings, the key or the identities file is a link, belongs to neither this account nor root, or gives its group or others any permission; the working or the Checkpoint folder is open to another account; the spool or the receipts folder has not the owner, the mode and the one group of [the table](#two-accounts); or one of the four folders is inside another |
| `busy`               | another call holds [the lock](#the-lock)                                                                                                                                                                                                                                                                                                                                   |
| `policy-mismatch`    | a request may be tried now, and `policy.json` is missing, a link, not the engine's own, not a valid confidential policy, or names another source, destination, owner or publisher than the settings                                                                                                                                                                        |

A further reason, `package`, comes later: for each request, the [package check before use](#around-a-delivery) stands before its count.

An unexpected error outside a request ends the call as `internal`. No line holds the text of an error.

### The lock

One file, `lock`, in the working folder holds the call's process id, that process's start time and the id of this boot. It is written whole under another name and linked into place. A lock whose process is gone is taken over: the call renames it to a name of its own and checks that it is the one it read. If it took another call's by mistake, it puts that one back and ends `busy`. Two calls that start at once on the lock of a dead one never both go on, but both can end `busy`; a call after them goes on. A third call can take the free name meanwhile, so each call looks whether the lock is still its own right before it counts a call of the publisher, and again after the publisher's end. One that lost its lock still stores a receipt that fits, ends its token and makes the check after use, but writes no note, and ends `busy`.

**A damaged lock counts as held,** since nothing says whether its call still runs. Every call then ends `busy`, until a person has made sure that no `publish-local` runs and removes the file.

### Which requests are tried

The receipt is looked at first, before any file of the request:

- **A receipt that fits, with the notes `package` and `done`:** finished, and skipped.
- **A receipt that fits, and a note missing:** only the last steps are repeated. No publisher is called, no secret is read and no package check is made. A `<name>.package` written then says `missing`.
- **A receipt that does not fit:** it is never touched, and the request waits for a person.
- **None:** the request is open. It is tried at most five times, and not again within 15 minutes.

Each request has a small file in the working folder, its private note (`cli/local-publication-note.schema.json`), with the number of its calls, the time of the last one, whether it is `waiting`, and what the [package checks](#around-a-delivery) of its calls say. A file that cannot be read counts as `waiting`, and so does one in the form of an earlier build, which is right only while the path is dormant. After the check before use has passed, the call is counted on the disk before anything else is done for the request, so one that always fails comes to rest too. A person's call with `--request` is counted, but neither the five calls nor the 15 minutes nor `waiting` stop it.

The policy, once, and each request are copied into the working folder, and only the checked copies are used. A request is refused as `request-invalid` when it or a file of it is not the engine's own, is a link or is one too many, when a digest does not fit, when its facts break their form, name another source or destination or do not go with the ciphertext, or when the folder's name is not the SHA-256 of the facts' key. An error that only kept something from being read, such as one of the disk, says nothing about the request, so it stays open.

### The token and the call

1. **The token.** `cli/src/security/app-token.mjs` signs a JSON Web Token with the App's key and asks GitHub once for an installation token. The request names the destination alone and only the rights in [the destination's table](confidential-destination.md#reads-and-permissions). It goes to `https://api.github.com` and follows no redirect.
2. **The publisher** is this package's own `agent-kit security publish`, as a process of its own with fixed arguments. Its environment holds two variables, the token and the identities. It keeps every check of its own. After 30 minutes its whole process group is ended, and that counts as no answer.
3. **The token is revoked** on every way out, whatever the publisher answered. A revocation that fails is the line `security publish-local: token not revoked` and changes no result.

| The publisher's answer                                                        | What follows                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `delivered`                                                                   | the receipt is checked against the facts, written under a dot name, flushed and linked to the request's name, which never replaces one that is there. After the check after use come `<name>.package` and last `<name>.done`, an empty file, in the same way |
| `pending`, `in-progress`, no token, or no valid line, as after a crash        | the request stays open. After its fifth call it is `waiting`                                                                                                                                                                                                 |
| any `refused`, `suspended`, a receipt that does not fit, or `request-invalid` | the request is `waiting`. Only a person's call with `--request` tries it again, and only a delivery ends the wait                                                                                                                                            |

**Its output** is one line for each request it tried, the publisher's own, `refused request-invalid` or one of `no-token`, `no-answer`, `not-started`, `not-stored`, `waiting` and `package` after `security publish-local:`, with the first eight characters of the request's name. A request that waits gives its line at every call. Exit 0 means that every request is delivered, 3 that one is open or waiting, and 1 that the call was refused or a check after use failed.

### When it is stopped

After `SIGTERM`, `SIGINT` or `SIGHUP` it starts no further request. A publisher that runs ends by itself, and its answer is handled in full, with the receipt, the end of the token and the check after use. A stop that comes during the check before use counts nothing.

**The host's service has to allow that.** By default systemd sends its stop signal to every process of a service, the running publisher among them. The service needs `KillMode=mixed`, which sends it to the main process alone, and a `TimeoutStopSec` of more than 30 minutes, since what is left after that time is killed ([`systemd.kill`](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html), [`systemd.service`](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html#TimeoutStopSec=)). The token's request and its end come on top of the publisher's 30 minutes, and so do the two package checks of a request, of up to two minutes each: 35 minutes leave room for the token and for one of the checks. A stop that comes while the publisher runs is followed by one check, the one after use. Nothing in the code checks this.

After a kill the next call repeats the request with the same facts. The Checkpoint and the destination's reconciliation prevent a second report, and no repeat changes or removes a receipt. **A kill of the call alone also ends the time limit of its publisher:** that process has a group of its own, so it lives on, and nothing ends it after 30 minutes any more. A later call works beside it, and the Checkpoint keeps the two from delivering twice.

## The evidence

`readHostRun` in `cli/src/factory/security/host-run.mjs` is the counterpart of the Workflow engine's [run reader](workflow-publication.md#the-run-reader). [Security evidence](security-evidence.md) calls it when it is handed in, as the Orchestrate engine's sweep does; the sweep's bundle does not hold it, and no gate asks yet. It takes a Claim, its issue, the repository's id, the revision, the engine's state folder and its checked settings. It reads the Host run record and the receipts folder and writes nothing. An input out of its form throws before anything is read. The answer is `{ state: "found", item, receipt, result, destination }` or `{ state: "held", reason }`, with the first reason in this order:

| Reason                    | Held when                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `record-missing`          | there is no record for the Claim, or it is malformed or not the engine account's                                                                 |
| `record-foreign`          | its issue, source, head or base is not the one asked for                                                                                         |
| `teardown`                | the teardown is not `confirmed`, plaintext is left, or the run has no end                                                                        |
| `receipt-unsafe`          | the receipts folder, or a receipt in it, has not the owner, the mode or the group of [the table](#two-accounts), is a link, or breaks its schema |
| `implementation-unproven` | the run completed, and the [package checks](#what-the-package-proves) do not prove which archive ran                                             |

The last reason comes last so that it hides neither a teardown that is not done nor a run that did not complete: a record that was cancelled or holds no word gives an item with `completed` `false` before the package is asked about. An answer with `implementation-unproven` still holds the `item`, the `receipt` and the `destination`, so that a delivery that arrived is not shown as missing.

- **`item`** is one `host` item for [Execution authority](execution-authority.md). Its `implementation` is `sha256:` and the proven archive's digest, or `unproven`. It is `completed` only for a run that `ended` and whose record holds a word, so not when the hand-over file was missing or malformed or the ciphertext did not fit it.
- **`receipt`** is the receipt, or `null`. One in its form that belongs to another run is given back as it is, for Execution authority to refuse.
- **`destination`** is the one of the Host run record.
- **`result`** is `pass` only with the word `clean`, and `held` only for a completed run with the word `held`, each with a receipt that fits the run and its destination. Otherwise it is `no-pass`, which does not say why.

**A reader needs both `result` and `executionAuthority`,** since the latter judges the run and its delivery and never the verdict. The production export of `executionAuthority` still answers `attribution-unshown`. So no security pass follows from a run on this path.

### What the package proves

`packageProof` in `cli/src/factory/security/host-package-proof.mjs` gives the archive's digest only when all of this holds, and otherwise nothing:

- the Host run record says `package.after` `passed`;
- where there is a receipt, the publisher's note `<name>.package` has its form, belongs to the publisher's account with mode `0640`, says `passed`, and names the same archive.

Without a receipt the record alone decides. The run then gets no `pass` in any case, and one that is not delivered yet stays visible as such. The note is read after the receipt, which the publisher writes first, so a receipt that arrives meanwhile does not count without its note.

So an engine killed during an audit, a publisher call killed between its count and its published note, a changed package and a missing note never count, and neither does a delivery by another approved version than the audit's. The evidence function [waits](security-evidence.md#the-end-of-the-wait) for a note that is not there yet until two hours after the end of the run, not after the delivery. So after that, an answer that is asked for between a receipt and its note is final and gives no pass. The function cannot tell a check that failed from one whose note has not come.

## The package check on this path

**Built, dormant,** as the whole path. Each account asks the host's [package tool](host-package.md) before it uses a secret, and again after the use. `cli/src/host-check.mjs` is the one module of the CLI that names the tool, `/opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs`, and runs its `check`. No option, setting or variable names another one.

The tool runs as a process of its own, under the caller's `node`, with `PATH` alone in its environment, no input and a process group of its own, so a Ctrl-C does not reach it. **After two minutes** its group is ended, as it is when it answers more than 64 KiB, and that counts as no answer. A tool that is ended this way can leave its temporary folder behind.

**A check before a use** passes only when all of this holds:

- the tool started this process: [`AGENT_KIT_HOST_PACKAGE`](host-package.md#engine-and-publisher) names its parent;
- the tool exits 0 and prints one line in the [result's form](host-package.md#check), for the Consumer commit that was asked, or none;
- its `package_root` is the root of the package that the caller itself runs from. So an older install in the place is refused.

**A check after a use** gives the tool `--after` with the approval of the check before, and the same Consumer. It passes only when the result is equal in every key. The starter is not asked again, since a tool that was killed meanwhile says nothing about the files.

A failure has one reason: one of the [tool's own](host-package.md#the-refusals), or `starter` (the tool did not start this process), `other-root` (the package is another one than this process runs from, or is gone) or `no-answer` (everything else).

### The engine on a host that is set up

With `AGENT_KIT_CONFIDENTIAL_HOST` set, `factory run` first looks whether the tool started it. If not, it prints `factory run: refused: AGENT_KIT_CONFIDENTIAL_HOST is set, and the host's package tool did not start this engine`, exits 1 and reads no secret. Without the setting it runs as before; a confidential audit is then refused for its settings.

### Around an audit

The Consumer of the check is the engine's folder at the commit of the default branch that the Stage fetched, so [the comparison](host-package.md#check) is made for each audit. The check stands after the settings and before the record and the process, which gets the model key. The one after stands where the process has ended. A check before a hand-over at a start or a sweep has no Consumer.

A check that fails prints `Confidential audit: the package check failed: <reason>.`, without a path.

- **Before:** no audit starts.
- **After:** the report is handed over all the same, and the run never [counts](#what-the-package-proves). If the record cannot take the answer, nothing is handed over until a start or a sweep writes `missing`.

**The engine then stops,** after every reason but `consumer`: a Consumer that does not fit says nothing against the host and refuses that audit alone. The engine takes no new Claim, lets the running Stages end within the drain time, releases what the drain cut short, and exits 1. This is no signal: a first Ctrl-C after it is still the first one, and a second one ends it at once with 130. It drains like this also when the Engine lease is lost or about to lapse, but then renews nothing. Before it releases, it asks for the lease once more: when another engine holds it, or it cannot be read, or it was lost before, the engine releases no Claim, moves no task back and says so in one line, since another engine may hold them.

### Around a delivery

`publish-local` checks each request that it tries, without a Consumer, also for a person's `--request`.

1. **Before** the call is counted, and so before the App's key and the identities are read and a token exists. A failure ends the call as `security publish-local: refused package`, exit 1. Nothing is counted and no request is set to wait.
2. **The count,** with the note that a call has begun and the archive that the check named.
3. **The token and the publisher,** as [above](#the-token-and-the-call).
4. **After,** on every way out of a counted call: also without a token or a publisher. A failure prints `security publish-local: package <request>`, ends the call with exit 1 and tries no further request, also when this one is delivered.

One exception: when the write of the count fails after it has put the note in place, no check after use follows. No secret was read, and the note says that a call began, so the request ends as `missing`.

For a delivered request the order is: the receipt, the check after use, the private note, `<name>.package`, `<name>.done`, and then the private note is removed. When the private note cannot be written after the check, the call says `no-answer`, or `package` when the check failed, publishes no note and leaves the request open. A later call finds the receipt and writes `missing`.

**The private note speaks for every call of the request,** not the last one alone. It says `passed` only when each call that began ended with a passed check and all ran the same archive; `failed` once one check after use failed; `open` while a call's check after use is not stored; and `missing` otherwise, also for a note that cannot be read. The published note says `missing` where the private one would still say `open`.

**`<name>.package`** (`cli/local-publication-package.schema.json`) lies in the receipts folder with the owner, group and mode of the other files there: `version`, `result`, the line of the passed check before the delivering call, and `after`, `passed`, `failed` or `missing`. When a later call writes it, `result` is null and `after` is `missing`, and it stays so: no note replaces one that is there.

### What the check leaves open

- **A receipt without the publisher's note stays `missing` for good,** also when the package never changed. So does a run whose engine was killed during its audit: nothing makes a check up later.
- **The 72 hours of a request go on while the check refuses,** also when only the approval has ended. An administrator has to repair the package or renew the approval within that time.
- **A check that fails before a delivery** is reported as `package` without the reason. [`check`](host-package.md#check), run under the publisher's account, gives the tool's own. `starter`, `other-root` and `no-answer` come from the CLI, not the tool: when `check` passes, one of these is the cause, if it ran [as the unit does](../factory/host.md#4-check-as-each-account-the-way-the-unit-runs) and nothing changed since the call.
- [The limits of the tool](host-package.md#what-it-cannot-show) hold here too.

Setting up the accounts, the group, the service, the folders, the App and the keys is not part of this. The steps are in the [host recipe](../factory/host.md#confidential-audits-the-administrators-set-up).

## The limits

- **Nothing here was shown on a real host.** The suites use made-up account ids, and stand-ins for Docker, `sbx` and GitHub. That the engine's account cannot read the publisher's keys, that a sandbox is really gone, and that the App has only its rights, is left to qualification. The kills in the tests are not a loss of power.
- **The engine is a trusted host** ([ADR 0039](../adr/0039-the-orchestrate-engine-is-a-trusted-host-its-agents-reach-github-through-a-snapshot-and-an-outbox.md)). An account that controls Docker can reach administrator rights ([Docker's documentation](https://docs.docker.com/engine/security/#docker-daemon-attack-surface)). The second account keeps the keys from the agent, the audited code and mistakes, not from a changed engine.
- **A sandbox that could not be removed at the first try** makes the run count as failed, as on the Workflow engine. An incomplete run is then sealed in place of the report, also when a later start removes the sandbox and hands the run over.
- **Without the record's folder there is no evidence.** Nothing else keeps what it holds, so a run whose folder is lost is not handed over, and nothing can be shown of it.
- **Who else is in the shared group is not checked.** The engine compares the group of the two folders and of its own files, not the group's members. Another account in it could read the requests.
- **A record that stays `unconfirmed` for good.** On Docker, an engine that is killed after the sandbox's id is stored and before the names of its volumes are can leave a record whose container is gone. Volumes carry no label, so nothing can show any more that they are gone. That run is never handed over, and a person has to look.
- **A second Docker container of one run.** An audit makes only one, since it takes no setup commands. If a run made a second one whose volumes could not be read, its own answer would be `unconfirmed`, but the record would hold only the names of the first one's, and a later start would ask for those alone.
- **The answers of `sbx` rest on output that its documentation does not describe.** [Its reference](https://docs.docker.com/reference/cli/sbx/) names no fields for the JSON of `template ls` and `policy ls`, and does not say what `ls` prints when there is no sandbox. The questions read the fields that the driver reads, and take any other form for no answer. If the real `sbx` prints a sentence for an empty list, every run on it ends `unconfirmed`. `sbx` documents no id like Docker's either, so only Docker's own id is compared.
- **Volumes of a Kit in `sbx`** survive `sbx rm`. The driver creates its sandbox without such a Kit, and the questions do not look for one.
- **What a runtime still does after its client was killed.** Docker's service or `sbx` could finish making something after the question was answered.
- **The hold can be ended by a new head.** A new head ends only the Technical hold: a Delivery and an Unattributed hold beside it stay. No head gets a pass from that.
- **A revoked key** counts as revoked only from the engine's last fetch on.
- **A token after a kill.** When `publish-local` is killed between its token and the revocation, the token stays valid until GitHub ends it, at most one hour later. Nothing revokes it before, since it is on no disk.
- **An audit without a valid result is never finished here.** The publisher answers `pending` for it by design. After five calls its request is `waiting`, every later call prints that and exits 3, and the engine fetches the policy at each sweep while the request is in the spool. The line does not tell it from a delivery that failed five times.
- **One refusal makes a request wait,** also when GitHub only failed for a moment: the publisher's `refused` has one form for both. A person then calls with `--request`.
- **A stored receipt with the same run's key but another commit** counts as the request's own at a later call, which looks at it without the request's files and then writes `<name>.done`; the engine compares in full and keeps the request, the evidence gives no `pass`, and nothing in the Kit writes such a receipt.
- **A request whose Host run record is lost** is never removed by the engine, delivered or not, and it keeps the engine fetching the policy at each sweep. A person may remove its folder from the spool, as the engine's account.
- **After a kill of the engine** the usage of that run is not in its Run Record.

## The tests

| Suite                                                                                                                                              | What it holds                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `scripts/audit-sealed-engine.int.test.mjs`                                                                                                         | the Launcher's options for the engine, and each ending of a sealed audit on this path                                                                                                                                                      |
| `scripts/sandbox-left.int.test.mjs`, `scripts/sandbox-teardown.int.test.mjs`                                                                       | each question that fails, finds something, gets a damaged answer or none; that the names are those the drivers create                                                                                                                      |
| `scripts/confidential-audit.int.test.mjs`, `scripts/confidential-audit-start.int.test.mjs`                                                         | the audit's process: its environment, its lines, an uncaught error, a cancel, a Ctrl-C, and what starts nothing                                                                                                                            |
| `scripts/confidential-channel.int.test.mjs`                                                                                                        | the messages, and each one that does not follow the one before it                                                                                                                                                                          |
| `scripts/confidential-record.int.test.mjs`                                                                                                         | the record's form and its writes, and when a process counts as gone                                                                                                                                                                        |
| `scripts/confidential-handover.int.test.mjs`, `scripts/confidential-recovery.int.test.mjs`                                                         | the settings, the request, the policy file, and what a start and a sweep finish                                                                                                                                                            |
| `scripts/confidential-kills.int.test.mjs`, `scripts/confidential-kills-recovery.int.test.mjs`                                                      | a `SIGKILL` right before each point at which the engine or the audit's process writes, renames, removes or sends, its removals in Docker among them, and what the next start leaves. On the stand-in for Docker only, not on one for `sbx` |
| `scripts/confidential-engine.int.test.mjs`                                                                                                         | whole runs of `factory run`: no difference without the policy, the same outside for every ending, and a stop during the clean-up                                                                                                           |
| `scripts/confidential-engine-outside.int.test.mjs`                                                                                                 | an admitted audit through the real sweep, release, teardown and Run Record: the same for every ending, with no Attempt used and no rebuild, and no text of the report, title or error anywhere                                             |
| `scripts/confidential-delivered.int.test.mjs`                                                                                                      | what the engine removes of a delivered run: each condition that fails alone keeps everything, a removal that fails waits, and a run that is cleaned up costs nothing                                                                       |
| `scripts/local-publisher-order.int.test.mjs`                                                                                                       | each reason of the command's order, wrong in that point alone, with no secret opened; two wrong points; the shipped command, which is dormant                                                                                              |
| `scripts/local-publisher-lock.int.test.mjs`                                                                                                        | two and three calls at once, as real processes: the lock, its takeover, and one that was taken by mistake                                                                                                                                  |
| `scripts/local-publisher-requests.int.test.mjs`                                                                                                    | which requests are tried, finished or left to a person, each fault of a request, the copies, and a full disk                                                                                                                               |
| `scripts/local-publisher-token.int.test.mjs`                                                                                                       | the App's signed token, the one request, each answer that gives no token, and the revocation                                                                                                                                               |
| `scripts/local-publisher-call.int.test.mjs`                                                                                                        | each answer of the publisher, the count, a stop, a real process and its time limit, and that no secret stands in a line, a name or a file                                                                                                  |
| `scripts/confidential-publisher-local-kills.int.test.mjs`                                                                                          | a `SIGKILL` right before each point at which the command writes, links, renames, removes, sends or starts, and the next call: one delivery, one receipt, one `done`, or a request that waits. Also a real `SIGTERM`                        |
| `scripts/local-publisher.static.test.mjs`                                                                                                          | that no module of the engine or the Launcher reaches the command, its key, its identities or its settings, and that shipped code names neither its test factory nor another process                                                        |
| `scripts/factory-host-run-positive.int.test.mjs`, `scripts/factory-host-run-adverse.int.test.mjs`, `scripts/factory-host-run-missing.int.test.mjs` | the reader: a genuine run, each thing that is wrong, and each that is missing                                                                                                                                                              |
| `scripts/factory-host-run-authority.int.test.mjs`, `scripts/factory-host-run.static.test.mjs`                                                      | its item and receipt in Execution authority, and who may import the reader                                                                                                                                                                 |
| `scripts/confidential-audit.static.test.mjs`                                                                                                       | who starts the process and imports its module, and that shipped code names no other one                                                                                                                                                    |
| `scripts/host-check.int.test.mjs`, `scripts/host-check.static.test.mjs`                                                                            | the call of the tool, each answer, the time limit, and that the CLI's path and reasons are the tool's                                                                                                                                      |
| `scripts/confidential-package.int.test.mjs`, `scripts/confidential-package-sweep.int.test.mjs`                                                     | the checks around an audit and before a hand-over                                                                                                                                                                                          |
| `scripts/host-check-engine.int.test.mjs`                                                                                                           | a start without the tool, and how a failed check drains the engine, with real signals                                                                                                                                                      |
| `scripts/local-publisher-package.int.test.mjs`                                                                                                     | the checks around a delivery and both notes                                                                                                                                                                                                |
| `scripts/factory-run-dormant.int.test.mjs`                                                                                                         | whole runs without the host's setting against a recording made before the check existed                                                                                                                                                    |
| `scripts/confidential-publisher-later-calls.int.test.mjs`                                                                                          | the publisher's later calls: a lost answer for a report too large to file, an App whose reach cannot be shown, and a report changed after its delivery                                                                                     |
