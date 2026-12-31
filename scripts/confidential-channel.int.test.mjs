// Both ends of the channel between the engine and its confidential audit, each
// against a made-up other end: what may be sent when, what an answer is worth,
// and that a message out of its place, a record that cannot be written and a
// channel that closes each stop the run. Integration: real files and git, no
// process of the suite's own.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runnerFor } from "../cli/src/exec.mjs";
import {
  CHILD_LINES,
  confidentialAudit,
  NOT_ADMITTED_LINE,
} from "../cli/src/factory/run/confidential-audit.mjs";
import { confidentialChild } from "../cli/src/factory/run/confidential-child.mjs";
import { readRecord } from "../cli/src/factory/run/confidential-record.mjs";
import { passingCheck, makeWorld, until } from "./confidential-audit-fixtures.mjs";
import { ACTIVE_KEY, DESTINATION, KEYS } from "./reporting-eligibility-fixtures.mjs";

const ID = randomBytes(6).toString("hex");
const line = (name) => ({ type: "line", line: name });
const STARTED = line("started");
const ADMITTED = { type: "admitted", destination: DESTINATION, key: ACTIVE_KEY.id };
const sandboxOf = (runtime) => ({ type: "sandbox", runtime, id: ID, docker: "made-up-docker-id" });
const SANDBOX = sandboxOf("gvisor");
const SBX = sandboxOf("sbx");
const TEMPLATE = { type: "template", image: randomBytes(32).toString("hex") };
const volumes = (...names) => ({ type: "volumes", names });
const TEARDOWN = { type: "teardown", answer: "confirmed" };
const end = (ended) => ({ type: "end", ended });
const settled = () => new Promise((resolve) => setImmediate(resolve));

/** The engine's side over a child that only the test moves. */
async function engine() {
  const world = makeWorld();
  const child = Object.assign(new EventEmitter(), {
    pid: process.pid,
    connected: true,
    sent: [],
    kills: [],
    send(message) {
      child.sent.push(message);
    },
    disconnect() {
      child.connected = false;
      setImmediate(() => child.emit("disconnect"));
    },
    kill: (signal) => child.kills.push(signal),
  });
  const stopping = new AbortController();
  const lines = [];
  const running = confidentialAudit({
    ...world.run,
    check: passingCheck(),
    signal: stopping.signal,
    log: (text) => lines.push(text),
    startChild: () => child,
  });
  await until(() => child.sent.length > 0);
  let n = 0;
  return {
    world,
    child,
    lines,
    stopping,
    say(message) {
      n += 1;
      child.emit("message", { n, ...message });
      return n;
    },
    record: () => readRecord(world.at("state"), world.claim),
    async finish(code = 0) {
      child.emit("exit", code);
      if (child.connected) child.disconnect();
      return running;
    },
  };
}

describe("the engine's end of the channel", () => {
  it("sends the options once, with the process stored first, and answers each fact by its number", async () => {
    const e = await engine();
    assert.equal(e.record().child.pid, process.pid);
    const [{ type, n, options }] = e.child.sent;
    assert.deepEqual([type, n], ["options", 0]);
    assert.deepEqual(options, {
      ...e.world.run.options,
      sealedPath: join(e.world.folder, "transfer.age"),
      handoverPath: join(e.world.folder, "handover.json"),
    });
    const answered = [];
    for (const message of [
      STARTED,
      ADMITTED,
      SANDBOX,
      volumes("one"),
      volumes("one", "two"),
      TEARDOWN,
      line("ended"),
      end(true),
    ]) {
      const number = e.say(message);
      if (message.type !== "line") answered.push({ type: "stored", n: number });
      assert.deepEqual(e.child.sent.slice(1), answered);
    }
    assert.deepEqual(e.record().sandbox.volumes, ["one", "two"]);
    assert.deepEqual([e.record().state, e.record().word], ["ended", undefined]);
    assert.deepEqual(await e.finish(), { started: true, admitted: true, code: 0 });
    assert.deepEqual(e.lines, [CHILD_LINES.started, CHILD_LINES.ended]);
    assert.deepEqual(e.child.kills, []);
  });

  it("takes a run without a sandbox, one of sbx, and one that was interrupted", async () => {
    for (const [messages, want] of [
      [[line("ended"), end(true)], { state: "ended" }],
      [[TEARDOWN, line("ended"), end(true)], { state: "ended", teardown: "confirmed" }],
      [[SBX, TEMPLATE, TEARDOWN, line("interrupted"), end(false)], { state: "cancelled" }],
    ]) {
      const e = await engine();
      for (const message of [STARTED, ADMITTED, ...messages]) e.say(message);
      for (const [name, value] of Object.entries(want)) assert.equal(e.record()[name], value);
      assert.deepEqual([e.child.kills, e.child.connected], [[], true]);
      await e.finish();
    }
  });

  const RUN = [STARTED, ADMITTED, SANDBOX];
  for (const [what, before, message] of [
    ["an unknown type", RUN, { type: "other" }],
    ["no type", RUN, {}],
    ["a number that skips one", RUN, { ...TEARDOWN, n: 5 }],
    ["a number that was there", RUN, { ...TEARDOWN, n: 3 }],
    ["no number", RUN, { ...TEARDOWN, n: undefined }],
    ["an unknown line", [], line("a text of the child")],
    ["a line that an object has by itself", [], line("toString")],
    ["a line that is no text", [], line(["started"])],
    ["the first line twice", [STARTED], STARTED],
    ["a refusal after the start", [STARTED], line("dormant")],
    ["the last line before the admission", [STARTED], line("ended")],
    ["an admission before the first line", [], ADMITTED],
    ["an admission after a refusal", [line("dormant")], ADMITTED],
    ["a second admission", [STARTED, ADMITTED], ADMITTED],
    ["a sandbox before the admission", [STARTED], SANDBOX],
    ["a second sandbox", RUN, SANDBOX],
    ["volumes before the sandbox", [STARTED, ADMITTED], volumes()],
    ["volumes that are no list", RUN, { type: "volumes", names: "one" }],
    ["volumes that forget one", [...RUN, volumes("one")], volumes("two")],
    ["a second template", [STARTED, ADMITTED, SBX, TEMPLATE], TEMPLATE],
    ["a second teardown", [...RUN, TEARDOWN], TEARDOWN],
    ["volumes after the teardown", [...RUN, TEARDOWN], volumes()],
    ["a fact after the last line", [...RUN, line("ended")], TEARDOWN],
    ["an end before the last line", RUN, end(true)],
    ["an end that its line denies", [...RUN, line("interrupted")], end(true)],
    ["an end that does not say how", [...RUN, line("ended")], end(undefined)],
    ["a second end", [...RUN, line("ended"), end(true)], end(true)],
  ]) {
    it(`ends the run as if cancelled for ${what}`, async () => {
      const e = await engine();
      before.forEach(e.say);
      assert.deepEqual(e.child.kills, []);
      const [known, sent] = [e.record(), e.child.sent.length];
      e.say(message);
      assert.deepEqual([e.child.kills, e.child.connected], [["SIGTERM"], false]);
      const cancelled = known.state === undefined ? { cancelled: true } : {};
      assert.deepEqual(e.record(), { ...known, ...cancelled });
      // Nothing that comes after it counts.
      e.say(ADMITTED);
      assert.deepEqual(e.record(), { ...known, ...cancelled });
      assert.equal(e.child.sent.length, sent);
      await e.finish(143);
    });
  }

  for (const [what, message] of [
    ["a sandbox's id without its form", { ...SANDBOX, id: "x" }],
    ["a destination that is no id", { ...ADMITTED, destination: "x" }],
    ["a template on Docker", TEMPLATE],
    ["an answer it does not know", { ...TEARDOWN, answer: "yes" }],
  ]) {
    it(`stores nothing, and closes the channel, for ${what}`, async () => {
      const e = await engine();
      const before = { sandbox: [STARTED, ADMITTED], admitted: [STARTED] }[message.type] ?? RUN;
      before.forEach(e.say);
      const [known, sent] = [e.record(), e.child.sent.length];
      e.say(message);
      assert.deepEqual([e.child.connected, e.child.kills], [false, []]);
      assert.deepEqual([e.record(), e.child.sent.length], [known, sent]);
      await e.finish(143);
    });
  }

  it("closes the channel when a record cannot be written", async () => {
    const e = await engine();
    e.say(STARTED);
    chmodSync(e.world.folder, 0o500);
    try {
      e.say(ADMITTED);
    } finally {
      chmodSync(e.world.folder, 0o700);
    }
    assert.equal(e.child.connected, false);
    assert.equal(e.child.sent.length, 1);
    assert.equal(e.record().destination, undefined);
    assert.deepEqual(await e.finish(143), { started: true, admitted: false, code: 143 });
    assert.equal(e.lines.at(-1), NOT_ADMITTED_LINE);
    // This process, as the child, still runs: its record waits for a later start.
    assert.ok(e.record() !== null);
  });

  it("a cancel after the end changes nothing in the record", async () => {
    const e = await engine();
    for (const message of [...RUN, TEARDOWN, line("ended"), end(true)]) e.say(message);
    const known = e.record();
    e.stopping.abort();
    assert.deepEqual(e.record(), known);
    await e.finish();
  });

  it("a run that was cancelled stays so, whatever it left", async () => {
    const e = await engine();
    RUN.forEach(e.say);
    e.stopping.abort();
    assert.deepEqual([e.record().cancelled, e.child.kills], [true, ["SIGTERM"]]);
    writeFileSync(join(e.world.folder, "handover.json"), "{}");
    mkdirSync(join(e.world.folder, "plain"));
    for (const message of [TEARDOWN, line("ended"), end(true)]) e.say(message);
    const { state, word, plaintext_gone: gone } = e.record();
    assert.deepEqual([state, word, gone], ["cancelled", undefined, false]);
    await e.finish();
  });

  it("waits for the last message, which can come after the exit", async () => {
    const e = await engine();
    [STARTED, ADMITTED, line("ended")].forEach(e.say);
    e.child.emit("exit", 0);
    await settled();
    e.say(end(true));
    assert.equal(e.record().state, "ended");
    assert.deepEqual(await e.finish(), { started: true, admitted: true, code: 0 });
  });
});

/** The child's side over a process that only the test moves. */
function child({
  gate = () => ({ refused: null, admitted: { destination: DESTINATION, keys: KEYS } }),
} = {}) {
  const world = makeWorld();
  const { ANTHROPIC_API_KEY, PATH, HOME } = world.run.stageEnv;
  const real = runnerFor("deep-scan");
  // Its commands would get this process's own PATH, so a broken property could reach a real Docker.
  const own = (opts = {}) => ({ ...opts, env: { ...opts.env, PATH, HOME } });
  const runner = (cmd, args, opts) => real(cmd, args, own(opts));
  runner.start = (cmd, args, opts) => real.start(cmd, args, own(opts));
  const sent = [];
  let exits;
  const exited = new Promise((resolve) => (exits = resolve));
  const host = Object.assign(new EventEmitter(), {
    env: { ANTHROPIC_API_KEY, PATH, HOME },
    connected: true,
    codes: [],
    send(message, done) {
      if (host.connected) sent.push(message);
      setImmediate(done, null);
    },
    disconnect() {
      host.connected = false;
      host.emit("disconnect");
    },
    exit(code) {
      host.codes.push(code);
      exits(code);
    },
  });
  confidentialChild(host, {
    gate: () => gate(host),
    provingRun: true,
    platform: "linux",
    runner,
    modelApi: "http://127.0.0.1:9",
    sealSeams: { qualify: () => ({ ok: true }) },
  });
  const begin = () => {
    const at = (name) => join(world.at(), name);
    const options = {
      ...world.run.options,
      sealedPath: at("sealed"),
      handoverPath: at("handover"),
    };
    host.emit("message", { type: "options", n: 0, options });
  };
  const fact = (type) => until(() => sent.find((message) => message.type === type));
  const store = (n) => host.emit("message", { type: "stored", n });
  return { host, sent, begin, fact, store, exited, types: () => sent.map((m) => m.line ?? m.type) };
}

describe("the child's end of the channel", () => {
  it("a stop before the options ends it at once, and so does another message", () => {
    for (const stop of [
      (host) => host.emit("SIGTERM"),
      (host) => host.emit("SIGINT"),
      (host) => host.disconnect(),
      (host) => host.emit("message", { type: "stored", n: 0 }),
      (host) => host.emit("message", { type: "options", n: 1 }),
      (host) => host.emit("message", null),
    ]) {
      const c = child();
      stop(c.host);
      assert.equal(c.host.codes[0], 143);
      assert.deepEqual(c.sent, []);
    }
  });

  it("a stop ends the wait for an answer; the end is still sent, and answered", async () => {
    for (const signal of ["SIGTERM", "SIGINT"]) {
      const c = child();
      c.begin();
      const admitted = await c.fact("admitted");
      c.host.emit(signal);
      const last = await c.fact("end");
      assert.equal(last.ended, false);
      assert.deepEqual(c.types(), ["started", "admitted", "interrupted", "end"]);
      assert.deepEqual(
        c.sent.map((m) => m.n),
        [1, 2, 3, 4],
      );
      // The answer that nobody waits for any more is no fault.
      c.store(admitted.n);
      await settled();
      assert.deepEqual([c.host.codes, c.host.connected], [[], true]);
      c.store(last.n);
      assert.equal(await c.exited, 143);
      assert.equal(c.host.connected, false);
    }
  });

  it("a channel that closes, and an answer to nothing, stop it without waiting", async () => {
    for (const breaks of [
      (c) => c.host.disconnect(),
      (c) => c.store(99),
      (c) => c.store(1),
      (c) => c.host.emit("message", { type: "other", n: 2 }),
      (c) => c.host.emit("message", null),
    ]) {
      const c = child();
      c.begin();
      await c.fact("admitted");
      breaks(c);
      assert.equal(await c.exited, 143);
      assert.equal(c.host.connected, false);
      assert.deepEqual(c.types(), ["started", "admitted"]);
    }
  });

  it("a stop that comes before the audit listens is not lost", async () => {
    const c = child({
      gate(host) {
        host.emit("SIGTERM");
        return { refused: null, admitted: { destination: DESTINATION, keys: KEYS } };
      },
    });
    c.begin();
    c.store((await c.fact("admitted")).n);
    c.store((await c.fact("end")).n);
    assert.equal(await c.exited, 143);
    assert.deepEqual(c.types(), ["started", "admitted", "interrupted", "end"]);
  });

  it("sends a refusal's id, and never a text of its own", async () => {
    const c = child({ gate: () => ({ refused: "dormant" }) });
    c.begin();
    assert.equal(await c.exited, 20);
    assert.deepEqual(c.sent, [{ type: "line", line: "dormant", n: 1 }]);
    const unknown = child({ gate: () => ({ refused: "a new reason" }) });
    unknown.begin();
    assert.equal(await unknown.exited, 20);
    assert.deepEqual(unknown.sent, []);
  });
});
