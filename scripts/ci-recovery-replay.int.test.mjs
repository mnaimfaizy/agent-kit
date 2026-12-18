import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  collectEvidence,
  containsCredential,
  createSandbox,
  git,
  initFixtureRepo,
  loadScenario,
  publish,
  runStubAgent,
  withSandbox,
} from "./ci-recovery-replay.mjs";

const here = new URL("..", import.meta.url).pathname;
const agentKit = () => {
  const run = (...args) => spawnSync("git", args, { cwd: here, encoding: "utf8" }).stdout;
  return { head: run("rev-parse", "HEAD"), status: run("status", "--porcelain") };
};

test("a sandbox is removed with everything in it, even when the body throws", async () => {
  let dir;
  await assert.rejects(
    withSandbox((sandbox) => {
      dir = sandbox.dir;
      sandbox.write("a/b.txt", "x");
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.ok(!existsSync(dir));
});

test("a sandbox refuses a path that leaves it", async () => {
  await withSandbox((sandbox) => {
    assert.throws(() => sandbox.write("../escape.txt", "x"), /outside/);
    assert.throws(() => sandbox.write("/etc/escape.txt", "x"), /outside/);
  });
});

test("evidence is the same bytes on every collection and holds no credential", async () => {
  const scenario = loadScenario("unsafe-logs");
  const first = await withSandbox((s) => collectEvidence(scenario, s));
  const second = await withSandbox((s) => collectEvidence(scenario, s));
  assert.equal(first.text, second.text);
  assert.ok(!containsCredential(first.text));
  assert.ok(!first.text.includes(first.path), "no host path in the artifact");
  assert.deepEqual(first.evidence.excerpts, ["not ok 3 - parses a pull request"]);
  assert.equal(first.text, `${JSON.stringify(JSON.parse(first.text), null, 2)}\n`);
});

test("a repair publishes to a fixture branch only and leaves Agent-kit untouched", async () => {
  const before = agentKit();
  await withSandbox((sandbox) => {
    const repo = initFixtureRepo(sandbox);
    const head = repo.head();
    const after = publish(sandbox, repo, { kind: "repair-code", head }, { "fix.txt": "fixed\n" });
    assert.notEqual(after, head);
    assert.equal(git(sandbox, ["branch", "--show-current"]), "feature/x");
    assert.equal(
      git(sandbox, ["rev-parse", "main"]),
      head,
      "the fixture's default branch is unmoved",
    );
    assert.throws(
      () => publish(sandbox, repo, { kind: "repair-code", head }, { "late.txt": "x" }),
      /stale head/,
    );
    assert.throws(
      () => publish(sandbox, { ...repo, branch: repo.defaultBranch }, { head: after }, {}),
      /default/,
    );
  });
  assert.deepEqual(agentKit(), before);
});

test("the Stub model drives an unattended agent whose commands run in the sandbox without credentials", async () => {
  const saved = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "must-not-reach-the-agent";
  try {
    await withSandbox(async (sandbox) => {
      const out = await runStubAgent(sandbox, [
        "printf 'key=%s' \"$ANTHROPIC_API_KEY\" > seen.txt",
        "printf fixed > fix.txt",
      ]);
      assert.equal(readFileSync(sandbox.inside("fix.txt"), "utf8"), "fixed");
      assert.equal(readFileSync(sandbox.inside("seen.txt"), "utf8"), "key=");
      assert.equal(out.requests, 3);
    });
  } finally {
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved;
  }
});

test("cleaning up a sandbox twice is harmless", () => {
  const sandbox = createSandbox();
  sandbox.cleanup();
  sandbox.cleanup();
  assert.ok(!existsSync(sandbox.dir));
});
