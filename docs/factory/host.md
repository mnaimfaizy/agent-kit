# Running the Orchestrate engine unattended: the host recipe

> **Linux is the proving OS.** The recipe below is the one the Orchestrate engine is to be proven on (`fastapi_rbac`, on Linux; the preview marker comes off only once it is: [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500)). The Windows and macOS recipes at the end are **documented but unproven** in v1: they follow the same shape and nothing here has run them.

[`agent-kit factory run`](engine.md) is the engine. This page is how to leave it running on a machine with nobody at it: start at boot, restart after a crash, a reboot or a sleep, and read its secrets without a person to type them. Adopt the engine first: [`init --factory --engine orchestrate` and `factory setup`](setup.md). `agent-kit doctor` checks the setup afterwards ([doctor](doctor.md)).

## What the host needs

| Need                          | Why                                                                                                                                                                                                                  |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node 22 or later, `git`, `gh` | `npx @mnaimfaizy/agent-kit` runs the engine. `gh` makes its calls with the token in `GH_TOKEN`; it is never `gh auth login`'s.                                                                                       |
| Docker                        | The Launcher's sandboxes. A restart removes the Launcher's labelled sandboxes, so run nothing else on this host through `deep-scan`.                                                                                 |
| A clone of the repository     | The engine runs `git` in its working directory, and pushes with the token. Clone it where the unit's `WorkingDirectory` points.                                                                                      |
| The PAT                       | Fine-grained, **one repository**, with [these permissions](setup.md#the-pats-permissions). `factory setup --engine orchestrate` prints the steps. The engine refuses a token that reaches more than this repository. |
| A model key                   | One of the harnesses' own variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, ...). It stays in the engine's memory and reaches only the model proxy.                                                                  |

## The secret source: never a person, never a disk cache

An unattended restart has nobody to unlock anything, so the engine reads its secrets from a **non-interactive source** that the service manager supplies, in one of two ways:

1. **The service manager's environment.** The unit's `EnvironmentFile` holds `AGENT_KIT_GITHUB_TOKEN` and the model key as literals, in a file only you can read (`chmod 600`). Nothing else is needed.
2. **A 1Password service account.** `AGENT_KIT_GITHUB_TOKEN` and the model key are `op://vault/item/field` references, and the unit's environment holds one secret, `OP_SERVICE_ACCOUNT_TOKEN`. The engine resolves each reference with `op read` once at start and keeps the value in memory. A service account never prompts and never needs the 1Password app or a signed-in session. Install the `op` CLI on the host.

Never use a source that needs a person at the keyboard: `op signin` with a password prompt, the 1Password desktop-app integration, a keychain that a login unlocks. And never a disk cache of a secret the engine fetched: the engine writes none, and the unit must not either (no `op read > file`, no token written into a script).

`doctor` can check the token's reach only where it can read it: a literal in its own environment. Run it with the unit's environment file loaded to see it:

```bash
set -a; . ~/.config/agent-kit-factory/env; set +a
npx @mnaimfaizy/agent-kit doctor
```

An `op://` reference is not resolved by `doctor` (it runs no `op`): `doctor` skips the token checks and says so, and `agent-kit factory run --once` is how to see the engine resolve it.

## Linux: a systemd user unit and a timer

A **user** unit runs as you, with no root, and `loginctl enable-linger` keeps your user's units running with nobody logged in, from boot.

The unit runs **one sweep and the Stages it started** (`--once`, built for a scheduled task) and exits. The timer starts it again a minute after it ends. A crash, a reboot or a sleep is one more start: the engine's own restart clean-up removes the Launcher's sandboxes and releases its own open Claims as `engine-restart`, which the sweep reads as an `error` that costs no Attempt the first time ([Attempts](attempts.md)).

`~/.config/agent-kit-factory/env`, mode `0600` (pick one source; the key names are the engine's):

```ini
# Source 1: literals
AGENT_KIT_GITHUB_TOKEN=github_pat_...
ANTHROPIC_API_KEY=sk-ant-...

# Source 2: a 1Password service account instead
# OP_SERVICE_ACCOUNT_TOKEN=ops_...
# AGENT_KIT_GITHUB_TOKEN=op://Factory/agent-kit-pat/credential
# ANTHROPIC_API_KEY=op://Factory/anthropic/credential
```

`~/.config/systemd/user/agent-kit-factory.service`:

```ini
[Unit]
Description=Agent-kit Factory, Orchestrate engine: one sweep
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
WorkingDirectory=%h/factory/app
EnvironmentFile=%h/.config/agent-kit-factory/env
ExecStart=/usr/bin/env npx --yes @mnaimfaizy/agent-kit factory run --repo OWNER/NAME --once
# A stop (SIGTERM) drains: running Stages get --drain (10 minutes) to finish, then are cancelled.
TimeoutStopSec=15min
```

The engine's own lockfile and Engine lease refuse a second engine, so a start that finds one running exits `1` and the timer simply tries again.

`~/.config/systemd/user/agent-kit-factory.timer`:

```ini
[Unit]
Description=Agent-kit Factory, Orchestrate engine: sweep again

[Timer]
OnBootSec=2min
OnUnitInactiveSec=1min
AccuracySec=10s

[Install]
WantedBy=timers.target
```

Replace `OWNER/NAME` and the clone's path, then:

```bash
loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now agent-kit-factory.timer
```

Pin the version in `ExecStart` (`@mnaimfaizy/agent-kit@<version>`) once you have a tag you trust, and raise it with the rest of your Factory upgrade ([upgrade](upgrade.md)).

**Stop and look.**

```bash
systemctl --user list-timers agent-kit-factory.timer   # the next start
journalctl --user -u agent-kit-factory.service -f      # the engine's log
systemctl --user stop agent-kit-factory.timer          # no new sweep; a running one finishes
agent-kit factory stop                                 # drain a running engine on this machine
```

The Kill switch (`AGENT_KIT_FACTORY_ENABLED`) still decides whether a started sweep moves anything; `factory:paused` still stops one task ([pausing](pause.md)). Stopping the timer stops the engine from starting; neither is a Kill switch.

While a Stage run is held the engine asks the OS to stay awake with `systemd-inhibit`, best effort. A host that sleeps anyway is a restart: the sweep reads it as above.

## Windows and macOS: documented, unproven

Neither has run the engine for a proving. They use the same three parts: a service manager that starts `agent-kit factory run --repo OWNER/NAME --once` after boot or login and again a minute after it ends; a clone as the working directory; a non-interactive secret source that is the service manager's environment or a 1Password service account. Treat what follows as a starting point, and expect to fix it.

- **macOS.** A `launchd` agent in `~/Library/LaunchAgents/`: `ProgramArguments` the command above, `WorkingDirectory`, `EnvironmentVariables` for the secrets, `StartInterval` 60 and `RunAtLoad` true. It runs while you are logged in, so it is not unattended across a reboot unless you set the Mac to log in on its own. The engine asks the OS to stay awake with `caffeinate`. Docker Desktop must be running.
- **Windows.** A scheduled task (Task Scheduler) that runs the command at start-up and every minute after it ends, as a user that can run Docker, with the secrets as the task's user environment variables (or a 1Password service account). The engine asks the OS for nothing on Windows: set the power plan to never sleep.

Report what you find on either, with the engine's log, so a recipe can be proven.

## Confidential audits: the administrator's set-up

**The path this sets up is dormant.** In this build [Reporting eligibility](../design/reporting-eligibility.md) refuses every confidential audit before a sandbox or a model starts, so nothing is handed over to a [second account](../design/local-publication.md), and `publish-local` refuses every call. What follows checks the CLI when the engine or the publisher starts. Both also [check it around each audit and each delivery](../design/local-publication.md#the-package-check-on-this-path). Nothing here was run on a real host. A repository without a confidential policy needs none of it, and the recipe above stays as it is.

It puts a [checked CLI package](../design/host-package.md) in one place that only root can change, and starts both programs through the tool there. It does not set up the two accounts, their group, the shared folders, the App or the keys ([local publication](../design/local-publication.md#two-accounts)).

**Every command that makes something in the place runs as root under umask `022`**, so that each folder is mode `0755` and both accounts can read it. Below, `ENGINE` and `PUBLISHER` stand for the two account names.

### What a computer that looks right can fail on

The tool wants `node`, `npm` and `git`, as each account's `PATH` finds them, to belong to root with every folder above them, and no other account able to write them ([the rule](../design/host-package.md#who-may-change-it)).

- **A Node.js in a user's folder**, such as one from a version manager, is refused.
- **A `/usr/local` that its group can write** is refused for everything below it. `ls -ld /usr/local /usr/local/bin` must show no `w` for group or others.
- **A Node.js archive unpacked as root with the archive's owner kept** leaves files that belong to another account. Unpack with `tar --no-same-owner`.

`git` must be 2.41 or later.

### 1. The clone, at the verifier commit

The verifier commit is the one the approval names. It has to hold `scripts/host-package.mjs`.

```bash
sudo install -d -m 755 /opt/agent-kit-confidential /opt/agent-kit-confidential/approval /opt/agent-kit-confidential/packages
sudo sh -c 'umask 022 && git clone https://github.com/mnaimfaizy/agent-kit.git /opt/agent-kit-confidential/agent-kit'
sudo sh -c 'umask 022 && git -C /opt/agent-kit-confidential/agent-kit checkout --detach VERIFIER_COMMIT'
```

The clone must also hold the commit of the approved package. A release's is there through its tag. A candidate's may be on a branch that the clone does not have:

```bash
sudo sh -c 'umask 022 && git -C /opt/agent-kit-confidential/agent-kit fetch origin +CANDIDATE_COMMIT:refs/agent-kit/candidate'
```

The `+` lets a later candidate replace the ref, also one that does not build on the one before.

### 2. The approval

**A release.** Copy its set into the place:

```bash
sudo sh -c 'umask 022 && cp -r --no-preserve=mode,ownership SET_FOLDER/. /opt/agent-kit-confidential/approval/'
```

Then compare the copy in the place with the published set, as yourself, from a second, fresh and full clone at `main`, since the clone in the place is older than the set. `mktemp -d` makes a folder that no other account can have made first:

```bash
main=$(mktemp -d) && git clone https://github.com/mnaimfaizy/agent-kit.git "$main" && node "$main/scripts/release-approval.mjs" check /opt/agent-kit-confidential/approval --published "$main/release-approvals/VERSION"
```

A passed comparison exits 0 and prints `equal to the folder at <that folder>/release-approvals/VERSION (working tree)`. On anything else, remove what you copied.

**A candidate.** Copy its Candidate manifest, and write your [Host candidate approval](../design/host-package.md#the-approval) beside it, with your own values:

```bash
sudo sh -c 'umask 022 && cp --no-preserve=mode,ownership CANDIDATE_MANIFEST /opt/agent-kit-confidential/approval/manifest.json'
sha256sum /opt/agent-kit-confidential/approval/manifest.json
```

```bash
sudo sh -c 'umask 022 && node --input-type=module -e "
import { serialise } from \"/opt/agent-kit-confidential/agent-kit/scripts/candidate-manifest.mjs\";
process.stdout.write(serialise({
  version: 1,
  kind: \"host-candidate-approval\",
  manifest_sha256: \"MANIFEST_SHA256\",
  verifier_commit: \"VERIFIER_COMMIT\",
  approver: \"YOUR_GITHUB_LOGIN\",
  approved: \"2026-01-01T00:00:00Z\",
  expires: \"2026-01-15T00:00:00Z\",
  state: \"approved\",
}));
" > /opt/agent-kit-confidential/approval/host-candidate.json'
```

**A candidate's approval ends after 14 days at most.** From then on both units refuse at every start, so this engine runs no Stage at all, until a new approval is there.

**Judge it in full**, with the history:

```bash
sudo node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs approve-check
```

### 3. The package

The archive is installed into a folder named by the SHA-256 of the expected identity, with the verifier's `install`, not with the binding tool's `prepare`. Run the lines for your kind of approval.

`install` refuses an `--expected` file that lies in the archive's folder or in a folder below it, so keep the archive in a folder that does not hold that file. A refused install leaves `packages/EXPECTED_SHA256` behind, empty or with files, since npm runs before the installed files are checked. A second try fails until it is gone:

```bash
sudo rm -rf /opt/agent-kit-confidential/packages/EXPECTED_SHA256
```

Name only the folder of the install that was refused. The folder in use has the SHA-256 of the file in `approval/` as its name: never remove that one.

**A release.** The expected identity is `approval/expected.json`. Fetch the archive as yourself:

```bash
npm pack @mnaimfaizy/agent-kit@VERSION
sha256sum /opt/agent-kit-confidential/approval/expected.json
```

```bash
sudo sh -c 'umask 022 && mkdir -m 755 /opt/agent-kit-confidential/packages/EXPECTED_SHA256 && node /opt/agent-kit-confidential/agent-kit/scripts/verify-cli-package.mjs install --expected /opt/agent-kit-confidential/approval/expected.json --expected-sha256 EXPECTED_SHA256 --archive ARCHIVE --prefix /opt/agent-kit-confidential/packages/EXPECTED_SHA256'
```

**A candidate.** The expected identity is `approval/manifest.json`. Its archive is not published: it is the `.tgz` file that [`candidate-manifest.mjs build`](../design/candidate-manifest.md#the-commands) wrote beside that manifest, so get it from whoever built the manifest. An archive from `reproduce` serves only when it prints `archive digest: same`.

```bash
sha256sum /opt/agent-kit-confidential/approval/manifest.json
```

```bash
sudo sh -c 'umask 022 && mkdir -m 755 /opt/agent-kit-confidential/packages/EXPECTED_SHA256 && node /opt/agent-kit-confidential/agent-kit/scripts/verify-cli-package.mjs install --expected /opt/agent-kit-confidential/approval/manifest.json --expected-sha256 EXPECTED_SHA256 --archive ARCHIVE --prefix /opt/agent-kit-confidential/packages/EXPECTED_SHA256'
```

### 4. Check as each account, the way the unit runs

```bash
sudo systemd-run --uid=ENGINE --pipe --wait --collect /usr/bin/env node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs check
sudo systemd-run --uid=PUBLISHER --pipe --wait --collect /usr/bin/env node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs check
```

Each must print one line of JSON. Do not judge this from a desktop login: such a session may hold a capability of its own, which the tool refuses as `account` ([`pam_systemd`](https://www.freedesktop.org/software/systemd/man/latest/pam_systemd.html) gives a regular user on a local seat `CAP_WAKE_ALARM` by default).

### 5. The secrets and two system units

The engine's secrets are in a file of its own account, mode `0600`, one `NAME=value` a line, without quotes. The allowed names and forms are in [the design page](../design/host-package.md#engine-and-publisher). **No unit has an `EnvironmentFile` with a secret.** Settings that are no secret are `Environment=` lines.

**A computer that already runs the user unit above** has to stop using it first. As the account that runs it:

```bash
systemctl --user disable --now agent-kit-factory.timer
systemctl --user stop agent-kit-factory.service
```

Once the new file of secrets is in place, and any setting in `~/.config/agent-kit-factory/env` that is no secret is an `Environment=` line of the new unit, remove that file. Otherwise an unchecked engine can go on.

**The engine's `WorkingDirectory` is your repository's clone, its top folder.** Each confidential audit compares that clone with the package ([how](../design/host-package.md#check)), and an engine in a folder below the top is refused as `consumer`.

**Both units are system units that belong to root** and name their account with `User=`. A user unit belongs to the account it runs as, which could take the tool out of it.

The units name two files that this page does not make: `/etc/agent-kit-confidential/host.json`, [the host's settings](../design/local-publication.md#the-hosts-settings), and the publisher's `settings.json`, [its settings](../design/local-publication.md#its-settings).

`/etc/systemd/system/agent-kit-engine.service`:

```ini
[Unit]
Description=Agent-kit Factory, checked Orchestrate engine: one sweep
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=exec
User=ENGINE
WorkingDirectory=/home/ENGINE/factory/app
UMask=0022
Environment=AGENT_KIT_CONFIDENTIAL_HOST=/etc/agent-kit-confidential/host.json
ExecStart=/usr/bin/env node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs engine --environment /home/ENGINE/.config/agent-kit-factory/secrets -- --repo OWNER/NAME --once
# The stop goes to the tool, which passes it on once.
KillMode=mixed
# The drain (10 minutes), the removal of the sandboxes and the checks, each at most 2 minutes.
TimeoutStopSec=20min
```

`/etc/systemd/system/agent-kit-publisher.service`:

```ini
[Unit]
Description=Agent-kit publisher, checked: the open requests
Wants=network-online.target
After=network-online.target

[Service]
Type=exec
User=PUBLISHER
UMask=0022
ExecStart=/usr/bin/env node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs publisher -- --settings /home/PUBLISHER/.config/agent-kit-publisher/settings.json
KillMode=mixed
# The publisher's 35 minutes (its own limit and the token) and the check after it, at most 2 minutes.
TimeoutStopSec=40min
```

One timer for each, also root's, as `/etc/systemd/system/agent-kit-engine.timer` and `agent-kit-publisher.timer`:

```ini
[Unit]
Description=Start it again a minute after it ends

[Timer]
OnBootSec=2min
OnUnitInactiveSec=1min
AccuracySec=10s

[Install]
WantedBy=timers.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now agent-kit-engine.timer agent-kit-publisher.timer
```

The engine runs `--once`, so it is checked at each start. `sudo journalctl -u agent-kit-engine.service` shows a refusal as one line, `host-package: refused <reason>: <detail>`. In this build the publisher's unit ends with `security publish-local: refused` each time, as it must.

What `KillMode=mixed` does to a tool that is killed is in [Stops](../design/host-package.md#stops).

**A check that fails while the engine runs** also ends it with exit 1, after a drain, and the journal holds `Confidential audit: the package check failed: <reason>.` A service manager restarts it: here the timer does, a minute later, and that start goes through the tool again. A Consumer that does not fit (`consumer`) refuses that audit alone, and the engine goes on. A publisher whose check fails prints `package` and exits 1, and its timer starts it again too.

### Updating the package

A new version needs a new approval, a clone at its verifier commit and a new install. **Until the three fit together, everything refuses.** Nothing here was tried on a real host. Keep this order.

1. Stop the engine. It drains, as at any stop:

   ```bash
   sudo systemctl stop agent-kit-engine.timer agent-kit-engine.service
   ```

2. Let the publisher deliver the open requests. Stop its timer first, so that no other call begins, then make one call and read what is left:

   ```bash
   sudo systemctl stop agent-kit-publisher.timer
   sudo systemctl start --wait agent-kit-publisher.service
   sudo journalctl -u agent-kit-publisher.service -n 50
   ```

   `start --wait` returns when the call has ended, and reports a failure when the call leaves a request open or is refused. **In this build every call ends with `security publish-local: refused`,** so it always reports a failure, and nothing is delivered. A call that was already running when you gave the command may have begun before the engine wrote its last request, so then run the second command again.

   One call does not try every request. A request that was tried less than 15 minutes before gets no line: wait, and run the second command again. A request that waits prints `waiting`, and only a person's call with [`--request`](../design/local-publication.md#the-publishers-command) tries it. After a call that printed `package`, no further request was tried.

   A person's call goes through the tool too, as the unit does: without it, it ends as `package`. A request's name is its folder in the spool, which [the settings](../design/local-publication.md#its-settings) name. The journal shows its first eight characters.

   ```bash
   sudo systemd-run --uid=PUBLISHER --pipe --wait --collect --property=UMask=0022 /usr/bin/env node /opt/agent-kit-confidential/agent-kit/scripts/host-package.mjs publisher -- --settings /home/PUBLISHER/.config/agent-kit-publisher/settings.json --request REQUEST_NAME
   ```

3. Stop the publisher:

   ```bash
   sudo systemctl stop agent-kit-publisher.timer agent-kit-publisher.service
   ```

4. Merge your repository's own update to the same version. Work in your own clone, on a new branch with nothing uncommitted. First see which case is yours:

   ```bash
   git grep -nE 'uses.*/agent-kit/\.github/workflows/' -- .github/workflows
   ```

   **A release, and the command prints a line:** your workflows hold Agent-kit `uses:` pins, and `upgrade` makes the change.

   ```bash
   npx @mnaimfaizy/agent-kit@VERSION upgrade --tag vVERSION
   ```

   **Every other case:** `upgrade` refuses a repository without such a pin, which is the usual one on the Orchestrate engine (`init --factory --engine orchestrate` writes no workflow), and a candidate is not published and has no tag. Make the change with the commands below, in `bash`. They need the package's commit of the old approval (`OLD_COMMIT`) and of the new one (`NEW_COMMIT`). Run this on each approval's `expected.json` or Candidate `manifest.json`, with its full path. The old one is still in the place:

   ```bash
   node -p 'const a = require("/opt/agent-kit-confidential/approval/expected.json"); (a.subject ?? a).repository.commit'
   ```

   ```bash
   git fetch https://github.com/mnaimfaizy/agent-kit.git OLD_COMMIT NEW_COMMIT
   ```

   Go on only when this fetch succeeded: without the new commit, the next command would remove every folder that the old version listed.

   Remove the folders that only the old version listed:

   ```bash
   comm -23 <(git show OLD_COMMIT:kit-owned-paths.txt | grep -v '^#' | grep '/$' | awk '{print $NF}' | sort) <(git show NEW_COMMIT:kit-owned-paths.txt | grep -v '^#' | grep '/$' | awk '{print $NF}' | sort) | xargs -r git rm -rqf --ignore-unmatch --
   ```

   Take each Kit-owned folder from the new commit. A folder of your own at a name that the new version lists is replaced, where `upgrade` would refuse:

   ```bash
   git show NEW_COMMIT:kit-owned-paths.txt | grep -v '^#' | grep '/$' | while read -r source arrow destination; do
     destination=${destination:-$source}
     git rm -rqf --ignore-unmatch -- "$destination" && git read-tree --prefix="$destination" -u "NEW_COMMIT:${source%/}" || echo "failed: $destination"
   done
   ```

   If `.claude/skills/` holds links to Agent-kit's skills, remove the ones that now lead nowhere and add the ones that are new:

   ```bash
   find .claude/skills -maxdepth 1 -xtype l -lname '../../.agents/skills/*' -exec git rm -q -- {} +
   git show NEW_COMMIT:kit-owned-paths.txt | grep -v '^#' | awk '$2 == "->" { split($3, part, "/"); print part[3] }' | while read -r name; do
     [ -L ".claude/skills/$name" ] || [ -e ".claude/skills/$name" ] || { ln -s "../../.agents/skills/$name" ".claude/skills/$name" && git add ".claude/skills/$name"; }
   done
   ```

   Then set each pin yourself, as the comparison below asks. Read `git diff --cached --stat` before you commit.

   **In every case** the result must pass the [comparison of the engine](../design/cli-package-binding.md#consumer-compatibility), which reads the commit of your default branch:

   - Each folder that the package's `kit-owned-paths.txt` lists is there, equal to the folder at the package's commit.
   - In every workflow file directly in `.github/workflows/`, each `@mnaimfaizy/agent-kit@` pin names `VERSION`. `upgrade` moves this pin only in `factory-*.yml`.
   - Where those files hold Agent-kit `uses:` pins, every one names one repository and the ref `vVERSION`. A repository without these pins needs none.

   For a candidate, no tag `vVERSION` exists yet and the version is not published. So GitHub cannot run a workflow with either pin until the release.

   Open the pull request and merge it. Then pull it in the engine's clone, under the engine's account, with the default branch checked out there:

   ```bash
   sudo -u ENGINE -H git -C /home/ENGINE/factory/app pull --ff-only
   ```

5. Set the clone to the new verifier commit. For a candidate, also fetch its commit as in [step 1](#1-the-clone-at-the-verifier-commit):

   ```bash
   sudo sh -c 'umask 022 && git -C /opt/agent-kit-confidential/agent-kit fetch --tags origin && git -C /opt/agent-kit-confidential/agent-kit checkout --detach VERIFIER_COMMIT'
   ```

6. Install the new package beside the old one, with the command of [step 3](#3-the-package). The new approval is not in the place yet, so `--expected` names the new `expected.json` or Candidate manifest where you keep it, and `EXPECTED_SHA256` is its digest. `candidate-manifest.mjs build` wrote the manifest and the archive into one folder, which `install` refuses: copy the archive to a folder of its own first.
7. Exchange the approval. Empty the folder, then make [step 2](#2-the-approval) again, its comparison and `approve-check` included:

   ```bash
   sudo find /opt/agent-kit-confidential/approval -mindepth 1 -delete
   ```

8. Run [`check` as each account](#4-check-as-each-account-the-way-the-unit-runs).
9. Start both services:

   ```bash
   sudo systemctl start agent-kit-engine.timer agent-kit-publisher.timer
   ```

**A request that is still open** after step 2 is delivered by the new version, and its audit then never [counts](../design/local-publication.md#what-the-package-proves): the report arrives, and no pass follows from it. The same holds for an audit that the engine hands over only after the update, such as one that the drain of step 1 cancelled. A request has 72 hours, which go on during the update.

Old installs stay in `packages/` until you remove them by hand:

```bash
sudo rm -rf /opt/agent-kit-confidential/packages/OLD_EXPECTED_SHA256
```
