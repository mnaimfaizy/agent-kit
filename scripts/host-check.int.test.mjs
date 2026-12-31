// The CLI's call of the host's package tool: how it starts it, which answer it
// takes and which reason it gives. Integration: real processes, over a made-up
// tool, and once over the real one on a made-up place.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it, mock } from "node:test";
import { fileURLToPath } from "node:url";

import { checkAfterUse, checkBeforeUse, TOOL_REASONS } from "../cli/src/host-check.mjs";
import { OWN_ROOT, passed, refused, resultOf, standInTool } from "./host-check-fixtures.mjs";
import { NOW, SKIP, TOOL, makePlace } from "./host-package-fixtures.mjs";

const ENV = { AGENT_KIT_HOST_PACKAGE: String(process.ppid) };
const CONSUMER = { path: "/made/up/clone", commit: "c".repeat(40) };
const FOR_AUDIT = ["--consumer", CONSUMER.path, "--consumer-commit", CONSUMER.commit];
const NO_ANSWER = { failed: "no-answer" };
const KILLED_WITHIN = 120_000;

const folder = mkdtempSync(join(tmpdir(), "host-check-suite-"));
let count = 0;
const made = [];
const toolOf = (...plan) => {
  const tool = standInTool(folder, plan, `tool-${++count}.mjs`);
  made.push(tool);
  return tool;
};
// Also after a test that failed: no process of a tool stays.
after(() => {
  for (const tool of made) {
    const kept = `${tool.path}.kept`;
    const pids = tool.calls().map((call) => call.pid);
    if (existsSync(kept)) pids.push(Number(readFileSync(kept, "utf8")));
    for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
  }
  rmSync(folder, { recursive: true, force: true });
});

const before_ = (tool, over = {}) => checkBeforeUse({ env: ENV, hostTool: tool.path, ...over });
const ask = (answer, over) => before_(toolOf(answer), over);
const alive = (pid) => {
  try {
    // A process that nobody waited for yet is as good as gone.
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch {
    return false;
  }
};
async function until(found, what) {
  for (let i = 0; !found(); i++) {
    assert.ok(i < 2_000_000, `no ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe("the call of the tool", () => {
  it("runs `check` with PATH alone, no input, in a process group of its own", async () => {
    const tool = toolOf(passed());
    const held = { ...process.env };
    process.env.NODE_OPTIONS = "--no-warnings";
    process.env.NODE_V8_COVERAGE = join(folder, "coverage");
    process.env.MADE_UP_SECRET = "made-up";
    try {
      assert.deepEqual(await before_(tool), { result: resultOf() });
    } finally {
      for (const name of ["NODE_OPTIONS", "NODE_V8_COVERAGE", "MADE_UP_SECRET"]) {
        if (held[name] === undefined) delete process.env[name];
        else process.env[name] = held[name];
      }
    }
    const [call] = tool.calls();
    assert.deepEqual(call.args, ["check"]);
    assert.deepEqual(call.env, { PATH: process.env.PATH });
    assert.equal(call.input, true, "its input is the null device");
    assert.equal(call.group, call.pid);
  });

  it("names the Consumer for an audit, and after it the approval", async () => {
    const answer = passed({ consumer_commit: CONSUMER.commit });
    const tool = toolOf(answer);
    const use = { consumer: CONSUMER };
    const { result } = await before_(tool, use);
    assert.deepEqual(await checkAfterUse({ result, ...use, hostTool: tool.path }), { result });
    assert.deepEqual(
      tool.calls().map((call) => call.args),
      [
        ["check", ...FOR_AUDIT],
        ["check", ...FOR_AUDIT, "--after", "3".repeat(64)],
      ],
    );
  });

  it("names none for a delivery or a hand-over, before and after", async () => {
    const tool = toolOf(passed());
    const { result } = await before_(tool);
    assert.deepEqual(await checkAfterUse({ result, hostTool: tool.path }), { result });
    assert.deepEqual(tool.calls()[1].args, ["check", "--after", "3".repeat(64)]);
  });
});

describe("the check before a use", () => {
  it("asks first whether the tool started this process, and then calls nothing", async () => {
    const tool = toolOf(passed());
    for (const value of [undefined, "1", ` ${process.ppid}`, `0${process.ppid}`, ""]) {
      const env = value === undefined ? {} : { AGENT_KIT_HOST_PACKAGE: value };
      assert.deepEqual(await before_(tool, { env }), { failed: "starter" }, String(value));
    }
    assert.deepEqual(tool.calls(), []);
  });

  it("passes only for the root of the package it lies in", async () => {
    for (const package_root of [`${OWN_ROOT}/`, join(OWN_ROOT, "src"), "/made/up"]) {
      assert.deepEqual(await ask(passed({ package_root })), { failed: "other-root" });
    }
  });

  it("takes an audit's answer only for the commit it asked for", async () => {
    for (const consumer_commit of [null, "d".repeat(40)]) {
      const got = await ask(passed({ consumer_commit }), { consumer: CONSUMER });
      assert.deepEqual(got, NO_ANSWER, String(consumer_commit));
    }
  });

  it("takes an answer without a Consumer only with no commit", async () => {
    assert.deepEqual(await ask(passed({ consumer_commit: CONSUMER.commit })), NO_ANSWER);
  });
});

describe("the tool's answer", () => {
  const line = JSON.stringify(resultOf());
  const wrong = {
    "no line": {},
    "no end of the line": { stdout: line },
    "an empty line": { stdout: "\n" },
    "a second line": { stdout: `${line}\n${line}\n` },
    "a second line without an end": { stdout: `${line}\nx` },
    "an empty second line": { stdout: `${line}\n\n` },
    "a second line of spaces": { stdout: `${line}\n \n` },
    "a line before it": { stdout: `x\n${line}\n` },
    "no JSON": { stdout: "made up\n" },
    "another exit": { stdout: `${line}\n`, status: 1 },
    "another key": { stdout: `${JSON.stringify({ ...resultOf(), extra: 1 })}\n` },
    "a key that is missing": passed({ package_root: undefined }),
    "another version": passed({ version: 2 }),
    "a digest in another form": passed({ approval_sha256: "A".repeat(64) }),
    "more than 64 KiB": passed({ product: { name: "x".repeat(65_536), version: "1" } }),
  };

  it("fails as no-answer when it is not one line that fits, with exit 0", async () => {
    for (const [what, answer] of Object.entries(wrong)) {
      assert.deepEqual(await ask(answer), NO_ANSWER, what);
    }
  });

  it("takes a line of the most that it may hold", async () => {
    const short = `${JSON.stringify(resultOf({ product: { name: "", version: "1" } }))}\n`;
    const name = "x".repeat(65_536 - short.length);
    const answer = passed({ product: { name, version: "1" } });
    assert.equal(Buffer.byteLength(answer.stdout), 65_536);
    assert.ok((await ask(answer)).result);
  });

  it("gives each of the tool's reasons, and nothing of the detail", async () => {
    for (const reason of TOOL_REASONS) {
      const got = await ask(refused(reason, "/made/up/secret/path"));
      assert.deepEqual(got, { failed: reason }, reason);
    }
  });

  it("reads the reason of the first line that starts with the tool's words", async () => {
    const stderr = [
      "made up",
      "  host-package: refused place: indented",
      "host-package: refused clone: made up",
      "host-package: refused package: made up",
      "",
    ].join("\n");
    assert.deepEqual(await ask({ status: 1, stderr }), { failed: "clone" });
  });

  it("is no-answer for a reason that is not the tool's", async () => {
    for (const stderr of [
      "host-package: refused starter: x\n",
      "host-package: refused other-root: x\n",
      "host-package: refused made-up: x\nhost-package: refused clone: x\n",
      "host-package: refused clone\n",
      "host-package: something else\n",
    ]) {
      assert.deepEqual(await ask({ status: 1, stderr }), NO_ANSWER, stderr);
    }
  });

  it("is no-answer when there is no tool", async () => {
    const got = await checkBeforeUse({ env: ENV, hostTool: join(folder, "missing.mjs") });
    assert.deepEqual(got, NO_ANSWER);
  });
});

describe("the time limit", () => {
  /** Lets two minutes pass, a millisecond short first, and gives the answer. */
  async function limited(answer, ready) {
    const tool = toolOf(answer);
    const kept = () => Number(readFileSync(`${tool.path}.kept`, "utf8"));
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      let got;
      const asked = before_(tool).then((value) => (got = value));
      await until(() => existsSync(`${tool.path}.${ready}`), ready);
      mock.timers.tick(KILLED_WITHIN - 1);
      // Long enough for a kill to take effect: the real clock is not mocked.
      const end = process.hrtime.bigint() + 500_000_000n;
      while (process.hrtime.bigint() < end) await new Promise((resolve) => setImmediate(resolve));
      assert.equal(got, undefined, "not before the two minutes");
      if (answer.hang) assert.ok(alive(tool.calls()[0].pid), "not killed before them");
      mock.timers.tick(1);
      await asked;
      return { got, tool, kept };
    } finally {
      mock.timers.reset();
    }
  }

  it("kills the whole group, whatever it has said", async () => {
    for (const said of [passed(), refused("clone")]) {
      const { got, tool, kept } = await limited({ ...said, keep: "along", hang: true }, "hangs");
      const [{ pid }] = tool.calls();
      try {
        assert.deepEqual(got, NO_ANSWER);
        await until(() => !alive(pid) && !alive(kept()), "end of the group");
      } finally {
        if (alive(kept())) process.kill(kept(), "SIGKILL");
      }
    }
  });

  it("closes the streams, so that a process that left the group does not hold it", async () => {
    const { got, kept } = await limited({ ...passed(), keep: "apart" }, "kept");
    try {
      assert.deepEqual(got, NO_ANSWER);
      assert.ok(alive(kept()), "it left the group, so the kill did not reach it");
    } finally {
      process.kill(kept(), "SIGKILL");
    }
  });
});

describe("the check after a use", () => {
  const result = resultOf();
  const after_ = (answer) => checkAfterUse({ result, hostTool: toolOf(answer).path });

  it("wants the same answer in every key", async () => {
    const other = {
      archive: { sha256: "9".repeat(64) },
      package: "release",
      product: { name: "@made/up", version: "1.0.1" },
      expected_sha256: "9".repeat(64),
      approval_sha256: "9".repeat(64),
      verifier_commit: "9".repeat(40),
      consumer_commit: "9".repeat(40),
      package_root: "/made/up",
    };
    assert.deepEqual(
      Object.keys(other).concat("version", "kind").sort(),
      Object.keys(result).sort(),
    );
    for (const [key, value] of Object.entries(other)) {
      assert.deepEqual(await after_(passed({ [key]: value })), NO_ANSWER, key);
    }
  });

  it("gives the tool's reason", async () => {
    assert.deepEqual(await after_(refused("approval-changed")), { failed: "approval-changed" });
  });

  it("does not ask the variable again", async () => {
    const held = process.env.AGENT_KIT_HOST_PACKAGE;
    delete process.env.AGENT_KIT_HOST_PACKAGE;
    try {
      assert.deepEqual(await after_(passed()), { result });
    } finally {
      if (held !== undefined) process.env.AGENT_KIT_HOST_PACKAGE = held;
    }
  });
});

// The made-up install is not the package that runs, so the call ends in
// `other-root`: that the tool took the arguments, and that its line is read.
describe("the two forms of the call and the real tool", { skip: SKIP }, () => {
  const CHILD = fileURLToPath(new URL("host-package-child.mjs", import.meta.url));
  let world;
  let shim;
  before(() => {
    if (SKIP) return;
    world = makePlace();
    world.candidate();
    const given = { script: join(world.clone, TOOL), place: world.place, now: NOW, rules: {} };
    shim = join(folder, "shim.mjs");
    writeFileSync(
      shim,
      `import { spawnSync } from "node:child_process";
const given = { ...${JSON.stringify(given)}, argv: process.argv.slice(2) };
const run = spawnSync(process.execPath, [${JSON.stringify(CHILD)}, JSON.stringify(given)], {
  encoding: "utf8",
});
const out = JSON.parse(run.stdout.trim().split("\\n").at(-1));
if (out.line !== undefined) console.log(out.line);
else {
  console.error("host-package: refused " + out.reason + ": " + out.detail);
  process.exitCode = 1;
}
`,
    );
  });
  after(() => world?.remove());

  const lineOf = (args) => {
    const run = spawnSync(process.execPath, [shim, "check", ...args], {
      encoding: "utf8",
      env: { PATH: process.env.PATH },
    });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  };

  for (const [form, consumerOf] of [
    ["the engine's", () => world.consumer()],
    ["the publisher's", () => undefined],
  ]) {
    it(`fits ${form} call`, async () => {
      const consumer = consumerOf();
      const use = { env: ENV, hostTool: shim, consumer };
      assert.deepEqual(await checkBeforeUse(use), { failed: "other-root" });
      const result = lineOf(
        consumer === undefined
          ? []
          : ["--consumer", consumer.path, "--consumer-commit", consumer.commit],
      );
      assert.deepEqual(await checkAfterUse({ result, ...use }), { result });
    });
  }

  it("gives the real tool's reason", async () => {
    const consumer = { path: join(folder, "no-clone"), commit: "c".repeat(40) };
    const got = await checkBeforeUse({ env: ENV, hostTool: shim, consumer });
    assert.deepEqual(got, { failed: "consumer" });
  });
});
