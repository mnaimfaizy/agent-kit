// Contract for the sandbox's resource limits on Docker Engine: the sandbox's
// `docker run`, for setup and for the agent, carries a memory cap that leaves
// the host a reserve, no swap past it, a process cap, every CPU but one, and
// no capability beyond the few a package manager needs, all set by the
// Launcher and none by the Scan recipe.

import assert from "node:assert/strict";
import { availableParallelism, totalmem } from "node:os";
import { describe, it } from "node:test";
import {
  dockerDriver,
  SANDBOX_CAPABILITIES,
  SANDBOX_PIDS,
  sandboxLimits,
} from "../cli/src/deep-scan/docker-driver.mjs";
import { validateRecipe } from "../cli/src/deep-scan/recipe.mjs";
import {
  flagValues,
  isSandboxRun,
  lifecycle,
  makeRepo,
  recipe,
  run,
  VALID,
} from "./cli-deep-scan-fixtures.mjs";

const GIB = 1024 ** 3;

describe("sandboxLimits", () => {
  it("leaves the host 2 GiB, allows no swap past the cap, and keeps one CPU free", () => {
    const args = sandboxLimits({ memoryBytes: 16 * GIB, cpus: 8 });
    assert.deepEqual(flagValues(args, "--memory"), ["14336m"]);
    assert.deepEqual(flagValues(args, "--memory-swap"), ["14336m"]);
    assert.deepEqual(flagValues(args, "--pids-limit"), [String(SANDBOX_PIDS)]);
    assert.deepEqual(flagValues(args, "--cpus"), ["7"]);
  });

  it("gives a small host 1 GiB and one CPU, never less", () => {
    const args = sandboxLimits({ memoryBytes: 2.5 * GIB, cpus: 1 });
    assert.deepEqual(flagValues(args, "--memory"), ["1024m"]);
    assert.deepEqual(flagValues(args, "--cpus"), ["1"]);
  });

  it("drops every capability and adds back only the listed ones", () => {
    const args = sandboxLimits({ memoryBytes: 8 * GIB, cpus: 4 });
    assert.deepEqual(flagValues(args, "--cap-drop"), ["ALL"]);
    assert.deepEqual(flagValues(args, "--cap-add"), [...SANDBOX_CAPABILITIES]);
    for (const c of ["SYS_ADMIN", "NET_RAW", "MKNOD", "SYS_CHROOT", "SETFCAP", "SETPCAP"]) {
      assert.ok(!SANDBOX_CAPABILITIES.includes(c), c);
    }
  });
});

describe("the sandbox's docker run", () => {
  const host = sandboxLimits({ memoryBytes: totalmem(), cpus: availableParallelism() });

  it("carries the limits on a Deep scan", async () => {
    const res = await run(makeRepo({ committed: { ".security/scan-recipe.yml": VALID } }));
    assert.equal(res.code, 0, res.text);
    const runs = lifecycle(res).filter(isSandboxRun);
    assert.ok(runs.length >= 1);
    for (const r of runs) {
      for (const flag of ["--memory", "--memory-swap", "--pids-limit", "--cpus", "--cap-drop"]) {
        assert.deepEqual(flagValues(r, flag), flagValues(host, flag), flag);
      }
      assert.deepEqual(flagValues(r, "--cap-add"), [...SANDBOX_CAPABILITIES]);
      assert.ok(r.includes("no-new-privileges"));
    }
  });

  it("carries them on the agent's container after a renew", async () => {
    const calls = [];
    const call = async (_cmd, args) => {
      calls.push(args);
      return { status: 0, signal: null, stdout: Buffer.from("{}\n"), stderr: "" };
    };
    const plan = {
      identity: { displayName: "Fake" },
      installLayer: { env: [] },
      launch: { secretEnv: [] },
    };
    const driver = dockerDriver({ runtime: { dockerRuntime: "runsc" }, id: "abc", call, plan });
    await driver.renew();
    const started = calls.find((a) => a[0] === "run");
    assert.deepEqual(flagValues(started, "--memory"), flagValues(host, "--memory"));
    assert.deepEqual(flagValues(started, "--pids-limit"), [String(SANDBOX_PIDS)]);
    assert.deepEqual(flagValues(started, "--cap-drop"), ["ALL"]);
  });
});

describe("a Scan recipe sets no resource limit", () => {
  it("refuses a memory key", () => {
    const problems = validateRecipe(recipe({ add: "memory: 64g" }));
    assert.ok(problems.length > 0, "a memory key is refused");
  });
});
