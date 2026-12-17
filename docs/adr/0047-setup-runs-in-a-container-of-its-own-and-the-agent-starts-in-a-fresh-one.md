---
status: accepted
---

# Setup runs in a container of its own, and the agent starts in a fresh one

On the implement Stage and the Review response, the Caller's `setup_commands` run inside the sandbox before the network cut ([ADR 0025](0025-a-stages-guards-are-reached-by-the-launchers-sandbox.md), [ADR 0029](0029-the-kit-publishes-one-image-per-harness-pinned-by-digest.md)). Until now they ran in the same container as the agent, as the Sandbox image's user (root on the kit's image and the node and python images), with the harness already installed. Afterwards the Launcher restored only the repository's copy. So setup code, and the dependency install scripts it runs, could still steer the agent through harness config or instruction files in a home folder or a system path, `.git/config` or a git hook, the harness's own files, or a process left running. ADR 0025 promises instruction files and harness config from the trusted commit only, and that held for the copy alone.

So setup now runs in a **setup container** of its own, and the agent runs in a new container started from the same Sandbox image. Only the following crosses from one to the other:

- **The workspace**, with the dependency folders setup left in it (`node_modules/`, `.venv/` and the like). Its checkout is then restored from the trusted commit, as before: each harness's checkout-config paths and instruction files are removed, and so is every symbolic link setup left where the checkout has a file or a folder, which the copy would otherwise be written through as root, or on a harness config or instruction file's path or a folder above one, at any depth, which the clearing does not follow; then the commit's files are copied over.
- **`.git/` from the trusted commit**, never setup's: the workspace crosses without `.git/`, and the Launcher makes the repository again in the agent's container.
- **The paths the Caller declares in `setup_paths`**, outside the workspace.

Nothing else does. A file setup wrote anywhere else, a system-wide install (`apt-get`, `npm install -g`, `pip install --user`), a change to the harness's files and an environment variable all stay in the setup container. The Launcher removes the setup container before the agent's starts, so every process setup left ends with it.

**The harness the agent runs is the agent's container's own, untouched by setup.** On the Docker runtimes the pinned harness is a layer of the image (ADR 0029), so the setup container has a copy too; whatever setup does to that copy is removed with its container, and the agent's container starts from the image unchanged. On Docker Sandboxes a Custom harness's npm package is installed in the agent's sandbox as it starts, before anything is carried in, as it was before setup.

**How the files cross.** After setup, the Launcher runs `tar` as root in the setup container and reads the archive from its output (`docker exec`, never `docker cp`: under gVisor `docker cp` cannot see what the sandbox wrote, and a stopped gVisor container no longer holds it). The archive is setup's output, so the Launcher checks it on the host before anything of it goes in:

- every entry lies under `workspace/` or under one declared path, and none under `workspace/.git`;
- no entry lies under a symbolic link the archive made, so none lands outside those roots;
- a hard link names an earlier file of the archive;
- only files, folders, symbolic and hard links: a device, a FIFO or any other kind of entry fails the run;
- setuid, setgid and sticky bits are cleared;
- the whole archive is at most 2 GiB.

Anything else fails the run before the agent starts. The checked archive is unpacked in the agent's container with that container's own `tar`, from the image.

**`setup_paths`**, on implement and the Review response beside `setup_commands`: absolute paths, one per line. Empty, the default, means only the workspace crosses. Each path is made of letters, digits and `._@+-` between slashes, with no `.` or `..` part. A path is refused, and the run with it, when it is, lies under, or holds one of:

- the workspace (it crosses already) and `/agent-kit`, the Launcher's own folder;
- `/opt/agent-kit`, where the harness is installed;
- `/proc`, `/sys`, `/dev`, `/run`, `/var/run`, `/tmp`, `/var/tmp`, `/boot` and `/etc`;
- the folders the image's programs and libraries live in: `/bin`, `/sbin`, `/lib`, `/lib32`, `/lib64`, `/libx32`, `/usr/bin`, `/usr/sbin`, `/usr/lib`, `/usr/lib32`, `/usr/lib64`, `/usr/libexec`, `/usr/share`, `/usr/local/bin`, `/usr/local/sbin`, `/usr/local/lib`, `/usr/local/libexec`, `/usr/local/etc` and `/usr/local/share`, where git, the shell and the Node the harness runs on are found;
- in a home folder (`/root`, or `/home/<name>`), the shell's startup files and every harness's and git's config: `.bashrc`, `.bash_profile`, `.bash_login`, `.bash_logout`, `.profile`, `.zshrc`, `.zshenv`, `.zprofile`, `.zlogin`, `.config`, `.local/bin`, `.claude`, `.claude.json`, `.codex`, `.gemini`, `.cursor`, `.opencode`, `.agents`, `.agent`, `.gitconfig`, `.git-credentials`, `.ssh` and `.gnupg`.

"Holds one" means a path such as `/root` or `/usr` is refused too. What stays open is a toolchain or a cache outside those, such as `/root/.cache/ms-playwright`, `/root/.cargo`, `/usr/local/go` or `/opt/flutter`. A declared path setup did not make is reported and skipped. The Launcher checks the paths (`--setup-paths`) and refuses a wrong one before any sandbox starts; the reusable workflows pass the input through to it.

**The verify run** of implement ([ADR 0029](0029-the-kit-publishes-one-image-per-harness-pinned-by-digest.md)) is split the same way: setup in a setup container, then `verify_commands` in a fresh container from the same image, with the same files carried over and the checkout restored. The issue's decision covers verify, and ADR 0029 already chose one environment for the agent and verify, so that a check could not pass for the agent and fail in verify. Keeping verify in the setup container would bring that difference back: a tool setup installed system-wide would be there for verify and missing for the agent.

A run with no `setup_commands` uses one container, as before: nothing ran to carry over.

Decided by the maintainer on 2026-12-03 in [Separate setup from the harness in the implement sandbox](https://github.com/mnaimfaizy/agent-kit/issues/597). This amends the **Setup** point of ADR 0025.

## Considered Options

- **A separate Unix user for setup.** Rejected. Setup often needs root to install system packages, the kit's image and the node and python images run as root, and a second user still shares `/tmp`, the process table and every file both may write.
- **`docker commit` of the setup container as the agent's image.** Rejected. It carries everything setup wrote, which is the gap.
- **A volume or a bind mount for the workspace**, shared by both containers. Rejected. The sandbox is mountless (ADR 0025), and under gVisor what a mount shows is the host's file, which the sandbox then writes.
- **Restoring known paths in place**, in the one container: the home folders, `.git/`, the harness's folder. Rejected. The list is never complete (a shell's startup file, `/etc/gitconfig`, an `LD_PRELOAD` file), and a process setup left cannot be told from the system's own.
- **Carrying everything but a deny-list.** Rejected. It fails open: a path nobody listed crosses.
- **An allow-list of named toolchain folders** (`.cargo`, `.rustup`, `.m2`) instead of `setup_paths`. Rejected. Each new toolchain would need a kit release, and the Caller already owns `setup_commands`.
- **Verify in the setup container, as before.** Rejected, for the reason above.

## Consequences

- **A Consumer whose setup installs system packages must move them.** `apt-get install`, a global `npm install -g` or a system-wide `pip install` in `setup_commands` no longer reaches the agent or verify. Such a tool goes in the `sandbox_image`, in the workspace (a `.venv/`, `node_modules/.bin`), or under a declared `setup_paths` entry outside the refused ones (a Playwright browser cache, a Rust toolchain in `/root/.cargo`). Environment variables setup exported never crossed, and still do not: a tool off the default path is called by its full path or added to the path by the Caller's own `verify_commands`.
- **The python and mixed setup presets install to the user site.** Decided by the maintainer on 2026-12-04: they run `pip install --user` and declare `setup_paths: /root/.local/lib`, and `agent-kit init` writes that as a fourth input beside `sandbox_image` and `setup_registries`. The image's site-packages folder lies under the refused `/usr/local/lib`, and making an exception for it would let setup replace modules the image's own Python tools import; a workspace `.venv/` would put the packages in the repository's tree and need every command to name it. The user site holds packages only. Its console scripts go to `~/.local/bin`, which stays refused, so verify and the agent run Python tools as modules: `python -m pytest`, not `pytest`. The path is root's home, the user the Docker driver's images run as; on the sbx driver, which runs as `agent`, a Consumer declares `/home/agent/.local/lib`.
- **Setup costs a second container start and one archive of the workspace out and in.** The archive is held in the Launcher's memory, so it is capped at 2 GiB; a larger workspace with its dependencies fails the run with that reason.
- **The documented gap closes.** The docs, the threat model and the agent's brief stop saying that setup could reach the agent outside the workspace, and the brief says setup ran in another container.
- **The live suite's setup scenario** ([ADR 0031](0031-adapters-are-proven-against-a-stub-model-in-the-real-sandbox.md)) now has setup write harness config, an instruction file and a git hook outside the workspace, change the harness's files and leave a process running, and shows none of them reaches the agent while a declared path does.
- **Migration.** A Caller that relied on system-wide installs moves them as above and, where it needs a path outside the workspace, sets `setup_paths`. The CHANGELOG marks this as a Consumer action.
- **The Deep scan on Docker Sandboxes.** _Amended 2026-12-16:_ there, the network cut is a policy change sbx's own proxy applies, and reading the policy does not show that a connection setup opened has ended. So a Deep scan on sbx also replaces its setup sandbox after `setup`, before any service starts, carrying the workspace and the paths in the Scan recipe's own `setup_paths` (checked as the Stages' are), and runs `start`, `ready`, `seed` and the agent in the fresh one with no network. The scan's copy is the target itself, so it is not restored from the commit. On Docker Engine the setup egress proxy is the Launcher's own, the cut ends every connection through it, and the Deep scan keeps one container.
