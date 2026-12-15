// The factory-mode build Stage (#522): one Chief of Staff, a Snapshot rewritten every
// pump, an Outbox checked entry by entry, Delegations as sibling sandboxes, Rulings in
// the pull request body, and an ending only on a verified head or a questions result.
// Everything runs over fakes: no Launcher, no sandbox, no agent, no `gh`.
import assert from "node:assert/strict";
import { test } from "node:test";

import { createFactoryBuild } from "../cli/src/factory/build/factory.mjs";
import { createBuildHost } from "../cli/src/factory/build/host.mjs";
import { parseRulingsBlock } from "../cli/src/factory/outbox/rulings.mjs";
import { parseDecisionRequest } from "../cli/src/factory/decision/request.mjs";

const BASE = "1".repeat(40);
const HEAD = "2".repeat(40);
const RUN = "/runs/c1";
const OUT = `${RUN}/outbox`;
const SNAP = `${RUN}/snapshot`;
const PLAN = {
  n: 1,
  header: {
    plan_version: 1,
    risk: "low",
    risk_reason: "docs",
    allowed_paths: ["docs/**"],
    size: "s",
    qa: "none",
    test_plan: [{ criterion: "c", check: "unit", how: "h" }],
  },
  prose: "Do it.",
};

function world({ ci = "PENDING" } = {}) {
  const files = new Map();
  const w = {
    files,
    comments: [],
    releases: [],
    pushes: [],
    pulls: [],
    edits: [],
    replies: [],
    launches: [],
    ci,
    bundles: {
      "good.bundle": ["docs/a.md"],
      "wide.bundle": ["docs/a.md", ".github/workflows/x.yml"],
    },
    pull: null,
  };
  const fs = {
    mkdir() {},
    writeFiles(dir, f) {
      for (const [name, text] of Object.entries(f)) files.set(`${dir}/${name}`, text);
    },
    list: (dir) =>
      [...files.keys()]
        .filter((k) => k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes("/"))
        .map((k) => k.slice(dir.length + 1)),
    read: (path) => files.get(path) ?? null,
    copy: (from, to) => files.set(to, files.get(from)),
    remove: (path) => files.delete(path),
  };
  w.host = {
    fs,
    readPlan: () => PLAN,
    readIssue: () => ({ number: 7, title: "Add the page", body: "Add it." }),
    findings: () => "",
    base: () => ({ branch: "main", sha: BASE }),
    pull: () => (w.pull ? { ...w.pull, ci: w.ci } : null),
    threads: () => [
      { id: "T1", path: "docs/a.md", line: 1, author: "r", resolved: false, body: "rename" },
    ],
    bundlePaths: (path) => w.bundles[path.split("/").pop()] ?? null,
    push: (p) => {
      w.pushes.push(p);
      return true;
    },
    writePull: (p) => {
      if (w.pull) {
        w.edits.push({ number: w.pull.number, body: p.body });
        w.pull.body = p.body;
        return;
      }
      w.pulls.push(p);
      w.pull = {
        number: 9,
        url: "https://github.com/o/r/pull/9",
        head: HEAD,
        base: "main",
        state: "OPEN",
        body: p.body,
        checks: [],
      };
    },
    reply: (r) => w.replies.push(r),
    postComment: (body) => w.comments.push(body),
  };
  return w;
}

const waitFor = async (w, n) => {
  while (
    JSON.parse(w.files.get(`${SNAP}/snapshot.json`) ?? '{"sweep":{"number":0}}').sweep.number < n
  )
    await new Promise((r) => setImmediate(r));
};
let seq = 0;
const write = (w, entry) =>
  w.files.set(`${OUT}/${String(++seq).padStart(3, "0")}-${entry.kind}.json`, JSON.stringify(entry));

function run(
  w,
  chief,
  { signal = new AbortController().signal, env = { ANTHROPIC_API_KEY: "sk-test" } } = {},
) {
  seq = 0;
  const releases = [];
  const step = (command, _ctx, args) => {
    if (command === "limits") return { code: 0, outputs: { flags: "--max-turns 5" }, lines: [] };
    releases.push(args);
    return { code: 0, outputs: {}, lines: [] };
  };
  const build = createFactoryBuild({
    commands: { limits: "limits", release: "release" },
    makeHost: () => w.host,
    step,
    pumpMs: 1,
  });
  const trace = {};
  const ctx = {
    trace,
    repo: "o/r",
    issue: 7,
    stage: "build",
    attempt: 1,
    claim: "c1",
    signal,
    env,
    runDir: () => RUN,
    sleep: () => new Promise((r) => setImmediate(r)),
    graceMs: 1,
    log: () => {},
    launch: async (opts) => {
      w.launches.push(opts);
      if (opts.stage === "build") {
        try {
          return await chief(opts);
        } catch (error) {
          w.chiefError = error;
          throw error;
        }
      }
      return 0;
    },
  };
  return build(ctx).then((out) => ({ out, releases, trace }));
}

test("a build ends on a verified head: Delegations as sibling sandboxes, Rulings in the pull request body", async () => {
  const w = world();
  const sha = "a".repeat(40);
  const evidence = `docs/adr/0040.md:3@${sha}`;
  const { out, releases, trace } = await run(w, async () => {
    await waitFor(w, 1);
    write(w, { kind: "delegate", id: "d1", brief: "Write the page." });
    write(w, {
      kind: "ruling",
      id: "R1",
      question: "Which page?",
      options: ["a", "b"],
      choice: "a",
      reason: "ADR.",
      evidence: [evidence],
    });
    write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
    write(w, { kind: "push", bundle: "wide.bundle", base: BASE, head: HEAD });
    write(w, { kind: "pr", title: "Add the page", body: "Done." });
    // No pull request is open yet at this read, so this `done` is refused.
    write(w, { kind: "result", result: "done", head: HEAD, regate: "passed" });
    await waitFor(w, 3);
    let facts = JSON.parse(w.files.get(`${SNAP}/snapshot.json`));
    assert.ok(
      facts.refusals.some(
        (r) => r.kind === "push" && /outside the plan's Allowed paths/.test(r.reason),
      ),
    );
    assert.ok(
      facts.refusals.some((r) => r.kind === "result" && /open pull request/.test(r.reason)),
    );
    assert.deepEqual(facts.rulings, ["R1"]);
    // Now the pull request is open but CI is not green: refused again, and the refusal comes back.
    write(w, { kind: "result", result: "done", head: HEAD, regate: "passed" });
    await waitFor(w, 5);
    facts = JSON.parse(w.files.get(`${SNAP}/snapshot.json`));
    assert.ok(
      facts.refusals.some(
        (r) => r.kind === "result" && /green CI on the head, and it is PENDING/.test(r.reason),
      ),
    );
    w.ci = "SUCCESS";
    write(w, { kind: "result", result: "done", head: HEAD, regate: "passed" });
    return 0;
  });
  assert.ifError(w.chiefError);
  assert.equal(out.outcome, "done", w.comments.join("|"));
  assert.deepEqual(releases.at(-1).slice(-2), ["--exit-code", "0"]);
  // The Delegation was its own sandbox, started by the engine.
  assert.equal(w.launches.filter((l) => l.stage === "implement").length, 1);
  assert.equal(w.launches.find((l) => l.stage === "build").factory, true);
  // Only the good push went out; the wide one never reached git.
  assert.equal(w.pushes.length, 1);
  // The push reads the bundle again, and checks it against the plan's Allowed paths itself.
  assert.deepEqual(w.pushes[0].allowedPaths, ["docs/**"]);
  assert.equal(w.pulls[0].branch, "factory/7/attempt-1");
  assert.match(
    w.pulls[0].body,
    /^## Issues\n\nCloses #7\n\n## Decisions\n\n<!-- factory:rulings /m,
  );
  assert.deepEqual(
    parseRulingsBlock(w.pulls[0].body).map((r) => r.id),
    ["R1"],
  );
  assert.equal(w.comments.length, 0, "a verified head leaves no failure note");
  // What the Run Record reads: the Delegations (children of this run), the head, the exit.
  assert.deepEqual(trace, {
    delegations: [{ id: "d1", code: 0 }],
    head: HEAD,
    launcherCode: 0,
  });
});

test("a Ruling made after the pull request is opened rebuilds its body", async () => {
  const w = world();
  const sha = "a".repeat(40);
  const { out } = await run(w, async () => {
    await waitFor(w, 1);
    write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
    write(w, { kind: "pr", title: "t", body: "b" });
    await waitFor(w, 3);
    write(w, {
      kind: "ruling",
      id: "R1",
      question: "q",
      options: ["a", "b"],
      choice: "b",
      reason: "r",
      evidence: [`a.md:1@${sha}`],
    });
    await waitFor(w, 5);
    write(w, { kind: "result", result: "failed" });
    return 0;
  });
  assert.equal(out.outcome, "failed");
  assert.equal(w.edits.length, 1);
  assert.deepEqual(
    parseRulingsBlock(w.edits[0].body).map((r) => r.id),
    ["R1"],
  );
});

/**
 * The world's pull request written by the real host, so by the Kit-owned runner, over a fake `gh`
 * and `git`. `w.mergeBase` is what git says the head's merge base with the Stage's base is,
 * `w.proofs` counts those asks, and `w.ghDown` makes GitHub refuse every write.
 */
function throughTheRunner(w) {
  w.api = [];
  w.mergeBase = BASE;
  w.proofs = 0;
  w.ghDown = false;
  const real = createBuildHost({
    repo: "o/r",
    issue: 7,
    identity: "bot",
    tracker: {},
    fsx: w.host.fs,
    git: (args) => {
      if (args[0] === "merge-base") w.proofs += 1;
      return {
        status: 0,
        stdout: args[0] === "merge-base" ? `${w.mergeBase}\n` : "1\n",
        stderr: "",
      };
    },
    gh: (args, input) => {
      if (input === undefined) {
        const found = w.pull?.base === "main" ? [{ number: 9 }] : [];
        return { status: 0, stdout: JSON.stringify(found), stderr: "" };
      }
      if (w.ghDown) return { status: 1, stdout: "", stderr: "502" };
      const { title, body } = JSON.parse(input);
      w.api.push({ method: args[1] === "-X" ? args[2] : "POST", title, body });
      w.pull = { number: 9, head: HEAD, base: "main", state: "OPEN", checks: [], ...w.pull, body };
      return { status: 0, stdout: JSON.stringify({ number: 9 }), stderr: "" };
    },
  });
  w.host.writePull = real.writePull;
  return w;
}

const RULING = {
  kind: "ruling",
  id: "R1",
  question: "q",
  options: ["a", "b"],
  choice: "b",
  reason: "r",
  evidence: [`a.md:1@${"a".repeat(40)}`],
};

test("the Stage opens and rewrites its pull request through the Kit-owned runner", async () => {
  const w = throughTheRunner(world({ ci: "SUCCESS" }));
  const { out } = await run(w, async () => {
    await waitFor(w, 1);
    write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
    write(w, { kind: "pr", title: "t", body: "b" });
    await waitFor(w, 3);
    write(w, RULING);
    await waitFor(w, 5);
    write(w, { kind: "result", result: "done", head: HEAD, regate: "passed" });
    return 0;
  });
  assert.ifError(w.chiefError);
  assert.equal(out.outcome, "done", w.comments.join("|"));
  assert.deepEqual(
    w.api.map((c) => [c.method, c.title]),
    [
      ["POST", "t"],
      ["PATCH", "t"],
    ],
  );
  assert.deepEqual(
    parseRulingsBlock(w.api[1].body).map((r) => r.id),
    ["R1"],
  );
});

test("a pull request the runner refuses comes back in the Snapshot, and the Stage goes on", async () => {
  const w = throughTheRunner(world());
  w.mergeBase = "3".repeat(40);
  const { out } = await run(w, async () => {
    await waitFor(w, 1);
    write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
    write(w, { kind: "pr", title: "t", body: "b" });
    await waitFor(w, 3);
    const facts = JSON.parse(w.files.get(`${SNAP}/snapshot.json`));
    assert.ok(
      facts.refusals.some((r) => r.kind === "pr" && /is not the merge base/.test(r.reason)),
      JSON.stringify(facts.refusals),
    );
    write(w, { kind: "result", result: "failed" });
    return 0;
  });
  assert.ifError(w.chiefError);
  assert.equal(out.outcome, "failed");
  assert.equal(w.api.length, 0);
});

test("a pull request whose last rewrite the runner refused is no verified head", async () => {
  const w = throughTheRunner(world({ ci: "SUCCESS" }));
  const { out } = await run(w, async () => {
    await waitFor(w, 1);
    write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
    write(w, { kind: "pr", title: "t", body: "b" });
    await waitFor(w, 3);
    w.mergeBase = "3".repeat(40);
    write(w, RULING);
    await waitFor(w, 5);
    write(w, { kind: "result", result: "done", head: HEAD, regate: "passed" });
    return 0;
  });
  assert.ifError(w.chiefError);
  // The body on GitHub lacks the Ruling the review Stage would hold.
  assert.equal(w.api.length, 1, "only the opening write reached GitHub");
  assert.doesNotMatch(w.pull.body, /factory:rulings .*R1/s);
  assert.equal(out.outcome, "failed");
});

const refusalsOf = (w, kind) =>
  JSON.parse(w.files.get(`${SNAP}/snapshot.json`)).refusals.filter((r) => r.kind === kind);

/** Opens the pull request, then has `refuse` break the write a Ruling asks for. */
async function refusedRewrite(w, refuse) {
  await waitFor(w, 1);
  write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
  write(w, { kind: "pr", title: "t", body: "b" });
  await waitFor(w, 3);
  refuse();
  write(w, RULING);
  await waitFor(w, 5);
}

test("a write GitHub refused is tried again on every pump, and listed once", async () => {
  const w = throughTheRunner(world({ ci: "SUCCESS" }));
  const { out } = await run(w, async () => {
    await refusedRewrite(w, () => (w.ghDown = true));
    await waitFor(w, 14);
    // Long after the five sweeps one refusal lasts, still there, and still one.
    assert.equal(refusalsOf(w, "ruling").length, 1);
    assert.match(refusalsOf(w, "ruling")[0].reason, /gh api .* failed; the engine tries again/);
    w.ghDown = false;
    await waitFor(w, 16);
    write(w, { kind: "result", result: "done", head: HEAD, regate: "passed" });
    return 0;
  });
  assert.ifError(w.chiefError);
  assert.equal(out.outcome, "done", w.comments.join("|"));
  assert.equal(w.api.length, 2);
  assert.deepEqual(
    parseRulingsBlock(w.api[1].body).map((r) => r.id),
    ["R1"],
  );
});

test("a write the runner's own checks refused waits for a new push, and is listed once", async () => {
  const w = throughTheRunner(world({ ci: "SUCCESS" }));
  const next = "4".repeat(40);
  const { out } = await run(w, async () => {
    await refusedRewrite(w, () => (w.mergeBase = "3".repeat(40)));
    const proofs = w.proofs;
    await waitFor(w, 14);
    assert.equal(w.proofs, proofs, "nothing it depends on changed, so it is not run again");
    assert.equal(refusalsOf(w, "ruling").length, 1);
    w.mergeBase = BASE;
    write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: next });
    await waitFor(w, 16);
    assert.equal(w.api.length, 2);
    w.pull.head = next;
    write(w, { kind: "result", result: "done", head: next, regate: "passed" });
    return 0;
  });
  assert.ifError(w.chiefError);
  assert.equal(out.outcome, "done", w.comments.join("|"));
});

test("a retried rewrite opens no second pull request when the first was closed or retargeted", async () => {
  for (const change of [(w) => (w.pull = null), (w) => (w.pull.base = "release")]) {
    const w = throughTheRunner(world());
    await run(w, async () => {
      await refusedRewrite(w, () => (w.ghDown = true));
      change(w);
      w.ghDown = false;
      await waitFor(w, 10);
      write(w, { kind: "result", result: "failed" });
      return 0;
    });
    assert.ifError(w.chiefError);
    assert.deepEqual(
      w.api.map((c) => c.method),
      ["POST"],
    );
  }
});

test("a Ruling or a later pr entry opens no second pull request once the first is retargeted", async () => {
  for (const [kind, entry] of [
    ["ruling", RULING],
    ["pr", { kind: "pr", title: "t2", body: "b2" }],
  ]) {
    const w = throughTheRunner(world({ ci: "SUCCESS" }));
    const { out } = await run(w, async () => {
      await waitFor(w, 1);
      write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
      write(w, { kind: "pr", title: "t", body: "b" });
      await waitFor(w, 3);
      w.pull.base = "release";
      write(w, entry);
      await waitFor(w, 12);
      assert.equal(w.api.length, 1, `${kind}: nothing is written while it has another base`);
      assert.equal(refusalsOf(w, kind).length, 1);
      assert.match(refusalsOf(w, kind)[0].reason, /closed or has another base/);
      // Back on the Stage's base, the write that was held goes out, with no new entry.
      w.pull.base = "main";
      await waitFor(w, 14);
      write(w, { kind: "result", result: "done", head: HEAD, regate: "passed" });
      return 0;
    });
    assert.ifError(w.chiefError);
    assert.equal(out.outcome, "done", w.comments.join("|"));
    assert.deepEqual(
      w.api.map((c) => c.method),
      ["POST", "PATCH"],
    );
  }
});

test("a head whose Ruling waits on a retargeted pull request is not verified", async () => {
  const w = throughTheRunner(world({ ci: "SUCCESS" }));
  const { out } = await run(w, async () => {
    await waitFor(w, 1);
    write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
    write(w, { kind: "pr", title: "t", body: "b" });
    await waitFor(w, 3);
    w.pull.base = "release";
    write(w, RULING);
    await waitFor(w, 5);
    write(w, { kind: "result", result: "done", head: HEAD, regate: "passed" });
    return 0;
  });
  assert.ifError(w.chiefError);
  assert.equal(out.outcome, "failed");
});

test("each entry refused for the same reason is listed under its own file", async () => {
  const w = throughTheRunner(world());
  w.mergeBase = "3".repeat(40);
  await run(w, async () => {
    await waitFor(w, 1);
    write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
    write(w, { kind: "pr", title: "t", body: "b" });
    await waitFor(w, 3);
    write(w, { kind: "pr", title: "t2", body: "b2" });
    await waitFor(w, 5);
    const listed = refusalsOf(w, "pr");
    assert.deepEqual(
      listed.map((r) => r.file),
      ["002-pr.json", "003-pr.json"],
    );
    assert.equal(listed[0].reason, listed[1].reason);
    write(w, { kind: "result", result: "failed" });
    return 0;
  });
  assert.ifError(w.chiefError);
});

const DONE = { kind: "result", result: "done", head: HEAD, regate: "passed" };

test("a done written while a pull request write is pending comes back, and holds once it is made", async () => {
  for (const [when, first] of [
    ["read in the pump that reads the Ruling", [RULING, DONE]],
    ["written after the refusal is listed", [RULING]],
  ]) {
    const w = throughTheRunner(world({ ci: "SUCCESS" }));
    const { out } = await run(w, async () => {
      await waitFor(w, 1);
      write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
      write(w, { kind: "pr", title: "t", body: "b" });
      await waitFor(w, 3);
      w.ghDown = true;
      for (const entry of first) write(w, entry);
      await waitFor(w, 5);
      if (!first.includes(DONE)) {
        write(w, DONE);
        await waitFor(w, 7);
      }
      assert.equal(refusalsOf(w, "result").length, 1, when);
      assert.match(refusalsOf(w, "result")[0].reason, /pull request write is pending/);
      w.ghDown = false;
      await waitFor(w, 9);
      write(w, DONE);
      return 0;
    });
    assert.ifError(w.chiefError);
    assert.equal(out.outcome, "done", `${when}: ${w.comments.join("|")}`);
  }
});

test("result: questions ends the Stage as a Decision Request tied to the Claim, released as a done run, never a failure", async () => {
  const w = world();
  const { out, releases } = await run(w, async () => {
    await waitFor(w, 1);
    write(w, {
      kind: "result",
      result: "questions",
      questions: [
        {
          question: "Which store?",
          options: ["file", "db"],
          recommendation: "file",
          evidence: "docs/a.md:1@" + "a".repeat(40),
        },
      ],
    });
    return 0;
  });
  assert.equal(out.outcome, "questions");
  assert.equal(w.comments.length, 1);
  assert.match(w.comments[0], /<!-- factory:build-questions v=1 claim=c1 -->/);
  assert.equal(parseDecisionRequest(w.comments[0]).kinds[0], "questions");
  assert.doesNotMatch(w.comments[0], /factory:build-failed/);
  assert.deepEqual(releases.at(-1).slice(-2), ["--exit-code", "0"]);
  // A release that is not a failure gets no reason.
  assert.ok(!releases.at(-1).includes("--launcher-code"));
});

test("a Chief of Staff that ends with no result is one failed Attempt", async () => {
  const w = world();
  const { out, releases } = await run(w, async () => 0);
  assert.equal(out.outcome, "failed");
  assert.match(w.comments[0], /<!-- factory:build-failed v=1 claim=c1 -->/);
  assert.deepEqual(releases.at(-1).slice(-2), ["--exit-code", "1"]);
});

test("a sandbox that fails keeps its exit code, a fired limit included", async () => {
  const w = world();
  const { releases } = await run(w, async () => 3);
  assert.deepEqual(releases.at(-1).slice(-2), ["--exit-code", "3"]);
});

test("done is checked again by the engine after the Chief of Staff exits", async () => {
  const w = world({ ci: "SUCCESS" });
  const { out } = await run(w, async () => {
    await waitFor(w, 1);
    write(w, { kind: "push", bundle: "good.bundle", base: BASE, head: HEAD });
    write(w, { kind: "pr", title: "t", body: "b" });
    await waitFor(w, 3);
    write(w, { kind: "result", result: "done", head: HEAD, regate: "passed" });
    await waitFor(w, 4);
    // The head moves after the result was accepted: it is no longer the verified head.
    w.pull.head = "3".repeat(40);
    return 0;
  });
  assert.equal(out.outcome, "failed");
  assert.match(w.comments[0], /not a verified head/);
});

test("a cancelled Stage writes no note and no release, and tears its Delegations down", async () => {
  const w = world();
  const controller = new AbortController();
  const { out, releases, trace } = await run(
    w,
    async (opts) => {
      await waitFor(w, 1);
      write(w, { kind: "delegate", id: "d1", brief: "x" });
      await waitFor(w, 3);
      controller.abort();
      if (!opts.signal.aborted)
        await new Promise((r) => opts.signal.addEventListener("abort", r, { once: true }));
      return 130;
    },
    { signal: controller.signal },
  );
  assert.equal(out.outcome, "cancelled");
  assert.equal(releases.length, 0);
  assert.equal(w.comments.length, 0);
  // Its Delegations are still the run's children for the record; the Launcher gave no answer.
  assert.deepEqual(
    trace.delegations.map((d) => d.id),
    ["d1"],
  );
  assert.equal(trace.launcherCode, undefined);
});

test("an unreadable Outbox file is refused, never thrown", async () => {
  const w = world();
  await run(w, async () => {
    await waitFor(w, 1);
    w.files.set(`${OUT}/001-x.json`, "{not json");
    await waitFor(w, 3);
    const facts = JSON.parse(w.files.get(`${SNAP}/snapshot.json`));
    assert.equal(facts.refusals[0].kind, "unreadable");
    assert.equal(facts.refusals[0].file, "001-x.json");
    write(w, { kind: "result", result: "failed" });
    return 0;
  });
});

// #682: the release's reason line is told only what the engine knows of the Launcher.
const launcherFlag = (args) => {
  const at = args.indexOf("--launcher-code");
  return at === -1 ? null : args[at + 1];
};

test("a Chief of Staff that ends with no result tells the release the Launcher exited 0", async () => {
  const { releases } = await run(world(), async () => 0);
  assert.equal(launcherFlag(releases.at(-1)), "0");
});

test("a sandbox that fails tells the release its real exit code, a fired limit included", async () => {
  assert.equal(launcherFlag((await run(world(), async () => 1)).releases.at(-1)), "1");
  assert.equal(launcherFlag((await run(world(), async () => 3)).releases.at(-1)), "3");
});

test("a launch that threw gave no code, so the release is told nothing", async () => {
  const { releases } = await run(world(), async () => {
    throw new Error("no runtime");
  });
  assert.equal(launcherFlag(releases.at(-1)), null);
  assert.deepEqual(releases.at(-1).slice(-2), ["--exit-code", "1"]);
});

test("a build with no plan of the engine's never reached the Launcher, and says so", async () => {
  const w = world();
  w.host.readPlan = () => null;
  const { releases } = await run(w, async () => assert.fail("the Launcher must not run"));
  assert.equal(launcherFlag(releases.at(-1)), "none");
});

test("a Stage the Chief of Staff ended as failed is told nothing of the Launcher's code", async () => {
  const w = world();
  const { releases } = await run(w, async () => {
    await waitFor(w, 1);
    write(w, { kind: "result", result: "failed" });
    return 0;
  });
  assert.equal(launcherFlag(releases.at(-1)), null);
});

test("a model key the engine does not hold refuses the build before the Launcher: the release carries it, with no failure note (#687)", async () => {
  const w = world();
  const { out, releases } = await run(
    w,
    async () => {
      throw new Error("the Launcher must not start");
    },
    { env: { UNRELATED_KEY: "x" } },
  );
  assert.equal(out.outcome, "failed");
  assert.equal(w.launches.length, 0);
  assert.equal(w.comments.length, 0, "no build failure note");
  assert.equal(releases.length, 1);
  const args = releases[0];
  assert.equal(args[args.indexOf("--refused") + 1], "credential:claude_code_oauth_token");
  assert.equal(args[args.indexOf("--launcher-code") + 1], "none");
});
