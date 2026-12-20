// A per-call timeout reaches the process boundary and kills a call that outlives it; a call
// that gives none is run exactly as before. The hanging `gh` is a real process behind the
// real runner and `createGh`.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { runnerFor } from "../cli/src/exec.mjs";
import { createGh } from "../cli/src/factory/run/gh.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "exec-call-timeout-")));
after(() => rmSync(root, { recursive: true, force: true }));

function fakeSpawn(seen) {
  return (cmd, args, options) => {
    seen.push(options);
    return { status: 0, stdout: Buffer.from("ok"), stderr: Buffer.alloc(0) };
  };
}

test("the runner passes a finite timeout to the spawn with a kill, and nothing otherwise", () => {
  const seen = [];
  const run = runnerFor("factory-run", { spawn: fakeSpawn(seen) });
  run("gh", ["api", "x"], { timeout: 1500 });
  run("gh", ["api", "x"]);
  run("gh", ["api", "x"], { timeout: undefined });
  run("gh", ["api", "x"], { timeout: Number.NaN });
  run("gh", ["api", "x"], { timeout: 0 });
  assert.equal(seen[0].timeout, 1500);
  assert.equal(seen[0].killSignal, "SIGKILL");
  for (const options of seen.slice(1)) {
    assert.equal("timeout" in options, false);
    assert.equal("killSignal" in options, false);
  }
});

test("createGh forwards a timeout to the runner and sends none when it is not given", () => {
  const calls = [];
  const runner = (cmd, args, options) => {
    calls.push(options);
    return { status: 0, stdout: "", stderr: "" };
  };
  const gh = createGh({ runner, token: "t", tmp: root });
  gh(["api", "a"]);
  gh(["api", "a"], undefined, { timeout: 2500 });
  gh(["api", "a", "--input", "-"], "{}", { timeout: 3500 });
  gh(["api", "a"], undefined, {});
  assert.deepEqual(calls[0], { env: { GH_TOKEN: "t", GH_PROMPT_DISABLED: "1" } });
  assert.equal(calls[1].timeout, 2500);
  assert.equal(calls[2].timeout, 3500);
  assert.equal("timeout" in calls[3], false);
});

test("a real hanging gh behind createGh and the real runner is killed at its limit; with none it runs on", () => {
  // A script that stays up for 30 seconds unless it is killed, or prints at once when told to.
  const mk = mkdtempSync(join(root, "path-"));
  const script = join(mk, "gh");
  writeFileSync(script, '#!/bin/sh\nif [ "$1" = "quick" ]; then echo done; exit 0; fi\nsleep 30\n');
  chmodSync(script, 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${mk}:${before}`;
  try {
    const gh = createGh({ runner: runnerFor("factory-run"), token: "t", tmp: root });
    const started = Date.now();
    const hung = gh(["hang"], undefined, { timeout: 600 });
    const took = Date.now() - started;
    assert.equal(hung.status, null);
    assert.equal(hung.code, "ETIMEDOUT");
    assert.ok(took < 10000, `the call was killed near its limit, took ${took} ms`);
    const quick = gh(["quick"]);
    assert.equal(quick.status, 0);
    assert.match(quick.stdout, /done/);
    const quickWithLimit = gh(["quick"], undefined, { timeout: 5000 });
    assert.equal(quickWithLimit.status, 0);
  } finally {
    process.env.PATH = before;
  }
});
