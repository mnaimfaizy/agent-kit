# Running the Orchestrate engine unattended: the host recipe

> **Linux is the proving OS.** The recipe below is the one the Orchestrate engine is to be proven on (`fastapi_rbac`, on Linux; the preview marker comes off only once it is, and once review runs on the engine; security does: [spec #500](https://github.com/mnaimfaizy/agent-kit/issues/500)). The Windows and macOS recipes at the end are **documented but unproven** in v1: they follow the same shape and nothing here has run them.

[`agent-kit factory run`](engine.md) is the engine. This page is how to leave it running on a machine with nobody at it: start at boot, restart after a crash, a reboot or a sleep, and read its secrets without a person to type them. Adopt the engine first: [`init --factory --engine orchestrate` and `factory setup`](setup.md). `agent-kit doctor` checks the setup afterwards ([doctor](doctor.md)).

## What the host needs

| Need                          | Why                                                                                                                                                                                                                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Node 22 or later, `git`, `gh` | `npx @mnaimfaizy/agent-kit` runs the engine. `gh` makes its calls with the token in `GH_TOKEN`; it is never `gh auth login`'s.                                                                                                                                                 |
| Docker                        | The Launcher's sandboxes. A restart removes the Launcher's labelled sandboxes, so run nothing else on this host through `deep-scan`.                                                                                                                                           |
| A clone of the repository     | The engine runs `git` in its working directory, and pushes with the token. Clone it where the unit's `WorkingDirectory` points.                                                                                                                                                |
| The PAT                       | Fine-grained, **one repository**, Contents, Issues, Pull requests and Statuses write, Variables read, Repository security advisories Read and write. `factory setup --engine orchestrate` prints the steps. The engine refuses a token that reaches more than this repository. |
| A model key                   | One of the harnesses' own variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, ...). It stays in the engine's memory and reaches only the model proxy.                                                                                                                            |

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
