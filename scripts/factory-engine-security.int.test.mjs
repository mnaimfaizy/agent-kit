// The Orchestrate engine's security Stage (#649): the audit through the Launcher over a fake one,
// its brief from trusted files, the draft advisory published in the engine's process, and the
// verdict fed to security-check.
import assert from "node:assert/strict";
import { test } from "node:test";

import { securityStageCheck } from "../cli/src/factory/checks/security.mjs";
import { placeFindings } from "../.github/agent-runtime/security-fix.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FINDINGS_LEDGER,
  probeAdvisoryWrite,
  THREAT_MODEL,
} from "../cli/src/factory/security/audit.mjs";
import {
  FACTORY_THREAT_PACK,
  threatPackPathsFromCaller,
} from "../cli/src/factory/security/threat-pack.mjs";
import { PAT_PERMISSIONS } from "../cli/src/factory/setup/command.mjs";
import { signalsOf } from "../cli/src/factory/run/launch.mjs";
import { createPipelines, TRUSTED_READS } from "../cli/src/factory/run/pipelines.mjs";
import { STAGE_WIRED_HARNESSES } from "../cli/src/factory/run/secrets.mjs";
import { SUPPORT_TABLE } from "../cli/src/harness/support-levels.mjs";
import { runnerFor } from "../cli/src/exec.mjs";
import { POLICY_PATH } from "../cli/src/security/audit-gate.mjs";
import { runStage } from "../cli/src/stage.mjs";
import {
  AGENT_PLAYS,
  fakeModelApi,
  fakeTimers,
  git,
  isAgentStep,
  REAL_KEY,
  spawnAsyncFor,
  spawnFor,
  tmp,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, stageHost } from "./cli-stage-fixtures.mjs";
import { PRIVATE_TEXT } from "./reporting-eligibility-fixtures.mjs";
import {
  advisoryPayload,
  buildAuditBrief,
  parseReport,
  resolveAuditSettings,
} from "../cli/src/factory/security/audit.mjs";

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);
const TRUSTED = "c".repeat(40);
const REPOSITORY_ID = 424242;
const CLEAN =
  "## Security audit report\n\n- **Mode:** pr\n- **Finding count:** 0\n\n### Findings\n\nNone.\n";
const FOUND =
  "## Security audit report\n\n- **Finding count:** 1\n\n### F1 — a hole\n\n- **Severity:** High\n";

/**
 * One security Stage run over fakes; `opts` shapes what the Launcher and the advisories API do,
 * and `more` replaces parts of the context.
 */
function run({
  report = CLEAN,
  code = 0,
  session = "transcript",
  publish = 0,
  head = HEAD,
  env = { AGENT_KIT_HARNESS: "claude-code", ANTHROPIC_API_KEY: "sk-test" },
  limits = 0,
  cancelAt,
  files = {},
  diffStatus = 0,
  probe = "HTTP 422",
  sleep,
  checkout,
  target = HEAD,
  patch,
  repoGit,
  targetBase = BASE,
  pushStatus = 0,
  errorLog = null,
  usage = "{}",
  repositoryId = REPOSITORY_ID,
  more = {},
} = {}) {
  const calls = [];
  // Every API call and its input in order, so two runs can be compared whole.
  const asked = [];
  const written = new Map();
  const disk = new Map();
  const controller = new AbortController();
  const advisories = [];
  const checks = [];
  const logs = [];
  // What the publish of a Fix pass patch writes: pushes, the issue note, reviews, advisory edits.
  const pushes = [];
  const writes = [];
  const ctx = {
    repo: "o/r",
    identity: "dev",
    issue: 7,
    stage: "security",
    attempt: 1,
    claim: "n7a1",
    signal: controller.signal,
    env,
    gh: (args, input) => {
      asked.push([args, input ?? null]);
      if (args.some((a) => a.includes("/security-advisories?state=draft"))) {
        const drafts = advisories.map((a) => ({ ...a, ghsa_id: "GHSA-aaaa-bbbb-cccc" }));
        return { status: 0, stdout: JSON.stringify([drafts]), stderr: "" };
      }
      const written = args.find((a) => /\/(comments|reviews)$|\/security-advisories\/GHSA/.test(a));
      if (written) {
        writes.push([written, JSON.parse(input)]);
        return { status: 0, stdout: "{}", stderr: "" };
      }
      if (args.some((a) => a.endsWith("/security-advisories")) && input === "{}") {
        calls.push(["probe"]);
        return { status: 1, stdout: "", stderr: probe };
      }
      if (args.some((a) => a.endsWith("/security-advisories"))) {
        advisories.push(JSON.parse(input));
        return publish === 0
          ? { status: 0, stdout: '{"ghsa_id":"GHSA-x"}', stderr: "" }
          : { status: 1, stdout: "", stderr: "HTTP 403" };
      }
      return { status: 0, stdout: "{}", stderr: "" };
    },
    git: (args, opts = {}) => {
      if (opts.push) {
        pushes.push(args);
        return { status: pushStatus, stdout: "", stderr: "" };
      }
      if (repoGit) return repoGit(args);
      calls.push(["git", args.join(" ")]);
      if (args[0] === "rev-parse" && args[1] === "HEAD") return { status: 0, stdout: `${head}\n` };
      if (args[0] === "rev-parse") return { status: 0, stdout: `${TRUSTED}\n` };
      if (args.includes("--name-only")) return { status: diffStatus, stdout: "src/a.mjs\n" };
      return { status: diffStatus, stdout: "diff --git a/src/a.mjs b/src/a.mjs\n+x\n" };
    },
    trustedCommit: () => TRUSTED,
    repositoryId: () => repositoryId,
    ...(checkout ? { checkout: (sha) => checkout(sha, calls) } : {}),
    readTrusted: (path) => {
      calls.push(["trusted", path]);
      if (path in files && files[path] === null)
        throw new Error(`${path} is not on the default branch`);
      return files[path] ?? `FILE(${path})`;
    },
    runDir: () => "/tmp/agent-kit-test-security",
    writeFile: (path, text) => written.set(path, text),
    readFile: (path) => (disk.has(path) ? Buffer.from(disk.get(path)) : null),
    runId: () => 1,
    now: () => Date.parse("2026-12-04T00:00:00Z"),
    log: (line) => logs.push(line),
    sleep,
    launch: async (opts) => {
      calls.push(["launch", opts]);
      if (cancelAt === "launch") controller.abort();
      if (session !== null) disk.set(opts.transcriptPath, session);
      if (report !== null) disk.set(opts.resultPath, report);
      if (patch && opts.bundlePath) writeFileSync(opts.bundlePath, patch);
      if (errorLog !== null) disk.set(opts.errorLogPath, errorLog);
      if (usage !== null) disk.set(opts.usagePath, usage);
      return code;
    },
    ...more,
  };
  const commands = {
    securityTarget: ({ appendOutput }) => (
      appendOutput("pr_number=12"),
      appendOutput(`head_sha=${target}`),
      appendOutput(`base_sha=${targetBase}`),
      appendOutput("branch=factory/7/attempt-1"),
      0
    ),
    securityStart: ({ args }) => (calls.push(["start", args.join(" ")]), 0),
    limits: ({ args, appendOutput }) => (
      calls.push(["limits", args.join(" ")]),
      appendOutput("flags=--max-turns 5 --max-tokens 900 --scan-minutes 3"),
      limits
    ),
    securityCheck: ({ env: e, args, appendOutput }) => {
      const at = args.indexOf("--refused");
      const check = securityStageCheck({
        jobResult: e.AUDIT_JOB_RESULT,
        auditResult: e.AUDIT_RESULT,
        fixPushed: e.FIX_PUSHED === "true",
        refused: at === -1 ? "" : args[at + 1],
      });
      checks.push(check);
      calls.push(["check", check.state, e.AUDIT_JOB_RESULT, e.AUDIT_RESULT, args.join(" ")]);
      appendOutput(`state=${check.state}`);
      return 0;
    },
    release: ({ args }) => (calls.push(["release", args.join(" ")]), 0),
  };
  const go = () => createPipelines(commands).security(ctx);
  return { go, calls, written, advisories, logs, controller, checks, pushes, writes, asked };
}

/** A fake worktree maker: at `head` (the pull request's head unless told), recording its make and removal. */
const worktree =
  ({ head = HEAD, error } = {}) =>
  (sha, calls) => {
    if (error) return { error };
    calls.push(["checkout", sha]);
    return {
      path: "/wt/stage-1",
      git: (args) => {
        calls.push(["wt-git", args.join(" ")]);
        if (args[0] === "rev-parse") return { status: 0, stdout: `${head}\n` };
        if (args.includes("--name-only")) return { status: 0, stdout: "src/a.mjs\n" };
        return { status: 0, stdout: "diff --git a/src/a.mjs b/src/a.mjs\n+x\n" };
      },
      remove: () => calls.push(["removed"]),
    };
  };

const checkOf = (calls) => calls.find((c) => c[0] === "check").slice(0, 4);

test("a passing audit files the draft advisory and writes `success`, with the usage in the release", async () => {
  const { go, calls, advisories } = run();
  assert.deepEqual(await go(), { outcome: "done", state: "success" });
  assert.deepEqual(
    calls.map((c) => c[0]).filter((n) => n !== "trusted" && n !== "git"),
    ["start", "limits", "probe", "launch", "check", "release"],
  );
  assert.deepEqual(checkOf(calls).slice(1), ["success", "success", "clean"]);
  const launch = calls.find((c) => c[0] === "launch")[1];
  assert.equal(launch.stage, "audit");
  assert.equal(launch.harness, "claude-code");
  assert.equal(launch.trustedRef, TRUSTED);
  assert.deepEqual(launch.limitFlags, {
    "max-turns": "5",
    "max-tokens": "900",
    "scan-minutes": "3",
  });
  assert.match(
    calls.find((c) => c[1] === "limits" || c[0] === "limits")[1],
    /--stage security --harness claude-code/,
  );
  assert.equal(advisories.length, 1);
  assert.match(advisories[0].summary, /clean run/);
  assert.match(calls.find((c) => c[0] === "release")[1], /--stage security --exit-code 0 --usage /);
});

test("the brief is built from the default branch's files and the fenced diff, and nothing reaches the Launcher but paths and settings", async () => {
  const { go, calls, written } = run({ files: { "security/threat-model.md": "THREATS" } });
  await go();
  const read = calls.filter((c) => c[0] === "trusted").map((c) => c[1]);
  assert.deepEqual(
    [...read].sort(),
    [
      // The trusted verdict of a Fix pass (ADR 0055): the first of its files that is
      // no module ends the load.
      ".github/agent-runtime/security-fix.mjs",
      ".github/agent-runtime/implement-publish.mjs",
      ".github/agent-review-response/review-response.mjs",
      ".agents/skills/security-audit/SKILL.md",
      ".agents/skills/security-audit/report-format.md",
      ".github/security-audit/prompt.md",
      "security/findings-ledger.md",
      "security/threat-model.md",
    ].sort(),
  );
  const brief = [...written.values()][0];
  assert.match(brief, /^Mode: pr\nRepository: o\/r\n/);
  assert.match(brief, /<untrusted_pr_diff>[\s\S]*src\/a\.mjs[\s\S]*<\/untrusted_pr_diff>/);
  assert.match(brief, /THREATS/);
  assert.match(brief, /FILE\(\.github\/security-audit\/prompt\.md\)/);
  // No GitHub token, and no environment at all, goes into the Launcher's call: its environment is the
  // engine's (the model keys and settings), and the pipeline hands it none.
  const launch = calls.find((c) => c[0] === "launch")[1];
  assert.ok(!("env" in launch));
  assert.ok(
    !/GH_TOKEN|GITHUB|ghp_|x-access-token/i.test(
      JSON.stringify(launch).replace(/"signal":\{[^}]*\}/, ""),
    ),
  );
});

test("the pending status and the answer name the Claim: the pull request's link with its nonce", async () => {
  for (const opts of [{}, { code: 1, report: "half a report" }]) {
    const { go, calls } = run(opts);
    await go();
    const link = "--run-url https://github.com/o/r/pull/12#n7a1";
    assert.match(
      calls.find((c) => c[0] === "start")[1],
      new RegExp(`^--sha [0-9a-f]{40} ${link}$`),
    );
    assert.ok(calls.find((c) => c[0] === "check")[4].includes(link));
  }
});

test("a finding holds: the advisory is filed and the check is failing", async () => {
  const { go, calls, advisories } = run({ report: FOUND });
  assert.deepEqual(await go(), { outcome: "failed", state: "failure" });
  assert.deepEqual(checkOf(calls).slice(1), ["failure", "success", "held"]);
  assert.match(advisories[0].summary, /1 finding\(s\), max=high/);
  assert.equal(advisories[0].severity, "high");
});

test("a Launcher failure holds, and files the failed run's transcript as a draft", async () => {
  const { go, calls, advisories } = run({ code: 1, report: "half a report" });
  assert.equal((await go()).outcome, "failed");
  assert.deepEqual(checkOf(calls).slice(1), ["failure", "failure", "incomplete"]);
  assert.match(advisories[0].summary, /failed run: empty report/);
  assert.match(advisories[0].description, /the report the incomplete run left/);
});

test("a Launcher that never ran the agent files nothing and holds", async () => {
  const { go, calls, advisories } = run({ code: 1, report: null, session: null });
  assert.equal((await go()).outcome, "failed");
  assert.deepEqual(advisories, []);
  assert.deepEqual(checkOf(calls).slice(1), ["failure", "failure", "incomplete"]);
});

test("a missing verdict (no report) holds", async () => {
  const { go, calls, advisories } = run({ report: null });
  assert.equal((await go()).outcome, "failed");
  assert.deepEqual(checkOf(calls).slice(1), ["failure", "failure", "incomplete"]);
  assert.match(advisories[0].summary, /empty report/);
});

test("a malformed verdict (a header count the headings do not match) holds", async () => {
  const bad = "## Security audit report\n\n- **Finding count:** 3\n\n### Findings\n\nNone.\n";
  const { go, calls } = run({ report: bad });
  assert.equal((await go()).outcome, "failed");
  assert.deepEqual(checkOf(calls).slice(1), ["failure", "success", "incomplete"]);
});

test("a publish failure holds, even for a clean report", async () => {
  const { go, calls, advisories } = run({ publish: 1 });
  assert.equal((await go()).outcome, "failed");
  assert.equal(advisories.length, 3);
  assert.deepEqual(checkOf(calls).slice(1), ["failure", "failure", "incomplete"]);
});

test("a cancelled run leaves no check verdict and no release", async () => {
  const { go, calls, advisories } = run({ cancelAt: "launch" });
  assert.deepEqual(await go(), { outcome: "cancelled" });
  assert.ok(!calls.some((c) => c[0] === "check" || c[0] === "release"));
  assert.deepEqual(advisories, []);
});

test("a harness below tried for the audit fails before the Launcher starts, and holds", async () => {
  for (const harness of ["gemini", "antigravity", "opencode", "cursor", "custom:mine"]) {
    const { go, calls, checks } = run({ env: { AGENT_KIT_FACTORY_SECURITY_HARNESS: harness } });
    assert.equal((await go()).outcome, "failed", harness);
    assert.ok(!calls.some((c) => c[0] === "launch" || c[0] === "limits"), harness);
    // Refused for a reason only a maintainer can fix: the check says so (#687), and the sweep pauses.
    assert.deepEqual(
      [checks[0].state, checks[0].description],
      ["error", `harness ${harness.replace(/:.*/, "")} not wired`],
      harness,
    );
  }
});

test("a harness below tried is refused in the engine's own words, with no flag it cannot set (#814)", () => {
  const refused = (harness) =>
    resolveAuditSettings({ AGENT_KIT_FACTORY_SECURITY_HARNESS: harness }).refused;
  const hint =
    "Set AGENT_KIT_FACTORY_SECURITY_HARNESS to claude-code or codex, or unset it for claude-code.";
  assert.equal(
    refused("gemini"),
    `Gemini CLI on the security-audit Stage is at Support Level documented, below tried, and the Factory's security Stage runs only at tried or above. ${hint}`,
  );
  // opencode is not wired for the audit at all, so a level is not the reason.
  assert.equal(
    refused("opencode"),
    `opencode runs the Deep scan alone, so the security audit does not run it. ${hint}`,
  );
  for (const harness of ["gemini", "antigravity", "opencode", "cursor", "custom:mine"]) {
    assert.doesNotMatch(refused(harness), /Proving run|--proving-run/, harness);
  }
});

test("a refused audit's release carries the refusal as well as the check (#687)", async () => {
  const { go, calls } = run({ env: { AGENT_KIT_FACTORY_SECURITY_HARNESS: "opencode" } });
  await go();
  assert.match(calls.find((c) => c[0] === "release")[1], /--refused harness:opencode/);
  const ran = run();
  await ran.go();
  assert.doesNotMatch(ran.calls.find((c) => c[0] === "release")[1], /--refused/);
});

test("a model key the engine does not hold refuses the audit before the Launcher, naming the secret (#687)", async () => {
  for (const [harness, secret] of [
    ["claude-code", "claude_code_oauth_token"],
    ["codex", "openai_api_key"],
  ]) {
    const { go, calls, checks } = run({
      env: { AGENT_KIT_FACTORY_SECURITY_HARNESS: harness, UNRELATED_KEY: "x" },
    });
    assert.equal((await go()).outcome, "failed", harness);
    assert.ok(!calls.some((c) => c[0] === "launch" || c[0] === "limits" || c[0] === "probe"));
    assert.deepEqual(
      [checks[0].state, checks[0].description],
      ["error", `needs secret ${secret}`],
      harness,
    );
  }
  // Any key of the harness's own is enough.
  const { go, calls } = run({
    env: { AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex", CODEX_API_KEY: "k" },
  });
  await go();
  assert.ok(calls.some((c) => c[0] === "launch"));
});

test("a token the advisories endpoint refuses is an advisories-token refusal; a flaky probe is not (#687)", async () => {
  for (const probe of ["HTTP 401", "HTTP 403", "HTTP 404"]) {
    const { go, calls, checks } = run({ probe });
    await go();
    assert.ok(!calls.some((c) => c[0] === "launch"), probe);
    assert.deepEqual(
      [checks[0].state, checks[0].description],
      ["error", "needs advisories token"],
      probe,
    );
  }
  const { go, checks } = run({ probe: "HTTP 502" });
  await go();
  assert.deepEqual([checks[0].state, checks[0].description], ["failure", "no audit result"]);
});

test("limits that refuse, a checkout that is not the head, and a missing trusted file start no Launcher run", async () => {
  for (const opts of [{ limits: 1 }, { head: "d".repeat(40) }, { diffStatus: 1 }]) {
    const { go, calls } = run(opts);
    assert.equal((await go()).outcome, "failed", JSON.stringify(opts));
    assert.ok(!calls.some((c) => c[0] === "launch"), JSON.stringify(opts));
    assert.deepEqual(checkOf(calls).slice(1, 2), ["failure"], JSON.stringify(opts));
  }
});

test("the audit's model and effort resolve as the Workflow engine's Caller does", () => {
  assert.deepEqual(resolveAuditSettings({}), {
    harness: "claude-code",
    model: undefined,
    effort: undefined,
    notes: [],
  });
  const own = resolveAuditSettings({
    AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex",
    AGENT_KIT_HARNESS: "claude-code",
    AGENT_KIT_SECURITY_AUDIT_HARNESS: "claude-code",
    AGENT_KIT_SECURITY_AUDIT_MODEL: "gpt-6.2-sol",
    AGENT_KIT_SECURITY_AUDIT_EFFORT: "ultra",
  });
  assert.equal(own.harness, "codex");
  assert.equal(own.model, "gpt-6.2-sol");
  assert.equal(own.effort, "ultra");
  // An inherited model or effort the harness cannot use is dropped with a note; the Stage's own is refused.
  const inherited = resolveAuditSettings({
    AGENT_KIT_MODEL: "gpt-6.2-sol",
    AGENT_KIT_EFFORT: "ultra",
  });
  assert.equal(inherited.model, undefined);
  assert.equal(inherited.effort, undefined);
  assert.equal(inherited.notes.length, 2);
  assert.match(
    resolveAuditSettings({ AGENT_KIT_SECURITY_AUDIT_MODEL: "gpt-5" }).refused,
    /another provider/,
  );
  assert.match(
    resolveAuditSettings({ AGENT_KIT_SECURITY_AUDIT_EFFORT: "ultra" }).refused,
    /effort/,
  );
  assert.match(resolveAuditSettings({ AGENT_KIT_MODEL: "bad model" }).refused, /plain model id/);
  assert.match(
    resolveAuditSettings({ AGENT_KIT_FACTORY_SECURITY_HARNESS: "nope" }).refused,
    /Unknown harness/,
  );
});

test("the audit's harness comes from AGENT_KIT_FACTORY_SECURITY_HARNESS alone, and defaults to claude-code", () => {
  assert.equal(resolveAuditSettings({}).harness, "claude-code");
  // The shared variables no longer pick it, alone or together.
  for (const env of [
    { AGENT_KIT_SECURITY_AUDIT_HARNESS: "codex" },
    { AGENT_KIT_HARNESS: "codex" },
    { AGENT_KIT_SECURITY_AUDIT_HARNESS: "codex", AGENT_KIT_HARNESS: "codex" },
    { AGENT_KIT_SECURITY_AUDIT_HARNESS: "gemini", AGENT_KIT_HARNESS: "cursor" },
  ]) {
    assert.equal(resolveAuditSettings(env).harness, "claude-code", JSON.stringify(env));
  }
  // The Factory variable wins over both, whatever they hold.
  for (const shared of ["claude-code", "gemini", "cursor", "nope"]) {
    const got = resolveAuditSettings({
      AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex",
      AGENT_KIT_SECURITY_AUDIT_HARNESS: shared,
      AGENT_KIT_HARNESS: shared,
    });
    assert.equal(got.harness, "codex", shared);
  }
  // An empty value is unset.
  assert.equal(
    resolveAuditSettings({ AGENT_KIT_FACTORY_SECURITY_HARNESS: "" }).harness,
    "claude-code",
  );
});

test("a refused harness names AGENT_KIT_FACTORY_SECURITY_HARNESS, and only that variable", () => {
  for (const [harness, why] of [
    [
      "gemini",
      /Gemini CLI on the security-audit Stage is at Support Level documented, below tried/,
    ],
    [
      "antigravity",
      /Antigravity CLI on the security-audit Stage is at Support Level documented, below tried/,
    ],
    ["opencode", /opencode runs the Deep scan alone/],
    ["custom:mine", /engine runs no Custom harness/],
  ]) {
    const { refused } = resolveAuditSettings({ AGENT_KIT_FACTORY_SECURITY_HARNESS: harness });
    assert.match(refused, why, harness);
    assert.doesNotMatch(refused, /wired/, harness);
    assert.match(refused, /AGENT_KIT_FACTORY_SECURITY_HARNESS/, harness);
    assert.doesNotMatch(refused, /AGENT_KIT_SECURITY_AUDIT_HARNESS|AGENT_KIT_HARNESS/, harness);
  }
  for (const [harness, pattern] of [
    ["cursor", /Cursor CLI refused/],
    ["nope", /Unknown harness/],
  ]) {
    const { refused } = resolveAuditSettings({ AGENT_KIT_FACTORY_SECURITY_HARNESS: harness });
    assert.match(refused, pattern, harness);
    assert.match(refused, /AGENT_KIT_FACTORY_SECURITY_HARNESS/, harness);
  }
});

test("the audit's harnesses are the ones the Support Level table puts at tried or above", () => {
  const proven = Object.keys(SUPPORT_TABLE).filter((harness) =>
    ["tried", "verified"].includes(SUPPORT_TABLE[harness]["security-audit"].level),
  );
  assert.deepEqual([...STAGE_WIRED_HARNESSES.security], proven);
  for (const harness of proven) {
    assert.equal(
      resolveAuditSettings({ AGENT_KIT_FACTORY_SECURITY_HARNESS: harness }).harness,
      harness,
    );
  }
});

test("the report parser and the advisory follow publish-draft-advisory.sh", () => {
  assert.deepEqual(parseReport(CLEAN), {
    count: 0,
    header: "0",
    mismatch: false,
    why: null,
    max: "low",
  });
  assert.equal(parseReport(FOUND).max, "high");
  assert.equal(parseReport(FOUND.replace("High", "Critical")).max, "critical");
  assert.equal(parseReport("- **Finding count:** many\n").mismatch, true);
  const { payload } = advisoryPayload({
    repo: "o/r",
    report: CLEAN,
    transcript: "x".repeat(50_000),
    now: new Date("2026-12-04T10:00:00Z"),
  });
  assert.equal(payload.summary, "[Security audit] 2026-12-04 — clean run (0 Medium+ findings)");
  assert.ok(Buffer.byteLength(payload.description) <= 65_000);
  assert.equal(payload.vulnerabilities[0].package.name, "r");
  const brief = buildAuditBrief({
    repo: "o/r",
    base: BASE,
    changed: "a",
    diff: "d".repeat(300_000),
    skill: "S",
    prompt: "P",
    ledger: "L",
    threatModel: "T",
    reportFormat: "R",
  });
  assert.ok(brief.length < 260_000);
});

test("every trusted file the audit brief reads is in TRUSTED_READS, bar the Consumer's Threat pack", () => {
  for (const path of [
    ".agents/skills/security-audit/SKILL.md",
    ".agents/skills/security-audit/report-format.md",
    ".github/security-audit/prompt.md",
  ]) {
    assert.ok(TRUSTED_READS.includes(path), path);
  }
  assert.ok(!TRUSTED_READS.includes("security/threat-model.md"));
});

test("a token that cannot write advisories holds before the Launcher starts, with a clear log", async () => {
  for (const probe of ["HTTP 403", "HTTP 404", "HTTP 401", "HTTP 500"]) {
    const { go, calls, logs } = run({ probe });
    // 401, 403 and 404 are a maintainer's to fix (the check is `error`, #687); a 500 is held as before.
    assert.deepEqual(await go(), {
      outcome: "failed",
      state: probe === "HTTP 500" ? "failure" : "error",
    });
    assert.equal(
      calls.some((c) => c[0] === "launch"),
      false,
    );
    assert.match(logs.join("\n"), /held before the Launcher started/);
  }
});

test("the advisories probe names the permission from PAT_PERMISSIONS", () => {
  const gh = () => ({ status: 1, stdout: "", stderr: "HTTP 403" });
  const [name, access] = PAT_PERMISSIONS.find(([, , path]) =>
    path.includes("/security-advisories"),
  );
  assert.equal(
    probeAdvisoryWrite({ gh, repo: "o/r" }).message,
    `the token lacks ${name}: ${access} (HTTP 403)`,
  );
});

test("a Threat pack file missing from the default branch is a threat-pack refusal, with no probe and no Launcher run (#684)", async () => {
  for (const file of ["security/threat-model.md", "security/findings-ledger.md"]) {
    const { go, calls, checks } = run({ files: { [file]: null } });
    await go();
    assert.ok(!calls.some((c) => c[0] === "launch" || c[0] === "probe"), file);
    assert.deepEqual(
      [checks[0].state, checks[0].description],
      ["error", "needs threat pack"],
      file,
    );
  }
  // Another brief failure (the diff cannot be read) stays an ordinary hold.
  const { go, checks } = run({ diffStatus: 1 });
  await go();
  assert.deepEqual([checks[0].state, checks[0].description], ["failure", "no audit result"]);
});

test("a missing Threat pack file names both paths, and points at init --factory, doctor and the security page (#804)", async () => {
  const { go, calls, logs } = run({ files: { "security/threat-model.md": null } });
  await go();
  assert.equal(
    calls.some((c) => c[0] === "launch"),
    false,
  );
  const line = logs.find((l) => /Threat pack/.test(l));
  assert.match(line, /security\/threat-model\.md and security\/findings-ledger\.md/);
  assert.match(line, /docs\/factory\/security\.md/);
  assert.match(line, /agent-kit init --factory. writes starters/);
  assert.match(line, /factory-threat-pack/);
  assert.doesNotMatch(line, /never writes/);
});

test("the Callers and the engine name one Threat pack, the one init --factory writes (#804)", () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const paths = FACTORY_THREAT_PACK.map((f) => f.path);
  assert.deepEqual(paths, [THREAT_MODEL, FINDINGS_LEDGER]);
  assert.deepEqual(paths, ["security/threat-model.md", "security/findings-ledger.md"]);
  for (const file of [
    ".github/workflows/factory-security.yml",
    "examples/factory/factory-security.yml",
  ]) {
    const named = threatPackPathsFromCaller(readFileSync(join(root, file), "utf8"));
    assert.deepEqual(named, { threatModel: THREAT_MODEL, findingsLedger: FINDINGS_LEDGER }, file);
  }
  // ... and each starter is shipped in the Kit's own examples.
  for (const f of FACTORY_THREAT_PACK)
    assert.ok(readFileSync(join(root, f.example), "utf8"), f.example);
});

test("threatPackPathsFromCaller reads quoted, unquoted and commented values, and gives null for none", () => {
  const caller = (a, b) =>
    `    with:\n      threat_model_path: ${a}\n      findings_ledger_path: ${b}\n`;
  assert.deepEqual(threatPackPathsFromCaller(caller('"a/t.md"', "'a/f.md' # mine")), {
    threatModel: "a/t.md",
    findingsLedger: "a/f.md",
  });
  assert.deepEqual(threatPackPathsFromCaller(caller("a/t.md", "a/f.md")), {
    threatModel: "a/t.md",
    findingsLedger: "a/f.md",
  });
  assert.equal(threatPackPathsFromCaller("with:\n  mode: pr\n"), null);
});

test("an aborted run stops retrying the publish and passes the signal to its waits", async () => {
  const seen = [];
  const { go, controller, advisories } = run({
    publish: 1,
    sleep: async (ms, signal) => {
      seen.push(signal === controller.signal);
      controller.abort();
    },
  });
  await go();
  assert.deepEqual(seen, [true]);
  assert.equal(advisories.length, 1);
});

test("the audit runs in a detached worktree at the head, though the host's checkout is elsewhere", async () => {
  // The host's checkout (ctx.git) answers another commit; the worktree is at the head.
  const { go, calls } = run({ head: "e".repeat(40), checkout: worktree() });
  assert.deepEqual(await go(), { outcome: "done", state: "success" });
  assert.deepEqual(
    calls.find((c) => c[0] === "checkout"),
    ["checkout", HEAD],
  );
  const launch = calls.find((c) => c[0] === "launch")[1];
  assert.equal(launch.cwd, "/wt/stage-1");
  // The diff is read in the worktree, never through the host's checkout.
  assert.ok(calls.some((c) => c[0] === "wt-git" && c[1].includes("--name-only")));
  assert.ok(!calls.some((c) => c[0] === "git" && c[1].startsWith("diff")));
  assert.equal(calls.filter((c) => c[0] === "removed").length, 1);
  assert.ok(calls.findIndex((c) => c[0] === "removed") > calls.findIndex((c) => c[0] === "launch"));
});

test("a worktree that is not at the head still fails closed, and is removed", async () => {
  const { go, calls } = run({ checkout: worktree({ head: "e".repeat(40) }) });
  assert.equal((await go()).outcome, "failed");
  assert.ok(!calls.some((c) => c[0] === "launch"));
  assert.equal(calls.filter((c) => c[0] === "removed").length, 1);
});

test("a head that cannot be checked out holds before the Launcher", async () => {
  const { go, calls, logs } = run({ checkout: worktree({ error: "no such commit" }) });
  assert.equal((await go()).outcome, "failed");
  assert.ok(!calls.some((c) => c[0] === "launch"));
  assert.ok(logs.some((l) => l.includes("no such commit")));
});

test("the worktree is removed when the Launcher fails and when the run is cancelled", async () => {
  const failed = run({ code: 1, checkout: worktree() });
  await failed.go();
  assert.equal(failed.calls.filter((c) => c[0] === "removed").length, 1);
  const cancelled = run({ cancelAt: "launch", checkout: worktree() });
  assert.equal((await cancelled.go()).outcome, "cancelled");
  assert.equal(cancelled.calls.filter((c) => c[0] === "removed").length, 1);
});

test("a cancel that lands while the head is being checked out is a cancel, not a hold", async () => {
  let controller;
  const t = run({
    checkout: () => (controller.abort(), { error: "interrupted" }),
  });
  controller = t.controller;
  assert.equal((await t.go()).outcome, "cancelled");
  assert.ok(!t.calls.some((c) => c[0] === "launch"));
});

test("a Stage's own model or effort the harness cannot use is refused with the harness variable named (#674)", () => {
  // The Consumer who moved from AGENT_KIT_SECURITY_AUDIT_HARNESS=codex: the harness is now the default.
  for (const env of [
    { AGENT_KIT_SECURITY_AUDIT_HARNESS: "codex", AGENT_KIT_SECURITY_AUDIT_MODEL: "gpt-6.2-sol" },
    { AGENT_KIT_SECURITY_AUDIT_HARNESS: "codex", AGENT_KIT_SECURITY_AUDIT_EFFORT: "ultra" },
    { AGENT_KIT_FACTORY_SECURITY_HARNESS: "claude-code", AGENT_KIT_SECURITY_AUDIT_EFFORT: "ultra" },
  ]) {
    const { refused } = resolveAuditSettings(env);
    assert.match(refused, /AGENT_KIT_FACTORY_SECURITY_HARNESS/, JSON.stringify(env));
    assert.match(refused, /codex/, JSON.stringify(env));
  }
  // The other way round: a Claude model on codex says to set the variable to claude-code or change the model.
  const onCodex = resolveAuditSettings({
    AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex",
    AGENT_KIT_SECURITY_AUDIT_MODEL: "claude-opus-5-5",
  });
  assert.match(onCodex.refused, /AGENT_KIT_FACTORY_SECURITY_HARNESS/);
  assert.match(onCodex.refused, /claude-code/);
  // A model neither harness takes is not blamed on the harness choice.
  const both = resolveAuditSettings({ AGENT_KIT_SECURITY_AUDIT_MODEL: "gemini-3" }).refused;
  assert.match(both, /change the model/);
  assert.doesNotMatch(both, /set AGENT_KIT_FACTORY_SECURITY_HARNESS to/);
  // A value no harness accepts is not blamed on the harness.
  assert.doesNotMatch(
    resolveAuditSettings({ AGENT_KIT_SECURITY_AUDIT_EFFORT: "bogus" }).refused,
    /AGENT_KIT_FACTORY_SECURITY_HARNESS/,
  );
  assert.doesNotMatch(
    resolveAuditSettings({ AGENT_KIT_SECURITY_AUDIT_MODEL: "bad model" }).refused,
    /AGENT_KIT_FACTORY_SECURITY_HARNESS/,
  );
});

// The Fix pass's verdict on this engine (ADR 0055): the same trusted script, from
// the default branch.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VERDICT_FILES = Object.fromEntries(
  [
    ".github/agent-runtime/security-fix.mjs",
    ".github/agent-runtime/implement-publish.mjs",
    ".github/agent-review-response/review-response.mjs",
  ].map((path) => [path, readFileSync(join(REPO_ROOT, path), "utf8")]),
);
const placed = (name) =>
  readFileSync(join(REPO_ROOT, "scripts/fixtures/security-fix", `${name}.md`), "utf8");

/** A real checkout at a head, and the bundle of a Fix pass commit changing `path` on it. */
function fixedCheckout(path = "src/a.mjs") {
  const dir = mkdtempSync(join(tmpdir(), "engine-security-fix-"));
  const bot = ["github-actions[bot]", "41898282+github-actions[bot]@users.noreply.github.com"];
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: bot[0],
    GIT_AUTHOR_EMAIL: bot[1],
    GIT_COMMITTER_NAME: bot[0],
    GIT_COMMITTER_EMAIL: bot[1],
  };
  const git = (...args) =>
    execFileSync("git", args, { cwd: join(dir, "repo"), env, encoding: "utf8" }).trim();
  const put = (text) => {
    mkdirSync(dirname(join(dir, "repo", path)), { recursive: true });
    writeFileSync(join(dir, "repo", path), text);
    git("add", "-A");
  };
  mkdirSync(join(dir, "repo"));
  git("init", "-q");
  git("commit", "-qm", "base", "--allow-empty");
  const targetBase = git("rev-parse", "HEAD");
  put("head\n");
  git("commit", "-qm", "head");
  const head = git("rev-parse", "HEAD");
  put("fixed\n");
  git("commit", "-qm", "fix(security): apply the security audit Fix pass");
  const tip = git("rev-parse", "HEAD");
  git("bundle", "create", "-q", join(dir, "fix.bundle"), `^${head}`, "HEAD");
  git("reset", "-q", "--hard", head);
  return {
    target: head,
    targetBase,
    tip,
    repoGit: (args) => {
      const r = spawnSync("git", args, { cwd: join(dir, "repo"), encoding: "utf8" });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    patch: readFileSync(join(dir, "fix.bundle")),
    checkout: (sha, calls) => ({
      path: join(dir, "repo"),
      cwd: join(dir, "repo"),
      git: (args) => {
        calls.push(["wt-git", args.join(" ")]);
        if (args[0] === "rev-parse") return { status: 0, stdout: `${head}\n` };
        return { status: 0, stdout: "src/a.mjs\n" };
      },
      remove: () => {},
    }),
  };
}

test("Pre-existing findings alone are clean, filed all the same (ADR 0055)", async () => {
  const { go, calls, advisories } = run({
    report: placed("pre-existing-only"),
    files: VERDICT_FILES,
  });
  assert.deepEqual(await go(), { outcome: "done", state: "success" });
  assert.deepEqual(checkOf(calls).slice(1), ["success", "success", "clean"]);
  assert.match(advisories[0].summary, /2 finding\(s\)/);
});

test("an Introduced finding with no patch, or an unplaced one, holds", async () => {
  for (const name of ["introduced-only", "mixed", "unsure", "unmarked"]) {
    const { go, calls, advisories } = run({ report: placed(name), files: VERDICT_FILES });
    assert.equal((await go()).outcome, "failed", name);
    assert.deepEqual(checkOf(calls).slice(1), ["failure", "success", "held"], name);
    assert.doesNotMatch(advisories[0].description, /\*\*Fixed:\*\*/, name);
  }
});

test("a format mismatch is held and filed, with or without the verdict", async () => {
  const malformed = [
    CLEAN.replace("- **Finding count:** 0\n", ""),
    CLEAN.replace("count:** 0", "count:**"),
    `${CLEAN.replace("count:** 0", "count:** 1").replace("### Findings", "### Finding 1 — a hole")}\n- **Finding count:** 0\n`,
    CLEAN.replace("None.\n", "### F1: a hole\n\n- **Severity:** High\n"),
  ];
  const without = { ".github/agent-review-response/review-response.mjs": null };
  for (const report of malformed) {
    for (const files of [without, VERDICT_FILES]) {
      const { go, calls, advisories } = run({ report, files });
      assert.equal((await go()).outcome, "failed", report);
      assert.deepEqual(checkOf(calls).slice(1), ["failure", "success", "incomplete"], report);
      assert.match(advisories[0].summary, /FORMAT MISMATCH/, report);
    }
  }
  for (const files of [without, VERDICT_FILES]) {
    const { go, calls } = run({ report: CLEAN, files });
    assert.deepEqual(await go(), { outcome: "done", state: "success" });
    assert.deepEqual(checkOf(calls).slice(1), ["success", "success", "clean"]);
  }
});

test("a format mismatch overrides the trusted verdict's word", async () => {
  const report = CLEAN.replace("None.\n", "### Finding 1 — a hole\n\n**Severity:** High\n");
  assert.equal(placeFindings(report), "clean");
  const { go, calls, advisories } = run({ report, files: VERDICT_FILES });
  assert.equal((await go()).outcome, "failed");
  assert.deepEqual(checkOf(calls).slice(1), ["failure", "success", "incomplete"]);
  assert.match(advisories[0].summary, /FORMAT MISMATCH/);
});

test("the Launcher is asked for a patch only when the default branch holds the verdict", async () => {
  const asked = run({ files: VERDICT_FILES });
  await asked.go();
  assert.match(asked.calls.find((c) => c[0] === "launch")[1].bundlePath, /security-fix\.bundle$/);
  const without = run({ files: { ".github/agent-review-response/review-response.mjs": null } });
  await without.go();
  assert.equal(without.calls.find((c) => c[0] === "launch")[1].bundlePath, undefined);
});

test("a `fixed` patch is pushed to the task's branch, noted, and its findings marked fixed", async () => {
  const checkout = fixedCheckout("src/a.mjs");
  const { go, calls, advisories, logs, checks, pushes, writes } = run({
    report: placed("introduced-only"),
    files: VERDICT_FILES,
    ...checkout,
  });
  assert.equal((await go()).outcome, "failed");
  assert.deepEqual(checkOf(calls).slice(1), ["failure", "success", "fixed"]);
  assert.equal(checks[0].description, "fixed on next head");
  assert.deepEqual(pushes, [
    ["push", "https://github.com/o/r.git", `${checkout.tip}:refs/heads/factory/7/attempt-1`],
  ]);
  // The advisory is filed unmarked (dr8), and marked only after the push.
  assert.doesNotMatch(advisories[0].description, /\*\*Fixed:\*\*/);
  const [note, marked] = writes;
  assert.equal(note[0], "repos/o/r/issues/7/comments");
  assert.ok(
    note[1].body.startsWith(
      `<!-- factory:security-fix v=1 head=${checkout.target} next=${checkout.tip} -->`,
    ),
  );
  assert.match(marked[0], /security-advisories\/GHSA/);
  assert.match(marked[1].description, /\*\*Fixed:\*\* before merge, by the Fix pass/);
  assert.doesNotMatch(logs.join("\n"), /FINDING-|High/);
});

test("a push GitHub refuses holds the head and marks nothing", async () => {
  const { go, checks, writes } = run({
    report: placed("introduced-only"),
    files: VERDICT_FILES,
    ...fixedCheckout("src/a.mjs"),
    pushStatus: 1,
  });
  await go();
  assert.equal(checks[0].description, "held for a maintainer");
  // Only the note written ahead of the push: no advisory is marked.
  assert.deepEqual(
    writes.map(([path]) => path),
    ["repos/o/r/issues/7/comments"],
  );
});

for (const path of [".github/workflows/ci.yml", THREAT_MODEL]) {
  test(`a patch on ${path} is suggested, never pushed, and the head is held`, async () => {
    const checkout = fixedCheckout(path);
    const { go, calls, advisories, logs, checks, pushes, writes } = run({
      report: placed("introduced-only"),
      files: VERDICT_FILES,
      ...checkout,
    });
    assert.equal((await go()).outcome, "failed");
    assert.deepEqual(checkOf(calls).slice(1), ["failure", "success", "suggest"]);
    assert.equal(checks[0].description, "held for a maintainer");
    assert.deepEqual(pushes, []);
    assert.deepEqual(
      writes.map(([to]) => to),
      ["repos/o/r/issues/7/comments", "repos/o/r/pulls/12/reviews"],
    );
    assert.doesNotMatch(advisories[0].description, /agent-kit:security-fix-pending|\*\*Fixed:/);
    assert.doesNotMatch(logs.join("\n"), /FINDING-|High/);
  });
}

// Public advisory compatibility: each `pr` report fixture of
// scripts/fixtures/security-advisory/ on this engine, with the trusted verdict and
// without it, against the record beside it. README.md there says how to update them.
const ADVISORY_FIXTURES = join(REPO_ROOT, "scripts/fixtures/security-advisory");
const advisoryFixture = (name) => ({
  report: readFileSync(join(ADVISORY_FIXTURES, `${name}.md`), "utf8"),
  expected: JSON.parse(readFileSync(join(ADVISORY_FIXTURES, `${name}.json`), "utf8")),
});
// The verdict's three files absent from the default branch.
const NO_VERDICT_FILES = Object.fromEntries(Object.keys(VERDICT_FILES).map((path) => [path, null]));
const ADVISORY_NOW = new Date("2026-12-04T00:00:00Z");

/**
 * `report` with the case's marker added to each finding's Evidence line, or to a clean report's
 * Notes: text is only added, so every line the format requires stays.
 */
const plant = (report, name) => {
  const marker = `MARKER-${name}-report`;
  const marked = report.replace(/^(- \*\*Evidence:\*\* .*)$/gm, `$1 ${marker}`);
  return marked === report ? `${report}- ${marker}\n` : marked;
};
const advisoryTranscript = (name) => `synthetic transcript MARKER-${name}-transcript\n`;
// Besides the finding titles, what no public line may carry: a marker, an advisory id, a severity,
// a count's words or the model key. The exact comparison with the record is the main check.
const TELLS =
  /MARKER-|GHSA-|\b(low|medium|high|critical)\b|finding\(s\)|max=|Finding count|F-headings|sk-test/i;

function assertTellsNothing(name, report, { stage_check, release, logs }) {
  const titles = [...report.matchAll(/^### F\d+ — (.+)$/gm)].map((m) => m[1]);
  for (const text of [stage_check?.description ?? "", release ?? "", ...logs]) {
    assert.doesNotMatch(text, TELLS, name);
    for (const title of titles) assert.ok(!text.includes(title), `${name}: ${text}`);
  }
}

/** One run of the Stage: each advisory request it sent, the check it wrote, its release, its outcome and its log. */
async function advisoryRun(opts) {
  const { go, advisories, checks, calls, logs } = run(opts);
  const outcome = await go();
  return {
    requests: advisories.map(({ summary, severity }) => ({ summary, severity })),
    stage_check: checks[0],
    release: calls.find((c) => c[0] === "release")[1],
    outcome,
    logs,
  };
}

const ADVISORY_INDEX = JSON.parse(readFileSync(join(ADVISORY_FIXTURES, "index.json"), "utf8"));
const advisoryCase = (name) =>
  JSON.parse(readFileSync(join(ADVISORY_FIXTURES, `${name}.json`), "utf8"));
for (const name of ADVISORY_INDEX.fixtures) {
  const { report, expected } = advisoryFixture(name);
  if (expected.mode !== "pr") continue;
  test(`the ${name} report fixture gives its recorded result on the Orchestrate engine`, async () => {
    const { payload } = advisoryPayload({ repo: "o/r", report, now: ADVISORY_NOW });
    assert.deepEqual(
      { summary: payload.summary, severity: payload.severity },
      expected.orchestrate.advisoryPayload,
    );
    for (const [key, files] of [
      ["with_verdict", VERDICT_FILES],
      ["without_verdict", NO_VERDICT_FILES],
    ]) {
      const session = advisoryTranscript(name);
      const { requests, ...got } = await advisoryRun({
        report: plant(report, name),
        files,
        session,
      });
      assert.equal(requests.length, 1, key);
      assert.deepEqual({ ...requests[0], ...got }, expected.orchestrate[key], key);
      assertTellsNothing(name, report, got);
    }
  });
}

// The refusals of docs/factory/security.md, "What may appear in public", on this engine, which
// files its draft with AGENT_KIT_GITHUB_TOKEN: a token that cannot write advisories is the
// advisories-token refusal, and there is no separate token to be missing. `probe-inconclusive`
// is no refusal: an audit that cannot run for another reason.
const REFUSALS = {
  "harness-not-wired": {
    env: { AGENT_KIT_FACTORY_SECURITY_HARNESS: "gemini", ANTHROPIC_API_KEY: "sk-test" },
  },
  "missing-credential": {
    env: { AGENT_KIT_FACTORY_SECURITY_HARNESS: "codex", ANTHROPIC_API_KEY: "sk-test" },
  },
  "advisories-token-cannot-write": { probe: "HTTP 403" },
  "missing-threat-pack": { files: { [THREAT_MODEL]: null } },
  "probe-inconclusive": { probe: "HTTP 502" },
};

test("each refusal files nothing and logs only its reason on the Orchestrate engine", async () => {
  const expected = advisoryCase("refused").orchestrate;
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(REFUSALS).sort());
  const { report } = advisoryFixture("pr-introduced");
  for (const [name, opts] of Object.entries(REFUSALS)) {
    const got = await advisoryRun({
      ...opts,
      report: plant(report, name),
      session: advisoryTranscript(name),
    });
    assert.deepEqual(got.requests, [], name);
    assert.deepEqual(got, expected[name], name);
    assertTellsNothing(name, report, got);
  }
});

test("a run that leaves no report files its transcript as the run's draft, and holds", async () => {
  const got = await advisoryRun({ report: null, session: advisoryTranscript("no-report") });
  assert.deepEqual(got, advisoryCase("no-report").orchestrate);
  assertTellsNothing("no-report", "", got);
});

test("a draft that cannot be filed holds, and the report stays in the run folder", async () => {
  const expected = advisoryCase("publish-failed").orchestrate;
  const { report } = advisoryFixture(expected.fixture);
  const waits = [];
  const got = await advisoryRun({
    report: plant(report, "publish-failed"),
    session: advisoryTranscript("publish-failed"),
    publish: 1,
    sleep: (ms) => waits.push(ms),
  });
  assert.deepEqual({ fixture: expected.fixture, waits, ...got }, expected);
  assertTellsNothing("publish-failed", report, got);
});

test("the audit is checked as `orchestrate` with the repository's id from the run's context, and nothing else passes a kind", async () => {
  for (const repositoryId of [REPOSITORY_ID, null]) {
    const { go, calls } = run({ repositoryId });
    await go();
    const launch = calls.find((c) => c[0] === "launch")[1];
    assert.equal(launch.reportingKind, "orchestrate");
    assert.equal(launch.repositoryId, repositoryId);
  }
});

test("exit 20 with nothing left is the reporting-eligibility refusal: no advisory, `needs reporting eligibility`, zero tokens", async () => {
  const { go, calls, advisories, checks } = run({
    code: 20,
    report: null,
    session: null,
    usage: null,
  });
  assert.equal((await go()).outcome, "failed");
  assert.deepEqual(advisories, []);
  assert.deepEqual(checkOf(calls).slice(1), ["error", "failure", "incomplete"]);
  assert.deepEqual(
    [checks[0].state, checks[0].description],
    ["error", "needs reporting eligibility"],
  );
  const release = calls.find((c) => c[0] === "release")[1];
  assert.match(release, /--exit-code 1 --launcher-code 20 /);
  assert.match(release, /--refused reporting-eligibility/);
  assert.doesNotMatch(release, /--usage/);
});

test("exit 20 that left a transcript or an error log, and any other code with nothing left, are held as today", async () => {
  const today = async (opts) => {
    const { go, calls, advisories, checks } = run(opts);
    const outcome = (await go()).outcome;
    const release = calls.find((c) => c[0] === "release")[1];
    return {
      outcome,
      check: checkOf(calls).slice(1),
      description: checks[0].description,
      advisories: advisories.length,
      refused: /--refused/.test(release),
    };
  };
  for (const [left, opts] of [
    ["a transcript", { session: "transcript" }],
    ["an error log", { session: null, errorLog: "harness said no" }],
    ["a transcript and an error log", { session: "transcript", errorLog: "x" }],
  ]) {
    const twenty = await today({ code: 20, report: null, ...opts });
    const one = await today({ code: 1, report: null, ...opts });
    assert.deepEqual(twenty, one, left);
    assert.equal(twenty.refused, false, left);
    assert.equal(twenty.advisories, 1, left);
  }
  for (const code of [1, 2, 3, 19, 21, 130]) {
    const held = await today({ code, report: null, session: null });
    assert.deepEqual(
      held,
      {
        outcome: "failed",
        check: ["failure", "failure", "incomplete"],
        description: "no audit result",
        advisories: 0,
        refused: false,
      },
      String(code),
    );
  }
});

test("a run cancelled while the Launcher refused files nothing and releases nothing, as any cancel", async () => {
  const { go, calls } = run({ code: 20, report: null, session: null, cancelAt: "launch" });
  assert.equal((await go()).outcome, "cancelled");
  assert.ok(!calls.some((c) => c[0] === "check" || c[0] === "release"));
});

/**
 * One security Stage through the real Launcher on the fixtures' fake runtime, over a real fixture
 * repository: its head is the pull request's head and the trusted commit. What the engine did, with
 * this run's folders, commit, model API port and sandbox name masked.
 */
async function realLaunch(files) {
  const dir = auditRepo(files);
  const sha = git(dir, "rev-parse", "HEAD");
  const runDir = mkdtempSync(join(tmp, "engine-run-"));
  const host = stageHost({ report: CLEAN, extra: AGENT_PLAYS });
  const [spawned, envs, handed] = [[], [], []];
  const api = await fakeModelApi();
  // As createLauncher wraps runStage, with the fake model API and timers it has no seam for.
  const launch = ({ signal, cwd, ...opts }) => (
    handed.push(Object.keys({ signal, cwd, ...opts }).sort()),
    runStage({
      ...opts,
      cwd: cwd ?? dir,
      runner: runnerFor("deep-scan", {
        spawn: spawnFor(host, spawned, envs),
        spawnAsync: spawnAsyncFor(host, spawned, undefined, envs),
      }),
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY },
      platform: host.platform,
      signals: signalsOf(signal),
      modelApi: api.url,
      timers: fakeTimers(),
      out: (line) => ran.logs.push(`launcher: ${line}`),
      err: (line) => ran.logs.push(`launcher: ${line}`),
    })
  );
  const read = (path) => (existsSync(path) ? readFileSync(path) : null);
  const ran = run({
    head: sha,
    target: sha,
    checkout: (at, calls) => ({ ...worktree({ head: sha })(at, calls), path: dir }),
    more: {
      trustedCommit: () => sha,
      runDir: () => runDir,
      writeFile: (path, text) => writeFileSync(path, text),
      readFile: read,
      launch,
    },
  });
  const outcome = await ran.go();
  await api.close();
  // The Launcher test of the engine's call compares the Launcher's own work with these options: a
  // new one fails here, to be added there.
  assert.deepEqual(handed, [
    [
      "briefPath",
      "cwd",
      "effort",
      "errorLogPath",
      "harness",
      "limitFlags",
      "model",
      "reportingKind",
      "repositoryId",
      "resultPath",
      "signal",
      "stage",
      "transcriptPath",
      "trustedRef",
      "usagePath",
    ],
  ]);
  assert.ok(
    spawned.some((c) => c[0] === "docker" && isAgentStep(c.slice(1))),
    "the harness started",
  );
  const listed = spawned.some(
    (c) => c[0] === "git" && c.includes("ls-tree") && c.at(-1) === POLICY_PATH,
  );
  assert.equal(listed, POLICY_PATH in files, "the gate lists a policy only where there is one");
  const seen = {
    outcome,
    calls: ran.calls,
    checks: ran.checks,
    advisories: ran.advisories,
    asked: ran.asked,
    writes: ran.writes,
    logs: ran.logs,
    model: api.seen.length,
  };
  return JSON.parse(
    JSON.stringify(seen)
      .replaceAll(dir, "REPO")
      .replaceAll(runDir, "RUN")
      .replaceAll(sha, "COMMIT")
      .replaceAll(sha.slice(0, 12), "COMMIT12")
      .replaceAll(new URL(api.url).host, "MODEL-API")
      .replace(/\bagent-kit-deep-[0-9a-f]{12}\b/g, "agent-kit-deep-NAME"),
  );
}

test("with no policy and a valid private one, the engine's audit through the real Launcher is the same", async () => {
  const none = await realLaunch({ ".gh/kit/other.json": PRIVATE_TEXT });
  const priv = await realLaunch({ [POLICY_PATH]: PRIVATE_TEXT });
  assert.equal(none.outcome.outcome, "done");
  assert.equal(none.model, 1);
  assert.equal(none.advisories.length, 1);
  const release = none.calls.filter((c) => c[0] === "release");
  assert.equal(release.length, 1);
  assert.ok(none.asked.some(([args]) => args.some((a) => a.endsWith("/security-advisories"))));
  for (const key of Object.keys(none)) {
    assert.ok(JSON.stringify(none[key]) === JSON.stringify(priv[key]), `the runs differ in ${key}`);
  }
});
