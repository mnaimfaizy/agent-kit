// The Orchestrate engine's start and drain with a security audit in force: the
// Claim is left for the sweep, and why the run ended is kept in a note. The
// whole `factory run` runs against the GitHub stand-in. Every value is made up.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { main } from "../cli/src/cli.mjs";
import { STARTER_VAR } from "../cli/src/host-starter.mjs";
import { createLocalEngine } from "../cli/src/factory/engine/local-engine.mjs";
import { stateDirOf } from "../cli/src/factory/engine/lockfile.mjs";
import { runFolder } from "../cli/src/factory/run/confidential-record.mjs";
import { DEFAULT_DRAIN_MS } from "../cli/src/factory/run/command.mjs";
import { noteStoppedRun, releaseOwnClaims } from "../cli/src/factory/run/restart.mjs";
import {
  renderSecurityClaimComment,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import { noteMarker, parseClaim, renderClaimComment } from "../cli/src/factory/sweep/markers.mjs";
import { refusalDescription } from "../cli/src/factory/checks/refusal.mjs";
import { HOST_SETTING } from "../cli/src/factory/run/confidential-handover.mjs";
import { accountsOf, withHost } from "./confidential-audit-fixtures.mjs";
import { createStandIn, stateOfFixture } from "./factory-github-stand-in.mjs";
import { ENGINE_ENV } from "./factory-run-record-fixtures.mjs";
import { policyText, PRIVATE_TEXT } from "./reporting-eligibility-fixtures.mjs";
import { fileAnswer, POLICY_AT } from "./trusted-reads-fixtures.mjs";

const DEV = "dev-user";
const HEAD = "a".repeat(40);
const BASE = "b2".repeat(20);
const ENGINE = { name: "orchestrate", identity: DEV };
const DRAIN_MS = DEFAULT_DRAIN_MS;
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

const claimData = (claim, stage = "security") => ({
  engine: "orchestrate",
  claim,
  stage,
  attempt: 1,
  run: "900",
  expires: "2026-12-02T13:00:00Z",
});
const securityComment = (claim, { id, third = true }) => {
  const body = renderSecurityClaimComment(claimData(claim), HEAD);
  return { id, author: DEV, body: third ? withClaimBase(body, BASE) : body };
};
const endingNote = (why, claim, id = 40) => ({
  id,
  author: DEV,
  body: `${noteMarker(`security-ending-${why}-${claim}`)}\nA made-up sentence.`,
});

/** A tracker of one task, with what the start and the drain read and write. */
function fakeTracker(comments) {
  const issue = { number: 7, labels: ["factory:checking"], comments: structuredClone(comments) };
  const releases = [];
  return {
    issue,
    releases,
    readState: () => ({ issues: [structuredClone(issue)] }),
    release: (commentId, reason) => releases.push([commentId, reason]),
    postComment: (_, body) =>
      issue.comments.push({ id: 100 + issue.comments.length, author: DEV, body }),
  };
}

const notesOf = (comments) =>
  comments.flatMap((c) => /reason=(security-ending-[a-z-]+-s\d)/.exec(c.body)?.[1] ?? []);

describe("the engine's start", () => {
  const plan = {
    id: 3,
    author: DEV,
    body: renderClaimComment(claimData("p1", "plan")),
  };
  const start = (tracker, records = [], lines = []) =>
    releaseOwnClaims({
      tracker,
      engine: ENGINE,
      reason: "engine-restart",
      hasRecord: (claim) => records.includes(claim),
      noteRestart: true,
      log: (line) => lines.push(line),
    });

  it("leaves a security Claim with a third line or a run record, and notes the restart", () => {
    const tracker = fakeTracker([
      securityComment("s1", { id: 1 }),
      securityComment("s2", { id: 2, third: false }),
      securityComment("s4", { id: 4, third: false }),
      plan,
    ]);
    const got = start(tracker, ["s2"]);
    assert.deepEqual(tracker.releases, [
      [4, "engine-restart"],
      [3, "engine-restart"],
    ]);
    assert.deepEqual(notesOf(tracker.issue.comments), [
      "security-ending-engine-restart-s1",
      "security-ending-engine-restart-s2",
    ]);
    assert.deepEqual(
      got.map((c) => [c.claim, c.left === true]),
      [
        ["s1", true],
        ["s2", true],
        ["s4", false],
        ["p1", false],
      ],
    );
  });

  for (const why of ["engine-restart", "stopped", "paused"]) {
    it(`writes no second note where one says ${why}`, () => {
      const tracker = fakeTracker([securityComment("s1", { id: 1 }), endingNote(why, "s1")]);
      start(tracker);
      assert.deepEqual(notesOf(tracker.issue.comments), [`security-ending-${why}-s1`]);
      assert.deepEqual(tracker.releases, []);
    });
  }

  it("does not count a note of another account", () => {
    const note = { ...endingNote("stopped", "s1"), author: "stranger" };
    const tracker = fakeTracker([securityComment("s1", { id: 1 }), note]);
    start(tracker);
    assert.equal(notesOf(tracker.issue.comments).length, 2);
  });

  it("does not count a note that someone else edited", () => {
    const note = { ...endingNote("stopped", "s1"), editor: "stranger" };
    const tracker = fakeTracker([securityComment("s1", { id: 1 }), note]);
    start(tracker);
    assert.equal(notesOf(tracker.issue.comments).length, 2);
  });

  it("leaves the Claim also where the note cannot be written, and says so", () => {
    const tracker = fakeTracker([securityComment("s1", { id: 1 })]);
    tracker.postComment = () => {
      throw new Error("made up");
    };
    const lines = [];
    start(tracker, [], lines);
    assert.deepEqual(tracker.releases, []);
    assert.equal(lines.length, 1);
  });
});

describe("the note of a run that the drain cancels", () => {
  const noted = (given = {}) => {
    const tracker = fakeTracker([securityComment("s1", { id: 1, third: given.third ?? true })]);
    const lines = [];
    noteStoppedRun({
      tracker,
      engine: ENGINE,
      run: {
        issue: 7,
        stage: "security",
        claim: "s1",
        ...((given.third ?? true) ? { base: BASE } : {}),
        ...given.run,
      },
      stillHeld: () => true,
      hasRecord: () => false,
      log: (line) => lines.push(line),
      ...given.deps,
    });
    return { notes: notesOf(tracker.issue.comments), lines };
  };

  it("says stopped", () => {
    assert.deepEqual(noted().notes, ["security-ending-stopped-s1"]);
  });

  it("is written for a run record too, and for no other run", () => {
    assert.equal(noted({ third: false, deps: { hasRecord: () => true } }).notes.length, 1);
    assert.deepEqual(noted({ third: false }).notes, []);
    assert.deepEqual(noted({ run: { stage: "qa" } }).notes, []);
  });

  it("asks nothing for a run without a base or a run record", () => {
    const none = () => assert.fail("no request is made");
    assert.deepEqual(noted({ third: false, deps: { stillHeld: none } }).lines, []);
  });

  it("is not written without the lease", () => {
    assert.deepEqual(noted({ deps: { stillHeld: () => false } }).notes, []);
  });

  it("never throws", () => {
    const boom = () => {
      throw new Error("made up");
    };
    const record = { hasRecord: () => true };
    for (const deps of [{ stillHeld: boom }, { tracker: {} }]) {
      assert.equal(noted({ third: false, deps: { ...record, ...deps } }).lines.length, 1);
    }
    assert.equal(noted({ third: false, deps: { hasRecord: boom } }).lines.length, 1);
  });
});

describe("the drain's hook", () => {
  const engineWith = (seen) => {
    const engine = createLocalEngine({
      identity: DEV,
      pipelines: {
        security: ({ claim, signal }) =>
          new Promise((resolve) => {
            signal.addEventListener("abort", () => resolve(seen.push(`cancelled ${claim}`)));
          }),
      },
      context: () => ({}),
    });
    engine.startStage({ issue: 7, stage: "security", attempt: 1, claim: "s1" });
    return engine;
  };
  const wait = async () => {};

  it("runs right before each cancel, and a hook that throws cancels all the same", async () => {
    for (const fails of [false, true]) {
      const seen = [];
      const engine = engineWith(seen);
      await new Promise((resolve) => setImmediate(resolve));
      await engine.drain({
        timeoutMs: 1,
        wait,
        beforeCancel: (run) => {
          seen.push(`note ${run.claim}`);
          if (fails) throw new Error("made up");
        },
      });
      assert.deepEqual(seen, ["note s1", "cancelled s1"]);
    }
  });

  it("is not part of a cancel or of the stop at once", async () => {
    for (const end of [(e) => e.cancelStage({ claim: "s1" }), (e) => e.cancelAll()]) {
      const seen = [];
      const engine = engineWith(seen);
      await new Promise((resolve) => setImmediate(resolve));
      end(engine);
      await engine.idle();
      assert.deepEqual(seen, ["cancelled s1"]);
    }
  });
});

describe("`factory run` with an audit in force", () => {
  const fixture = JSON.parse(
    readFileSync(
      new URL(
        "./fixtures/factory/sweep/checking-with-no-checks-starts-qa-and-security.json",
        import.meta.url,
      ),
      "utf8",
    ).replaceAll("engine=workflow", "engine=orchestrate"),
  );

  /** GitHub for the whole engine: the start's own calls, then the stand-in. */
  function world(policy) {
    const state = stateOfFixture(fixture);
    for (const issue of state.issues) for (const c of issue.comments) c.author = DEV;
    const control = { number: 1, comments: [] };
    const standIn = createStandIn({
      ...state,
      writers: [...state.writers, DEV],
      control,
      onCall: (call) => {
        const target = call.target ?? call.path;
        if (!/\/contents\/\.github\/agent-kit(?:\?|$)|\/git\/blobs\//.test(target)) return;
        return fileAnswer({ main: { [POLICY_AT]: policy } }, target);
      },
    });
    // What is written to the control issue is what is read from it.
    control.comments = standIn.commentsOf(1);
    const answer = (cmd, args, opts) => {
      if (cmd !== "gh") return { status: null, stdout: "", stderr: `${cmd}: ENOENT` };
      const joined = args.join(" ");
      if (joined === "api -i user") return ok(`HTTP/2.0 200 OK\r\n\r\n{"login":"${DEV}"}`);
      if (args[1]?.startsWith("user/repos")) {
        return ok(JSON.stringify([[{ full_name: "o/r", permissions: { push: true } }]]));
      }
      if (joined.includes("actions/variables?per_page=1")) return ok('{"total_count":0}');
      if (joined.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED")) return ok("true\n");
      if (joined.includes("AGENT_KIT_FACTORY_DAILY_TOKENS")) {
        return { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
      }
      // The lease goes in a file; the stand-in takes it as a call's input.
      const at = args.indexOf("--input") + 1;
      if (at === 0 || args[at] === "-") return standIn.gh(args, opts.input);
      return standIn.gh(args.with(at, "-"), readFileSync(args[at], "utf8"));
    };
    const runner = (cmd, args, opts = {}) => {
      const got = answer(cmd, args, opts);
      // The engine writes as its own login, which the stand-in does not know.
      for (const c of [...standIn.commentsOf(1), ...standIn.commentsOf(7)]) c.author = DEV;
      return got;
    };
    return { runner, standIn, state };
  }

  async function runOnce({ runner }, { pipelines, signals, home, env, accounts, alive, sleep }) {
    const out = [];
    const code = await main(["factory", "run", "--once", "--repo", "o/r"], {
      cwd: process.cwd(),
      stdout: (line) => out.push(line),
      stderr: (line) => out.push(line),
      runner,
      env: { ...ENGINE_ENV, ...env },
      clock: () => Date.parse(fixture.now),
      signals,
      engineHost: {
        host: "alpha",
        home,
        pid: 4242,
        sleep: sleep ?? (async () => {}),
        uuid: () => "me",
        alive: alive ?? (() => true),
        ...(accounts ? { accounts } : {}),
        platform: "linux",
        pipelines,
      },
    });
    return { code, out: out.join("\n") };
  }

  it("notes the drain before it cancels, and the next start leaves the Claim", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "engine-stop-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const github = world(policyText("orchestrate"));
    const comments = () => github.standIn.commentsOf(7);
    const claimBy = (stage) =>
      comments()
        .map((c) => parseClaim(c.body))
        .find((c) => c?.stage === stage);
    const handlers = new Map();
    const signals = {
      on: (name, fn) => handlers.set(name, fn),
      off: (name) => handlers.delete(name),
    };
    let atCancel;
    const untilCancelled = ({ signal, stage, claim }) =>
      new Promise((resolve) => {
        if (stage === "security") setImmediate(() => handlers.get("SIGINT")());
        signal.addEventListener("abort", () => {
          const note = `reason=security-ending-stopped-${claim} `;
          if (stage === "security") atCancel = comments().some((c) => c.body.includes(note));
          resolve({ outcome: "cancelled" });
        });
      });
    const first = await runOnce(github, {
      pipelines: { qa: untilCancelled, security: untilCancelled },
      signals,
      home,
    });
    assert.equal(first.code, 0, first.out);
    assert.equal(atCancel, true, first.out);
    assert.equal(claimBy("security").released, undefined, first.out);
    assert.equal(claimBy("qa").released, "stopped", first.out);
    assert.doesNotMatch(first.out, /drain: released security/);

    const second = await runOnce(github, { pipelines: {}, signals, home });
    assert.match(second.out, /restart: security Claim \S+ on #7 is left to the sweep/);
    assert.doesNotMatch(second.out, /restart: released security/);
    assert.equal(comments().filter((c) => /reason=security-ending-/.test(c.body)).length, 1);
    // Its own sweep releases it by the note's reason: the run never had a record.
    assert.equal(claimBy("security").released, "stopped", second.out);
  });

  it("without a confidential policy releases it at the drain, and writes no note", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "engine-stop-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const github = world(PRIVATE_TEXT);
    const handlers = new Map();
    const signals = {
      on: (name, fn) => handlers.set(name, fn),
      off: (name) => handlers.delete(name),
    };
    const security = ({ signal }) =>
      new Promise((resolve) => {
        setImmediate(() => handlers.get("SIGINT")());
        signal.addEventListener("abort", () => resolve({ outcome: "cancelled" }));
      });
    const qa = ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve({ outcome: "cancelled" }));
      });
    const got = await runOnce(github, { pipelines: { qa, security }, signals, home });
    assert.match(got.out, /drain: released security Claim \S+ on #7 \(stopped\)/);
    const bodies = github.standIn.commentsOf(7).map((c) => c.body);
    assert.ok(!bodies.some((body) => body.includes("security-ending-")));
  });

  it("writes nothing to the tracker about the audit on the second signal", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "engine-stop-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const github = world(policyText("orchestrate"));
    const handlers = new Map();
    const signals = {
      on: (name, fn) => handlers.set(name, fn),
      off: (name) => handlers.delete(name),
    };
    // A run that ends only a while after its abort, so the drain still finds it.
    const untilCancelled = ({ signal, stage }) =>
      new Promise((resolve) => {
        if (stage === "security") setImmediate(() => handlers.get("SIGINT")());
        signal.addEventListener("abort", () =>
          setTimeout(() => resolve({ outcome: "cancelled" }), 50),
        );
      });
    let second = false;
    // The second signal comes while the drain waits, and its wait ends at once.
    const sleep = async (ms) => {
      if (ms !== DRAIN_MS || second) return;
      second = true;
      handlers.get("SIGINT")();
    };
    const got = await runOnce(github, {
      pipelines: { qa: untilCancelled, security: untilCancelled },
      signals,
      home,
      sleep,
    });
    assert.equal(second, true, got.out);
    assert.equal(got.code, 130, got.out);
    const comments = github.standIn.commentsOf(7).map((c) => c.body);
    assert.ok(!comments.some((body) => body.includes("security-ending-")));
    assert.ok(
      comments.every((body) => !parseClaim(body)?.released || body.includes("stage=build")),
    );
  });

  it("leaves a Claim that only a run record shows to be in force", async (t) => {
    const home = mkdtempSync(join(tmpdir(), "engine-stop-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    // No confidential policy, so the Claim has no third line: only the record says it.
    const github = world(PRIVATE_TEXT);
    const handlers = new Map();
    const signals = {
      on: (name, fn) => handlers.set(name, fn),
      off: (name) => handlers.delete(name),
    };
    const security = ({ signal, claim }) =>
      new Promise((resolve) => {
        mkdirSync(runFolder(stateDirOf(home, "o/r"), claim), { recursive: true, mode: 0o700 });
        setImmediate(() => handlers.get("SIGINT")());
        signal.addEventListener("abort", () => resolve({ outcome: "cancelled" }));
      });
    const qa = ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve({ outcome: "cancelled" }));
      });
    const got = await runOnce(github, { pipelines: { qa, security }, signals, home });
    assert.match(got.out, /drain: security Claim \S+ on #7 is left to the sweep/);
    assert.doesNotMatch(got.out, /drain: released security/);
    const bodies = github.standIn.commentsOf(7).map((c) => c.body);
    assert.ok(bodies.some((body) => body.includes("reason=security-ending-stopped-")));
  });

  /**
   * The audit is refused before its Launcher starts and the engine stops before a
   * sweep sees it: by a drain, or dead, so that nothing it sends arrives. Each
   * later start may die after one of the pause's writes.
   */
  async function overARestart(t, { ending, settings, cut, person = false }) {
    const home = mkdtempSync(join(tmpdir(), "engine-stop-"));
    t.after(() => rmSync(home, { recursive: true, force: true }));
    const github = world(policyText("orchestrate"));
    const host = {};
    if (settings) {
      withHost({ at: (name) => (name ? join(home, name) : home) });
      host.env = { [HOST_SETTING]: join(home, "host.json"), [STARTER_VAR]: String(process.ppid) };
      host.accounts = accountsOf(home);
    }
    const issue = () => github.standIn.issues.find((i) => i.number === 7);
    const bodies = () => github.standIn.commentsOf(7).map((c) => c.body);
    const claimsBy = (stage) =>
      bodies()
        .map(parseClaim)
        .filter((c) => c?.stage === stage);
    let dead = false;
    let diesWhen = () => false;
    const dying = {
      ...github,
      runner: (cmd, args, opts) => {
        if (dead) return { status: 1, stdout: "", stderr: "gh: made-up: the process is gone" };
        const got = github.runner(cmd, args, opts);
        dead ||= diesWhen();
        return got;
      },
    };
    const handlers = new Map();
    const signals = {
      on: (name, fn) => handlers.set(name, fn),
      off: (name) => handlers.delete(name),
    };
    let audits = 0;
    const untilCancelled = ({ signal }) =>
      new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve({ outcome: "cancelled" }));
      });
    const refusing = (given) => {
      audits += 1;
      if (audits > 1) return untilCancelled(given);
      (github.state.statuses[HEAD] ??= []).push({
        id: 990001,
        context: "factory/security",
        state: "error",
        description: refusalDescription("advisories-token"),
        creator: DEV,
        createdAt: fixture.now,
      });
      setImmediate(() => {
        dead = ending === "crash";
        handlers.get("SIGINT")();
      });
      return untilCancelled(given);
    };
    // A process that died says nothing: its run may end in any error.
    const start = async (pipelines) => {
      const given = { pipelines, signals, home, alive: () => false, ...host };
      try {
        return await runOnce(dying, given);
      } catch (error) {
        if (!dead) throw error;
        return { out: error.message };
      }
    };
    const qa = (given) => untilCancelled(given);

    await start({ qa, security: refusing });
    assert.equal(claimsBy("security").at(-1).released, undefined);
    // A person pauses the task while no engine runs: no refusal comment follows then.
    if (person) issue().labels.push("factory:paused");

    const done = {
      comment: () => bodies().some((b) => b.includes("reason=refused-security-")),
      label: () => issue().labels.includes("factory:paused"),
      release: () => Boolean(claimsBy("security").at(-1).released),
    };
    const outs = [];
    if (cut) {
      dead = false;
      diesWhen = done[cut];
      outs.push((await start({})).out);
      assert.ok(done[cut](), outs.join());
      diesWhen = () => false;
    }
    dead = false;
    outs.push((await start({})).out);
    const out = outs.join("\n----\n");
    assert.equal(done.comment(), !person, out);
    assert.ok(done.label(), out);
    assert.equal(claimsBy("security").at(-1).released, "paused", out);
    assert.ok(!bodies().some((b) => b.startsWith("<!-- factory:hold ")), out);

    // A person takes the label off: one new audit, which the drain ends.
    issue().labels = issue().labels.filter((l) => l !== "factory:paused");
    const again = (given) => {
      audits += 1;
      setImmediate(() => handlers.get("SIGINT")());
      return untilCancelled(given);
    };
    const last = await start({ qa, security: again });
    assert.equal(audits, 2, last.out);
    assert.equal(claimsBy("security").length, 2, last.out);

    // One more start starts no third.
    const after = await start({ qa, security: again });
    assert.equal(audits, 2, after.out);
    assert.equal(claimsBy("security").length, 2, after.out);
  }

  for (const ending of ["drain", "crash"]) {
    for (const settings of [false, true]) {
      for (const cut of [null, "comment", "label", "release"]) {
        const name = `${ending}, ${settings ? "with" : "without"} host settings, cut after ${cut}`;
        it(`pauses for a refusal over a restart: ${name}`, (t) =>
          overARestart(t, { ending, settings, cut }));
      }
      const pause = `${ending}, ${settings ? "with" : "without"} host settings`;
      it(`releases paused a Claim that a person paused over a restart: ${pause}`, (t) =>
        overARestart(t, { ending, settings, cut: null, person: true }));
    }
  }
});
