// `agent-kit factory stop`: cancels every queued or running Factory workflow
// run at once, as `gh run cancel` would. Over a fake `gh`; nothing reaches GitHub.
import assert from "node:assert/strict";
import { test } from "node:test";

import { STOP_WORKFLOWS, STOP_STATUSES, runFactoryStop } from "../cli/src/factory/stop/command.mjs";

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

/** A fake gh: `runs` maps `<workflow>:<status>` to run ids; `cancelFails` maps an id to an stderr. */
function fake({ runs = {}, missing = [], cancelFails = {}, variable = "false" } = {}) {
  const calls = [];
  const cancelled = [];
  const gh = (args) => {
    calls.push(args);
    const joined = args.join(" ");
    if (args[0] === "api" && joined.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED")) {
      return variable === null
        ? { status: 1, stdout: "", stderr: "HTTP 404" }
        : ok(`${variable}\n`);
    }
    if (args[0] === "run" && args[1] === "list") {
      const workflow = args[args.indexOf("--workflow") + 1];
      const status = args[args.indexOf("--status") + 1];
      if (missing.includes(workflow)) {
        return { status: 1, stdout: "", stderr: `could not find any workflows named ${workflow}` };
      }
      return ok(
        JSON.stringify((runs[`${workflow}:${status}`] ?? []).map((id) => ({ databaseId: id }))),
      );
    }
    if (args[0] === "run" && args[1] === "cancel") {
      const id = args[2];
      if (cancelFails[id]) return { status: 1, stdout: "", stderr: cancelFails[id] };
      cancelled.push(id);
      return ok();
    }
    throw new Error(`unexpected gh call: ${joined}`);
  };
  return { gh, calls, cancelled };
}

const run = (g, extra = {}) => {
  const out = [];
  const err = [];
  const code = runFactoryStop({
    gh: g.gh,
    repo: "o/r",
    env: {},
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ...extra,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
};

test("it stops the Dispatcher, the eight Stage Callers (the review-respond and ci-repair Callers too) and the merge Caller", () => {
  assert.deepEqual(STOP_WORKFLOWS, [
    "factory-dispatcher.yml",
    "factory-plan.yml",
    "factory-build.yml",
    "factory-review.yml",
    "factory-review-respond.yml",
    "factory-qa.yml",
    "factory-security.yml",
    "factory-resolve.yml",
    "factory-ci-repair.yml",
    "factory-merge.yml",
  ]);
  assert.ok(STOP_STATUSES.includes("queued") && STOP_STATUSES.includes("in_progress"));
});

test("it cancels a queued and a running factory-review-respond run, after the Dispatcher's", () => {
  const g = fake({
    runs: {
      "factory-dispatcher.yml:in_progress": [11],
      "factory-review-respond.yml:in_progress": [44],
      "factory-review-respond.yml:queued": [55],
    },
  });
  const r = run(g);
  assert.equal(r.code, 0, r.err);
  assert.equal(g.cancelled[0], "11", "the Dispatcher first");
  assert.deepEqual([...g.cancelled].sort(), ["11", "44", "55"]);
});

test("it cancels each queued and running run, Dispatcher first, with gh run cancel", () => {
  const g = fake({
    runs: {
      "factory-dispatcher.yml:in_progress": [11],
      "factory-build.yml:in_progress": [22],
      "factory-plan.yml:queued": [33],
    },
  });
  const r = run(g);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(g.cancelled, ["11", "33", "22"], "dispatcher, then Stages in Caller order");
  assert.match(r.out, /cancelled factory-build\.yml run 22/);
  assert.match(r.out, /3 runs cancelled/);
  for (const call of g.calls) {
    assert.ok(!call.includes("-X") && !call.includes("--method"), "no write through gh api");
  }
  assert.ok(
    g.calls.every((c) => (c.includes("--repo") ? c[c.indexOf("--repo") + 1] === "o/r" : true)),
  );
});

test("nothing running is stopped, and says so", () => {
  const g = fake();
  const r = run(g);
  assert.equal(r.code, 0);
  assert.deepEqual(g.cancelled, []);
  assert.match(r.out, /nothing was running/);
});

test("a workflow the repository does not have is skipped", () => {
  const g = fake({
    missing: ["factory-qa.yml", "factory-security.yml", "factory-merge.yml"],
    runs: { "factory-plan.yml:queued": [5] },
  });
  const r = run(g);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(g.cancelled, ["5"]);
});

test("a run that ended meanwhile is not an error, any other failed cancel is, and the rest still go", () => {
  const g = fake({
    runs: { "factory-plan.yml:queued": [1, 2, 3] },
    cancelFails: {
      1: "HTTP 409: Cannot cancel a workflow run that is completed.",
      2: "HTTP 403: Resource not accessible by integration",
    },
  });
  const r = run(g);
  assert.equal(r.code, 1);
  assert.deepEqual(g.cancelled, ["3"]);
  assert.match(r.err, /run 2.*403/s);
  assert.doesNotMatch(r.err, /run 1\b/);
});

test("a listing that fails for another reason is an error", () => {
  const gh = (args) =>
    args[1] === "list" ? { status: 1, stdout: "", stderr: "HTTP 500" } : ok("false\n");
  const r = run({ gh });
  assert.equal(r.code, 1);
  assert.match(r.err, /HTTP 500/);
});

test("it says so when the Kill switch is still exactly true, and not otherwise", () => {
  const on = run(fake({ variable: "true" }));
  assert.match(on.out, /Kill switch is still on/);
  assert.match(on.out, /AGENT_KIT_FACTORY_ENABLED/);
  for (const value of ["false", "", "TRUE", null]) {
    assert.doesNotMatch(run(fake({ variable: value })).out, /still on/, String(value));
  }
  const env = run(fake({ variable: "false" }), { env: { AGENT_KIT_FACTORY_ENABLED: "true" } });
  assert.match(env.out, /still on/, "the environment is read first, as the sweep does");
});

test("it never sets the Kill switch or touches a label", () => {
  const g = fake({ runs: { "factory-build.yml:in_progress": [9] }, variable: "true" });
  run(g);
  assert.ok(
    !g.calls.some((c) => c[0] === "variable" || c.includes("issue") || c.includes("PATCH")),
  );
});

test("a 404 that is not a missing workflow is an error, not 'nothing running'", () => {
  const gh = (args) =>
    args[1] === "list" ? { status: 1, stdout: "", stderr: "HTTP 404: Not Found" } : ok("false\n");
  const r = run({ gh });
  assert.equal(r.code, 1);
  assert.match(r.err, /HTTP 404/);
  assert.doesNotMatch(r.out, /nothing was running/);
});

test("an engine running on this machine is asked to drain; one on another host is left alone", () => {
  for (const [host, signalled] of [
    ["alpha", [4242]],
    ["beta", []],
  ]) {
    const sent = [];
    const out = [];
    const code = runFactoryStop({
      gh: fake().gh,
      repo: "o/r",
      env: {},
      local: {
        holder: (slug) => (slug === "o/r" ? { pid: 4242, host } : null),
        host: "alpha",
        kill: (pid) => sent.push(pid),
      },
      out: (l) => out.push(l),
      err: () => {},
    });
    assert.equal(code, 0);
    assert.deepEqual(sent, signalled);
    assert.equal(
      out.some((l) => /asked the engine on this machine \(process 4242\) to drain/.test(l)),
      signalled.length === 1,
    );
  }
});

test("a signal that cannot be sent is a failed stop", () => {
  const err = [];
  const code = runFactoryStop({
    gh: fake().gh,
    repo: "o/r",
    env: {},
    local: {
      holder: () => ({ pid: 1, host: "alpha" }),
      host: "alpha",
      kill: () => {
        throw new Error("EPERM");
      },
    },
    out: () => {},
    err: (l) => err.push(l),
  });
  assert.equal(code, 1);
  assert.match(err.join("\n"), /could not signal process 1/);
});
