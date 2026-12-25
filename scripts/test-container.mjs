#!/usr/bin/env node
// CI's test jobs run this script too, so a local run and CI run the same
// commands on the same tools: every suite, the group named (commandsFor), or
// `publish` to push the image. The checkout is mounted read-only and copied in,
// so the host's node_modules, .venv and file ownership are never touched.
// With no `docker` command (the Factory's re-gate sandbox has none), it runs
// those commands on the host instead. Behind a proxy, TEST_CONTAINER_BUILD_FLAGS
// and TEST_CONTAINER_RUN_FLAGS add `docker` flags, split on whitespace.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DOCKERFILE = "docker/test.Dockerfile";

/** What every group needs first: pytest's suites also run the pinned prettier. */
export const SETUP = ["uv sync --locked", "npm ci --no-audit --no-fund"];

/** The suites, in groups that need nothing from each other, so CI runs each in its own job. */
export const GROUPS = {
  // Four workers is what CI's runner has cores for, and bounds a local run's memory.
  python: ["uv run pytest -n 4", "uv run python scripts/verify_release_snapshot.py"],
  scripts: ["node --test scripts/*.test.mjs"],
  skills: [
    "AGENT_KIT_REQUIRE_CHROMIUM=1 node --test tests/skills/*/*.test.mjs",
    "node --test examples/patterns/*/*.test.mjs",
  ],
};

/** Every suite, in order: what a run with no group named runs. */
export const COMMANDS = [...SETUP, ...Object.values(GROUPS).flat()];

/** The commands of `<group>` or `scripts:<shard>/<shards>`; every one when none is named. */
export function commandsFor(selection) {
  if (selection === undefined) return COMMANDS;
  const [, group, shard, shards] = /^([a-z]+)(?::([1-9]\d*)\/([1-9]\d*))?$/.exec(selection) ?? [];
  if (!group || !Object.hasOwn(GROUPS, group)) {
    throw new Error(`no group "${selection}": use ${Object.keys(GROUPS).join(", ")}`);
  }
  if (!shard) return [...SETUP, ...GROUPS[group]];
  if (group !== "scripts") throw new Error("only the scripts group has shards");
  if (Number(shard) > Number(shards)) throw new Error(`no shard ${shard} of ${shards}`);
  return [
    ...SETUP,
    ...GROUPS[group].map((c) => c.replace("--test ", `--test --test-shard=${shard}/${shards} `)),
  ];
}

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
 * Where test-image.yml publishes the image. Only a run on main pushes there,
 * so a pull request that changes the image builds its own.
 */
export const REGISTRY = "ghcr.io/mnaimfaizy";

/**
 * The script the container runs. A linked worktree's `.git` is a file naming
 * a directory on the host, so the copy gets a real `.git` built from the
 * common directory and the worktree's own HEAD and index.
 */
export function containerScript(worktree, commands = COMMANDS) {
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
  for (const command of commands)
    lines.push(`echo "::group::${command}"`, command, 'echo "::endgroup::"');
  return lines.join("\n");
}

const REQUIRE_CHROMIUM = "AGENT_KIT_REQUIRE_CHROMIUM=1 ";

/**
 * The script run on a host with no `docker`, from the checkout itself. Only
 * the image is known to hold Chromium, so the browser tests skip without it.
 */
export function hostScript(commands = COMMANDS) {
  const lines = ["set -euo pipefail"];
  for (const command of commands) {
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

function build(tag, dockerfile, playwright, extra = []) {
  // The Dockerfile copies nothing from a context, so it is sent on stdin with none.
  const args = [
    "build",
    "--platform",
    PLATFORM,
    ...flags("TEST_CONTAINER_BUILD_FLAGS"),
    "--label",
    "org.opencontainers.image.source=https://github.com/mnaimfaizy/agent-kit",
    "--build-arg",
    `PLAYWRIGHT_VERSION=${playwright}`,
    ...extra,
    "-t",
    tag,
    "-",
  ];
  const status = docker(args, { input: dockerfile, stdio: ["pipe", "inherit", "inherit"] });
  if (status !== 0) process.exit(status);
}

/** Take the published image; false when there is none, or the registry does not serve it in time. */
function pull(tag) {
  const remote = `${REGISTRY}/${tag}`;
  const pulled = spawnSync("docker", ["pull", "--platform", PLATFORM, remote], {
    stdio: "inherit",
    timeout: 5 * 60_000,
  });
  if (pulled.status !== 0) {
    console.error(`test:container: ${remote} could not be pulled, so the image is built here.`);
    return false;
  }
  return docker(["tag", remote, tag]) === 0;
}

/** Push the image unless its tag is there: a tag names its inputs, so it is never rebuilt. */
function publish(tag, dockerfile, playwright) {
  const remote = `${REGISTRY}/${tag}`;
  if (spawnSync("docker", ["manifest", "inspect", remote], { stdio: "ignore" }).status === 0) {
    console.log(`${remote} is published already.`);
    return 0;
  }
  // An attestation is pushed before the image and has no source label, so GHCR
  // would create the package unlinked to this repository and refuse the image.
  build(remote, dockerfile, playwright, ["--provenance=false"]);
  return docker(["push", remote]);
}

function image() {
  const dockerfile = readFileSync(join(ROOT, DOCKERFILE));
  const playwright = playwrightVersion(readFileSync(join(ROOT, "package-lock.json"), "utf8"));
  return { dockerfile, playwright, tag: imageTag(dockerfile, playwright) };
}

function main() {
  const selection = process.argv[2];
  if (selection === "publish") {
    const { tag, dockerfile, playwright } = image();
    process.exit(publish(tag, dockerfile, playwright));
  }
  let commands;
  try {
    commands = commandsFor(selection);
  } catch (err) {
    console.error(`test:container: ${err.message}`);
    process.exit(2);
  }
  if (!hasDocker()) {
    console.error(
      "test:container: no docker command, so the suites run on this host, not in the test image.",
    );
    const result = spawnSync("bash", ["-c", hostScript(commands)], { cwd: ROOT, stdio: "inherit" });
    if (result.error) {
      console.error(`test:container: bash: ${result.error.message}`);
      process.exit(1);
    }
    process.exit(result.status ?? 1);
  }
  const { tag, dockerfile, playwright } = image();
  const present = spawnSync("docker", ["image", "inspect", tag], { stdio: "ignore" }).status === 0;
  if (!present && !pull(tag)) build(tag, dockerfile, playwright);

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
    containerScript(worktree, commands),
  ];
  process.exit(docker(run));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
