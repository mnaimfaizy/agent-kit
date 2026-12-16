#!/usr/bin/env node
// CI's Tests job runs this script too, so a local run and CI run the same
// commands on the same tools. The checkout is mounted read-only and copied in,
// so the host's node_modules, .venv and file ownership are never touched.
// With no `docker` command (the Factory's re-gate sandbox has none), it runs
// those commands on the host instead, so a re-gate there still runs them all.
// Behind a proxy, TEST_CONTAINER_BUILD_FLAGS and TEST_CONTAINER_RUN_FLAGS add
// `docker build` and `docker run` flags, split on whitespace.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DOCKERFILE = "docker/test.Dockerfile";

/** ci.yml's Tests job, in order. */
export const COMMANDS = [
  "uv sync --locked",
  "npm ci --no-audit --no-fund",
  "uv run pytest",
  "node --test scripts/*.test.mjs",
  "AGENT_KIT_REQUIRE_CHROMIUM=1 node --test tests/skills/*/*.test.mjs",
  "node --test examples/patterns/*/*.test.mjs",
  "uv run python scripts/verify_release_snapshot.py",
];

/**
 * The Playwright npm ci installs. The image's browser must be that version's,
 * and the lockfile is what Dependabot moves.
 */
export function playwrightVersion(lockfile) {
  const version = JSON.parse(lockfile).packages?.["node_modules/playwright"]?.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error("package-lock.json names no Playwright version");
  }
  return version;
}

/**
 * CI's platform. The Ubuntu snapshot serves no arm64 archive, so an Apple
 * Silicon host builds and runs this one, emulated, rather than an unpinned one.
 */
export const PLATFORM = "linux/amd64";

/** The image's tag: the hash of what builds it, so a change builds a new image. */
export function imageTag(dockerfile, playwright) {
  const hash = createHash("sha256").update(dockerfile).update(`\0${playwright}\0${PLATFORM}`);
  return `agent-kit-test:${hash.digest("hex").slice(0, 16)}`;
}

/**
 * The script the container runs. A linked worktree's `.git` is a file naming
 * a directory on the host, so the copy gets a real `.git` built from the
 * common directory and the worktree's own HEAD and index.
 */
export function containerScript(worktree) {
  const lines = [
    "set -euo pipefail",
    "mkdir -p ~/work",
    "tar -C /repo --exclude=./node_modules --exclude=./.venv -cf - . | tar -C ~/work -xf -",
  ];
  if (worktree) {
    const own = `/repo-git/worktrees/${worktree}`;
    lines.push(
      "rm ~/work/.git",
      "cp -R /repo-git ~/work/.git",
      `cp ${own}/HEAD ~/work/.git/HEAD`,
      `if [ -f ${own}/index ]; then cp ${own}/index ~/work/.git/index; fi`,
      "rm -rf ~/work/.git/worktrees",
    );
  }
  lines.push("cd ~/work");
  for (const command of COMMANDS)
    lines.push(`echo "::group::${command}"`, command, 'echo "::endgroup::"');
  return lines.join("\n");
}

const REQUIRE_CHROMIUM = "AGENT_KIT_REQUIRE_CHROMIUM=1 ";

/**
 * The script run on a host with no `docker`, from the checkout itself. Only
 * the image is known to hold Chromium, so the browser tests skip without it.
 */
export function hostScript() {
  const lines = ["set -euo pipefail"];
  for (const command of COMMANDS) {
    const plain = command.startsWith(REQUIRE_CHROMIUM)
      ? command.slice(REQUIRE_CHROMIUM.length)
      : command;
    lines.push(`echo "::group::${plain}"`, plain, 'echo "::endgroup::"');
  }
  return lines.join("\n");
}

/** Whether a `docker` command exists; a daemon that is down is still an error. */
function hasDocker() {
  return spawnSync("docker", ["--version"], { stdio: "ignore" }).error?.code !== "ENOENT";
}

function flags(name) {
  return (process.env[name] ?? "").split(/\s+/).filter(Boolean);
}

function docker(args, options = {}) {
  const result = spawnSync("docker", args, { stdio: "inherit", ...options });
  if (result.error) {
    console.error(`test:container: docker: ${result.error.message}`);
    process.exit(1);
  }
  return result.status ?? 1;
}

function git(args) {
  const result = spawnSync("git", ["-C", ROOT, ...args], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function main() {
  if (!hasDocker()) {
    console.error(
      "test:container: no docker command, so the suites run on this host, not in the test image.",
    );
    const result = spawnSync("bash", ["-c", hostScript()], { cwd: ROOT, stdio: "inherit" });
    if (result.error) {
      console.error(`test:container: bash: ${result.error.message}`);
      process.exit(1);
    }
    process.exit(result.status ?? 1);
  }
  const dockerfile = readFileSync(join(ROOT, DOCKERFILE));
  const playwright = playwrightVersion(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
  const tag = imageTag(dockerfile, playwright);
  const present = spawnSync("docker", ["image", "inspect", tag], { stdio: "ignore" }).status === 0;
  if (!present) {
    // The Dockerfile copies nothing from a context, so it is sent on stdin with none.
    const build = [
      "build",
      "--platform",
      PLATFORM,
      ...flags("TEST_CONTAINER_BUILD_FLAGS"),
      "--build-arg",
      `PLAYWRIGHT_VERSION=${playwright}`,
      "-t",
      tag,
      "-",
    ];
    const status = docker(build, {
      input: dockerfile,
      stdio: ["pipe", "inherit", "inherit"],
    });
    if (status !== 0) process.exit(status);
  }

  const mounts = ["-v", `${ROOT}:/repo:ro`];
  let worktree = null;
  if (existsSync(join(ROOT, ".git")) && statSync(join(ROOT, ".git")).isFile()) {
    const gitDir = git(["rev-parse", "--path-format=absolute", "--git-dir"]);
    const common = git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if (!gitDir || !common) {
      console.error("test:container: cannot read this worktree's git directories");
      process.exit(1);
    }
    worktree = basename(gitDir);
    mounts.push("-v", `${common}:/repo-git:ro`);
  }

  const run = [
    "run",
    "--platform",
    PLATFORM,
    "--rm",
    ...mounts,
    // Some suites fail rather than skip when CI is set, as they did on the runner.
    ...(process.env.CI ? ["-e", "CI"] : []),
    ...flags("TEST_CONTAINER_RUN_FLAGS"),
    tag,
    "bash",
    "-c",
    containerScript(worktree),
  ];
  process.exit(docker(run));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
