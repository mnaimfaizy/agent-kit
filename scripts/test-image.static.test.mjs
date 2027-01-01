/**
 * Contract test: one test image is the reference platform, so a suite that
 * passes in CI passes locally. Its pins live in docker/test.Dockerfile alone
 * and follow the repository's own version files; ci.yml's test jobs and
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
  commandsFor,
  containerScript,
  DOCKERFILE,
  GROUPS,
  hostScript,
  imageTag,
  PLATFORM,
  playwrightVersion,
  REGISTRY,
  SETUP,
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

  it("installs bash, git, jq and ssh-keygen, and runs the suites as a user that is not root", () => {
    for (const tool of ["bash", "git", "jq", "openssh-client"])
      assert.match(IMAGE, new RegExp(`\\s${tool}\\s`));
    assert.match(IMAGE, /^USER ubuntu$/m);
  });
});

describe("docker/test.Dockerfile's age", () => {
  // Read as text: only the sealed transfer's own suites import its module.
  const MODULE = read("cli/src/security/audit-transfer.mjs");
  const pin =
    /"linux-x64": Object\.freeze\(\{\s*archive: "([0-9a-f]{64})",\s*binary: "([0-9a-f]{64})",/.exec(
      MODULE,
    );
  const checked = (file) =>
    new RegExp(`echo "([0-9a-f]{64})  ${file.replaceAll(".", "\\.")}" \\| sha256sum -c -`).exec(
      IMAGE,
    )?.[1];

  it("checks the archive's digest and the extracted age's, each the module's linux-amd64 pin", () => {
    assert.ok(pin, "the module pins linux-amd64");
    assert.equal(checked("/tmp/age.tar.gz"), pin[1], "the archive");
    assert.equal(checked("/tmp/age/age/age"), pin[2], "the age binary");
  });

  it("fetches the pinned release with python3, before it installs age and age-keygen", () => {
    const step = IMAGE.slice(IMAGE.indexOf("urllib.request.urlretrieve"));
    assert.match(
      step,
      /^\s+https:\/\/github\.com\/FiloSottile\/age\/releases\/download\/v1\.4\.0\/age-v1\.4\.0-linux-amd64\.tar\.gz \\$/m,
    );
    const order = [
      "sha256sum -c",
      "tar -xzf",
      '/tmp/age/age/age" | sha256sum -c',
      "install -m 0755",
    ].map((s) => step.indexOf(s));
    assert.ok(
      order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])),
      `${order}`,
    );
    assert.match(
      step,
      /install -m 0755 \/tmp\/age\/age\/age \/tmp\/age\/age\/age-keygen \/usr\/local\/bin\/ /,
    );
  });

  it("requires the real-age suites, so the image never skips them", () => {
    assert.match(IMAGE, /^ENV AGENT_KIT_REQUIRE_AGE=1$/m);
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
      "uv run pytest -n 4",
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
    assert.equal(source.match(/"--platform",\s*PLATFORM,/g)?.length, 3, "on build, pull and run");
  });

  it("splits the suites into groups that together run all of them, each after the setup", () => {
    const groups = Object.keys(GROUPS).map((group) => commandsFor(group));
    for (const commands of groups) assert.deepEqual(commands.slice(0, SETUP.length), SETUP);
    const suites = groups.flatMap((commands) => commands.slice(SETUP.length));
    assert.deepEqual([...SETUP, ...suites], COMMANDS);
    assert.deepEqual(commandsFor(undefined), COMMANDS);
  });

  it("shards the scripts group, and refuses a group or shard that does not exist", () => {
    assert.deepEqual(commandsFor("scripts:2/3"), [
      ...SETUP,
      "node --test --test-shard=2/3 scripts/*.test.mjs",
    ]);
    for (const bad of ["", "nope", "constructor", "python:1/2", "scripts:3/2", "scripts:0/2"]) {
      assert.throws(() => commandsFor(bad), undefined, bad);
    }
  });

  it("runs only the group's commands, in the image and on a host with no docker", () => {
    for (const script of [
      containerScript(null, commandsFor("python")),
      hostScript(commandsFor("python")),
    ]) {
      assert.match(script, /^uv run pytest -n 4$/m);
      assert.doesNotMatch(script, /^node --test/m);
    }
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

describe("ci.yml's test jobs", () => {
  const { suites, test } = parseYamlSubset(read(".github/workflows/ci.yml")).jobs;

  it("run npm run test:container on their group, and no suite of their own", () => {
    const steps = suites.steps.filter((step) => step.run);
    assert.deepEqual(
      steps.map((step) => step.run),
      ['npm run test:container -- "$GROUP"'],
    );
    assert.deepEqual(steps[0].env, { GROUP: "${{ matrix.group }}" });
  });

  it("run every group, and every shard of a group that has them", () => {
    const run = suites.strategy.matrix.group.map(String);
    for (const group of run) commandsFor(group);
    const expected = Object.keys(GROUPS).flatMap((group) => {
      const shards = run.filter((name) => name.startsWith(`${group}:`)).length;
      return shards === 0
        ? [group]
        : Array.from({ length: shards }, (_, i) => `${group}:${i + 1}/${shards}`);
    });
    assert.deepEqual([...run].sort(), expected.sort());
  });

  it("name no image, so the Dockerfile is the one place it is pinned", () => {
    assert.equal(suites.container, undefined);
    assert.doesNotMatch(JSON.stringify(suites), /sha256:|docker/);
  });

  it("are gated by the one required check, which fails unless every group passed", () => {
    assert.equal(test.name, "Tests");
    assert.equal(test.needs, "suites");
    assert.equal(test.if, "always()");
    assert.equal(test.steps[0].env.SUITES, "${{ needs.suites.result }}");
    assert.match(test.steps[0].run, /"\$SUITES" != success/);
  });
});

describe("test-image.yml", () => {
  const workflow = parseYamlSubset(read(".github/workflows/test-image.yml"));

  it("publishes from main alone, so no pull request writes the image other runs pull", () => {
    assert.deepEqual(Object.keys(workflow.on).sort(), ["push", "workflow_dispatch"]);
    const { publish } = workflow.jobs;
    assert.equal(publish.if, "github.ref == 'refs/heads/main'");
    assert.equal(publish.steps.at(-1).run, "node scripts/test-container.mjs publish");
    assert.equal(REGISTRY, "ghcr.io/mnaimfaizy");
  });

  it("pushes no attestation, which would create the package unlinked to this repository", () => {
    const source = read("scripts/test-container.mjs");
    assert.match(source, /build\(remote, dockerfile, playwright, \["--provenance=false"\]\)/);
    assert.match(
      source,
      /org\.opencontainers\.image\.source=https:\/\/github\.com\/mnaimfaizy\/agent-kit"/,
    );
  });

  it("runs when an input of the image's tag changes", () => {
    const { paths } = workflow.on.push;
    for (const path of [DOCKERFILE, "package-lock.json", "scripts/test-container.mjs"]) {
      assert.ok(paths.includes(path), path);
    }
  });
});
