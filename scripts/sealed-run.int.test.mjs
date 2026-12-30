// `sealedRun` by itself: what a whole Launcher run cannot show. A line, an error
// or a stream that fails, a report that holds the credential, the usage form, and
// real signals and uncaught errors of a process. Integration: it starts Node.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { SEALED_LINES, sealedRun, usageForm } from "../cli/src/security/sealed-run.mjs";
import { fixture } from "./audit-payload-fixtures.mjs";
import { fakeSpawn } from "./audit-transfer-fakes.mjs";
import { ACTIVE_KEY, DESTINATION, KEYS, NAME, SOURCE } from "./reporting-eligibility-fixtures.mjs";

const root = mkdtempSync(join(tmpdir(), "agent-kit-sealed-run-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
const MARK = "PLANTED-MARK";
const KEY = `workflow:${SOURCE}:81`;
const ROOT = join(import.meta.dirname, "..");

const torn = { clocks: { stopped: () => null } };
const report = { data: Buffer.from(fixture("pr-clean")) };

/** Runs `work` on its own, and gives the lines, the exit code and the hand-over. */
async function alone(work, change = {}) {
  const folder = mkdtempSync(join(root, "run-"));
  const lines = [];
  const { spawnAsync, calls } = fakeSpawn(() => ({ stdout: Buffer.from("sealed") }));
  const signals = new EventEmitter();
  const code = await sealedRun(
    {
      admitted: { destination: DESTINATION, keys: KEYS },
      source: SOURCE,
      repository: NAME,
      key: KEY,
      head: "1".repeat(40),
      base: "2".repeat(40),
      credential: "api-key",
      agePath: join(folder, "age"),
      sealedPath: join(folder, "sealed"),
      handoverPath: join(folder, "handover.json"),
      signals,
      now: () => 1,
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
      seams: { qualify: () => ({ ok: true }), spawnAsync },
      ...change,
    },
    work,
  );
  const path = join(folder, "handover.json");
  const handover = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  const transfer = calls[0] ? JSON.parse(calls[0].stdin.toString("utf8").trimEnd()) : null;
  const { subject = null, record = null } = transfer ?? {};
  return { code, lines, handover, subject, record, files: readdirSync(folder).sort(), signals };
}
/** A `work` whose sandboxed body is `body`, and whose tear-down gives `code`. */
const audit =
  (body, code = 0) =>
  async (given) => {
    await given.sandboxed(() => body(given))(torn);
    return code;
  };
const completes = audit(({ seen }) => {
  seen.status = 0;
  seen.report = report;
});
const PRINTED = [SEALED_LINES.started, SEALED_LINES.ended];

describe("what a sealed run prints", () => {
  it("is its own two lines, whatever the audit prints", async () => {
    const res = await alone(async (given) => {
      given.out(MARK);
      given.err(MARK);
      return completes(given);
    });
    assert.deepEqual([res.code, res.lines, res.handover.word], [0, PRINTED, "clean"]);
  });

  it("is the same when the audit throws anything, before or in the sandbox", async () => {
    for (const thrown of [new Error(MARK), MARK, null, { message: MARK, status: 9 }]) {
      const throws = () => {
        throw thrown;
      };
      for (const work of [async () => throws(), audit(throws)]) {
        const res = await alone(work);
        assert.deepEqual([res.code, res.lines, res.handover.word], [0, PRINTED, "incomplete"]);
        assert.deepEqual(res.subject.envelope.completion, { state: "failed", exit_code: 1 });
      }
    }
  });

  it("changes no exit code when a stream fails", async () => {
    const throws = () => {
      throw new Error(MARK);
    };
    const res = await alone(completes, { out: throws, err: throws });
    assert.deepEqual([res.code, res.handover.word], [0, "clean"]);
    const stop = await alone(async () => 143, { out: throws, err: throws });
    assert.deepEqual([stop.code, stop.files], [143, []]);
  });
});

describe("what the audit saw", () => {
  it("a report that holds the credential is a failed run, though the agent exited 7", async () => {
    for (const status of [0, 7]) {
      const res = await alone(
        audit(({ seen }) => Object.assign(seen, { status, report, held: true })),
      );
      assert.equal(res.handover.word, "incomplete");
      assert.deepEqual(res.subject.envelope.completion, { state: "failed", exit_code: 1 });
      assert.equal(res.subject.envelope.input.size, report.data.length);
    }
  });

  it("no exit code, or no answer about the report, is a failed run", async () => {
    for (const saw of [{}, { status: null, report }, { status: 0 }, { status: -1, report }]) {
      const res = await alone(audit(({ seen }) => Object.assign(seen, saw)));
      assert.deepEqual(res.subject.envelope.completion, { state: "failed", exit_code: 1 });
    }
  });

  it("an error after the report came out is a failed run", async () => {
    const res = await alone(
      audit(({ seen }) => {
        Object.assign(seen, { status: 0, report });
        throw new Error(MARK);
      }),
    );
    assert.equal(res.handover.word, "incomplete");
    assert.deepEqual(res.subject.envelope.completion, { state: "failed", exit_code: 1 });
  });

  it("an exit code of the Launcher's own never shows", async () => {
    for (const code of [1, 2, 3, 20, 99]) {
      const res = await alone(async () => code);
      assert.deepEqual([res.code, res.lines, res.handover.word], [0, PRINTED, "incomplete"]);
    }
  });

  it("a counter that fails gives a usage of nulls", async () => {
    const res = await alone(
      audit(({ seen }) => {
        Object.assign(seen, { status: 0, report });
        seen.counted = () => {
          throw new Error(MARK);
        };
      }),
    );
    assert.deepEqual(res.handover.usage, usageForm(null, "api-key"));
    assert.equal(res.handover.word, "clean");
  });
});

describe("an error nobody catches, by when it falls due", () => {
  // A real process, real timers, and age as a child that answers after 100 ms.
  const late = (when) => {
    const folder = mkdtempSync(join(root, "late-"));
    const file = (path) => JSON.stringify(join(ROOT, path));
    const code = `
      import { EventEmitter } from "node:events";
      import { existsSync } from "node:fs";
      import { PassThrough } from "node:stream";
      import { sealedRun } from ${file("cli/src/security/sealed-run.mjs")};
      import { fixture } from ${file("scripts/audit-payload-fixtures.mjs")};
      import { DESTINATION, KEYS, NAME, SOURCE } from ${file("scripts/reporting-eligibility-fixtures.mjs")};
      const when = ${JSON.stringify(when)};
      const at = (name) => ${JSON.stringify(folder)} + "/" + name;
      let raised = 0;
      let seals = 0;
      const boom = () => { raised += 1; throw new Error("${MARK}"); };
      const busy = (ms) => { const end = Date.now() + ms; while (Date.now() < end); };
      const spawnAsync = () => {
        const child = new EventEmitter();
        child.stdout = new PassThrough();
        child.stdin = new PassThrough();
        const chunks = [];
        child.stdin.on("data", (c) => chunks.push(c));
        child.kill = () => {};
        child.stdout.on("end", () => child.emit("close", 0, null));
        seals += 1;
        const first = seals === 1;
        if (first && when === "during the seal") setTimeout(boom, 10);
        setTimeout(() => {
          // What was sealed, in place of a ciphertext, so that the files can be compared.
          child.stdout.end(Buffer.concat(chunks).toString("utf8").trimEnd());
          if (first && when === "as the seal ends") { setTimeout(boom, 1); busy(20); }
        }, 100);
        return child;
      };
      if (when === "between the two files") {
        const look = () => {
          if (raised === 0 && existsSync(at("sealed"))) boom();
          if (!existsSync(at("handover.json"))) setImmediate(look);
        };
        setImmediate(look);
      }
      process.exitCode = await sealedRun({
        admitted: { destination: DESTINATION, keys: KEYS },
        source: SOURCE, repository: NAME, key: ${JSON.stringify(KEY)},
        head: "1".repeat(40), base: "2".repeat(40), credential: "api-key",
        agePath: at("age"), sealedPath: at("sealed"), handoverPath: at("handover.json"),
        signals: process, now: Date.now,
        out: (line) => process.stdout.write(line + "\\n"),
        err: (line) => process.stderr.write(line + "\\n"),
        seams: { qualify: () => ({ ok: true }), spawnAsync },
      }, async ({ seen, sandboxed }) => {
        await sandboxed(async () => {
          seen.status = 0;
          seen.report = { data: Buffer.from(fixture("pr-clean")) };
        })({ clocks: { stopped: () => null } });
        if (when === "during the tear-down") { setTimeout(boom, 1); busy(20); }
        return 0;
      });
      if (raised !== (when === "never" ? 0 : 1)) process.exitCode = 99;
      // Age sees a second round only when the first one was already on its way.
      if (seals !== (["never", "during the tear-down"].includes(when) ? 1 : 2)) process.exitCode = 98;`;
    const env = { PATH: process.env.PATH, TMPDIR: folder };
    const args = ["--input-type=module", "-e", code];
    const res = spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 20_000 });
    const text = (name) => readFileSync(join(folder, name), "utf8");
    assert.deepEqual([res.status, res.stderr], [0, ""]);
    assert.equal(res.stdout, `${PRINTED.join("\n")}\n`);
    assert.deepEqual(readdirSync(folder).sort(), ["handover.json", "sealed"]);
    return { handover: JSON.parse(text("handover.json")), bytes: text("sealed") };
  };

  for (const [when, word] of [
    ["never", "clean"],
    ["during the tear-down", "incomplete"],
    ["during the seal", "incomplete"],
    ["as the seal ends", "incomplete"],
    ["between the two files", "incomplete"],
  ]) {
    it(`${when}: the word is ${word}, and the ciphertext says the same`, () => {
      const { handover, bytes } = late(when);
      assert.equal(handover.word, word);
      assert.equal(handover.ciphertext.sha256, createHash("sha256").update(bytes).digest("hex"));
      const { record, subject } = JSON.parse(bytes);
      assert.equal(record.expires_at, handover.expires_at);
      assert.deepEqual(
        subject.envelope.completion,
        word === "clean" ? { state: "completed" } : { state: "failed", exit_code: 1 },
      );
    });
  }
});

describe("a run whose facts are stored", () => {
  const plainPath = () => join(mkdtempSync(join(root, "plain-")), "plain");
  // `sealedRun` keeps what the work throws to itself, so a call is counted.
  const counted = () => {
    const work = async () => {
      work.calls += 1;
      return 0;
    };
    return Object.assign(work, { calls: 0 });
  };
  const ADMITTED = { type: "admitted", destination: DESTINATION, key: ACTIVE_KEY.id };

  it("stores the admission before its work starts, and works in the folder it was given", async () => {
    const order = [];
    const path = plainPath();
    const work = async (given) => {
      order.push("work");
      assert.equal(given.folder, path);
      assert.equal(statSync(path).mode & 0o777, 0o700);
      return completes(given);
    };
    const onFact = async (fact) => {
      order.push(fact);
      assert.ok(!existsSync(path), "nothing is made before the answer");
      await new Promise((resolve) => setImmediate(resolve));
      order.push("stored");
      return true;
    };
    const res = await alone(work, { onFact, plainPath: path });
    assert.deepEqual(order, [ADMITTED, "stored", "work"]);
    assert.deepEqual([res.code, res.lines, res.handover.word], [0, PRINTED, "clean"]);
    assert.ok(!existsSync(path));
  });

  it("flushes both files, then their folder, and without the facts none of them", async (t) => {
    let flushed;
    const real = fs.fsyncSync;
    const flushing = t.mock.method(fs, "fsyncSync", (fd) => {
      flushed.push(fs.readlinkSync(`/proc/self/fd/${fd}`).split("/").at(-1));
      return real(fd);
    });
    syncBuiltinESMExports();
    try {
      const stored = async () => true;
      flushed = [];
      const res = await alone(completes, { onFact: stored });
      assert.deepEqual([res.handover.word, res.files], ["clean", ["handover.json", "sealed"]]);
      assert.deepEqual(flushed.slice(0, 2), ["sealed", "handover.json"]);
      assert.match(flushed[2], /^run-/);
      assert.equal(flushed.length, 3);
      flushed = [];
      const workflow = await alone(completes);
      assert.deepEqual([workflow.handover, workflow.files], [res.handover, res.files]);
      assert.deepEqual(flushed, []);
      // What may be gone after a crash is not handed over.
      flushing.mock.mockImplementation(() => {
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      });
      const failed = await alone(completes, { onFact: stored });
      assert.deepEqual([failed.code, failed.lines, failed.files], [0, PRINTED, []]);
    } finally {
      flushing.mock.restore();
      syncBuiltinESMExports();
    }
  });

  it("does not start, and hands nothing over, when the admission is not stored", async () => {
    for (const onFact of [
      async () => false,
      async () => undefined,
      async () => "stored",
      async () => {
        throw new Error(MARK);
      },
      () => {
        throw new Error(MARK);
      },
    ]) {
      const path = plainPath();
      const work = counted();
      const res = await alone(work, { onFact, plainPath: path });
      assert.equal(work.calls, 0);
      assert.deepEqual(
        [res.code, res.lines, res.files],
        [143, [SEALED_LINES.started, SEALED_LINES.interrupted], []],
      );
      assert.ok(!existsSync(path));
    }
  });

  it("does not start when a signal came during the wait, though the admission is stored", async () => {
    for (const [signal, code] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ]) {
      const signals = new EventEmitter();
      const onFact = async () => {
        signals.emit(signal);
        return true;
      };
      const work = counted();
      const res = await alone(work, { onFact, signals, plainPath: plainPath() });
      assert.equal(work.calls, 0);
      assert.deepEqual([res.code, res.files], [code, []]);
    }
  });

  it("never takes a private folder that is there: the run fails and the folder stays", async () => {
    const path = plainPath();
    mkdirSync(path);
    writeFileSync(join(path, "other"), "x");
    const work = counted();
    const res = await alone(work, { onFact: async () => true, plainPath: path });
    assert.equal(work.calls, 0);
    assert.deepEqual([res.code, res.lines, res.handover.word], [0, PRINTED, "incomplete"]);
    assert.deepEqual(readdirSync(path), ["other"]);
  });

  it("seals the caller's key, source and name", async () => {
    const key = `orchestrate:${SOURCE}:a-claim`;
    const res = await alone(completes, { key });
    assert.equal(res.record.execution.execution, key);
    assert.equal(res.record.execution.source, SOURCE);
    assert.deepEqual(res.subject.envelope.source, { id: SOURCE, repository: NAME });
  });
});

describe("the usage form", () => {
  const nulls = { input: null, cache_write: null, cache_read: null, output: null };
  it("keeps every key, and gives null for what nobody counted", () => {
    assert.deepEqual(usageForm(null, "api-key"), {
      tokens: null,
      stopped: null,
      model: null,
      split: nulls,
      credential: "api-key",
    });
    assert.deepEqual(usageForm({ tokens: 5 }, "api-key").split, nulls);
    assert.equal(usageForm({ tokens: 5 }, "api-key").tokens, 5);
    assert.equal(usageForm({ tokens: -1 }, "api-key").tokens, null);
    // A model API that has no such kind of token.
    const models = [{ model: "m", split: { input: 2, output: 3 } }];
    assert.deepEqual(usageForm({ tokens: 5, models }, "api-key").split, {
      ...nulls,
      input: 2,
      output: 3,
    });
  });
});

describe("in a process of its own", () => {
  /** A folder, and Node's arguments for a module that calls `sealedRun` with the process as `signals`. */
  function given(work) {
    const folder = mkdtempSync(join(root, "process-"));
    const module = join(ROOT, "cli/src/security/sealed-run.mjs");
    const code = `
      import { sealedRun } from ${JSON.stringify(module)};
      const at = (name) => ${JSON.stringify(folder)} + "/" + name;
      process.exitCode = await sealedRun({
        admitted: {}, credential: "api-key", signals: process, now: Date.now,
        sealedPath: at("sealed"), handoverPath: at("handover.json"),
        out: (line) => process.stdout.write(line + "\\n"),
        err: (line) => process.stderr.write(line + "\\n"),
      }, ${work});`;
    const env = { PATH: process.env.PATH, TMPDIR: folder };
    return { folder, args: ["--input-type=module", "-e", code], env };
  }
  function started(work) {
    const { folder, args, env } = given(work);
    const res = spawnSync(process.execPath, args, { env, encoding: "utf8", timeout: 20_000 });
    return { ...res, files: readdirSync(folder) };
  }

  /** The same, with the reading end of `closed` gone once the first line came. */
  async function unread(work, closed) {
    const { folder, args, env } = given(work);
    const child = spawn(process.execPath, args, { env, timeout: 20_000 });
    const text = { stdout: "", stderr: "" };
    for (const name of ["stdout", "stderr"]) {
      child[name].on("data", (chunk) => (text[name] += chunk));
    }
    child.stdout.once("data", () => {
      for (const name of closed) child[name].destroy();
    });
    const [status] = await once(child, "close");
    return { status, ...text, files: readdirSync(folder) };
  }

  it("a signal that comes while nothing yields is still an interruption", () => {
    for (const [signal, status] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ]) {
      const res = started(`async () => { process.kill(process.pid, "${signal}"); return 0; }`);
      assert.equal(res.status, status);
      assert.deepEqual(res.files, []);
      assert.equal(res.stderr, `${SEALED_LINES.interrupted}\n`);
    }
  });

  it("an error nobody catches ends like every other run, and is not printed", () => {
    for (const fail of [
      `setTimeout(() => { throw new Error("${MARK}"); }, 1)`,
      `Promise.reject(new Error("${MARK}"))`,
    ]) {
      const res = started(`async ({ signals }) => {
        ${fail};
        await new Promise((resolve) => signals.on("SIGTERM", resolve));
        return 143;
      }`);
      assert.deepEqual([res.status, res.stderr], [0, ""]);
      assert.equal(res.stdout, `${PRINTED.join("\n")}\n`);
      assert.deepEqual(res.files, ["handover.json"]);
    }
  });

  it("an error in the audit's own handler for the stop is not printed either", () => {
    const res = started(`async ({ signals }) => {
      signals.on("SIGTERM", () => { throw new Error("${MARK}"); });
      setTimeout(() => { throw new Error("${MARK}"); }, 1);
      await new Promise((resolve) => setTimeout(resolve, 50));
      return 0;
    }`);
    assert.deepEqual([res.status, res.stderr], [0, ""]);
    assert.equal(res.stdout, `${PRINTED.join("\n")}\n`);
  });

  it("a stream nobody reads any more changes neither the exit code nor what is printed", async () => {
    const wait = "await new Promise((resolve) => setTimeout(resolve, 500));";
    for (const closed of [["stdout"], ["stderr"], ["stdout", "stderr"]]) {
      const ended = await unread(`async () => { ${wait} return 1; }`, closed);
      assert.deepEqual([ended.status, ended.stderr], [0, ""]);
      assert.deepEqual(ended.files, ["handover.json"]);
      for (const code of [130, 143]) {
        const stop = await unread(`async () => { ${wait} return ${code}; }`, closed);
        assert.equal(stop.status, code);
        assert.equal(stop.stderr, closed.includes("stderr") ? "" : `${SEALED_LINES.interrupted}\n`);
        assert.deepEqual(stop.files, []);
      }
    }
  });
});
