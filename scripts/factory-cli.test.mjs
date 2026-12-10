// `agent-kit factory sweep` through the CLI's `main`, over a fake runner: the
// same module as the dispatcher's bundle, run by hand. Nothing reaches GitHub.
import assert from "node:assert/strict";
import { test } from "node:test";

import { main } from "../cli/src/cli.mjs";

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const NOW = Date.parse("2026-12-02T10:00:00Z");

// A fake runner over a tiny tracker: it answers the calls a sweep makes.
function fakeRunner({ issues = [], variable = "true" } = {}) {
  const calls = [];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args]);
    assert.equal(cmd, "gh", "the sweep may run gh only");
    const joined = args.join(" ");
    if (args[0] === "api" && args[1] === "user") return ok("octocat\n");
    if (joined.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED")) {
      return variable === null
        ? { status: 1, stdout: "", stderr: "HTTP 404" }
        : ok(`${variable}\n`);
    }
    if (args[1] === "graphql") {
      const repository = {};
      const states = [
        "queued",
        "planning",
        "planned",
        "building",
        "reviewing",
        "checking",
        "resolving",
        "ready-to-merge",
        "merged",
        "needs-decision",
      ];
      states.forEach((s, i) => {
        const nodes = issues
          .filter((n) => n.labels.includes(`factory:${s}`))
          .map((n) => ({
            number: n.number,
            title: "t",
            labels: { nodes: n.labels.map((name) => ({ name })) },
            comments: { nodes: [] },
            closedByPullRequestsReferences: { nodes: [] },
          }));
        repository[`s${i}`] = { pageInfo: { hasNextPage: false }, nodes };
      });
      return ok(JSON.stringify({ data: { repository } }));
    }
    if (/comments -X POST/.test(joined)) return ok(JSON.stringify({ id: 77 }));
    if (/comments --paginate/.test(joined)) {
      const body = calls
        .findLast((c) => c.join(" ").includes("comments -X POST"))
        .find((a) => a.startsWith("body="));
      return ok(
        JSON.stringify([
          [
            {
              id: 77,
              user: { login: "octocat" },
              body: body.slice(5),
              created_at: "2026-12-02T10:00:00Z",
            },
          ],
        ]),
      );
    }
    if (/--jq \.default_branch/.test(joined)) return ok("main\n");
    return ok("[]");
  };
  return { runner, calls };
}

async function run(args, io) {
  const out = [];
  const err = [];
  const code = await main(args, {
    cwd: "/tmp",
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    clock: () => NOW,
    nonce: () => "cli1",
    env: {},
    ...io,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

test("factory sweep claims a queued, ready issue as the signed-in login and dispatches the plan Caller", async () => {
  const { runner, calls } = fakeRunner({
    issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"] }],
  });
  const r = await run(["factory", "sweep", "--repo", "o/r"], { runner });
  assert.equal(r.code, 0, r.err + r.out);
  assert.match(r.out, /done: claim #7 plan attempt 1/);
  assert.match(r.out, /done: set-state #7 queued -> planning/);
  assert.match(r.out, /done: start-stage #7 plan attempt 1/);
  assert.equal(calls.filter((c) => c[2] === "graphql").length, 1);
  assert.ok(
    calls.some((c) =>
      c.join(" ").includes("repos/o/r/actions/workflows/factory-plan.yml/dispatches"),
    ),
  );
  assert.ok(calls.some((c) => c.includes("inputs[claim]=cli1")));
});

test("the Kill switch is the environment's value when set, and anything but exactly true writes nothing", async () => {
  for (const value of ["false", "True", ""]) {
    const { runner, calls } = fakeRunner({
      issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"] }],
    });
    const r = await run(["factory", "sweep", "--repo", "o/r"], {
      runner,
      env: { AGENT_KIT_FACTORY_ENABLED: value },
    });
    assert.equal(r.code, 0);
    assert.equal(
      calls.filter((c) => c[2] === "graphql" || c.includes("POST")).length,
      0,
      JSON.stringify(value),
    );
  }
});

test("with no variable and no environment value the Factory is off", async () => {
  const { runner, calls } = fakeRunner({
    variable: null,
    issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"] }],
  });
  const r = await run(["factory", "sweep", "--repo", "o/r"], { runner });
  assert.equal(r.code, 0);
  assert.equal(calls.filter((c) => c.includes("POST") || c[2] === "graphql").length, 0);
  assert.match(r.out, /not exactly `true`/);
});

test("--dry-run prints the actions and writes nothing", async () => {
  const { runner, calls } = fakeRunner({
    issues: [{ number: 7, labels: ["factory:queued", "ready-for-agent"] }],
  });
  const r = await run(["factory", "sweep", "--repo", "o/r", "--dry-run"], { runner });
  assert.equal(r.code, 0);
  assert.match(r.out, /planned: claim #7/);
  assert.equal(calls.filter((c) => c.includes("POST") || c.includes("DELETE")).length, 0);
});

test("factory takes exactly `sweep`, and --repo must be owner/name", async () => {
  const { runner } = fakeRunner();
  assert.equal((await run(["factory"], { runner })).code, 2);
  assert.equal((await run(["factory", "run"], { runner })).code, 2);
  assert.equal((await run(["factory", "sweep", "--repo", "nope"], { runner })).code, 2);
  assert.equal((await run(["doctor", "--dry-run"], { runner })).code, 2);
});

test("the CLI's runner for factory reaches gh and git only", async () => {
  const spawned = [];
  const spawn = (cmd, args) => (spawned.push(cmd), { status: 0, stdout: "", stderr: "" });
  await run(["factory", "sweep", "--repo", "o/r", "--dry-run"], {
    spawn,
    env: { AGENT_KIT_FACTORY_ENABLED: "false", AGENT_KIT_FACTORY_IDENTITY: "x" },
  });
  assert.ok(
    spawned.every((c) => c === "gh" || c === "git"),
    spawned.join(","),
  );
});

// `agent-kit factory report`: reads only, over a fake runner with no Factory issues.
function reportRunner() {
  const calls = [];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args]);
    const joined = args.join(" ");
    if (args[1] === "graphql") {
      return ok(
        JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false }, nodes: [] } } }),
      );
    }
    if (/--jq \.default_branch/.test(joined)) return ok("main\n");
    if (joined.includes("contents/")) return { status: 1, stdout: "", stderr: "HTTP 404" };
    if (joined.includes("actions/variables/")) return ok("true\n");
    return ok("[]");
  };
  return { runner, calls };
}

test("factory report --json prints the report alone and writes nothing", async () => {
  const { runner, calls } = reportRunner();
  const r = await run(["factory", "report", "--repo", "o/r", "--json", "--since", "7d"], {
    runner,
  });
  assert.equal(r.code, 0, r.err);
  const report = JSON.parse(r.out);
  assert.equal(report.schema, "factory-report/1");
  assert.equal(report.window.days, 7);
  assert.equal(report.overall.terminal, 0);
  assert.equal(report.overall.merge_rate, null);
  assert.ok(calls.length > 0);
  assert.ok(calls.every((c) => !c.includes("-X") && !c.includes("--input") && !c.includes("POST")));
});

test("factory report prints text, and --gate adds the shadow-to-on bar", async () => {
  const { runner } = reportRunner();
  const plain = await run(["factory", "report", "--repo", "o/r"], { runner });
  assert.equal(plain.code, 0, plain.err);
  assert.match(plain.out, /Factory report for o\/r: 0 terminal tasks in the last 30 days/);
  assert.doesNotMatch(plain.out, /Shadow-to-on bar/);
  const gate = await run(["factory", "report", "--repo", "o/r", "--gate"], { runner });
  assert.match(gate.out, /Shadow-to-on bar \(20 decisions over 14 days/);
});

test("factory report refuses what it does not take", async () => {
  const { runner } = reportRunner();
  for (const args of [
    ["--dry-run"],
    ["--engine", "workflow"],
    ["--since", "soon"],
    ["--repo", "nope"],
  ]) {
    const r = await run(["factory", "report", ...args], { runner });
    assert.equal(r.code, 2, args.join(" "));
  }
  // And sweep, setup and stop do not take the report's options.
  for (const sub of ["sweep", "setup", "stop"]) {
    for (const flag of [["--json"], ["--gate"], ["--since", "7d"]]) {
      const r = await run(["factory", sub, ...flag], { runner });
      assert.equal(r.code, 2, `${sub} ${flag.join(" ")}`);
      assert.match(r.err, /does not take/);
    }
  }
  const unknown = await run(["factory", "nope"], { runner });
  assert.equal(unknown.code, 2);
  assert.match(unknown.err, /sweep`, `setup`, `report`, `dashboard`, `stop` or `run`/);
});

// `agent-kit factory stop`: a CLI contract over a fake runner that answers only `gh run`.
function stopRunner({ runs = {}, variable = "false" } = {}) {
  const calls = [];
  const cancelled = [];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args]);
    assert.equal(cmd, "gh", "stop may run gh only");
    const joined = args.join(" ");
    if (joined.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED")) return ok(`${variable}\n`);
    if (args[0] === "run" && args[1] === "list") {
      const workflow = args[args.indexOf("--workflow") + 1];
      const status = args[args.indexOf("--status") + 1];
      return ok(
        JSON.stringify((runs[`${workflow}:${status}`] ?? []).map((id) => ({ databaseId: id }))),
      );
    }
    if (args[0] === "run" && args[1] === "cancel") {
      cancelled.push(args[2]);
      return ok();
    }
    throw new Error(`unexpected: ${cmd} ${joined}`);
  };
  return { runner, calls, cancelled };
}

test("factory stop cancels the Factory's runs with gh run cancel and nothing else", async () => {
  const { runner, calls, cancelled } = stopRunner({
    runs: { "factory-build.yml:in_progress": [101], "factory-dispatcher.yml:queued": [100] },
  });
  const r = await run(["factory", "stop", "--repo", "o/r"], { runner });
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(cancelled, ["100", "101"]);
  assert.match(r.out, /agent-kit factory stop/);
  assert.match(r.out, /2 runs cancelled in o\/r/);
  assert.ok(calls.every((c) => c[0] === "gh" && (c[1] === "run" || c[1] === "api")));
  assert.ok(calls.every((c) => !c.includes("-X") && !c.includes("--method")));
  assert.ok(
    calls.filter((c) => c[1] === "api").length <= 1,
    "the one api call reads the Kill switch",
  );
});

test("factory stop with nothing running exits 0, and warns when the Kill switch is still on", async () => {
  const quiet = await run(["factory", "stop", "--repo", "o/r"], { runner: stopRunner().runner });
  assert.equal(quiet.code, 0);
  assert.match(quiet.out, /nothing was running/);
  assert.doesNotMatch(quiet.out, /Kill switch is still on/);
  const on = await run(["factory", "stop", "--repo", "o/r"], {
    runner: stopRunner({ variable: "true" }).runner,
  });
  assert.match(on.out, /Kill switch is still on/);
});

test("factory stop exits 1 when a cancel fails and 2 on a usage error", async () => {
  const failing = (cmd, args) =>
    args[0] === "run" && args[1] === "list"
      ? ok(JSON.stringify([{ databaseId: 5 }]))
      : args[0] === "run"
        ? { status: 1, stdout: "", stderr: "HTTP 403" }
        : ok("false\n");
  const bad = await run(["factory", "stop", "--repo", "o/r"], { runner: failing });
  assert.equal(bad.code, 1);
  assert.match(bad.err, /HTTP 403/);
  for (const args of [["--dry-run"], ["--engine", "workflow"], ["--repo", "nope"], ["--json"]]) {
    const r = await run(["factory", "stop", ...args], { runner: stopRunner().runner });
    assert.equal(r.code, 2, args.join(" "));
  }
  const extra = await run(["factory", "stop", "now"], { runner: stopRunner().runner });
  assert.equal(extra.code, 2);
});

test("factory stop is in the help", async () => {
  const r = await run(["--help"], {});
  assert.match(r.out + r.err, /factory stop: stops the Factory at once/);
  assert.match(r.out + r.err, /Options for factory stop/);
});
