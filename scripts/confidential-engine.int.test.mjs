// The Orchestrate engine with a confidential audit: its security Stage says the
// same outside for every end of an admitted audit, a repository without the
// policy sees no difference, and a start or a sweep that finishes old audits
// still stops and lets its lease go. Integration: real children and git, over
// stand-ins for every runtime and a made-up GitHub.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { before, describe, it } from "node:test";

import { main } from "../cli/src/cli.mjs";
import { startConfidentialChild } from "../cli/src/exec.mjs";
import { securityStageCheck } from "../cli/src/factory/checks/security.mjs";
import { renderLease } from "../cli/src/factory/engine/lease.mjs";
import { confidentialAudit } from "../cli/src/factory/run/confidential-audit.mjs";
import {
  HOST_SETTING,
  leftLine,
  packageLine,
  settingsLine,
} from "../cli/src/factory/run/confidential-handover.mjs";
import { readRecord } from "../cli/src/factory/run/confidential-record.mjs";
import { createLauncher } from "../cli/src/factory/run/launch.mjs";
import { createPipelines } from "../cli/src/factory/run/pipelines.mjs";
import { stateDirOf } from "../cli/src/factory/engine/lockfile.mjs";
import { STATES } from "../cli/src/factory/sweep/states.mjs";
import { POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { fixture, marker, plant } from "./audit-payload-fixtures.mjs";
import {
  accountsOf,
  assertHidden,
  CHILD,
  confidentialOf,
  copyOf,
  makeWorld,
  requestOf,
  runnerOf,
  toolIn,
  until,
  withHost,
} from "./confidential-audit-fixtures.mjs";
import { engineRun } from "./confidential-kill-fixtures.mjs";
import { follows, refused, resultOf } from "./host-check-fixtures.mjs";
import { policyText, PRIVATE_TEXT, SOURCE } from "./reporting-eligibility-fixtures.mjs";

const HEAD_BASE = "b".repeat(40);
const COMMIT = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit"];
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

/** One security Stage of the engine on `world`; `launch` stands for the Launcher when it is given. */
async function stage(
  world,
  {
    launch,
    confidential: given,
    host = {},
    adjust,
    cancelAt,
    writeFile = writeFileSync,
    // The pull request's head, which need not be the default branch's commit.
    prHead = world.run.head,
    // What the Claim was started on, as the engine hands it over.
    started = { head: prHead, base: HEAD_BASE },
    stopping = new AbortController(),
  } = {},
) {
  const { root, run, claim } = world;
  const seen = { lines: [], gh: [], git: [], commands: [], trusted: [], launches: [] };
  const log = (line) => seen.lines.push(line);
  const confidential = given === undefined ? confidentialOf(world, { log, ...host }) : given;
  adjust?.(confidential);
  const git = (args) => {
    seen.git.push(args.join(" "));
    if (args[0] === "rev-parse") return ok(`${prHead}\n`);
    return ok(args.includes("--name-only") ? "src/app.js\n" : "diff --git a/x b/x\n+x\n");
  };
  const child = (opts) => {
    const { signal, cwd, confidential: asked, ...rest } = opts;
    return confidentialAudit({
      options: { ...rest, ...asked.options, cwd },
      head: asked.head,
      check: asked.check,
      stateDir: run.stateDir,
      stageEnv: run.stageEnv,
      env: run.env,
      signal,
      log,
      startChild(env) {
        const started = startConfidentialChild(env, CHILD);
        if (cancelAt !== undefined) {
          started.on("message", ({ type }) => type === cancelAt && stopping.abort());
        }
        return started;
      },
    });
  };
  const trace = {};
  const runDir = join(root, "runs", claim);
  const named =
    (name) =>
    ({ args }) => (seen.commands.push([name, args.join(" ")]), 0);
  const commands = {
    securityTarget({ appendOutput }) {
      appendOutput("pr_number=12");
      appendOutput(`head_sha=${prHead}`);
      appendOutput(`base_sha=${HEAD_BASE}`);
      appendOutput("branch=factory/7/attempt-1");
      return 0;
    },
    securityStart: named("start"),
    limits({ appendOutput }) {
      appendOutput("flags=--max-tokens 90000");
      return 0;
    },
    securityCheck({ env, args, appendOutput }) {
      const at = args.indexOf("--refused");
      const check = securityStageCheck({
        jobResult: env.AUDIT_JOB_RESULT,
        auditResult: env.AUDIT_RESULT,
        fixPushed: env.FIX_PUSHED === "true",
        refused: at === -1 ? "" : args[at + 1],
      });
      seen.commands.push(["check", env.AUDIT_JOB_RESULT, env.AUDIT_RESULT, JSON.stringify(check)]);
      appendOutput(`state=${check.state}`);
      return 0;
    },
    release: named("release"),
  };
  const outcome = await createPipelines(commands).security({
    repo: run.options.repository,
    identity: "dev",
    issue: 7,
    stage: "security",
    attempt: 1,
    claim,
    started: started ?? undefined,
    signal: stopping.signal,
    env: { AGENT_KIT_HARNESS: "claude-code", ANTHROPIC_API_KEY: run.stageEnv.ANTHROPIC_API_KEY },
    gh(args, input) {
      seen.gh.push([args.join(" "), input ?? null]);
      return args.some((arg) => arg.endsWith("/security-advisories")) && input === "{}"
        ? { status: 1, stdout: "", stderr: "HTTP 422" }
        : ok("{}");
    },
    git,
    checkout: () => ({ path: run.options.cwd, git, remove() {} }),
    trustedCommit: () => run.head,
    repositoryId: () => SOURCE,
    readTrusted(path) {
      seen.trusted.push(path);
      return `FILE(${path})`;
    },
    runDir: () => runDir,
    writeFile,
    log,
    trace,
    confidential,
    launch(opts) {
      seen.launches.push(opts);
      return (launch ?? child)(opts, stopping);
    },
  });
  const usagePath = join(runDir, "usage.json");
  return {
    ...seen,
    outcome,
    trace,
    usage: existsSync(usagePath) ? JSON.parse(readFileSync(usagePath, "utf8")) : null,
    // The folder of the Fix verdict has a made-up ending.
    runFiles: readdirSync(runDir)
      .map((name) => name.replace(/^(fix-verdict)-.*/, "$1"))
      .sort(),
  };
}

const hostWith = (opts) => withHost(makeWorld(opts));
const own = ({ run, claim, root }, value) =>
  JSON.parse(
    JSON.stringify(value)
      .replaceAll(root, "WORLD")
      .replaceAll(claim, "CLAIM")
      .replaceAll(run.head, "HEAD"),
  );

describe("the security Stage with a confidential policy", () => {
  const SECRET = "engine";
  const TITLE = `TITLE-${randomBytes(6).toString("hex")}`;
  const ERROR = `ERROR-${randomBytes(6).toString("hex")}`;
  const CANARIES = [marker(SECRET), TITLE, ERROR];
  const ENDS = {
    clean: { report: fixture("pr-clean") },
    findings: {
      report: plant(fixture("pr-introduced"), SECRET).replace(/^(### F.*)$/m, `$1 ${TITLE}`),
    },
    "no report": { report: null },
    "a child that failed": {
      report: fixture("pr-clean"),
      scenario: { crash: "seal", canary: ERROR },
    },
    "nothing delivered": { report: fixture("pr-clean"), broken: true },
  };
  const ran = {};
  before(async () => {
    await Promise.all(
      Object.entries(ENDS).map(async ([name, { broken, ...opts }]) => {
        const world = hostWith(opts);
        // The spool goes once the audit runs, as a host that loses its mount.
        const over = broken
          ? { fetchCommit: () => assert.fail("no hand-over"), accounts: accountsOf(world.root) }
          : {};
        const adjust = (confidential) => {
          if (!broken) return;
          const { finish } = confidential;
          confidential.finish = (claim) => {
            rmSync(world.at("spool"), { recursive: true });
            return finish(claim);
          };
        };
        ran[name] = { world, got: await stage(world, { host: over, adjust }) };
      }),
    );
  });

  it("says the same outside for every end of an admitted audit", () => {
    const outside = ({ world, got }) => {
      const { lines, launches: _, usage: __, runFiles: ___, ...rest } = got;
      return own(world, { ...rest, lines });
    };
    // A host that is not in order is named, by its setting alone.
    const named = outside(ran["nothing delivered"]).lines.filter(
      (l) => l === settingsLine("spool"),
    );
    assert.equal(named.length, 1);
    const clean = outside(ran.clean);
    assert.deepEqual(clean.outcome, { outcome: "failed", state: "failure" });
    assert.equal(clean.trace.launcherCode, 0);
    const [, job, result, check] = clean.commands.find(([name]) => name === "check");
    assert.deepEqual([job, result], ["failure", "incomplete"]);
    assert.match(check, /no audit result/);
    for (const [name, end] of Object.entries(ran)) {
      const { lines, ...rest } = outside(end);
      const said = lines.filter(
        (line) => name !== "nothing delivered" || line !== settingsLine("spool"),
      );
      assert.deepEqual({ ...rest, lines: said }, clean, name);
    }
  });

  it("gives the release the usage when it is known", () => {
    for (const name of ["clean", "findings", "nothing delivered"]) {
      const { usage, commands } = ran[name].got;
      assert.ok(Number.isSafeInteger(usage.tokens), name);
      assert.match(commands.find(([command]) => command === "release")[1], /--usage /);
    }
  });

  it("says the same outside, without a usage, when its file cannot be written or read back", async () => {
    const isUsage = (path) => path.endsWith("usage.json");
    const FAILURES = {
      "a full disk": {
        writeFile(path, text) {
          writeFileSync(path, isUsage(path) ? "{}" : text);
          if (isUsage(path)) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
        },
      },
      "a hand-over that throws": {
        adjust(confidential) {
          confidential.finish = () => assert.fail("made up");
        },
      },
    };
    const outside = ({ world, got }) => {
      const { launches: _, usage: __, runFiles: ___, ...rest } = got;
      const commands = rest.commands.map((c) => (c[0] === "release" ? ["release"] : c));
      return own(world, { ...rest, commands });
    };
    for (const [name, failure] of Object.entries(FAILURES)) {
      const world = hostWith(ENDS.clean);
      const got = await stage(world, failure);
      assert.deepEqual(outside({ world, got }), outside(ran.clean), name);
      const release = got.commands.find(([command]) => command === "release")[1];
      assert.doesNotMatch(release, /--usage|--launcher-code/, name);
    }
  });

  it("names no usage file to the release when nothing is known", async () => {
    const world = hostWith({ report: fixture("pr-clean") });
    const launch = async () => {
      // An earlier file of the run's folder is never this audit's.
      writeFileSync(join(world.root, "runs", world.claim, "usage.json"), "{}");
      return { started: true, admitted: true, code: 0 };
    };
    const got = await stage(world, { launch });
    assert.doesNotMatch(got.commands.find(([name]) => name === "release")[1], /--usage/);
  });

  it("files no advisory, asks for no patch, and gives the Launcher no file of the run", () => {
    for (const [name, { world, got }] of Object.entries(ran)) {
      assert.deepEqual(
        got.gh.filter(([call]) => call.includes("security-advisories")),
        [],
        name,
      );
      assert.ok(!got.trusted.some((path) => path.includes("security-fix")), name);
      assert.equal(got.launches.length, 1);
      const [{ signal: _, briefPath, ...launch }] = got.launches;
      assert.ok(briefPath.endsWith("security-audit-brief.md"));
      assert.deepEqual(Object.keys(launch).sort(), [
        "confidential",
        "cwd",
        "effort",
        "harness",
        "limitFlags",
        "model",
        "reportingKind",
        "repositoryId",
        "stage",
        "trustedRef",
      ]);
      assert.deepEqual(own(world, launch.confidential), {
        head: "HEAD",
        options: {
          issue: "7",
          claim: "CLAIM",
          base: HEAD_BASE,
          repository: world.run.options.repository,
          agePath: "WORLD/age",
        },
        check: { result: resultOf({ consumer_commit: "HEAD" }) },
      });
      assert.equal(typeof launch.confidential.check.after, "function", name);
      assert.deepEqual(
        got.runFiles.filter((file) => file !== "usage.json"),
        ["security-audit-brief.md"],
      );
    }
  });

  it("hands over the sealed report, which shows nothing of its text", () => {
    const { world, got } = ran.findings;
    assert.ok(existsSync(world.at("spool", requestOf(world.claim), "transfer.age")));
    for (const text of [marker(SECRET), TITLE]) assert.ok(ENDS.findings.report.includes(text));
    assertHidden(world, CANARIES, got);
    assertHidden(ran["a child that failed"].world, CANARIES, ran["a child that failed"].got);
    assert.ok(!existsSync(ran["nothing delivered"].world.at("spool")));
  });

  it("starts no Launcher when the host is not ready, and says the refusal outside", async () => {
    const world = hostWith({ report: fixture("pr-clean") });
    const got = await stage(world, { host: { env: {} } });
    assert.deepEqual(got.launches, []);
    assert.ok(got.lines.some((line) => line.endsWith(settingsLine(HOST_SETTING))));
    assert.equal(got.trace.launcherCode, undefined);
    assert.deepEqual(got.outcome, { outcome: "failed", state: "error" });
    assert.match(
      got.commands.find(([name]) => name === "release")[1],
      /--refused reporting-eligibility /,
    );
    assert.deepEqual(got.gh, []);
    assert.deepEqual(readdirSync(world.at("state")), []);
  });

  it("starts no Launcher after a failed package check, and says the refusal outside", async () => {
    const world = hostWith({ report: fixture("pr-clean") });
    toolIn(world.root, [refused("package")]);
    const got = await stage(world);
    assert.deepEqual(got.launches, []);
    assert.equal(got.lines.filter((line) => line.endsWith(packageLine("package"))).length, 1);
    assert.deepEqual(got.outcome, { outcome: "failed", state: "error" });
    assert.match(
      got.commands.find(([name]) => name === "release")[1],
      /--refused reporting-eligibility /,
    );
    assert.deepEqual([got.gh, world.calls()], [[], []]);
    assert.deepEqual(readdirSync(world.at("state")), []);
  });

  it("is cancelled when a stop comes during the package check, and starts no Launcher", async () => {
    const world = hostWith({ report: fixture("pr-clean") });
    const tool = toolIn(world.root, [{ ...follows(), delay: 1000 }]);
    const stopping = new AbortController();
    const running = stage(world, { stopping });
    await until(() => tool.calls().length === 1);
    stopping.abort();
    const got = await running;
    assert.deepEqual(got.outcome, { outcome: "cancelled" });
    assert.deepEqual(got.launches, []);
    assert.deepEqual(readdirSync(world.at("state")), []);
  });

  it("checks the package against the Stage's trusted commit, never the audited head", async () => {
    const world = hostWith({ report: fixture("pr-clean") });
    const tool = toolIn(world.root);
    const prHead = "c".repeat(40);
    const got = await stage(world, { prHead, launch: async () => ({ started: false }) });
    const [{ confidential, trustedRef }] = got.launches;
    assert.deepEqual([confidential.head, trustedRef], [prHead, world.run.head]);
    assert.deepEqual(
      tool.calls().map(({ args }) => args.at(-1)),
      [world.run.head],
    );
    assert.equal(confidential.check.result.consumer_commit, world.run.head);
  });

  it("hands over its own report when the check after the audit fails", async () => {
    const world = hostWith({ report: fixture("pr-clean") });
    const tool = toolIn(world.root, [follows(), refused("approval")]);
    const got = await stage(world);
    assert.equal(got.lines.filter((line) => line.endsWith(packageLine("approval"))).length, 1);
    assert.ok(existsSync(world.at("spool", requestOf(world.claim), "transfer.age")));
    assert.equal(readRecord(world.at("state"), world.claim).package.after, "failed");
    assert.equal(tool.calls().length, 2);
  });

  const EARLY = {
    "could not be started": [{ started: false }, undefined, false],
    "was refused": [{ started: true, admitted: false, code: 20 }, 20, true],
    "ended before its admission": [{ started: true, admitted: false, code: 2 }, 2, false],
  };
  for (const [what, [answer, code, refused]] of Object.entries(EARLY)) {
    it(`is held, with no hand-over, when the audit ${what}`, async () => {
      const world = hostWith({ report: fixture("pr-clean") });
      const confidential = confidentialOf(world);
      confidential.finish = () => assert.fail("a hand-over");
      const got = await stage(world, { launch: async () => answer, confidential });
      assert.deepEqual(got.outcome, { outcome: "failed", state: refused ? "error" : "failure" });
      assert.equal(got.trace.launcherCode, code);
      const released = got.commands.find(([name]) => name === "release")[1];
      assert.equal(/--refused reporting-eligibility /.test(released), refused);
      assert.equal(got.usage, null);
      assert.deepEqual(got.gh, []);
      const said = got.lines.filter((line) => line.includes("could not be started"));
      assert.equal(said.length, answer.started ? 0 : 1);
    });
  }

  it("gives an admitted audit the same code, whatever its process ended with", async () => {
    const world = hostWith({ report: fixture("pr-clean") });
    const launch = async () => ({ started: true, admitted: true, code: 7 });
    assert.equal((await stage(world, { launch })).trace.launcherCode, 0);
  });

  it("asks the policy of the trusted commit, never the one of the audited checkout", async () => {
    for (const [policy, next, asked] of [
      [undefined, PRIVATE_TEXT, true],
      [PRIVATE_TEXT, policyText("orchestrate"), false],
    ]) {
      const world = hostWith({ report: fixture("pr-clean"), policy });
      const { cwd } = world.run.options;
      writeFileSync(join(cwd, POLICY_PATH), next);
      execFileSync("git", [...COMMIT, "-qam", "next"], { cwd });
      const launch = async () => (asked ? { started: false } : 1);
      const { launches } = await stage(world, { launch, ...(asked ? {} : { started: null }) });
      assert.equal("confidential" in launches[0], asked);
    }
  });

  it("is cancelled with the engine, and the next sweep hands it over", async () => {
    const world = hostWith({ report: fixture("pr-clean"), remembers: true });
    const got = await stage(world, { cancelAt: "volumes" });
    assert.deepEqual(got.outcome, { outcome: "cancelled" });
    assert.ok(!got.commands.some(([name]) => name === "release"));
    assert.deepEqual(readdirSync(world.at("spool")), []);
    await confidentialOf(world).atSweep(new AbortController().signal);
    assert.ok(existsSync(world.at("spool", requestOf(world.claim))));
    assert.equal(world.record().state, "cancelled");
  });

  it("goes through the engine's own launcher to a real child, which refuses a made-up age", async () => {
    const world = hostWith({ report: fixture("pr-clean") });
    const { run } = world;
    const launcher = createLauncher({
      runner: () => assert.fail("the engine's own process ran a command"),
      env: run.stageEnv,
      cwd: run.options.cwd,
      stateDir: run.stateDir,
      hostEnv: run.env,
      platform: "linux",
      log: () => {},
    });
    const got = await stage(world, { launch: launcher });
    assert.equal(got.trace.launcherCode, 1);
    assert.deepEqual(world.left(), ["confidential"], "nothing of it stays");
  });
});

describe("a security Stage whose Claim no longer fits", () => {
  const MOVED = "c".repeat(40);
  /** A folder where the policy's file belongs: Git names it, and no policy can be read. */
  const FOLDER = Symbol("a folder");
  /** A host whose trusted commit holds `policy`, none at all for null, or a folder in its place. */
  function trusting(policy) {
    const text = typeof policy === "string" ? policy : PRIVATE_TEXT;
    const world = hostWith({ report: fixture("pr-clean"), policy: text });
    if (typeof policy === "string") return world;
    const at = { cwd: world.run.options.cwd, encoding: "utf8" };
    execFileSync("git", ["rm", "-q", POLICY_PATH], at);
    if (policy === FOLDER) {
      const folder = join(at.cwd, POLICY_PATH);
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "inside"), "x");
      execFileSync("git", ["add", POLICY_PATH], at);
    }
    execFileSync("git", [...COMMIT, "-qm", "x"], at);
    const head = execFileSync("git", ["rev-parse", "HEAD"], at).trim();
    return { ...world, run: { ...world.run, head } };
  }
  async function ran(policy, started) {
    const world = trusting(policy);
    const tool = toolIn(world.root);
    const got = await stage(world, {
      launch: async () => ({ started: false }),
      ...(started === undefined ? {} : { started: started && started(world.run.head) }),
    });
    const [, , , check] = got.commands.find(([name]) => name === "check");
    const changed = got.lines.filter((l) => CHANGED.test(l));
    return { ...got, tool, check: JSON.parse(check), changed };
  }
  const CHANGED = /is not the one the security Claim was written for/;
  const checkOf = (refused) =>
    securityStageCheck({
      jobResult: "failure",
      auditResult: "incomplete",
      fixPushed: false,
      refused,
    });
  const bound = (head) => ({ head, base: HEAD_BASE });
  const ended = async (policy, started, refused) => {
    const got = await ran(policy, started);
    assert.equal(got.launches.length, 0);
    assert.deepEqual(got.tool.calls(), [], "no package tool was asked");
    assert.equal(got.changed.length, 1);
    assert.deepEqual(got.check, checkOf(refused));
  };

  it("is refused under a confidential policy when the Claim has no base", async () => {
    await ended(policyText("orchestrate"), null, "reporting-eligibility");
  });

  it("is refused when the Claim has a base and the policy asks for no confidential audit", async () => {
    for (const policy of [PRIVATE_TEXT, null]) await ended(policy, bound, "reporting-eligibility");
  });

  it("is held when the pull request's head or base is not the one the Claim has", async () => {
    for (const started of [
      () => ({ head: MOVED, base: HEAD_BASE }),
      (head) => ({ head, base: MOVED }),
    ])
      await ended(policyText("orchestrate"), started, "");
  });

  it("leaves a policy that cannot be read to the Launcher, with a base and without one", async () => {
    for (const policy of ["{", FOLDER]) {
      for (const started of [bound, null]) {
        const got = await ran(policy, started);
        assert.equal(got.launches.length, 1);
        assert.deepEqual(got.changed, []);
        assert.ok(!("confidential" in got.launches[0]));
      }
    }
  });
});

/** What the advisory of a private audit takes from the clock, each in its exact form. */
const CLOCKED = [
  /(?<=- Captured at \(UTC\): )\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ(?=\\)/g,
  /(?<=\[Security audit\] )\d{4}-\d\d-\d\d(?= — )/g,
];
/** The same value without these two, which have to be there once: two Stages do not run at one time. */
function timeless(value) {
  let text = JSON.stringify(value);
  for (const form of CLOCKED) {
    assert.equal(text.match(form)?.length, 1, String(form));
    text = text.replace(form, "TIME");
  }
  return JSON.parse(text);
}

describe("a repository without a confidential policy", () => {
  it("has the same Stage as an engine that knows no confidential audit", async () => {
    const world = hostWith({ report: fixture("pr-clean"), policy: PRIVATE_TEXT });
    execFileSync("git", ["rm", "-q", POLICY_PATH], { cwd: world.run.options.cwd });
    const at = { cwd: world.run.options.cwd, encoding: "utf8" };
    execFileSync("git", [...COMMIT, "-qm", "x"], at);
    const bare = {
      ...world,
      run: { ...world.run, head: execFileSync("git", ["rev-parse", "HEAD"], at).trim() },
    };
    const launch = async (opts) => {
      assert.ok(!("confidential" in opts));
      writeFileSync(opts.resultPath, fixture("pr-clean"));
      writeFileSync(opts.transcriptPath, "transcript");
      writeFileSync(opts.usagePath, "{}");
      return 0;
    };
    for (const [name, host] of [
      ["private", world],
      ["none", bare],
    ]) {
      const commands = [];
      const confidential = confidentialOf(host, {
        onCommand: (command) => commands.push(command[0]),
      });
      const shown = (got) => {
        const { launches, ...rest } = got;
        const all = { ...rest, launches: launches.map(({ signal: _, ...opts }) => opts) };
        return timeless(own(host, all));
      };
      const got = shown(await stage(host, { launch, confidential, started: null }));
      rmSync(host.at("runs"), { recursive: true });
      const without = shown(await stage(host, { launch, confidential: null, started: null }));
      rmSync(host.at("runs"), { recursive: true });
      assert.deepEqual(got, without, name);
      assert.equal(got.outcome.state, "success");
      assert.ok(commands.length >= 1 && commands.length <= 4, `${commands.length} commands`);
      assert.ok(commands.every((command) => command === "git"));
      assert.deepEqual(host.left(), []);
      assert.deepEqual(readdirSync(host.at("spool")), []);
    }
  });
});

const TOKEN = randomBytes(20).toString("hex");
/** A made-up GitHub that lets an engine start and sweep once. `comments` holds the lease. */
function github() {
  const comments = [];
  const answer = (args) => {
    const joined = args.join(" ");
    if (joined === "api -i user") return ok('HTTP/2.0 200 OK\r\n\r\n{"login":"dev-user"}');
    if (joined.includes("collaborators/dev-user/permission")) return ok("write\n");
    if (args[1]?.startsWith("user/repos")) {
      return ok(JSON.stringify([[{ full_name: "o/r", permissions: { push: true } }]]));
    }
    if (joined.includes("issues?state=open")) {
      const control = { number: 1, user: { login: "dev-user" }, body: "<!-- factory:control -->" };
      return ok(JSON.stringify([[control]]));
    }
    if (args[1] === "graphql") {
      const pageInfo = { hasNextPage: false, endCursor: null };
      if (!joined.includes("issue(number:")) {
        const repository = STATES.map((_, i) => [`s${i}`, { pageInfo, nodes: [] }]);
        return ok(JSON.stringify({ data: { repository: Object.fromEntries(repository) } }));
      }
      const nodes = comments.map(({ id, body }) => ({
        databaseId: id,
        author: { login: "dev-user" },
        editor: null,
        body,
        createdAt: "2026-12-03T09:00:00Z",
      }));
      const issue = { comments: { pageInfo, nodes } };
      return ok(JSON.stringify({ data: { repository: { issue } } }));
    }
    const file = args[args.indexOf("--input") + 1];
    if (args.includes("--input") && file !== "-") {
      const { body } = JSON.parse(readFileSync(file, "utf8"));
      const at = args.find((arg) => /issues\/comments\/\d+$/.test(arg));
      if (at === undefined) {
        comments.push({ id: 500 + comments.length, body });
        return ok(JSON.stringify({ id: comments.at(-1).id, html_url: "u" }));
      }
      comments.find(({ id }) => id === Number(at.split("/").at(-1))).body = body;
      return ok("{}");
    }
    if (joined.includes("AGENT_KIT_FACTORY_ENABLED")) return ok("true\n");
    if (joined.includes("contents/")) return { status: 1, stdout: "", stderr: "HTTP 404" };
    if (joined.includes("--jq .default_branch")) return ok("main\n");
    if (joined.includes("{default_branch, id}")) {
      return ok(JSON.stringify({ default_branch: "main", id: SOURCE }));
    }
    return ok("{}");
  };
  return { answer, comments };
}

/**
 * `factory run` on `world`, whose state folder is the engine's own. `on` is told each command
 * of the clean-ups before it runs, with a way to signal the engine and to take its lease.
 */
async function engine(
  world,
  { on = () => {}, env = {}, args = ["--once"], clock = Date.now, github: answers } = {},
) {
  const home = world.root;
  mkdirSync(stateDirOf(home, "o/r"), { recursive: true });
  const { answer, comments } = github();
  const handlers = new Map();
  const act = {
    stop: () => handlers.get("SIGINT")(),
    takeLease() {
      const expires = new Date(Date.now() + 3_600_000).toISOString();
      // The oldest lease that still runs is the one that counts.
      comments.unshift({ id: 499, body: renderLease({ id: "other", host: "beta", expires }) });
    },
  };
  const commands = [];
  const real = runnerOf(world.root);
  const told = (cmd, given) => {
    commands.push([cmd, ...given].join(" "));
    if (cmd === "docker") on(given.join(" "), act, commands);
  };
  const runner = (cmd, given, opts) => {
    told(cmd, given);
    if (cmd === "gh") return answers?.(given) ?? answer(given);
    if (cmd === "git" && given[0] === "fetch") return ok();
    if (cmd === "git" && given.join(" ").includes("FETCH_HEAD")) return ok(`${world.run.head}\n`);
    if (cmd === "git" || cmd === "docker") return real(cmd, given, opts);
    return { status: null, stdout: "", stderr: "ENOENT" };
  };
  runner.start = (cmd, given, opts) => {
    told(cmd, given);
    return real.start(cmd, given, opts);
  };
  const out = [];
  const err = [];
  const code = await main(["factory", "run", ...args, "--repo", "o/r"], {
    cwd: world.run.options.cwd,
    stdout: (line) => out.push(line),
    stderr: (line) => err.push(line),
    runner,
    env: {
      AGENT_KIT_GITHUB_TOKEN: TOKEN,
      ANTHROPIC_API_KEY: world.run.stageEnv.ANTHROPIC_API_KEY,
      [HOST_SETTING]: join(world.root, "host.json"),
      // A host that is set up starts its engine through the package tool.
      AGENT_KIT_HOST_PACKAGE: String(process.ppid),
      ...env,
    },
    clock,
    signals: { on: (name, fn) => handlers.set(name, fn), off: (name) => handlers.delete(name) },
    engineHost: {
      host: "alpha",
      home,
      pid: process.pid,
      uuid: () => "me",
      platform: "linux",
      accounts: accountsOf(world.root),
      sleep: (_, signal) =>
        new Promise((resolve) => {
          const timer = setTimeout(resolve, 10);
          signal?.addEventListener("abort", () => (clearTimeout(timer), resolve()), { once: true });
        }),
    },
  });
  const swept = out.some((line) => line.includes("factory sweep:"));
  return { code, out: out.join("\n"), err: err.join("\n"), commands, comments, swept };
}

describe("factory run, with an audit that an earlier engine left", () => {
  let left;
  before(async () => {
    left = withHost(makeWorld({ report: fixture("pr-clean"), remembers: "named" }));
    await engineRun(left, "audit", { child: 5 });
  });
  /** The host with its records where `factory run` keeps them. */
  const found = () => {
    const world = copyOf(left);
    const stateDir = stateDirOf(world.root, "o/r");
    mkdirSync(join(stateDir, ".."), { recursive: true });
    execFileSync("/bin/mv", [world.run.stateDir, stateDir]);
    world.run.stateDir = stateDir;
    return world;
  };
  const record = ({ run, claim }) =>
    JSON.parse(readFileSync(join(run.stateDir, "confidential", claim, "record.json"), "utf8"));
  const locks = ({ run }) => readdirSync(run.stateDir).filter((name) => /lock/.test(name));

  it("finishes it at the start, before its general clean-up", async () => {
    const world = found();
    const { code, commands, comments, swept } = await engine(world);
    assert.equal(code, 0);
    assert.equal(record(world).handed_over, true);
    assert.deepEqual(readdirSync(world.root + "/bin/things"), []);
    const own_ = commands.findIndex((command) => command.startsWith("docker volume rm"));
    const general = commands.findIndex((command) => command.startsWith("docker ps -aq"));
    assert.ok(own_ >= 0 && own_ < general);
    assert.equal(swept, true);
    assert.match(comments[0].body, /released=1/);
    assert.deepEqual(locks(world), []);
  });

  it("keeps the sandbox of a run it could not finish out of the general clean-up", async () => {
    const world = found();
    writeFileSync(
      join(world.root, "bin", "broken.json"),
      JSON.stringify({ "volume ls --format": { status: 1 } }),
    );
    const { id } = record(world).sandbox;
    const { code, out, commands } = await engine(world);
    assert.equal(code, 0);
    assert.equal(
      out.split(leftLine(world.claim)).length,
      2,
      "one line for the start and the sweep",
    );
    assert.ok(commands.some((command) => /^docker ps -a .*\{\{\.Label/.test(command)));
    assert.ok(!commands.some((command) => / -f .*rm|rm -f/.test(command) && command.includes(id)));
  });

  const isGeneral = (command) => /^docker ps -aq? /.test(command);
  /** The start's own call, and the sweep's: the second one after the general clean-up. */
  const CALLS = {
    "at a start": (command) => command.includes("rm --force --volumes"),
    "in a sweep": (command, commands) =>
      command.includes("rm --force --volumes") &&
      commands.some((c) => c.startsWith("docker ps -a ")),
  };
  for (const [when, isIt] of Object.entries(CALLS)) {
    const during = async (act_) => {
      const world = found();
      // At the start nothing is removed, so the sweep finds the same work again.
      const broken = join(world.root, "bin", "broken.json");
      if (when === "in a sweep") writeFileSync(broken, '{"info":{"status":1}}');
      let acted = 0;
      const got = await engine(world, {
        args: [],
        on(command, act, commands) {
          if (when === "in a sweep" && command.startsWith("ps -a ")) rmSync(broken);
          if (acted === 0 && isIt(command, commands)) {
            acted += 1;
            act_(act);
          }
        },
      });
      assert.equal(acted, 1);
      assert.deepEqual(locks(world), []);
      assert.equal(got.swept, false, "no sweep and no Stage after it");
      assert.equal(record(world).handed_over, undefined);
      return got;
    };

    it(`stops at the first Ctrl-C ${when}`, async () => {
      const { code, comments, out } = await during((act) => act.stop());
      assert.equal(code, 0);
      assert.match(out, /draining/);
      assert.match(comments[0].body, /released=1/);
    });

    it(`stops at once at the second Ctrl-C ${when}`, async () => {
      const { code, comments, commands } = await during((act) => (act.stop(), act.stop()));
      assert.equal(code, 130);
      if (when === "at a start") assert.ok(!commands.some(isGeneral));
      assert.match(comments[0].body, /released=1/);
    });

    it(`stops when another engine takes the lease ${when}`, async () => {
      const { code, comments, err, commands } = await during((act) => act.takeLease());
      assert.equal(code, 1);
      if (when === "at a start") assert.ok(!commands.some(isGeneral));
      assert.match(err, /is now held by beta: stopping/);
      assert.match(comments[0].body, /id=other/);
      assert.doesNotMatch(comments[0].body, /released=1/, "the other one's lease stays");
      assert.match(comments[1].body, /released=1/);
    });
  }

  it("counts the lease's age from the first sweep when there is nothing to finish", async () => {
    for (const isLeft of [false, true]) {
      const world = found();
      if (!isLeft) rmSync(join(world.run.stateDir, "confidential"), { recursive: true });
      let late = 0;
      const { code, err } = await engine(world, {
        clock: () => Date.now() + late,
        // The general clean-up takes most of a lease, and then GitHub fails.
        on: (command) => command.startsWith("ps -a") && (late = 270_000),
        github: (args) =>
          late > 0 && args.some((arg) => arg.includes("issues?state=open"))
            ? { status: 1, stdout: "", stderr: "HTTP 502" }
            : undefined,
      });
      assert.match(err, /the Engine lease could not be renewed/);
      assert.equal(/is about to lapse/.test(err), isLeft);
      assert.equal(code, isLeft ? 1 : 0);
    }
  });

  it("runs the same commands as ever when there is nothing to finish", async () => {
    const runs = [];
    for (const env of [{}, { [HOST_SETTING]: undefined }]) {
      const world = found();
      rmSync(join(world.run.stateDir, "confidential"), { recursive: true });
      const { code, commands, out } = await engine(world, { env });
      assert.equal(code, 0);
      assert.ok(!commands.some((command) => command.includes("info --format {{.ID}}")));
      runs.push([
        commands.map((command) => command.replaceAll(/\/\S*/g, "PATH")),
        out.replaceAll(world.root, "WORLD"),
      ]);
    }
    assert.deepEqual(runs[0][0], runs[1][0]);
  });
});
