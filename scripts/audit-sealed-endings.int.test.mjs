// How an admitted audit ends, through the whole Launcher: each row of the table
// in docs/design/workflow-publication.md, what it seals and hands over, and that
// no stream, exit code, run summary or file left behind tells one ending from
// another. Integration: fixture repositories, tokens made for the run, a fake for
// every runtime CLI, and a stand-in for age that keeps what it was given.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { placeFindings } from "../cli/src/stage/audit.mjs";
import { openTransfer } from "../cli/src/security/audit-transfer.mjs";
import {
  admittingGate,
  CONFIDENTIAL,
  headOf,
  REPO,
  sealed,
  spyGate,
} from "./audit-sealed-fixtures.mjs";
import { change, fixture } from "./audit-payload-fixtures.mjs";
import { fakeIdentity, fakeSpawn } from "./audit-transfer-fakes.mjs";
import {
  COPY_OUT,
  docker,
  fakeModelApi,
  fakeTimers,
  fireOn,
  git,
  isAgentStep,
  makeHost,
  MINUTE,
  writeTree,
} from "./cli-deep-scan-fixtures.mjs";
import {
  auditRepo,
  COPY_ERRORS,
  COPY_TRANSCRIPT,
  ERROR_OUTPUT,
  OAUTH_TOKEN,
  stageHost,
} from "./cli-stage-fixtures.mjs";
import { ACTIVE_KEY, DESTINATION, KEYS, keyOf, SOURCE } from "./reporting-eligibility-fixtures.mjs";
import { JOB, REPOSITORY, SUBJECT, trapRealFetch } from "./start-proof-fixtures.mjs";

// The fake agent calls the model proxy on this machine; any other address fails the suite.
trapRealFetch({ loopback: true });

const MARK = "PLANTED-MARK";
const HOURS_72 = 72 * 60 * 60 * 1000;
const NOW = Date.now();
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Every report holds the mark in a title and in its text.
const planted = (name) =>
  fixture(name)
    .replace(/^(### F1 — .*)$/m, `$1 ${MARK}`)
    .replace("- No scanner hit was considered.", `- No scanner hit was considered. ${MARK}`);
const CLEAN = planted("pr-clean");
const HELD = planted("pr-introduced");
const NO_REPORT = `no file at /agent-kit/out/report.md ${MARK}`;
const agent = (reply) => ({ "~set -eu": reply });
const TURN_LIMIT = "agent-kit-deep-scan: Claude Code reached its turn limit\n";
const ERR = `${MARK} from the agent\n`;

const input = (report) => ({
  size: Buffer.byteLength(report),
  sha256: sha256(Buffer.from(report)),
  format: "markdown",
});
const failed = (exit_code) => ({ state: "failed", exit_code });
const stopped = (limit) => ({ state: "stopped", limit });

/** A command that throws an error of its own when the step `matches` starts. */
const throwing = (matches) => (cmd, args) => {
  if (cmd === "docker" && matches(args)) throw new Error(`${MARK} in an exception`);
};
/** Timers that throw when the agent's own clock starts, which no step expects. */
const brokenTimers = () => {
  const timers = fakeTimers();
  const { setTimeout } = timers;
  timers.setTimeout = (fn, ms) => {
    if (ms === 30 * MINUTE) throw new Error(`${MARK} in an exception`);
    return setTimeout(fn, ms);
  };
  return timers;
};
const minutes = (n, matches) => () => {
  const timers = fakeTimers();
  return { timers, onSpawn: fireOn(timers, n * MINUTE, (cmd, args) => matches(args)) };
};

/**
 * Each ending: `host` is what `stageHost` takes, `run` what `sealed` takes, and
 * then what must be sealed: the envelope's completion and input, or `none`.
 */
const ENDINGS = {
  "2 a turn limit": {
    host: { report: HELD, extra: agent({ status: 1, stdout: TURN_LIMIT, stderr: ERR }) },
    completion: stopped("turns"),
    report: HELD,
  },
  "2 a turn limit with exit 0": {
    host: { report: HELD, extra: agent({ status: 0, stdout: TURN_LIMIT }) },
    completion: stopped("turns"),
    report: HELD,
  },
  "2 the wall clock during the agent, with no report": {
    host: { report: null, extra: agent({ hang: true }) },
    run: minutes(30, isAgentStep),
    completion: stopped("wall clock"),
  },
  "2 the wall clock during the setup": {
    host: { report: HELD, extra: { "~tar -x": { hang: true } } },
    run: minutes(10, (args) => args.includes("-x")),
    completion: stopped("wall clock"),
  },
  "2 a limit, and then a tear-down that fails": {
    host: {
      report: HELD,
      extra: {
        ...agent({ status: 1, stdout: TURN_LIMIT }),
        "network rm": { status: 1, stderr: ERR },
      },
    },
    completion: stopped("turns"),
    report: HELD,
  },
  "3 a tear-down that fails": {
    host: { report: HELD, extra: { "network rm": { status: 1, stderr: ERR } } },
    completion: failed(1),
    report: HELD,
  },
  "3 a tear-down that fails after another exit code": {
    host: {
      report: HELD,
      extra: { ...agent({ status: 7, stderr: ERR }), "network rm": { status: 1, stderr: ERR } },
    },
    completion: failed(1),
    report: HELD,
  },
  "4 another exit code": {
    host: { report: HELD, extra: agent({ status: 7, stderr: ERR }) },
    completion: failed(7),
    report: HELD,
  },
  "4 another exit code and no report": {
    host: { report: null, extra: agent({ status: 9, stderr: ERR }) },
    completion: failed(9),
  },
  "4 another exit code and an empty report": {
    host: { report: "", extra: agent({ status: 9 }) },
    completion: failed(9),
  },
  "4 another exit code and an error while the streams come out": {
    host: { report: HELD, extra: agent({ status: 7 }) },
    // The stream's own file is taken, so that writing it throws.
    run: () => ({
      onSpawn: (cmd, args, child, at) => {
        if (!isAgentStep(args)) return;
        writeFileSync(join(process.env.TMPDIR, at.folder()[0], "transcript.log"), "");
      },
    }),
    completion: failed(7),
  },
  "5 no accepted runtime": {
    run: () => ({ host: makeHost("linux", { docker: docker() }) }),
    completion: failed(1),
  },
  "5 an image that cannot be had": {
    host: { extra: { pull: { status: 1, stderr: ERR }, build: { status: 1, stderr: ERR } } },
    completion: failed(1),
  },
  "5 an agent step that could not start": {
    host: { report: HELD },
    run: () => ({ onSpawn: throwing(isAgentStep) }),
    completion: failed(1),
    report: HELD,
  },
  "5 an unexpected error before the agent step": {
    host: { report: HELD },
    run: () => ({ timers: brokenTimers() }),
    completion: failed(1),
  },
  "5 an unexpected error in the tear-down": {
    host: { report: HELD },
    run: () => ({ onSpawn: throwing((args) => args[0] === "network" && args[1] === "rm") }),
    completion: failed(1),
    report: HELD,
  },
  "5 an error nobody caught": {
    host: { report: HELD, extra: agent({ hang: true }) },
    run: () => ({
      onSpawn: (cmd, args, child, at) => {
        if (!isAgentStep(args)) return;
        child.stdout.once("data", () => at.signals.emit("uncaughtException", new Error(MARK)));
      },
    }),
    completion: failed(1),
  },
  "5 an error nobody caught in the tear-down": {
    host: { report: HELD },
    run: () => ({
      onSpawn: (cmd, args, child, at) => {
        if (args[0] !== "network" || args[1] !== "rm") return;
        at.signals.emit("uncaughtException", new Error(MARK));
      },
    }),
    completion: failed(1),
    report: HELD,
  },
  "6 no report": { host: { report: null }, completion: { state: "no-report" } },
  "6 an empty report": { host: { report: "" }, completion: { state: "no-report" } },
  "7 a report that is too large": {
    host: { extra: { [COPY_OUT]: { status: 5, stderr: ERR } } },
    none: true,
  },
  "7 a report that is not a regular file": {
    host: { extra: { [COPY_OUT]: { status: 4, stderr: ERR } } },
    none: true,
  },
  "8 a report that is none": { host: { report: `done: ${MARK}\n` }, none: true },
  "8 a report whose count is wrong": {
    host: { report: change(HELD, "- **Finding count:** 1", "- **Finding count:** 2") },
    none: true,
  },
  "8 a report of another mode": { host: { report: planted("full-clean") }, none: true },
  "9 a clean report": {
    host: { report: CLEAN },
    completion: { state: "completed" },
    report: CLEAN,
    word: "clean",
  },
  "9 a report of older findings only": {
    host: { report: planted("pr-pre-existing") },
    completion: { state: "completed" },
    report: planted("pr-pre-existing"),
    word: "clean",
  },
  "9 a report with an introduced finding": {
    host: { report: HELD },
    completion: { state: "completed" },
    report: HELD,
    word: "held",
  },
  "9 a report with a finding it cannot place": {
    host: { report: change(HELD, "- **Introduced:** yes", "- **Introduced:** unsure") },
    completion: { state: "completed" },
    report: change(HELD, "- **Introduced:** yes", "- **Introduced:** unsure"),
    word: "held",
  },
};

const STREAMS = {
  [COPY_TRANSCRIPT]: { status: 1, stderr: ERR },
};
async function run({ host, run = () => ({}), ...rest } = {}) {
  const given = run();
  return sealed({
    host: given.host ?? stageHost({ report: CLEAN, ...host }),
    ...given,
    ...rest,
    opts: { gate: admittingGate(), now: () => NOW, ...rest.opts },
  });
}

/** The hand-over as an object, after its file's mode, form and fields were checked. */
function handoverOf(res) {
  const file = res.left["handover.json"];
  assert.ok(file, "the hand-over file is there");
  assert.equal(file.mode, 0o600);
  const text = file.bytes.toString("utf8");
  const value = JSON.parse(text);
  assert.equal(text, `${JSON.stringify(value)}\n`);
  assert.deepEqual(Object.keys(value), ["ciphertext", "expires_at", "usage", "word"]);
  assert.deepEqual(Object.keys(value.usage), ["tokens", "stopped", "model", "split", "credential"]);
  assert.deepEqual(Object.keys(value.usage.split), [
    "input",
    "cache_write",
    "cache_read",
    "output",
  ]);
  assert.equal(value.usage.stopped, null);
  assert.equal(value.expires_at, NOW + HOURS_72);
  return value;
}

/** Everything a watcher of an ended run sees, with nothing masked but the head's id. */
const visible = (res) => JSON.stringify([res.code, res.lines, res.summary]);

function assertShowsNothing(res) {
  for (const text of [...res.texts, String(res.summary), String(res.code)]) {
    assert.ok(!text.includes(MARK), "the mark is in no stream, command, environment or summary");
  }
  const handover = res.left["handover.json"]?.bytes.toString("utf8") ?? "";
  assert.ok(!handover.includes(MARK), "the mark is not in the hand-over");
  for (const file of Object.values(res.left)) {
    assert.ok(!file.bytes.includes(MARK), "the mark is in no file left behind");
  }
  for (const name of ["SIGINT", "SIGTERM"]) {
    assert.equal(res.signals.listenerCount(name), 0, `no ${name} handler is left`);
  }
  assert.equal(res.signals.listenerCount("uncaughtException"), 1, "the last line may still fail");
}

/** What was sealed, opened as the publisher opens it. */
async function openedOf(res, head = headOf(REPO)) {
  assert.equal(res.seals.length, 1);
  const [call] = res.seals;
  const path = join(res.folder, "sealed");
  const { spawnAsync } = fakeSpawn(() => ({ stdout: call.stdin }));
  return openTransfer(
    {
      tool: call.cmd,
      keys: KEYS,
      identities: { [ACTIVE_KEY.id]: fakeIdentity(1) },
      expected: {
        execution: {
          version: 1,
          source: SOURCE,
          mode: "pr",
          head,
          base: SUBJECT.base,
          execution: `workflow:${SOURCE}:${JOB.runId}`,
        },
        destination: DESTINATION,
        not_after: NOW + HOURS_72,
        key: ACTIVE_KEY.id,
      },
      ciphertext: path,
      now: NOW,
    },
    { qualify: () => ({ ok: true }), spawnAsync },
  );
}

describe("each ending of an admitted audit", () => {
  const seenOf = new Map();

  for (const [name, ending] of Object.entries(ENDINGS)) {
    it(`${name}: seals what the table says`, async () => {
      const res = await run(ending);
      seenOf.set(name, visible(res));
      assertShowsNothing(res);
      assert.equal(res.code, 0);
      const handover = handoverOf(res);
      assert.equal(handover.word, ending.word ?? "incomplete");
      if (ending.none) {
        assert.deepEqual(res.written, ["handover.json"]);
        assert.equal(handover.ciphertext, "none");
        assert.equal(res.seals.length, 0);
        return;
      }
      assert.deepEqual(res.written, ["handover.json", "sealed"]);
      const file = res.left.sealed;
      assert.equal(file.mode, 0o600);
      assert.deepEqual(handover.ciphertext, {
        size: file.bytes.length,
        sha256: sha256(file.bytes),
      });
      const opened = await openedOf(res);
      assert.equal(opened.ok, true);
      assert.equal(opened.record.expires_at, handover.expires_at);
      const { envelope, refusal } = opened.subject;
      assert.deepEqual(envelope, {
        version: 1,
        source: { id: SOURCE, repository: REPOSITORY },
        mode: "pr",
        head: headOf(REPO),
        base: SUBJECT.base,
        completion: ending.completion,
        ...(ending.report ? { input: input(ending.report) } : {}),
      });
      assert.equal(refusal === undefined, ending.completion.state === "completed");
      // The two readings of a report agree on what holds a pull request.
      if (ending.word) {
        assert.equal(ending.word === "clean", placeFindings(ending.report) === "clean");
      }
    });
  }

  it("seals the checked-out head, not the trusted commit", async () => {
    const dir = auditRepo(CONFIDENTIAL);
    const trustedRef = headOf(dir);
    writeTree(dir, { "later.txt": "later\n" });
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "a later head");
    const res = await sealed({ dir, opts: { trustedRef, gate: admittingGate(), now: () => NOW } });
    const opened = await openedOf(res, headOf(dir));
    assert.equal(opened.ok, true);
    assert.equal(opened.subject.envelope.head, headOf(dir));
    assert.notEqual(headOf(dir), trustedRef);
  });

  it("all look the same: the lines, their streams, the exit code and the run summary", () => {
    assert.equal(seenOf.size, Object.keys(ENDINGS).length);
    assert.equal(new Set(seenOf.values()).size, 1);
    const [code, lines, summary] = JSON.parse([...seenOf.values()][0]);
    assert.equal(code, 0);
    assert.match(lines.out.shift(), /^Harness: claude-code; Support Level: \w+; Proving run: yes$/);
    assert.deepEqual(lines, {
      out: [
        "Sealed audit: admitted. Nothing is printed until it ends.",
        "Sealed audit: ended. The --handover file holds what it handed over.",
      ],
      err: [],
    });
    assert.match(summary, /^Harness: `claude-code` · Support Level: `\w+` · Proving run: yes\n$/);
  });

  it("look the same in GitHub Actions, and when a stream or the model API fails", async () => {
    const same = new Set(seenOf.values());
    for (const change of [
      { env: { GITHUB_ACTIONS: "true" } },
      { host: { report: CLEAN, extra: STREAMS } },
      { host: { report: CLEAN, extra: { [COPY_ERRORS]: { status: 1, stderr: ERR } } } },
      { opts: { limitFlags: { "max-turns": "9" } } },
    ]) {
      const res = await run(change);
      assertShowsNothing(res);
      same.add(visible(res));
    }
    assert.equal(same.size, 1);
  });
});

describe("a transfer that cannot be sealed", () => {
  const admitted = { destination: DESTINATION, keys: KEYS };
  const gate = (change) => spyGate({ refused: null, admitted: { ...admitted, ...change } }).gate;
  let asked = 0;
  const CASES = {
    "an age that fails": { age: () => ({ status: 1 }) },
    "an age that is killed": { age: () => ({ status: null, signal: "SIGKILL" }) },
    "an age whose spawn throws": {
      opts: {
        sealSeams: {
          qualify: () => ({ ok: true }),
          spawnAsync: () => {
            throw new Error(MARK);
          },
        },
      },
    },
    "a key set with no active key": {
      opts: { gate: gate({ keys: { version: 1, keys: [keyOf("q", "retiring", NOW + 1)] } }) },
    },
    "a key set that is none": { opts: { gate: gate({ keys: { version: 9 } }) } },
    "a destination that is none": { opts: { gate: gate({ destination: 0 }) } },
    "a binary that changed since the first check": {
      opts: { sealSeams: { qualify: () => ({ ok: (asked += 1) === 1 }) } },
    },
  };
  for (const [name, change] of Object.entries(CASES)) {
    it(`${name}: none and incomplete, for a clean and a held report alike`, async () => {
      const plain = visible(await run());
      for (const report of [CLEAN, HELD]) {
        asked = 0;
        const res = await run({ host: { report }, ...change });
        assertShowsNothing(res);
        assert.ok(visible(res) === plain, "it looks like every other ending");
        const handover = handoverOf(res);
        assert.deepEqual([handover.ciphertext, handover.word], ["none", "incomplete"]);
        assert.deepEqual(res.written, ["handover.json"]);
      }
    });
  }

  it("a payload over the transfer's size too", async () => {
    const long = change(HELD, "uploads are on", `uploads are on ${"x".repeat(1_100_000)}`);
    const res = await run({ host: { report: long } });
    const handover = handoverOf(res);
    assert.deepEqual([handover.ciphertext, handover.word], ["none", "incomplete"]);
    assert.equal(res.seals.length, 0);
  });

  it("the seal binds the active key alone, and a retiring one beside it is not used", async () => {
    const other = keyOf("p", "retiring", NOW + 1);
    const keys = { version: 1, keys: [other, ACTIVE_KEY] };
    const res = await run({ opts: { gate: gate({ keys }) } });
    assert.deepEqual(res.seals[0].args, ["-e", "-r", ACTIVE_KEY.recipient]);
  });
});

describe("an output file that cannot be written", () => {
  for (const name of ["sealed", "handover.json"]) {
    it(`${name}: neither file is left, and the run looks like every other`, async () => {
      const plain = visible(await run());
      const res = await run({
        onSeal: (at) =>
          writeFileSync(name === "sealed" ? at.sealedPath : at.handoverPath, "another's"),
      });
      assert.ok(visible(res) === plain);
      assert.deepEqual(res.written, [name], "only the file somebody else made");
      assert.equal(res.left[name].bytes.toString("utf8"), "another's");
    });
  }
});

describe("the private folder", () => {
  const modeOf = (at) => {
    const [folder, ...more] = at.folder();
    assert.equal(more.length, 0);
    return statSync(join(process.env.TMPDIR, folder)).mode & 0o777;
  };

  it("is made after admission with mode 0700, and is there until the seal is done", async () => {
    const seen = [];
    const admitting = admittingGate();
    let files;
    const res = await run({
      opts: {
        gate: (asked) => {
          seen.push(readdirSync(process.env.TMPDIR).length);
          return admitting(asked);
        },
      },
      onSpawn: (cmd, args, child, at) => {
        if (isAgentStep(args)) seen.push(modeOf(at));
      },
      onSeal: (at) => {
        seen.push(modeOf(at));
        files = readdirSync(join(process.env.TMPDIR, at.folder()[0])).sort();
      },
    });
    assert.equal(res.code, 0);
    assert.deepEqual(seen, [0, 0o700, 0o700]);
    assert.deepEqual(files, ["errors.log", "transcript.log"]);
    assert.ok(!res.texts.some((text) => text.includes(ERROR_OUTPUT.trim())));
  });

  it("that cannot be made is a failed run like any other", async () => {
    const plain = visible(await run());
    const { TMPDIR } = process.env;
    const admitting = admittingGate();
    const res = await run({
      opts: {
        gate: (asked) => {
          process.env.TMPDIR = join(TMPDIR, "not", "there");
          return admitting(asked);
        },
      },
    }).finally(() => (process.env.TMPDIR = TMPDIR));
    assert.ok(visible(res) === plain);
    assert.deepEqual((await openedOf(res)).subject.envelope.completion, failed(1));
  });
});

describe("the usage in the hand-over", () => {
  const usageOf = async (change) => handoverOf(await run(change)).usage;
  const parts = (n) => ({ input: n, cache_write: n, cache_read: n, output: n });

  it("is all zero before the proxy starts, and when no request was made", async () => {
    const none = {
      tokens: 0,
      stopped: null,
      model: null,
      split: parts(0),
      credential: "api-key",
    };
    assert.deepEqual(await usageOf(ENDINGS["5 no accepted runtime"]), none);
    assert.deepEqual(await usageOf(ENDINGS["9 a clean report"]), none);
  });

  it("counts one model by name, sums several, and nulls what no answer named", async () => {
    const usage = { input_tokens: 3, output_tokens: 5 };
    const named = async (model) => {
      const api = await fakeModelApi({ model, usage });
      try {
        return await usageOf({
          host: { report: CLEAN, extra: agent({ model: 2 }) },
          opts: { modelApi: api.url },
        });
      } finally {
        await api.close();
      }
    };
    const split = { input: 6, cache_write: 0, cache_read: 0, output: 10 };
    const base = { tokens: 16, stopped: null, credential: "api-key" };
    assert.deepEqual(await named("claude-one"), { ...base, model: "claude-one", split });
    assert.deepEqual(await named((i) => `claude-${i}`), { ...base, model: null, split });
    assert.deepEqual(await named(undefined), { ...base, model: null, split: parts(null) });
  });

  it("never says that a limit stopped the run", async () => {
    const api = await fakeModelApi({ model: "claude-one" });
    try {
      const res = await run({
        host: { report: HELD, extra: agent({ model: 3 }) },
        opts: { modelApi: api.url, limitFlags: { "max-tokens": "1" } },
      });
      const { usage, word } = handoverOf(res);
      assert.deepEqual([usage.stopped, word], [null, "incomplete"]);
      const { subject } = await openedOf(res);
      assert.deepEqual(subject.envelope.completion, stopped("tokens"));
    } finally {
      await api.close();
    }
  });

  it("names the credential's kind, never the credential", async () => {
    const env = { ANTHROPIC_API_KEY: undefined, CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN };
    const res = await run({ env });
    assert.equal(handoverOf(res).usage.credential, "subscription");
    assert.ok(!res.left["handover.json"].bytes.includes(OAUTH_TOKEN));
  });
});

describe("an interruption", () => {
  const once = (fire) => {
    let done = false;
    return (...args) => {
      if (!done && fire(...args)) done = true;
    };
  };
  const during = (matches) => (signal) => ({
    onSpawn: once((cmd, args, child, at) => {
      if (!child || !matches(cmd, args)) return false;
      setImmediate(() => at.signals.emit(signal));
      return true;
    }),
  });
  /** Emits as soon as `path(at)` is there: the seal polls between the event loop's turns. */
  const onceThere = (path) => (signal) => ({
    onSeal: (at) => {
      const look = () => {
        if (existsSync(path(at))) at.signals.emit(signal);
        else setImmediate(look);
      };
      setImmediate(look);
    },
  });
  const MOMENTS = {
    "while the checkout is copied": during((cmd) => cmd === "git"),
    "in the setup": during((cmd, args) => cmd === "docker" && args.includes("-x")),
    "during the agent": during((cmd, args) => isAgentStep(args)),
    "while the report comes out": during((cmd, args) => args.at(-1)?.includes("report.md")),
    "in the tear-down": (signal) => ({
      onSpawn: once((cmd, args, child, at) => {
        if (child || cmd !== "docker" || args[0] !== "network" || args[1] !== "rm") return false;
        at.signals.emit(signal);
        return true;
      }),
    }),
    "during the seal": (signal) => ({ onSeal: (at) => at.signals.emit(signal) }),
    "between the two files": (signal) => ({
      onSeal: (at) => {
        // The hand-over must never be there, not even for a moment.
        let interrupted = false;
        const look = (turns) => {
          assert.ok(!existsSync(at.handoverPath), "no hand-over is written");
          if (!interrupted && existsSync(at.sealedPath)) {
            interrupted = true;
            at.signals.emit(signal);
          }
          if (turns > 0) setImmediate(look, turns - 1);
        };
        setImmediate(look, 50);
      },
    }),
    "after the second file": onceThere((at) => at.handoverPath),
  };
  for (const [when, change] of Object.entries(MOMENTS)) {
    for (const [signal, code] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ]) {
      it(`${signal} ${when}: nothing is handed over, and nothing is left`, async () => {
        const hang = when === "during the agent" ? agent({ hang: true }) : {};
        const res = await run({ host: { report: HELD, extra: hang }, ...change(signal) });
        assert.equal(res.code, code);
        assertShowsNothing(res);
        assert.deepEqual(res.written, []);
        assert.equal(res.lines.out.length, 2);
        assert.deepEqual(res.lines.err, ["Sealed audit: interrupted. Nothing was handed over."]);
        const ran = res.calls.some(([, ...args]) => isAgentStep(args));
        if (when === "while the checkout is copied" || when === "in the setup") assert.ok(!ran);
        if (!when.includes("seal") && !when.includes("file")) assert.equal(res.seals.length, 0);
        const started = res.calls.some(([cmd, sub]) => cmd === "docker" && sub === "run");
        const removed = res.calls.some(([cmd, sub]) => cmd === "docker" && sub === "rm");
        assert.equal(removed, started, "a sandbox that was started is removed");
      });
    }
  }

  it("that ends the runtime's own command is one too", async () => {
    const res = await run({ host: { extra: agent({ killedBy: "SIGINT" }) } });
    assert.equal(res.code, 130);
    assert.deepEqual(res.written, []);
  });

  it("is held by a handler from admission until the folder is gone", async () => {
    const bare = [];
    const look = (at) => {
      for (const name of ["SIGINT", "SIGTERM"]) {
        if (at.folder().length > 0 && at.signals.listenerCount(name) === 0) bare.push(name);
      }
    };
    const res = await run({ onSpawn: (cmd, args, child, at) => look(at), onSeal: look });
    assert.equal(res.code, 0);
    assert.deepEqual(bare, []);
  });
});
