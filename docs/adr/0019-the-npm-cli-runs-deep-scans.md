---
status: proposed
---

# The npm CLI runs deep scans

[ADR 0001](0001-distribute-the-cli-via-npm.md) framed `@mnaimfaizy/agent-kit` as an adoption CLI: `init`, `upgrade` and `doctor` write local files and print `gh` commands. The CLI now also takes a run-time job, `agent-kit deep-scan`, the host-side launcher for a **Deep scan**. It reads the **Scan recipe**, chooses and starts an accepted sandbox runtime or refuses, runs the key-injecting model-API proxy, copies the repository in and the report out, enforces the time and token limits, and tears the sandbox down. The CI deep-scan workflow calls the same subcommand on the runner, so both paths share one implementation.

Recorded in [#346](https://github.com/mnaimfaizy/agent-kit/issues/346), on the wayfinder map [#332](https://github.com/mnaimfaizy/agent-kit/issues/332), and specified in [#362](https://github.com/mnaimfaizy/agent-kit/issues/362).

The proxy, the runtime check and the teardown are security-critical code. They need one tested home that is versioned and published with provenance, and the CLI is already that home. ADR 0001's rule of no npm runtime dependencies still holds: Node core is enough for the proxy and for driving the runtimes' own command-line tools.

## Considered Options

- **A launcher script copied inside the `security-audit` skill.** Rejected. Security-critical code would then live in every Consumer's copy of the skill, with no one tested home.
- **Steps a human follows by hand.** Rejected for the same reason. A missed step, such as forwarding the real key or mounting the workspace, fails open.

## Consequences

- **The CLI now handles a secret.** The real model credential is read from the launcher's environment or a secret manager (the 1Password CLI is a named, supported option). It lives only in the proxy process's memory and never enters the sandbox or touches disk.
- **The CLI now starts sandboxes and a proxy.** It is no longer true that it writes only local files. `init`, `upgrade` and `doctor` are unchanged.
- **The CLI's process allowlist widens.** Today the CLI's process runner runs only `git` and `gh`, as argument arrays with no shell, and refuses everything else. `deep-scan` also needs the accepted runtimes' CLIs (Docker Sandboxes, `docker`, `runsc`, the Kata or Firecracker tooling) and the 1Password CLI. Those commands join the allowlist for `deep-scan` alone (amended below), never through a second runner that bypasses it, and `init`, `upgrade` and `doctor` still reach only `git` and `gh`.
- **The CLI's tests gain a launcher suite**, run against fake runtimes and a fake model API, beside the existing `init`, `upgrade` and `doctor` contract tests.
- **Running `deep` from an ordinary Claude Code session on the host never scans from the host.** The skill points to the launcher instead.

- **Amended for the factory ([#521](https://github.com/mnaimfaizy/agent-kit/issues/521)):** the runner allowlist has a second widened entry, `factory-run`, for `agent-kit factory run` (the Orchestrate engine, [ADR 0039](0039-the-orchestrate-engine-is-a-trusted-host-its-agents-reach-github-through-a-snapshot-and-an-outbox.md)): `git`, `gh`, the 1Password CLI, the accepted sandbox runtimes' CLIs, and `caffeinate` and `systemd-inhibit` for keeping the host awake. The widening is still per command, through the one runner (`cli/src/exec.mjs`), never a second runner.

- **Amended for the gVisor minimum ([#435](https://github.com/mnaimfaizy/agent-kit/issues/435)):** `doctor` gains one read-only host probe, `runsc --version`, to report whether the host's gVisor meets `deep-scan`'s minimum. It runs through its own runner, `doctor-host` (`cli/src/exec.mjs`), whose allowlist is `runsc` alone and which refuses any argument list but `["--version"]`. Only the `doctor` command builds it. `factory`, `pr` and `commit` share `doctor`'s `git` and `gh` runner and still cannot run `runsc`, and `init`, `upgrade` and `doctor`'s GitHub and git runner still reach only `git` and `gh`. It is still the one runner module, with no bypass.

- **Amended for sealed transfers (#1161):** one further runner, `transfer`, built only by `cli/src/security/audit-transfer.mjs`. It runs exactly one file: an age binary at an absolute path whose SHA-256 that module pins and checks right before each run, never a name looked up on `PATH`. It takes only `-e -r <recipient>` and `-d -i - <ciphertext path>`, and gives the child a fixed environment. No other runner can run it. It is still the one runner module, with no bypass, and no npm runtime dependency is added.

- **Amended for the Confidential delivery publisher (#1169):** one further subcommand, `security publish`, with no entry in `ALLOWLISTS`: it builds no runner of its own and starts no process except age, through `openTransfer`'s `transfer` runner, whose rules do not change. It reads a reporting App's installation token and transfer identities from its environment, only after the order in its design page, and sends requests only to `https://api.github.com`. No npm runtime dependency is added.

- **Noted 2026-12-27 ([#1175](https://github.com/mnaimfaizy/agent-kit/issues/1175)):** the publisher also starts age through `checkTransferKey`, which seals a random probe to the facts' key and opens it with the held identity, on the same `transfer` runner and under the same rules. Nothing else in the amendment above changes.

- **Noted 2026-12-28 ([#1186](https://github.com/mnaimfaizy/agent-kit/issues/1186)):** one further subcommand, `security start-check`, with no entry in `ALLOWLISTS`: it starts no process. It and `stage audit` with a start token send one kind of request, a `GET` of GitHub's public signing keys at `https://token.actions.githubusercontent.com/.well-known/jwks`, with no credential and no redirect. `stage audit` also starts age, through `sealTransfer`'s `transfer` runner and under its rules, but only for an audit that Reporting eligibility admitted, and this build admits none ([design](../design/workflow-publication.md)). No npm runtime dependency is added.

- **Noted 2026-12-30 ([#1208](https://github.com/mnaimfaizy/agent-kit/issues/1208)):** two things for the Orchestrate engine's confidential audit. `exec.mjs` has one more exported function, `startConfidentialChild`, which starts exactly one module of this package with Node itself: no shell, no other argument, no output stream, a process group of its own, and only the environment its caller gives it, with no GitHub token. It is no runner and takes no command. That process runs its own commands on the `deep-scan` runner, which holds no `gh`. In it `sealTransfer` starts age through the `transfer` runner and under its rules, only for an audit that Reporting eligibility admitted, and this build admits none ([design](../design/local-publication.md)). The engine itself only checks the age binary's digest. The `start` of a runner can also end a command with `SIGKILL`, when its caller asks for it. No npm runtime dependency is added.
