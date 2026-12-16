/**
 * Contract test: one test image is the reference platform, so a suite that
 * passes in CI passes locally. Its pins live in docker/test.Dockerfile alone
 * and follow the repository's own version files; ci.yml's Tests job and
 * `npm run test:container` both run scripts/test-container.mjs.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import {
  COMMANDS,
  containerScript,
  DOCKERFILE,
  hostScript,
  imageTag,
  PLATFORM,
  playwrightVersion,
} from "./test-container.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const IMAGE = read(DOCKERFILE);
const FROM = [...IMAGE.matchAll(/^FROM (\S+)/gm)].map((m) => m[1]);
const arg = (name) => new RegExp(`^ARG ${name}=(\\S+)$`, "m").exec(IMAGE)?.[1];

// The python3 each Ubuntu release ships, which uv runs on.
const UBUNTU_PYTHON = { 24.04: "3.12" };

describe("docker/test.Dockerfile", () => {
  it("pins every base image by digest", () => {
    assert.ok(FROM.length > 0);
    for (const image of FROM) assert.match(image, /^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/, image);
  });

  it("takes Node's major version from .nvmrc", () => {
    const node = FROM.find((image) => image.startsWith("node:"));
    assert.ok(node, "a node base image");
    assert.equal(/^node:(\d+)-/.exec(node)?.[1], read(".nvmrc").trim());
  });

  it("runs on an Ubuntu whose python3 is the .python-version line", () => {
    const ubuntu = FROM.at(-1);
    const release = /^ubuntu:([\d.]+)@/.exec(ubuntu)?.[1];
    assert.ok(release, `the last stage is Ubuntu: ${ubuntu}`);
    assert.equal(UBUNTU_PYTHON[release], read(".python-version").trim());
    assert.match(IMAGE, /UV_PYTHON_DOWNLOADS=never/);
  });

  it("takes Playwright's version as a build argument, so it holds no copy of the lockfile's", () => {
    assert.match(IMAGE, /^ARG PLAYWRIGHT_VERSION$/m);
    assert.match(IMAGE, /test -n "\$\{PLAYWRIGHT_VERSION\}"/);
    assert.match(arg("UV_VERSION") ?? "", /^\d+\.\d+\.\d+$/);
  });

  it("installs apt packages from a pinned snapshot of the Ubuntu archive", () => {
    assert.match(arg("UBUNTU_SNAPSHOT") ?? "", /^\d{8}T\d{6}Z$/);
    assert.match(IMAGE, /https:\/\/snapshot\.ubuntu\.com\/ubuntu\/\$\{UBUNTU_SNAPSHOT\}\//);
    assert.match(IMAGE, /Pin: origin "snapshot\.ubuntu\.com"/);
  });

  it("stops a build whose apt sources the snapshot did not replace", () => {
    assert.match(IMAGE, /grep -E '\^URIs:' \/etc\/apt\/sources\.list\.d\/ubuntu\.sources/);
    assert.match(IMAGE, /grep -vq 'snapshot\\\.ubuntu\\\.com\/ubuntu\/'; then/);
  });

  it("installs bash, git and jq, and runs the suites as a user that is not root", () => {
    for (const tool of ["bash", "git", "jq"]) assert.match(IMAGE, new RegExp(`\\s${tool}\\s`));
    assert.match(IMAGE, /^USER ubuntu$/m);
  });
});

describe("scripts/test-container.mjs", () => {
  it("is npm run test:container", () => {
    const scripts = JSON.parse(read("package.json")).scripts;
    assert.equal(scripts["test:container"], "node scripts/test-container.mjs");
  });

  it("runs every suite npm test runs, the Manual QA ones with Chromium required", () => {
    const suites = JSON.parse(read("package.json")).scripts.test.replace(/^node --test /, "");
    for (const glob of suites.split(" ")) {
      assert.ok(
        COMMANDS.some((c) => c.includes(`node --test ${glob}`)),
        glob,
      );
    }
    assert.ok(
      COMMANDS.includes("AGENT_KIT_REQUIRE_CHROMIUM=1 node --test tests/skills/*/*.test.mjs"),
    );
    for (const command of [
      "uv sync --locked",
      "uv run pytest",
      "uv run python scripts/verify_release_snapshot.py",
    ]) {
      assert.ok(COMMANDS.includes(command), command);
    }
  });

  it("reads Playwright's version from package-lock.json, the version npm ci installs", () => {
    const lock = read("package-lock.json");
    assert.equal(
      playwrightVersion(lock),
      JSON.parse(lock).packages["node_modules/playwright"].version,
    );
    assert.throws(() => playwrightVersion('{"packages":{}}'), /no Playwright version/);
  });

  it("tags the image by the Dockerfile and Playwright's version, so a change to either builds a new one", () => {
    assert.match(imageTag(IMAGE, "1.0.0"), /^agent-kit-test:[0-9a-f]{16}$/);
    assert.notEqual(imageTag(IMAGE, "1.0.0"), imageTag(`${IMAGE}\n`, "1.0.0"));
    assert.notEqual(imageTag(IMAGE, "1.0.0"), imageTag(IMAGE, "1.0.1"));
  });

  it("builds and runs the image for CI's platform, whose archive the snapshot serves", () => {
    assert.equal(PLATFORM, "linux/amd64");
    const source = read("scripts/test-container.mjs");
    assert.equal(source.match(/"--platform",\s*PLATFORM,/g)?.length, 2, "on both build and run");
  });

  it("stops at the first failing command, and runs each one", () => {
    const script = containerScript(null);
    assert.match(script, /^set -euo pipefail$/m);
    for (const command of COMMANDS) assert.ok(script.split("\n").includes(command), command);
    assert.doesNotMatch(script, /repo-git/);
  });

  it("without docker, runs the same commands on the host, with Chromium no longer required", () => {
    const lines = hostScript().split("\n");
    assert.equal(lines[0], "set -euo pipefail");
    for (const command of COMMANDS) {
      assert.ok(lines.includes(command.replace(/^AGENT_KIT_REQUIRE_CHROMIUM=1 /, "")), command);
    }
    assert.doesNotMatch(hostScript(), /AGENT_KIT_REQUIRE_CHROMIUM|~\/work|\/repo/);
  });

  it("gives a linked worktree's copy a real .git, with that worktree's HEAD and index", () => {
    const script = containerScript("feature");
    assert.match(script, /cp -R \/repo-git ~\/work\/\.git/);
    assert.match(script, /cp \/repo-git\/worktrees\/feature\/HEAD ~\/work\/\.git\/HEAD/);
    assert.match(script, /\/repo-git\/worktrees\/feature\/index ~\/work\/\.git\/index/);
  });
});

describe("ci.yml's Tests job", () => {
  const ci = parseYamlSubset(read(".github/workflows/ci.yml"));
  const job = ci.jobs.test;

  it("runs npm run test:container and no suite of its own", () => {
    assert.equal(job.name, "Tests");
    const runs = job.steps.filter((step) => step.run).map((step) => step.run);
    assert.deepEqual(runs, ["npm run test:container"]);
  });

  it("names no image, so the Dockerfile is the one place it is pinned", () => {
    assert.equal(job.container, undefined);
    assert.doesNotMatch(JSON.stringify(job), /sha256:|docker/);
  });
});
