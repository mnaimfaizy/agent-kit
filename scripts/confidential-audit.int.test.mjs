// The engine's confidential audit over a real child process: what the record
// says after each ending, what the engine prints, and that nothing of the audit
// comes out any other way. Integration: real processes and signals, stand-ins
// for every runtime, and a child of the suites' own, since the shipped one
// refuses every such run.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { CHILD_LINES } from "../cli/src/factory/run/confidential-audit.mjs";
import {
  childGone,
  readHandover,
  readRecord,
} from "../cli/src/factory/run/confidential-record.mjs";
import { CLI_VERSION } from "../cli/src/tags.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import {
  alive,
  audit,
  BASE,
  DOCKER,
  engineProcess,
  makeWorld,
  until,
} from "./confidential-audit-fixtures.mjs";
import { resultOf } from "./host-check-fixtures.mjs";
import { ACTIVE_KEY, DESTINATION, NAME, SOURCE } from "./reporting-eligibility-fixtures.mjs";

const { started, ended, interrupted } = CHILD_LINES;
const HANG = { "~set -eu": { hang: true } };
const removals = (world) => world.calls().filter(([, verb]) => verb === "rm").length;

describe("an admitted audit of the engine in its own process", () => {
  it("records each fact, and ends with the word of what it hands over", async () => {
    for (const [report, word] of [
      ["pr-clean", "clean"],
      ["pr-introduced", "held"],
    ]) {
      const world = makeWorld({ report: fixture(report) });
      const before = Date.now();
      const { answer, lines, child } = await audit(world);
      assert.deepEqual(answer, { started: true, admitted: true, code: 0 });
      assert.deepEqual(lines, [started, ended]);
      const { started_at: from, ended_at: to, child: process, sandbox, ...rest } = world.record();
      assert.ok(before <= from && from <= to && to <= Date.now());
      assert.equal(process.pid, child.pid);
      assert.match(sandbox.id, /^[0-9a-f]{12}$/);
      assert.deepEqual(
        { ...sandbox, id: "" },
        { runtime: "gvisor", id: "", docker: DOCKER, volumes: [] },
      );
      assert.deepEqual(rest, {
        version: 1,
        source: SOURCE,
        key: `orchestrate:${SOURCE}:${world.claim}`,
        issue: 7,
        head: world.run.head,
        base: BASE,
        harness: "claude-code",
        kit: CLI_VERSION,
        destination: DESTINATION,
        transfer_key: ACTIVE_KEY.id,
        state: "ended",
        word,
        teardown: "confirmed",
        plaintext_gone: true,
        package: { result: resultOf(), after: "passed" },
      });
      const sealed = JSON.parse(readFileSync(world.at("home", "sealed-input.json"), "utf8"));
      assert.equal(sealed.record.execution.execution, rest.key);
      assert.equal(sealed.subject.envelope.source.repository, NAME);
      assert.deepEqual(readdirSync(world.folder).sort(), [
        "handover.json",
        "record.json",
        "transfer.age",
      ]);
      assert.ok(readHandover(world.folder).fits);
      assert.ok(childGone(process));
      assert.deepEqual(readRecord(world.at("state"), world.claim), world.record());
      assert.deepEqual(readdirSync(world.at("tmp")), []);
      for (const [path, mode] of [
        [world.at("state", "confidential"), 0o700],
        [world.folder, 0o700],
        [join(world.folder, "record.json"), 0o600],
      ]) {
        assert.equal(statSync(path).mode & 0o777, mode, path);
      }
      // One Claim has one audit.
      assert.deepEqual((await audit(world)).answer, { started: false });
      assert.equal(world.record().ended_at, to);
    }
  });

  it("a sandbox that is left, or an uncaught error, is a run that ended all the same", async () => {
    const canary = `CANARY-${randomBytes(6).toString("hex")}`;
    for (const [given, want] of [
      [
        { extra: { "volume ls": { status: 1, stderr: canary } } },
        { word: "clean", teardown: "unconfirmed" },
      ],
      [{ scenario: { crash: "seal", canary } }, { word: "incomplete", teardown: "confirmed" }],
    ]) {
      const world = makeWorld({ report: fixture("pr-clean"), ...given });
      const { answer, lines } = await audit(world);
      assert.deepEqual(answer, { started: true, admitted: true, code: 0 });
      assert.deepEqual(lines, [started, ended]);
      const { state, word, teardown } = world.record();
      assert.deepEqual({ state, word, teardown }, { state: "ended", ...want });
      for (const name of readdirSync(world.folder)) {
        assert.ok(!readFileSync(join(world.folder, name)).includes(canary), name);
      }
    }
  });

  it("a cancel is stored before the signal, and the sandbox is removed", async () => {
    const world = makeWorld({ report: fixture("pr-clean"), extra: HANG });
    const stopping = new AbortController();
    let stored = null;
    const running = audit(world, {
      signal: stopping.signal,
      onChild(child) {
        const kill = child.kill.bind(child);
        child.kill = (signal) => {
          stored ??= [signal, world.record().cancelled];
          return kill(signal);
        };
      },
    });
    let before;
    try {
      await world.hanging();
      assert.ok(existsSync(join(world.folder, "plain")));
      before = removals(world);
    } finally {
      stopping.abort();
      await running;
    }
    const { answer, lines } = await running;
    assert.deepEqual(stored, ["SIGTERM", true]);
    assert.deepEqual(answer, { started: true, admitted: true, code: 143 });
    assert.deepEqual(lines, [started, interrupted]);
    const { cancelled, state, word, teardown, plaintext_gone: gone } = world.record();
    assert.deepEqual(
      [cancelled, state, word, teardown, gone],
      [true, "cancelled", undefined, "confirmed", true],
    );
    assert.ok(removals(world) > before);
    assert.deepEqual(readdirSync(world.folder), ["record.json"]);
  });

  it("a child that is killed leaves a record without an end", async () => {
    const world = makeWorld({ report: fixture("pr-clean"), extra: HANG });
    let child;
    const running = audit(world, { onChild: (c) => (child = c) });
    let command;
    try {
      command = await world.hanging();
      child.kill("SIGKILL");
      const { answer, lines } = await running;
      assert.deepEqual(answer, { started: true, admitted: true, code: null });
      assert.deepEqual(lines, [started]);
      const record = world.record();
      assert.deepEqual(
        [record.state, record.teardown, record.cancelled],
        [undefined, undefined, undefined],
      );
      // Its command is of its group, and still runs.
      assert.ok(alive(command));
      assert.equal(childGone(record.child), false);
    } finally {
      // The child's whole group, which is the command alone once the child is gone.
      if (child !== undefined && alive(-child.pid)) process.kill(-child.pid, "SIGKILL");
      await running;
    }
    await until(() => childGone(world.record().child));
  });

  it("a Ctrl-C reaches the engine alone, and the audit runs to its end", async () => {
    const world = makeWorld({ report: fixture("pr-clean") });
    writeFileSync(world.at("bin", "wait"), "set -eu");
    const engine = engineProcess(world);
    const ended_ = new Promise((resolve) => engine.once("exit", (...how) => resolve(how)));
    let pid;
    try {
      await world.hanging();
      pid = world.record().child.pid;
      process.kill(-engine.pid, "SIGINT");
      await until(() => existsSync(world.at("draining")));
      assert.ok(alive(pid));
      writeFileSync(world.at("bin", "go"), "");
      assert.deepEqual(await ended_, [0, null]);
      const { state, word, cancelled, teardown } = world.record();
      assert.deepEqual(
        [state, word, cancelled, teardown],
        ["ended", "clean", undefined, "confirmed"],
      );
      assert.ok(readHandover(world.folder).fits);
    } finally {
      engine.kill("SIGKILL");
      if (pid !== undefined && alive(-pid)) process.kill(-pid, "SIGKILL");
    }
  });

  it("when the engine is killed the child removes its sandbox and its plaintext, and ends", async () => {
    const world = makeWorld({ report: fixture("pr-clean"), extra: HANG });
    const engine = engineProcess(world);
    let pid;
    try {
      await world.hanging();
      pid = world.record().child.pid;
      const before = removals(world);
      engine.kill("SIGKILL");
      await until(() => childGone(world.record().child));
      assert.ok(removals(world) > before);
      assert.deepEqual(readdirSync(world.folder), ["record.json"]);
      const record = world.record();
      assert.deepEqual([record.state, record.teardown], [undefined, undefined]);
    } finally {
      engine.kill("SIGKILL");
      if (pid !== undefined && alive(-pid)) process.kill(-pid, "SIGKILL");
    }
  });
});
