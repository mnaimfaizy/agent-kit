// The Factory dashboard (#718, part of #705): the read, the model, the page and the local
// server, over fixtures and a fake `gh`. Nothing reaches GitHub; every server binds port 0 on
// 127.0.0.1 and is closed.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { main as runCli } from "../cli/src/cli.mjs";
import {
  parseInterval,
  parsePort,
  runFactoryDashboard,
  DEFAULT_INTERVAL_MS,
} from "../cli/src/factory/dashboard/command.mjs";
import { dashboardOf } from "../cli/src/factory/dashboard/model.mjs";
import { renderPage } from "../cli/src/factory/dashboard/page.mjs";
import { readModel } from "../cli/src/factory/dashboard/read.mjs";
import { runOfClaim, runsPath } from "../cli/src/factory/dashboard/actions-run.mjs";
import { startDashboardServer } from "../cli/src/factory/dashboard/server.mjs";
import { typicalUseOf } from "../cli/src/factory/dashboard/typical-use.mjs";
import { createWorkflowEngine, isClaimRun } from "../cli/src/factory/engine/workflow-engine.mjs";
import { DEFAULT_STAGE_LIMITS } from "../cli/src/factory/limits/limits.mjs";
import { admissionOf, budgetOf } from "../cli/src/factory/sweep/sweep-core.mjs";

const BOT = "github-actions[bot]";
const NOW = Date.parse("2026-12-02T10:00:00Z");
const HEAD = "c".repeat(40);
const TOKEN = "github_pat_SECRET_dashboard_token_123";

const claimBody = ({
  nonce,
  stage = "build",
  attempt = 1,
  run = "900",
  expires = "2026-12-02T12:00:00Z",
  engine = "workflow",
}) =>
  `<!-- factory:claim v=1 engine=${engine} claim=${nonce} stage=${stage} attempt=${attempt} run=${run} expires=${expires} -->`;
const comment = (id, body, createdAt, author = BOT) => ({ id, author, body, createdAt });
const leaseBody = `<!-- factory:engine v=1 id=abc host=laptop expires=2026-12-02T10:09:00Z -->`;

const issues = () => [
  {
    number: 7,
    title: "Fresh build",
    labels: ["factory:building"],
    comments: [comment(1, claimBody({ nonce: "n7", run: "901" }), "2026-12-02T09:50:00Z")],
  },
  {
    // claimed three hours ago: past the default Stage minutes, so overdue
    number: 8,
    title: "Stuck build <b>x</b>",
    labels: ["factory:building"],
    comments: [
      comment(
        1,
        claimBody({ nonce: "n8", expires: "2026-12-02T12:00:00Z" }),
        "2026-12-02T06:00:00Z",
      ),
    ],
  },
  {
    number: 9,
    title: "Orchestrate plan",
    labels: ["factory:planning"],
    comments: [
      comment(
        1,
        claimBody({ nonce: "o9", stage: "plan", engine: "orchestrate" }),
        "2026-12-02T09:55:00Z",
        "maintainer",
      ),
    ],
  },
  {
    number: 5,
    title: "Checking",
    labels: ["factory:checking"],
    comments: [
      comment(
        1,
        `${claimBody({ nonce: "n5" }).replace(" -->", " released=done -->")}`,
        "2026-12-02T08:00:00Z",
      ),
    ],
    pulls: [{ number: 50, state: "OPEN", branch: "factory/5/attempt-1", head: HEAD }],
  },
];

const fakeTracker = (overrides = {}) => ({
  readState: () => ({ issues: issues() }),
  readHeadStatuses: () => ({
    [HEAD]: [
      { context: "factory/qa", state: "pending", creator: BOT, createdAt: "2026-12-02T09:59:00Z" },
    ],
  }),
  defaultBranch: () => "main",
  readFile: () => null,
  readControl: () => ({
    number: 3,
    comments: [{ id: 1, author: "maintainer", body: leaseBody, createdAt: "2026-12-02T09:00:00Z" }],
  }),
  ...overrides,
});

const runs = [
  {
    id: 1,
    display_title: "Build #8 claim=n8",
    status: "in_progress",
    conclusion: null,
    html_url: "https://github.com/o/r/actions/runs/1",
  },
  {
    id: 2,
    display_title: "Build #7 claim=n7",
    status: "queued",
    conclusion: null,
    html_url: "https://github.com/o/r/actions/runs/2",
  },
  {
    id: 3,
    display_title: "Build #7 claim=n77",
    status: "completed",
    conclusion: "success",
    html_url: "https://example.com/not-github",
  },
];

const fakeGh =
  ({
    log = [],
    killSwitch = "true",
    killStatus = 0,
    killStderr = "",
    runsStatus = 0,
    override,
  } = {}) =>
  (args) => {
    log.push(args);
    const path = args.join(" ");
    if (path.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED"))
      return killStatus === 0
        ? { status: 0, stdout: `${killSwitch}\n`, stderr: "" }
        : { status: killStatus, stdout: "", stderr: killStderr };
    if (path.includes("actions/variables/AGENT_KIT_FACTORY_DAILY_TOKENS")) {
      return override === undefined
        ? { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" }
        : override === "unreadable"
          ? { status: 1, stdout: "", stderr: "HTTP 403: Resource not accessible" }
          : { status: 0, stdout: JSON.stringify({ value: override }), stderr: "" };
    }
    if (path.includes("/actions/workflows/")) {
      return runsStatus === 0
        ? { status: 0, stdout: JSON.stringify({ workflow_runs: runs }), stderr: "" }
        : { status: 1, stdout: "", stderr: "HTTP 403: Resource not accessible" };
    }
    if (path.startsWith("api user")) return { status: 0, stdout: "maintainer\n", stderr: "" };
    return { status: 1, stdout: "", stderr: `unexpected: ${path}` };
  };

const model = (tracker = fakeTracker(), gh = fakeGh()) =>
  readModel({ gh, repo: "o/r", env: {}, clock: () => NOW, tracker });
const running = (m) => m.repos["o/r"].panels.running;

test("the model is keyed by repository and holds the panel under its own key", () => {
  const m = model();
  assert.equal(m.schema, "factory-dashboard/1");
  assert.deepEqual(Object.keys(m.repos), ["o/r"]);
  assert.deepEqual(Object.keys(m.repos["o/r"].panels).sort(), [
    "budget",
    "feed",
    "running",
    "specs",
  ]);
});

test("each live Claim shows task, Stage, Attempt, engine, claimed at and expires at, from liveClaimsOf", () => {
  const claims = running(model()).claims;
  assert.deepEqual(
    claims.map((c) => [c.issue, c.stage, c.attempt, c.engine]),
    [
      [7, "build", 1, "workflow"],
      [8, "build", 1, "workflow"],
      [9, "plan", 1, "orchestrate"],
    ],
  );
  const first = claims[0];
  assert.equal(first.claimedAt, "2026-12-02T09:50:00Z");
  assert.equal(first.expiresAt, "2026-12-02T12:00:00Z");
  assert.equal(first.title, "Fresh build");
});

test("an overdue Claim is marked, a fresh one is not", () => {
  const claims = running(model()).claims;
  assert.deepEqual(
    claims.map((c) => c.overdue),
    [false, true, false],
  );
});

test("a pending Stage check on a checking task is listed", () => {
  const { checks } = running(model());
  assert.equal(checks.length, 1);
  assert.deepEqual([checks[0].issue, checks[0].stage, checks[0].head], [5, "qa", HEAD]);
});

test("the Orchestrate engine shows the Engine lease, the Workflow engine the Kill switch", () => {
  const r = running(model());
  assert.equal(r.orchestrate.lease.host, "laptop");
  assert.equal(r.workflow.killSwitch, "true");
  assert.equal(
    running(model(fakeTracker(), fakeGh({ killSwitch: "false" }))).workflow.killSwitch,
    "false",
  );
  // a lease written by someone else is not the engine's
  const planted = fakeTracker({
    readControl: () => ({
      number: 3,
      comments: [{ id: 1, author: "mallory", body: leaseBody, createdAt: "2026-12-02T09:00:00Z" }],
    }),
  });
  assert.equal(running(model(planted)).orchestrate.lease, null);
});

test("on the Workflow engine a Claim shows its Stage's Actions run, found by the exact claim suffix", () => {
  const [seven, eight, orchestrate] = running(model()).claims;
  assert.deepEqual(seven.actionsRun, {
    id: 2,
    status: "queued",
    conclusion: null,
    url: "https://github.com/o/r/actions/runs/2",
  });
  assert.equal(eight.actionsRun.status, "in_progress");
  assert.equal("actionsRun" in orchestrate, false);
});

test("a run whose title only starts the nonce is not the Claim's run, and a non-GitHub link is dropped", () => {
  assert.equal(runOfClaim(runs, "n"), null);
  assert.equal(runOfClaim(runs, "n77").url, null);
  assert.equal(
    runsPath("o/r", "build"),
    "repos/o/r/actions/workflows/factory-build.yml/runs?per_page=100",
  );
  assert.throws(() => runsPath("o/r", "../x"));
});

test("a hyphenated Stage name finds its Caller's runs, and only lowercase words joined by single hyphens do", () => {
  assert.equal(
    runsPath("o/r", "review-respond"),
    "repos/o/r/actions/workflows/factory-review-respond.yml/runs?per_page=100",
  );
  for (const stage of [
    "review--respond",
    "-review",
    "review-",
    "Review-respond",
    "review_respond",
  ]) {
    assert.throws(() => runsPath("o/r", stage), /not a Stage name/, stage);
  }
});

test("the matcher is the one cancelStage() uses", () => {
  const cancelled = [];
  const engine = createWorkflowEngine({
    gh: (args) => {
      const path = args.join(" ");
      if (path.includes("/cancel")) {
        cancelled.push(Number(/runs\/(\d+)\/cancel/.exec(path)[1]));
        return { status: 0, stdout: "", stderr: "" };
      }
      return {
        status: 0,
        stdout: JSON.stringify({ workflow_runs: path.includes("queued") ? runs : [] }),
        stderr: "",
      };
    },
    repo: "o/r",
    ref: () => "main",
  });
  for (const claim of ["n7", "n77", "n", "gone"]) {
    cancelled.length = 0;
    engine.cancelStage({ stage: "build", claim });
    assert.deepEqual(
      cancelled,
      runs.filter((r) => isClaimRun(r, claim)).map((r) => r.id),
      claim,
    );
  }
});

test("an unreadable Actions listing is noted on the Claim, and the rest still shows", () => {
  const m = model(fakeTracker(), fakeGh({ runsStatus: 1 }));
  const [seven] = running(m).claims;
  assert.match(seven.actionsRun.unread, /Actions: read/);
  assert.equal(running(m).claims.length, 3);
});

test("a Kill switch variable that is not set (404) shows as off, with no warning", () => {
  const gh = fakeGh({ killStatus: 1, killStderr: "gh: Not Found (HTTP 404)" });
  const r = model(fakeTracker(), gh).repos["o/r"];
  assert.equal(r.panels.running.workflow.killSwitch, "false");
  assert.equal(r.warnings.filter((w) => /Kill switch/.test(w)).length, 0);
});

test("a Kill switch variable that cannot be read for another reason keeps the warning", () => {
  const gh = fakeGh({ killStatus: 1, killStderr: "HTTP 403: Resource not accessible" });
  const r = model(fakeTracker(), gh).repos["o/r"];
  assert.notEqual(r.panels.running.workflow.killSwitch, "false");
  assert.equal(r.warnings.filter((w) => /Kill switch/.test(w)).length, 1);
});

test("a smaller read that fails is a warning, not a failed read", () => {
  const tracker = fakeTracker({
    readControl: () => {
      throw new Error("boom");
    },
    readFile: () => {
      throw new Error("no contents");
    },
    readHeadStatuses: () => {
      throw new Error("no statuses");
    },
  });
  const r = model(tracker).repos["o/r"];
  assert.equal(r.panels.running.orchestrate.lease, null);
  assert.equal(r.warnings.length, 3);
});

test("a failed tracker read throws, and nothing is posted: every gh call is a read", () => {
  assert.throws(
    () =>
      model(
        fakeTracker({
          readState: () => {
            throw new Error("rate limited");
          },
        }),
      ),
    /rate limited/,
  );
  const log = [];
  model(fakeTracker(), fakeGh({ log }));
  for (const args of log)
    assert.ok(
      !args.includes("-X") && !args.includes("POST") && !args.includes("--method"),
      args.join(" "),
    );
});

test("dashboardOf is pure over a plain read, with nothing running", () => {
  const m = dashboardOf(
    {
      issues: [],
      killSwitch: null,
      control: null,
      identities: { workflow: BOT, orchestrate: null },
    },
    { repo: "o/r", now: NOW },
  );
  assert.deepEqual(running(m).claims, []);
  assert.equal(running(m).orchestrate.lease, null);
});

test("the page shows the panel's data, escapes titles into text, and has no write control", () => {
  const html = renderPage({ state: { model: model(), stale: false, error: null }, mode: "once" });
  assert.match(html, /What's running now/);
  assert.ok(!html.includes("<b>x</b>"), "a title is never markup");
  assert.ok(html.includes("Stuck build \\u003cb>x\\u003c/b>"));
  assert.ok(!/<form|<button|<input|method="post"/i.test(html));
  assert.ok(
    !/https?:\/\/(?!github\.com)/.test(html.replace(/http:\/\/www\.w3\.org/g, "")),
    "no external file",
  );
  assert.ok(!html.includes("<script src"));
});

test("the page's client script parses in both modes, so a browser draws it", () => {
  for (const mode of ["once", "live"]) {
    const html = renderPage({ state: { model: model(), stale: false, error: null }, mode });
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
    assert.doesNotThrow(() => new Function(script), mode);
    assert.match(
      script,
      /\/\^https:\\\/\\\/github\\\.com\\\/\//,
      "the link check keeps its escapes",
    );
  }
});

test("--interval is parsed, and the default is two minutes", () => {
  assert.equal(DEFAULT_INTERVAL_MS, 120_000);
  assert.equal(parseInterval(undefined), 120_000);
  assert.equal(parseInterval("2m"), 120_000);
  assert.equal(parseInterval("90s"), 90_000);
  assert.equal(parseInterval("5s"), null);
  assert.equal(parseInterval("soon"), null);
  assert.equal(parsePort("0"), 0);
  assert.equal(parsePort("70000"), null);
});

const request = (port, { method = "GET", path = "/", host } = {}) =>
  new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path, headers: host ? { host } : {} },
      (res) => {
        let body = "";
        res.on("data", (d) => (body += d));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });

const withServer = async (deps, fn) => {
  const server = await startDashboardServer({ port: 0, intervalMs: 60_000, ...deps });
  try {
    await fn(server);
  } finally {
    await server.close();
  }
};

test("the server binds 127.0.0.1 only, answers GET and HEAD only, and sends no CORS header", async () => {
  await withServer({ read: () => model() }, async (server) => {
    const bound = server.address?.() ?? null;
    assert.equal(bound, null);
    assert.ok(server.url.startsWith("http://127.0.0.1:"));
    const get = await request(server.port);
    assert.equal(get.status, 200);
    assert.match(get.headers["content-type"], /text\/html/);
    assert.match(get.body, /Factory dashboard/);
    const head = await request(server.port, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.body, "");
    for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
      const r = await request(server.port, { method });
      assert.equal(r.status, 405, method);
      assert.equal(r.headers.allow, "GET, HEAD");
    }
    for (const r of [get, head, await request(server.port, { path: "/state.json" })]) {
      assert.ok(!Object.keys(r.headers).some((h) => h.startsWith("access-control-")));
    }
    assert.equal((await request(server.port, { path: "/nope" })).status, 404);
    // a name pointed at 127.0.0.1 from another origin carries its own Host
    assert.equal((await request(server.port, { host: "evil.example" })).status, 421);
  });
});

test("the bind address is the loopback and no other interface", async () => {
  const net = await import("node:net");
  await withServer({ read: () => model() }, async (server) => {
    const other = Object.values((await import("node:os")).networkInterfaces())
      .flat()
      .find((i) => i && !i.internal && i.family === "IPv4");
    if (other) {
      const refused = await new Promise((resolve) => {
        const s = net.connect({ host: other.address, port: server.port });
        s.once("connect", () => (s.destroy(), resolve(false)));
        s.once("error", () => resolve(true));
      });
      assert.ok(refused, "not reachable on a LAN address");
    }
  });
});

test("it polls on the interval it was given, one read at a time, and pushes each change over SSE", async () => {
  let n = 0;
  let inFlight = 0;
  let overlapped = false;
  const read = async () => {
    inFlight += 1;
    if (inFlight > 1) overlapped = true;
    await new Promise((r) => setTimeout(r, 15));
    inFlight -= 1;
    n += 1;
    return { n };
  };
  await withServer({ read, intervalMs: 30 }, async (server) => {
    const seen = await new Promise((resolve, reject) => {
      const frames = [];
      const req = http.get({ host: "127.0.0.1", port: server.port, path: "/events" }, (res) => {
        assert.match(res.headers["content-type"], /text\/event-stream/);
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          for (const m of chunk.matchAll(/^data: (.*)$/gm)) frames.push(JSON.parse(m[1]));
          if (frames.length >= 3) (req.destroy(), resolve(frames));
        });
      });
      req.on("error", (e) => (frames.length >= 3 ? resolve(frames) : reject(e)));
    });
    assert.ok(seen.length >= 3);
    assert.ok(seen[seen.length - 1].model.n > seen[0].model.n, "later frames carry later reads");
    assert.equal(overlapped, false);
  });
});

test("a failed read shows as stale data with the error, and the server keeps polling", async () => {
  let n = 0;
  const read = () => {
    n += 1;
    if (n === 2) throw new Error(`gh failed with ${TOKEN}`);
    return { n };
  };
  await withServer(
    { read, intervalMs: 20, redact: (t) => t.split(TOKEN).join("[token]") },
    async (server) => {
      const deadline = Date.now() + 2000;
      while (Date.now() < deadline && n < 4) await new Promise((r) => setTimeout(r, 10));
      assert.ok(n >= 4, "it kept polling after the failure");
    },
  );
  // the stale state itself
  let calls = 0;
  await withServer(
    {
      read: () => {
        calls += 1;
        if (calls === 1) return { ok: 1 };
        throw new Error("rate limited");
      },
      intervalMs: 60_000,
    },
    async (server) => {
      await server.refresh();
      const state = JSON.parse((await request(server.port, { path: "/state.json" })).body);
      assert.equal(state.stale, true);
      assert.equal(state.error, "rate limited");
      assert.deepEqual(state.model, { ok: 1 }, "the last good read stays");
      const page = (await request(server.port)).body;
      assert.match(page, /rate limited/);
    },
  );
});

test("the token reaches gh through the environment only, never the engine's, and never a response", async () => {
  const seen = [];
  const runner = (cmd, args, opts) => {
    seen.push({ cmd, args, env: opts?.env });
    return fakeGh()(args);
  };
  const log = [];
  const dir = mkdtempSync(join(tmpdir(), "dash-"));
  const code = await runFactoryDashboard({
    runner: (cmd, args, opts) => {
      seen.push({ cmd, args, env: opts.env });
      return { status: 1, stdout: "", stderr: `bad credentials ${TOKEN}` };
    },
    env: {
      AGENT_KIT_DASHBOARD_TOKEN: TOKEN,
      GH_TOKEN: "ENGINE_TOKEN",
      GITHUB_TOKEN: "ENGINE_TOKEN",
    },
    repo: "o/r",
    once: true,
    cwd: dir,
    out: (l) => log.push(l),
    err: (l) => log.push(l),
  });
  assert.equal(code, 1);
  assert.ok(seen.length > 0);
  for (const s of seen) {
    assert.equal(s.env.GH_TOKEN, TOKEN);
    assert.equal(s.env.GITHUB_TOKEN, "");
    assert.ok(!s.args.join(" ").includes(TOKEN));
  }
  assert.ok(!log.join("\n").includes(TOKEN), "not in an error line");
  assert.ok(!log.join("\n").includes("ENGINE_TOKEN"));
  void runner;
  // with no dashboard token, the user's own gh login: the engine's variables are blanked
  const own = [];
  await runFactoryDashboard({
    runner: (cmd, args, opts) => (own.push(opts.env), { status: 1, stdout: "", stderr: "x" }),
    env: { GH_TOKEN: "ENGINE_TOKEN" },
    repo: "o/r",
    once: true,
    cwd: dir,
    out: () => {},
    err: () => {},
  });
  assert.equal(own[0].GH_TOKEN, "");
});

test("a response and an event never carry the token, and the server takes none from a request", async () => {
  await withServer({ read: () => model() }, async (server) => {
    const res = await new Promise((resolve) => {
      const req = http.request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: `/?token=${TOKEN}`,
          headers: { authorization: `Bearer ${TOKEN}`, "x-token": TOKEN },
        },
        (r) => {
          let body = "";
          r.on("data", (d) => (body += d));
          r.on("end", () => resolve({ body, headers: r.headers }));
        },
      );
      req.end();
    });
    assert.ok(!res.body.includes(TOKEN));
    assert.ok(!JSON.stringify(res.headers).includes(TOKEN));
    const state = (await request(server.port, { path: "/state.json" })).body;
    assert.ok(!state.includes(TOKEN));
  });
});

test("--once reads once, writes one self-contained HTML file and exits 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dash-"));
  let reads = 0;
  const tracker = fakeTracker({
    readState: () => {
      reads += 1;
      return { issues: issues() };
    },
  });
  const out = [];
  const code = await runFactoryDashboard({
    runner: (cmd, args) => fakeGh()(args),
    env: {},
    repo: "o/r",
    once: true,
    cwd: dir,
    clock: () => NOW,
    tracker,
    out: (l) => out.push(l),
    err: (l) => out.push(l),
  });
  assert.equal(code, 0);
  assert.equal(reads, 1);
  const file = join(dir, "factory-dashboard.html");
  assert.deepEqual(out, [`wrote ${file}`]);
  const html = readFileSync(file, "utf8");
  assert.match(html, /^<!doctype html>/);
  assert.ok(html.includes('data-mode="once"'));
  assert.match(html, /"killSwitch":"true"/);
  assert.ok(!/<script src|<link /.test(html), "no external file");
});

test("the command line: help lists factory dashboard beside factory report, and the flags are checked", async () => {
  const run = async (argv, extra = {}) => {
    const out = [];
    const err = [];
    const code = await runCli(argv, {
      cwd: tmpdir(),
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      ...extra,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  const help = await run(["--help"]);
  assert.match(help.out, /factory dashboard/);
  assert.match(help.out, /Options for factory dashboard/);
  assert.match(help.out, /--port <n>/);
  assert.match(help.out, /--interval/);
  assert.ok(help.out.indexOf("factory report") < help.out.indexOf("factory dashboard"));
  assert.equal((await run(["factory", "report", "--port", "1"])).code, 2);
  assert.equal((await run(["factory", "sweep", "--interval", "2m"])).code, 2);
  assert.equal((await run(["factory", "dashboard", "--interval", "1s", "--repo", "o/r"])).code, 2);
  assert.equal((await run(["factory", "dashboard", "--port", "x", "--repo", "o/r"])).code, 2);
  assert.equal((await run(["factory", "dashboard", "--engine", "workflow"])).code, 2);
  assert.equal((await run(["factory", "dashboard", "--drain", "1m"])).code, 2);
});

test("a token that a smaller read's error echoes is scrubbed from every output", async () => {
  const tracker = fakeTracker({
    readControl: () => {
      throw new Error(`denied for ${TOKEN}`);
    },
  });
  const redact = (t) => t.split(TOKEN).join("[token]");
  await withServer({ read: () => model(tracker), redact }, async (server) => {
    for (const path of ["/", "/state.json"]) {
      const body = (await request(server.port, { path })).body;
      assert.ok(!body.includes(TOKEN), path);
      assert.ok(body.includes("[token]"), path);
    }
  });
  const dir = mkdtempSync(join(tmpdir(), "dash-"));
  await runFactoryDashboard({
    runner: (cmd, args) => fakeGh()(args),
    env: { AGENT_KIT_DASHBOARD_TOKEN: TOKEN },
    repo: "o/r",
    once: true,
    cwd: dir,
    clock: () => NOW,
    tracker,
    out: () => {},
    err: () => {},
  });
  assert.ok(!readFileSync(join(dir, "factory-dashboard.html"), "utf8").includes(TOKEN));
});

test("--interval reaches the running server, and the default is two minutes", async () => {
  for (const [interval, said] of [
    ["90s", "reads every 90s"],
    [undefined, "reads every 120s"],
  ]) {
    const out = [];
    const stop = new AbortController();
    const done = runFactoryDashboard({
      runner: (cmd, args) => fakeGh()(args),
      env: {},
      repo: "o/r",
      port: "0",
      interval,
      clock: () => NOW,
      tracker: fakeTracker(),
      signal: stop.signal,
      out: (l) => out.push(l),
      err: (l) => out.push(l),
    });
    const deadline = Date.now() + 2000;
    while (!out.length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    stop.abort();
    assert.equal(await done, 0);
    assert.match(out[0], /http:\/\/127\.0\.0\.1:\d+\//);
    assert.ok(out[0].includes(said), out[0]);
  }
});

// ---- #719: Today against the Daily cap ----
const CAP = 30_000_000;
const configWith = (cap = CAP) => JSON.stringify({ budget: { daily_tokens: cap } });
const releaseComment = (issue, claim, stage, tokens) => ({
  issue,
  author: BOT,
  body: `<!-- factory:release v=1 claim=${claim} stage=${stage} attempt=1 outcome=done tokens=${tokens} -->`,
  createdAt: "2026-12-02T08:00:00Z",
});
const budgetTracker = ({ cap = CAP, spend, calls = [] } = {}) =>
  fakeTracker({
    readFile: () => configWith(cap),
    readReleases: (since, opts) => {
      calls.push({ since, opts });
      if (spend instanceof Error) throw spend;
      return spend ?? [releaseComment(4, "x4", "plan", 300)];
    },
  });
const panelOf = (m) => m.repos["o/r"].panels.budget;
const engineOf = (m, name) => panelOf(m).engines.find((e) => e.engine === name);

test("the panel's spent, reserved and cap are budgetOf()'s for the same input", () => {
  const tracker = budgetTracker();
  const m = model(tracker);
  const read = {
    issues: issues(),
    statuses: {
      [HEAD]: [
        {
          context: "factory/qa",
          state: "pending",
          creator: BOT,
          createdAt: "2026-12-02T09:59:00Z",
        },
      ],
    },
    spend: { comments: tracker.readReleases("x", {}) },
  };
  for (const [name, identity] of [
    ["workflow", BOT],
    ["orchestrate", "maintainer"],
  ]) {
    const want = budgetOf({
      read,
      config: { budget: { notify: [], daily_tokens: CAP } },
      engine: { name, identity },
      now: NOW,
    });
    const got = engineOf(m, name);
    assert.equal(got.spent, want.spent);
    assert.equal(got.reserved, want.reservedTotal);
    assert.equal(got.cap, want.cap);
    assert.equal(got.source, want.source);
  }
  assert.equal(
    engineOf(m, "workflow").spent,
    8_000_300,
    "300 released, plus a Claim with no release at its full cap",
  );
  assert.equal(engineOf(m, "workflow").reserved, 18_000_000);
  assert.equal(
    engineOf(m, "workflow").free,
    30_000_000 - 8_000_300 - 18_000_000,
    "free: what is left",
  );
});

test("each running Stage lists the task and Stage that holds it, and what it holds", () => {
  const w = engineOf(model(budgetTracker()), "workflow");
  assert.deepEqual(
    w.running.map((r) => [r.issue, r.title, r.stage, r.held]),
    [
      [5, "Checking", "security", 2_000_000],
      [7, "Fresh build", "build", 8_000_000],
      [8, "Stuck build <b>x</b>", "build", 8_000_000],
    ],
  );
  assert.equal(
    w.reserved,
    w.running.reduce((a, r) => a + r.held, 0),
  );
  assert.equal("reservations" in w, false, "the ledger replaces the reservations list");
});

// The run ledger: the day's finished runs, laid out from budgetOf()'s own `finished`.
const usageComment = (issue, claim, stage, tokens, split, extra = {}) => ({
  ...releaseComment(issue, claim, stage, tokens),
  body: [
    `<!-- factory:release v=1 claim=${claim} stage=${stage} attempt=1 outcome=done tokens=${tokens} -->`,
    `<!-- factory:usage v=1 input=${split[0]} cache_write=${split[1]} cache_read=${split[2]} output=${split[3]} model=claude-sonnet-5-5 credential=api-key -->`,
    `Factory release: ${stage} stage, attempt 1, outcome done, ${tokens} tokens.`,
  ].join("\n"),
  ...extra,
});
const ledgerSpend = () => [
  usageComment(1, "c1", "plan", 100, [10, 20, 60, 10], { createdAt: "2026-12-02T06:00:00Z" }),
  releaseComment(2, "c2", "build", 300),
  usageComment(3, "c3", "review", 50, [10, 10, 20, 10], { createdAt: "2026-12-02T07:00:00Z" }),
  usageComment(4, "c4", "plan", 200, [1, 2, 3, 4], { updatedAt: "2026-12-02T09:00:00Z" }),
  releaseComment(6, "c6", "security", "unknown"),
  releaseComment(9, "c9", "qa", 0),
];

test("the ledger lists each finished run with its split, and the kinds and no-split add up to spent", () => {
  const w = engineOf(model(budgetTracker({ spend: ledgerSpend() })), "workflow");
  const by = Object.fromEntries(w.runs.filter((r) => r.issue !== 5).map((r) => [r.issue, r]));
  assert.deepEqual(by[1].split, { input: 10, cacheWrite: 20, cacheRead: 60, output: 10 });
  assert.deepEqual(
    [by[1].model, by[1].credential, by[1].total, by[1].note],
    ["claude-sonnet-5-5", "api-key", 100, null],
  );
  assert.equal(by[1].endedAt, "2026-12-02T06:00:00Z");
  assert.equal(by[1].status, "done");
  assert.deepEqual(w.kinds, { input: 20, cacheWrite: 30, cacheRead: 80, output: 20 });
  assert.equal(
    w.spent,
    100 +
      300 +
      50 +
      DEFAULT_STAGE_LIMITS.plan.tokens +
      DEFAULT_STAGE_LIMITS.security.tokens +
      8_000_000,
    "the edited plan and the unknown security run at their caps, the unreleased build at its cap",
  );
  assert.equal(
    Object.values(w.kinds).reduce((a, n) => a + n, 0) + w.noSplit,
    w.spent,
    "the kinds and the no-split part add up to spent",
  );
  assert.equal(by[1].title, null, "an issue the read does not hold has no title");
  assert.deepEqual(
    w.runs.map((r) => r.issue),
    [2, 4, 6, 9, 3, 1, 5],
    "newest first, a run with no release comment last",
  );
});

test("an older Caller's release shows its total with no split, and the total is unchanged", () => {
  const w = engineOf(model(budgetTracker({ spend: ledgerSpend() })), "workflow");
  const old = w.runs.find((r) => r.issue === 2);
  assert.deepEqual([old.total, old.split, old.model, old.note], [300, null, null, "no-split"]);
});

test("an edited release counts at its full cap and its usage line is ignored", () => {
  const w = engineOf(model(budgetTracker({ spend: ledgerSpend() })), "workflow");
  const edited = w.runs.find((r) => r.issue === 4);
  assert.deepEqual(
    [edited.total, edited.split, edited.model, edited.note],
    [1_000_000, null, null, "no-total"],
  );
  const byEditor = engineOf(
    model(
      budgetTracker({
        spend: [usageComment(4, "c4", "plan", 200, [1, 2, 3, 4], { editor: "mallory" })],
      }),
    ),
    "workflow",
  );
  assert.equal(byEditor.runs.find((r) => r.issue === 4).total, 1_000_000);
  assert.equal(byEditor.kinds.input, 0);
});

test("a split that does not add up is unreliable and never changes the total", () => {
  const w = engineOf(
    model(budgetTracker({ spend: [usageComment(3, "c3", "review", 50, [5, 5, 5, 6])] })),
    "workflow",
  );
  const run = w.runs.find((r) => r.issue === 3);
  assert.deepEqual([run.total, run.split, run.note], [50, null, "unreliable"]);
  assert.equal(run.model, "claude-sonnet-5-5", "the line is shown as read, but not counted");
  assert.deepEqual(w.kinds, { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 });
  assert.equal(w.spent, 50 + 8_000_000);
});

test("an unknown total is charged at its cap and a QA run says no agent ran", () => {
  const w = engineOf(model(budgetTracker({ spend: ledgerSpend() })), "workflow");
  const unknown = w.runs.find((r) => r.issue === 6);
  assert.deepEqual(
    [unknown.total, unknown.note],
    [DEFAULT_STAGE_LIMITS.security.tokens, "no-total"],
  );
  const qa = w.runs.find((r) => r.issue === 9);
  assert.deepEqual([qa.total, qa.note, qa.stage], [0, "no-agent", "qa"]);
});

test("a QA run with an unknown total says no agent ran, not no total", () => {
  const w = engineOf(
    model(budgetTracker({ spend: [releaseComment(9, "c9", "qa", "unknown")] })),
    "workflow",
  );
  const qa = w.runs.find((r) => r.issue === 9);
  assert.deepEqual([qa.total, qa.note, qa.stage], [0, "no-agent", "qa"]);
});

// A bare DOM, enough to run the page's script: elements keep their children, so the drawn
// ledger can be read back without a browser.
const fakeDom = () => {
  const text = (data) => ({ nodeType: 3, data, textContent: data });
  const element = (tag) => {
    const el = {
      nodeType: 1,
      tag,
      children: [],
      attrs: {},
      dataset: {},
      style: {},
      classList: { add() {}, contains: () => false },
      setAttribute(k, v) {
        el.attrs[k] = v;
      },
      getAttribute: (k) => el.attrs[k] ?? null,
      addEventListener() {},
      append(...kids) {
        for (const kid of kids) {
          if (kid.parent) kid.parent.children.splice(kid.parent.children.indexOf(kid), 1);
          kid.parent = el;
          el.children.push(kid);
        }
      },
      replaceChildren(...kids) {
        el.children = [];
        el.append(...kids);
      },
      get textContent() {
        return el.children.map((c) => c.textContent).join("");
      },
    };
    return el;
  };
  const byId = { header: element("header"), root: element("main") };
  const document = {
    documentElement: element("html"),
    body: Object.assign(element("body"), { dataset: { mode: "once" } }),
    createElement: element,
    createTextNode: text,
    getElementById: (id) => byId[id],
  };
  return { document, byId };
};
const walk = (el, visit) => {
  visit(el);
  for (const kid of el.children ?? []) walk(kid, visit);
};

test("the ledger shows the dash in every cell that has no value, not only the last row's", () => {
  const html = renderPage({
    state: { model: model(budgetTracker({ spend: ledgerSpend() })), stale: false, error: null },
    mode: "once",
  });
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)[1];
  const state = /<script type="application\/json" id="state">([\s\S]*?)<\/script>/.exec(html)[1];
  const { document, byId } = fakeDom();
  byId.state = { textContent: state, children: [] };
  new Function("document", "window", script)(document, {});
  const credentialCells = [];
  walk(byId.root, (el) => {
    if (el.tag !== "tr") return;
    const cells = el.children.filter((c) => c.tag === "td");
    // Paid by is the sixth column of a finished run's row, whose first cell is its status.
    if (cells.length === 12 && /^(done|no total)/.test(cells[0].textContent)) {
      credentialCells.push(cells[5].textContent);
    }
  });
  assert.ok(credentialCells.filter((t) => t === "\u2014").length >= 2, "two runs take the dash");
  assert.equal(
    credentialCells.filter((t) => t === "").length,
    0,
    "no cell is left empty where a dash belongs",
  );
});

test("a run that left no release comment is charged at its cap, and says so", () => {
  const w = engineOf(model(budgetTracker({ spend: ledgerSpend() })), "workflow");
  // Task 5's build Claim was released today with no release comment.
  const none = w.runs.find((r) => r.issue === 5);
  assert.deepEqual(
    [none.status, none.stage, none.total, none.note, none.endedAt, none.title],
    ["no release", "build", 8_000_000, "no-release", null, "Checking"],
  );
});

test("the ledger adds nothing to the Daily cap's numbers or to the fits and waits answers", () => {
  const tracker = budgetTracker({ spend: ledgerSpend() });
  const m = model(tracker);
  const want = budgetOf({
    read: { issues: issues(), statuses: {}, spend: { comments: tracker.readReleases("x", {}) } },
    config: { budget: { notify: [], daily_tokens: CAP } },
    engine: { name: "workflow", identity: BOT },
    now: NOW,
  });
  const w = engineOf(m, "workflow");
  assert.equal(
    w.runs.reduce((a, r) => a + r.total, 0),
    want.spent,
  );
  assert.equal(
    want.finished.reduce((a, r) => a + r.charged, 0),
    want.spent,
  );
});

test("the ledger reads the release comments the Daily cap already reads: no extra tracker read", () => {
  const calls = [];
  model(budgetTracker({ spend: ledgerSpend(), calls }));
  assert.equal(calls.length, 1);
});

test("a blocked engine has no ledger and no kinds, never zeros", () => {
  const w = engineOf(model(budgetTracker({ spend: new Error("HTTP 502") })), "workflow");
  assert.deepEqual([w.runs, w.running, w.kinds, w.noSplit], [[], [], null, null]);
});

test("the page draws the ledger in place of the reservations table", () => {
  const html = renderPage({
    state: { model: model(budgetTracker({ spend: ledgerSpend() })), stale: false, error: null },
    mode: "once",
  });
  assert.doesNotMatch(html, /Reservations|No Stage is running, so nothing is reserved/);
  for (const text of [
    "Cache write",
    "Cache read",
    "Paid by",
    "no total: charged at its cap",
    "no agent ran",
    "unreliable",
    "No split",
    "no split until it ends",
  ]) {
    assert.ok(html.includes(text), text);
  }
});

test("the panel gives the answer the sweep would: fits, does not fit, spent, and blocked", () => {
  const w = engineOf(model(budgetTracker()), "workflow");
  assert.equal(w.answer.canStart, true);
  const by = Object.fromEntries(w.answer.stages.map((s) => [s.stage, s]));
  assert.equal(by.plan.fits, true);
  assert.ok(by["review-respond"], "a Response round has its own answer");
  assert.equal(by.build.fits, false);
  assert.equal(by.build.kind, "does-not-fit");
  assert.match(
    by.build.reason,
    /build Stage \(cap 8000000\) does not fit the Daily cap: 8000300 spent \+ 18000000 reserved of 30000000 tokens \(budget.daily_tokens\)/,
  );

  const spent = engineOf(
    model(budgetTracker({ cap: 1000, spend: [releaseComment(4, "x4", "plan", 5000)] })),
    "workflow",
  );
  assert.equal(spent.answer.canStart, false);
  assert.equal(spent.answer.kind, "spent");
  assert.match(spent.answer.reason, /is spent: no new Claim until 00:00 UTC/);
});

test("a blocked budget's line on the page is admissionOf()'s own reason, not a copy of the wording", () => {
  const m = model(budgetTracker({ spend: new Error("HTTP 502") }));
  const e = engineOf(m, "workflow");
  // The sweep's own call, over a budget blocked the same way (the day's spend not readable).
  const blockedBudget = budgetOf({
    read: { issues: issues(), spend: { error: "HTTP 502" } },
    config: { budget: { notify: [], daily_tokens: CAP } },
    engine: { name: "workflow", identity: BOT },
    now: NOW,
  });
  assert.equal(admissionOf(blockedBudget, "plan").reason, e.answer.reason);
  assert.equal(e.answer.kind, "blocked");
  const html = renderPage({ state: { model: m, stale: false, error: null }, mode: "once" });
  // The model carries the sweep's string, and the page's script draws it from there.
  assert.ok(html.includes(JSON.stringify(e.answer.reason).slice(1, -1)));
  const script = readFileSync(
    new URL("../cli/src/factory/dashboard/page.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(script, /no new Claim until it can be read/);
  assert.match(script, /e\.answer\.reason/);
});

test("no cap, an unreadable cap and an unreadable spend each say so, never zeros", () => {
  assert.equal(panelOf(model()).status, "none");
  const html = (m) => renderPage({ state: { model: m, stale: false, error: null }, mode: "once" });
  assert.match(html(model()), /No Daily cap is configured/);

  const badCap = model(budgetTracker(), fakeGh({ override: "lots" }));
  const e1 = engineOf(badCap, "workflow");
  assert.match(e1.blocked, /the Daily cap is not readable/);
  assert.equal(e1.spent, null);
  assert.equal(e1.reserved, null);
  const unreadableVar = engineOf(
    model(budgetTracker(), fakeGh({ override: "unreadable" })),
    "workflow",
  );
  assert.match(unreadableVar.blocked, /the Daily cap is not readable/);
  const badConfig = engineOf(
    model(fakeTracker({ readFile: () => JSON.stringify({ budget: { daily_tokens: 0 } }) })),
    "workflow",
  );
  assert.match(badConfig.blocked, /the Daily cap is not readable/);

  const noSpend = model(budgetTracker({ spend: new Error("HTTP 502") }));
  const e2 = engineOf(noSpend, "workflow");
  assert.match(e2.blocked, /tokens spent today could not be read \(HTTP 502\)/);
  assert.equal(e2.spent, null);
  assert.equal(e2.answer.canStart, false);
  assert.match(html(noSpend), /tokens spent today could not be read \(HTTP 502\)/);
  assert.match(html(badCap), /the Daily cap is not readable/);
  // A tracker that cannot read releases is the same message.
  assert.match(
    engineOf(model(fakeTracker({ readFile: () => configWith() })), "workflow").blocked,
    /cannot read releases/,
  );
});

test("the spend read runs once, from 00:00 UTC, inside the same read; no cap, no extra read", () => {
  const calls = [];
  model(budgetTracker({ calls }));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].since, "2026-12-02T00:00:00Z");
  assert.equal(calls[0].opts.isEngine("github-actions[bot]"), true);
  assert.equal(calls[0].opts.isEngine("stranger"), false);
  const none = [];
  model(fakeTracker({ readReleases: () => none.push(1) }));
  assert.equal(none.length, 0);
});

test("the owner's variable wins over the config and is the repository's, read through the dashboard's gh", () => {
  const log = [];
  const w = engineOf(model(budgetTracker(), fakeGh({ log, override: "50000000" })), "workflow");
  assert.equal(w.cap, 50_000_000);
  assert.equal(w.source, "AGENT_KIT_FACTORY_DAILY_TOKENS");
  assert.ok(log.some((a) => a.join(" ").includes("variables/AGENT_KIT_FACTORY_DAILY_TOKENS")));
});

test("a failed spend read is shown on a stale server like any other: the panel carries the error", () => {
  const html = renderPage({
    state: {
      model: model(budgetTracker({ spend: new Error("rate limited") })),
      stale: false,
      error: null,
    },
    mode: "once",
  });
  assert.match(html, /Today against the Daily cap/);
  assert.match(html, /rate limited/);
  assert.ok(!/<form|<button|<input/i.test(html));
});

test("the budget panel is one new key beside running, and running is unchanged", () => {
  const without = model().repos["o/r"].panels;
  const withCap = model(budgetTracker()).repos["o/r"].panels;
  assert.deepEqual(Object.keys(withCap).sort(), ["budget", "feed", "running", "specs"]);
  assert.deepEqual(withCap.running, without.running);
});

test("an unreadable cap reads no spend, as the sweep does, and an unreadable Stage cap is not shown as 0", () => {
  const calls = [];
  model(budgetTracker({ calls }), fakeGh({ override: "lots" }));
  assert.equal(calls.length, 0);
  const html = renderPage({
    state: { model: model(budgetTracker()), stale: false, error: null },
    mode: "once",
  });
  assert.ok(!html.includes("undefined") && !html.includes("NaN"));
});

// ---- #721: the Analytics panel -------------------------------------------------------------
import { buildReport } from "../cli/src/factory/report/build.mjs";
import {
  ANALYTICS_DAYS,
  ANALYTICS_EVERY,
  createAnalyticsReader,
} from "../cli/src/factory/dashboard/analytics-panel.mjs";

const REPORT_FIXTURES = new URL("./fixtures/factory/report/", import.meta.url).pathname;
const reportFixture = (name) =>
  JSON.parse(readFileSync(join(REPORT_FIXTURES, `${name}.json`), "utf8"));
const OPERATOR = "factory-operator";
const orchestrateIssue = (fx) => {
  const issue = structuredClone(fx.read.issues.find((i) => i.number === 1));
  for (const c of [...issue.comments, ...issue.pulls.flatMap((p) => p.comments)]) {
    if (c.author === BOT) c.author = OPERATOR;
    c.body = c.body.replace("engine=workflow", "engine=orchestrate");
  }
  return issue;
};
const analyticsModel = ({ fx, read, env = {}, analytics, calls = [] }) => {
  const at = Date.parse(fx.now);
  return readModel({
    gh: fakeGh(),
    repo: "o/r",
    env,
    clock: () => at,
    tracker: fakeTracker(),
    analytics:
      analytics === undefined
        ? createAnalyticsReader({
            readReport: (input) => (calls.push(input), read),
          })
        : analytics,
  });
};
const analyticsOf = (m) => m.repos["o/r"].panels.analytics;

test("for a Workflow-engine fixture the panel's figures are buildReport()'s for the same input", () => {
  const fx = reportFixture("metrics-by-tier-and-path");
  const m = analyticsModel({ fx, read: fx.read, env: { AGENT_KIT_FACTORY_IDENTITY: BOT } });
  const panel = analyticsOf(m);
  const want = buildReport(fx.read, {
    repo: "o/r",
    identity: BOT,
    now: Date.parse(fx.now),
    days: ANALYTICS_DAYS,
  });
  const got = panel.engines.find((e) => e.engine === "workflow");
  for (const key of ["window", "overall", "tiers", "token_totals", "warnings"]) {
    assert.deepEqual(got.report[key], want[key], key);
  }
  assert.equal(got.report.overall.merge_rate, want.overall.merge_rate);
  assert.equal(panel.stale, false);
  assert.equal(panel.error, null);
});

test("for an Orchestrate-engine fixture the panel's figures are buildReport()'s with that login", () => {
  const fx = reportFixture("metrics-by-tier-and-path");
  const read = { ...fx.read, issues: [orchestrateIssue(fx)] };
  const m = analyticsModel({ fx, read, env: { AGENT_KIT_FACTORY_IDENTITY: OPERATOR } });
  const got = analyticsOf(m).engines.find((e) => e.engine === "orchestrate");
  const want = buildReport(read, {
    repo: "o/r",
    identity: OPERATOR,
    now: Date.parse(fx.now),
    days: ANALYTICS_DAYS,
  });
  assert.deepEqual(got.report.overall, want.overall);
  assert.deepEqual(got.report.tiers, want.tiers);
  assert.deepEqual(got.report.token_totals, want.token_totals);
  assert.deepEqual(got.report.overall.tokens, { merged_tasks: 1, median: 1700, total: 1700 });
  // The Workflow engine's own report does not trust that login's runs.
  const workflow = analyticsOf(m).engines.find((e) => e.engine === "workflow");
  assert.equal(workflow.report.token_totals.stage_runs, 0);
});

test("one report read serves both engines, with the Workflow identity and the report's window", () => {
  const fx = reportFixture("metrics-by-tier-and-path");
  const calls = [];
  const m = analyticsModel({
    fx,
    read: fx.read,
    env: { AGENT_KIT_FACTORY_IDENTITY: OPERATOR },
    calls,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].identity, BOT);
  assert.equal(calls[0].since, Date.parse(fx.now) - ANALYTICS_DAYS * 86_400_000);
  assert.deepEqual(
    analyticsOf(m).engines.map((e) => e.engine),
    ["workflow", "orchestrate"],
  );
});

test("the panel reads through the dashboard's gh and readTracker, and posts nothing", () => {
  const log = [];
  const at = NOW;
  const gh = (args) => {
    log.push(args);
    const path = args.join(" ");
    if (args[0] === "api" && args[1] === "graphql")
      return {
        status: 0,
        stdout: JSON.stringify({ data: { search: { nodes: [], pageInfo: {} } } }),
        stderr: "",
      };
    return fakeGh()(args);
  };
  const m = readModel({
    gh,
    repo: "o/r",
    env: {},
    clock: () => at,
    tracker: fakeTracker(),
    analytics: createAnalyticsReader(),
  });
  const panel = analyticsOf(m);
  assert.equal(panel.engines[0].report.overall.terminal, 0);
  assert.equal(panel.engines[0].report.overall.merge_rate, null);
  assert.ok(
    log.some((a) => a[1] === "graphql"),
    "the report's GraphQL search ran",
  );
  for (const args of log) {
    assert.ok(
      !args.some((a) => /^(-X|--method)$/.test(a) && /POST|PUT|PATCH|DELETE/i.test(args.join(" "))),
    );
  }
});

test("the report read runs on the first poll and then every ANALYTICS_EVERY-th, and --once reads it once", () => {
  const fx = reportFixture("metrics-by-tier-and-path");
  const calls = [];
  const analytics = createAnalyticsReader({ readReport: (i) => (calls.push(i), fx.read) });
  for (let n = 0; n < ANALYTICS_EVERY * 2 + 1; n++)
    analyticsModel({ fx, read: fx.read, analytics });
  assert.equal(calls.length, 3, "polls 1, 6 and 11");
  const between = analyticsModel({ fx, read: fx.read, analytics });
  assert.equal(
    analyticsOf(between).engines.length > 0,
    true,
    "a skipped poll still carries the last figures",
  );
  assert.equal(analyticsOf(between).stale, false);
});

test("a failed report read is stale data with its error; the other panels and the server go on", () => {
  const fx = reportFixture("metrics-by-tier-and-path");
  let fail = false;
  const analytics = createAnalyticsReader({
    every: 1,
    readReport: () => {
      if (fail) throw new Error("rate limited");
      return fx.read;
    },
  });
  const good = analyticsModel({ fx, read: fx.read, analytics });
  fail = true;
  const bad = analyticsModel({ fx, read: fx.read, analytics });
  const panel = analyticsOf(bad);
  assert.equal(panel.stale, true);
  assert.equal(panel.error, "rate limited");
  assert.deepEqual(panel.engines, analyticsOf(good).engines, "the last good figures stay");
  assert.deepEqual(bad.repos["o/r"].panels.running, good.repos["o/r"].panels.running);
  // With no good read yet, the panel says so rather than showing zeros.
  const never = createAnalyticsReader({
    every: 1,
    readReport: () => {
      throw new Error("no token");
    },
  });
  const first = analyticsOf(analyticsModel({ fx, read: fx.read, analytics: never }));
  assert.deepEqual(first.engines, []);
  assert.equal(first.error, "no token");
});

test("a failed report read does not make the server's read throw, so it keeps polling", async () => {
  const fx = reportFixture("metrics-by-tier-and-path");
  const analytics = createAnalyticsReader({
    every: 1,
    readReport: () => {
      throw new Error("boom");
    },
  });
  let polls = 0;
  const read = () => (polls++, analyticsModel({ fx, read: fx.read, analytics }));
  await withServer({ read, intervalMs: 20 }, async (server) => {
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && polls < 3) await new Promise((r) => setTimeout(r, 10));
    assert.ok(polls >= 3);
    const state = JSON.parse((await request(server.port, { path: "/state.json" })).body);
    assert.equal(state.stale, false);
    assert.equal(state.model.repos["o/r"].panels.analytics.error, "boom");
  });
});

test("the Analytics panel is one new key; panels 1 to 3 are the same with it on or off", () => {
  const fx = reportFixture("metrics-by-tier-and-path");
  const off = analyticsModel({ fx, read: fx.read, analytics: null });
  const on = analyticsModel({ fx, read: fx.read });
  assert.equal(off.repos["o/r"].panels.analytics, undefined);
  const { analytics, ...rest } = on.repos["o/r"].panels;
  assert.ok(analytics);
  assert.deepEqual(rest, off.repos["o/r"].panels);
  assert.deepEqual(Object.keys(rest), ["budget", "feed", "specs", "running"]);
});

test("the page draws the panel's figures as the report gave them", () => {
  const fx = reportFixture("metrics-by-tier-and-path");
  const m = analyticsModel({ fx, read: fx.read });
  const html = renderPage({ state: { model: m, stale: false, error: null }, mode: "once" });
  assert.match(html, /Analytics/);
  assert.match(html, /"merge_rate":0\.8/);
});

test("the dashboard computes no metric: the panel module sums, divides and averages nothing", () => {
  const src = readFileSync(
    new URL("../cli/src/factory/dashboard/analytics-panel.mjs", import.meta.url),
    "utf8",
  );
  const code = src.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(code, /\.reduce\(|[^/*]\s\/\s[^/*]|Math\.(round|floor|ceil)|\+=|\bsort\(/);
});

test("a port that is taken ends in one line and exit 1, not an unhandled rejection", async () => {
  const first = await startDashboardServer({
    read: () => ({}),
    port: 0,
    intervalMs: 60_000,
  });
  const err = [];
  try {
    const code = await runFactoryDashboard({
      runner: (cmd, args) => fakeGh()(args),
      env: {},
      repo: "o/r",
      port: String(first.port),
      clock: () => NOW,
      tracker: fakeTracker(),
      out: () => {},
      err: (l) => err.push(l),
    });
    assert.equal(code, 1);
    assert.equal(err.length, 1);
    assert.match(
      err[0],
      new RegExp(`port ${first.port} is in use \\(pass --port 0 for a free one\\)`),
    );
  } finally {
    await first.close();
  }
});

test("a task in factory:resolving shows its resolve Claim as running", () => {
  const resolving = {
    number: 6,
    title: "Resolving",
    labels: ["factory:resolving"],
    comments: [
      comment(
        1,
        claimBody({ nonce: "n6", stage: "resolve", expires: "2026-12-02T12:00:00Z" }),
        "2026-12-02T09:50:00Z",
      ),
    ],
    pulls: [{ number: 60, state: "OPEN", branch: "factory/6/attempt-1", head: HEAD }],
  };
  const m = model(fakeTracker({ readState: () => ({ issues: [resolving] }) }));
  assert.deepEqual(
    running(m).claims.map((c) => [c.issue, c.stage]),
    [[6, "resolve"]],
  );
});

test("a task in factory:resolving is shown by its resolve Claim, with its Caller's run (#832)", () => {
  const tracker = fakeTracker({
    readState: () => ({
      issues: [
        {
          number: 12,
          title: "Conflicted",
          labels: ["factory:resolving"],
          comments: [
            comment(1, claimBody({ nonce: "n12", stage: "resolve" }), "2026-12-02T09:50:00Z"),
          ],
        },
      ],
    }),
  });
  const log = [];
  const claims = running(model(tracker, fakeGh({ log }))).claims;
  assert.deepEqual(
    claims.map((c) => [c.issue, c.stage]),
    [[12, "resolve"]],
  );
  assert.ok(log.some((args) => args.join(" ").includes("workflows/factory-resolve.yml/runs")));
});

// A spec parent with sub-issues in every state. The parent holds no Factory state.
const specParent = (number, extra = {}) => ({
  number,
  title: `Spec ${number} <i>x</i>`,
  labels: ["factory:spec"],
  subIssueCount: 8,
  comments: [],
  timeline: [
    { kind: "labeled", label: "factory:spec", actor: "maintainer", at: "2026-12-01T00:00:00Z" },
  ],
  ...extra,
});
const child = (number, state, labels = []) => ({ number, state, labels, merged: false });
const specsTracker = (parents, children) =>
  fakeTracker({
    readState: () => ({ issues: [...issues(), ...parents] }),
    readSplitParent: (number) => {
      const found = children[number];
      if (found instanceof Error) throw found;
      return { number, state: "OPEN", labels: ["factory:spec"], comments: [], children: found };
    },
  });
const specsOf = (m) => m.repos["o/r"].panels.specs;

test("the specs panel lists each open spec parent with its sub-issues counted by state (#839)", () => {
  const tracker = specsTracker([specParent(20)], {
    20: [
      child(21, "OPEN", ["factory:queued"]),
      child(22, "OPEN", ["factory:queued"]),
      child(23, "OPEN", ["factory:building"]),
      child(24, "OPEN", ["factory:planning"]),
      child(25, "CLOSED", ["factory:merged"]),
      { ...child(26, "CLOSED", ["factory:merged"]), merged: true },
      child(27, "CLOSED", []),
      child(28, "OPEN", []),
    ],
  });
  const panel = specsOf(model(tracker));
  assert.equal(panel.specs.length, 1);
  const [spec] = panel.specs;
  assert.equal(spec.issue, 20);
  assert.equal(spec.title, "Spec 20 <i>x</i>");
  assert.deepEqual(spec.counts, { queued: 2, running: 2, merged: 2, closed: 1, other: 1 });
  assert.equal(spec.subIssues, 8);
  assert.equal(spec.unread, null);
});

test("an issue is a spec parent only when it is open, marked and no task (#839)", () => {
  const task = specParent(30, { labels: ["factory:spec", "factory:building"] });
  const paused = specParent(31);
  const withoutLabel = { number: 32, title: "Plain", labels: [], comments: [] };
  const tracker = specsTracker([task, paused, withoutLabel], { 31: [] });
  assert.deepEqual(
    specsOf(model(tracker)).specs.map((s) => s.issue),
    [31],
    "the running task with the label, and the plain issue, are no spec parents",
  );
});

test("a spec in its Spec plan is listed with no sub-issues yet (#839)", () => {
  const plan = specParent(40, {
    labels: ["factory:spec", "factory:planning"],
    subIssueCount: 0,
    timeline: [
      { kind: "labeled", label: "factory:spec", actor: "maintainer", at: "2026-12-01T00:00:00Z" },
      { kind: "labeled", label: "factory:planning", actor: BOT, at: "2026-12-02T09:00:00Z" },
    ],
  });
  const [spec] = specsOf(model(specsTracker([plan], {}))).specs;
  assert.equal(spec.issue, 40);
  assert.deepEqual(spec.counts, { queued: 0, running: 0, merged: 0, closed: 0, other: 0 });
  assert.equal(spec.subIssues, 0);
});

test("a Spec plan waiting for approval in needs-decision is still listed (#839)", () => {
  const waiting = specParent(41, {
    labels: ["factory:spec", "factory:needs-decision"],
    subIssueCount: 0,
    timeline: [
      { kind: "labeled", label: "factory:spec", actor: "maintainer", at: "2026-12-01T00:00:00Z" },
      { kind: "labeled", label: "factory:planning", actor: BOT, at: "2026-12-02T09:00:00Z" },
      { kind: "unlabeled", label: "factory:planning", actor: BOT, at: "2026-12-02T09:30:00Z" },
      { kind: "labeled", label: "factory:needs-decision", actor: BOT, at: "2026-12-02T09:30:00Z" },
    ],
  });
  const task = specParent(42, {
    labels: ["factory:spec", "factory:needs-decision"],
    subIssueCount: 0,
    timeline: [
      { kind: "labeled", label: "factory:queued", actor: "maintainer", at: "2026-12-01T00:00:00Z" },
      { kind: "labeled", label: "factory:spec", actor: "maintainer", at: "2026-12-02T09:00:00Z" },
      { kind: "labeled", label: "factory:needs-decision", actor: BOT, at: "2026-12-02T09:30:00Z" },
    ],
  });
  assert.deepEqual(
    specsOf(model(specsTracker([waiting, task], {}))).specs.map((s) => s.issue),
    [41],
    "the waiting Spec plan is listed; a task labelled while it had a state is not",
  );
});

test("a spec whose sub-issues cannot be read says so, and the rest still shows (#839)", () => {
  const tracker = specsTracker([specParent(20), specParent(21)], {
    20: new Error("#20 has more than 100 sub-issues"),
    21: [child(22, "OPEN", ["factory:queued"])],
  });
  const m = model(tracker);
  const [first, second] = specsOf(m).specs;
  assert.equal(first.counts, null, "an unread count is no zero");
  assert.match(first.unread, /more than 100 sub-issues/);
  assert.equal(second.counts.queued, 1);
  assert.equal(m.repos["o/r"].warnings.length, 0);
});

test("with no spec parent the panel is empty, and the tracker is asked for no sub-issue (#839)", () => {
  const asked = [];
  const tracker = fakeTracker({ readSplitParent: (n) => asked.push(n) });
  assert.deepEqual(specsOf(model(tracker)), { specs: [] });
  assert.deepEqual(asked, []);
});

test("the page shows the specs panel with each count, as text and never as markup (#839)", () => {
  const tracker = specsTracker([specParent(20)], { 20: [child(21, "OPEN", ["factory:queued"])] });
  const html = renderPage({
    state: { model: model(tracker), stale: false, error: null },
    mode: "once",
  });
  assert.match(html, /Specs/);
  assert.ok(!html.includes("Spec 20 <i>x</i>"), "the title is data, drawn through textContent");
  for (const word of ["Queued", "Running", "Merged", "Closed"])
    assert.ok(html.includes(word), word);
});

test("the analytics panel carries the report's spec counts as the report built them (#839)", () => {
  const fx = reportFixture("specs-entered-planned-and-closed");
  const m = analyticsModel({ fx, read: fx.read });
  const [engine] = analyticsOf(m).engines;
  assert.deepEqual(
    engine.report.specs,
    buildReport(fx.read, {
      repo: "o/r",
      identity: engine.identity,
      now: Date.parse(fx.now),
      days: ANALYTICS_DAYS,
    }).specs,
  );
  assert.deepEqual(engine.report.specs, {
    entered: 5,
    spec_plans: 3,
    closed: 3,
    closed_by_factory: 2,
  });
  const html = renderPage({ state: { model: m, stale: false, error: null }, mode: "once" });
  assert.match(html, /"spec_plans":3/);
});

// Typical use: the median of finished runs per Stage and, for builds, per Task size.

const run = (stage, tokens, size = null) => ({ stage, tokens, size });

test("typical use is the report's median of finished runs, with unknown totals counted apart", () => {
  const { rows } = typicalUseOf({
    runs: [
      run("plan", 100),
      run("plan", 300),
      run("plan", 200),
      run("plan", 400),
      run("plan", "unknown"),
    ],
    limits: undefined,
    dailyTokens: 10_000_000,
  });
  const plan = rows.find((r) => r.label === "plan");
  // The even median rounds, as the report's does; the unknown run is not in it.
  assert.deepEqual([plan.runs, plan.unknown, plan.typical, plan.tooFew], [4, 1, 250, false]);
  assert.equal(plan.typicalShare, 250 / 1_000_000);
  assert.equal(plan.capShare, 0.1);
});

test("a Stage with 2 known runs answers too few runs, even with unknown ones beside them", () => {
  const { rows } = typicalUseOf({
    runs: [run("review", 5), run("review", 7), run("review", "unknown"), run("review", "unknown")],
    dailyTokens: 10_000_000,
  });
  const review = rows.find((r) => r.label === "review");
  assert.deepEqual(
    [review.tooFew, review.typical, review.typicalShare, review.unknown],
    [true, null, null, 2],
  );
});

test("builds are judged per Task size, and a build with no readable plan is in no size", () => {
  const { rows, unsized } = typicalUseOf({
    runs: [
      ...[1, 2, 3].map((n) => run("build", n * 100, "s")),
      ...[9, 8, 7].map((n) => run("build", n * 1000, "m")),
      run("build", 5, null),
    ],
    dailyTokens: null,
  });
  assert.equal(rows.find((r) => r.label === "build s").typical, 200);
  assert.equal(rows.find((r) => r.label === "build m").typical, 8000);
  assert.equal(rows.find((r) => r.label === "build l").tooFew, true);
  assert.equal(unsized, 1);
  // No Daily cap: no share of it, never a zero.
  assert.equal(rows[0].capShare, null);
});

test("the warning is taskCapShare's: at half the Daily cap and not below it", () => {
  const caps = { limits: undefined };
  assert.equal(typicalUseOf({ runs: [], ...caps, dailyTokens: 16_000_000 }).warning?.share, 0.5);
  assert.equal(typicalUseOf({ runs: [], ...caps, dailyTokens: 16_000_001 }).warning, null);
  assert.equal(typicalUseOf({ runs: [], ...caps, dailyTokens: null }).warning, null);
});

test("typical use judges against the effective cap: the owner's variable wins over the config, for both engines", () => {
  const config = budgetTracker({ cap: 40_000_000 });
  const withVariable = model(config, fakeGh({ override: "8000000" }));
  const typical = panelOf(withVariable).typical;
  assert.equal(typical.dailyTokens, 8_000_000);
  assert.deepEqual(
    panelOf(withVariable).engines.map((e) => e.cap),
    [8_000_000, 8_000_000],
  );
  const share = (cap) => cap && typicalUseOf({ runs: [], limits: undefined, dailyTokens: cap });
  assert.equal(typical.warning?.share, share(8_000_000).warning.share);
  const withoutVariable = panelOf(model(config)).typical;
  assert.equal(withoutVariable.dailyTokens, 40_000_000);
  assert.equal(withoutVariable.warning, null);
});
