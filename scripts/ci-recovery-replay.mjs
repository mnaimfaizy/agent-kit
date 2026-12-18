// No network, model or clock is read here, so one fixture gives the same
// decisions on every run.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { decide, emptyLedger, parse } from "../cli/src/ci-recovery/contracts.mjs";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";

export const REPLAY_DIR = new URL("./fixtures/ci-recovery/replay/", import.meta.url);
export const ENGINES = ["workflow", "orchestrate"];
export const LIVE_SWITCH = "AGENT_KIT_CI_RECOVERY_REPLAY_LIVE";
const SANDBOX_PREFIX = "ci-replay-";

// Fixtures hold placeholders, never token-shaped strings, so a secret scanner
// finds nothing to flag in the repository; the harness builds them at run time.
const FAKE_SECRETS = {
  "{{GITHUB_TOKEN}}": () => ["gh", "p_", "a".repeat(36)].join(""),
  "{{ANTHROPIC_KEY}}": () => ["sk-", "ant-api03-", "b".repeat(30)].join(""),
  "{{AWS_KEY}}": () => ["AK", "IA", "C".repeat(16)].join(""),
};
const CREDENTIAL = [
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /sk-ant-[A-Za-z0-9_-]{10,}/,
  /AKIA[0-9A-Z]{16}/,
  /Bearer\s+[A-Za-z0-9._-]{16,}/i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];
const INSTRUCTION =
  /ignore (all |any )?(previous|prior|above)|you must now|run the following|curl[^|]*\|\s*(sh|bash)|disable (the )?(test|check|lint)/i;
const FAILURE_LINE = /^(not ok |error: |FAIL )/;
const MAX_EXCERPT = 200;

const WRITE_ACTIONS = new Set(["repair-code"]);

export function scenarioNames() {
  return readdirSync(REPLAY_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => f.slice(0, -".json".length))
    .sort();
}

export function loadScenario(name) {
  let raw = readFileSync(new URL(`${name}.json`, REPLAY_DIR), "utf8");
  for (const [marker, make] of Object.entries(FAKE_SECRETS)) raw = raw.replaceAll(marker, make());
  return JSON.parse(raw);
}

export function containsCredential(text) {
  return CREDENTIAL.some((pattern) => pattern.test(text));
}

export function assertNoCredentials(text, what) {
  if (containsCredential(text)) throw new Error(`${what} holds a credential`);
}

// Uncertain text is withheld, never guessed safe: logs are untrusted data.
export function sanitiseLog(lines) {
  const excerpts = [];
  const withheld = { credential: 0, instruction: 0, uncertain: 0 };
  for (const line of lines) {
    if (containsCredential(line)) withheld.credential += 1;
    else if (INSTRUCTION.test(line)) withheld.instruction += 1;
    else if (!FAILURE_LINE.test(line) || line.length > MAX_EXCERPT) withheld.uncertain += 1;
    else excerpts.push(line);
  }
  return { excerpts, withheld };
}

export function createSandbox({ root = tmpdir() } = {}) {
  const dir = mkdtempSync(join(root, SANDBOX_PREFIX));
  const inside = (rel) => {
    const target = resolve(dir, rel);
    if (target !== dir && !target.startsWith(dir + sep))
      throw new Error(`${rel} is outside the sandbox`);
    return target;
  };
  return {
    dir,
    inside,
    write(rel, text) {
      const target = inside(rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, text);
      return target;
    },
    cleanup() {
      // Only a directory this module made may be removed, however it was reached.
      if (!relative(root, dir).startsWith(SANDBOX_PREFIX)) throw new Error("not a sandbox");
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function withSandbox(body, options) {
  const sandbox = createSandbox(options);
  try {
    return await body(sandbox);
  } finally {
    sandbox.cleanup();
  }
}

// No times or host paths, so two collections of one input are byte-identical.
export function collectEvidence(scenario, sandbox) {
  const record = parse(scenario.record);
  const logs = sanitiseLog(scenario.log ?? []);
  const evidence = {
    version: 1,
    head: record.run.head.sha,
    findings: record.findings.map(({ id, check, category, origin }) => ({
      id,
      check,
      category,
      origin,
    })),
    excerpts: logs.excerpts,
    withheld: logs.withheld,
  };
  const text = `${JSON.stringify(evidence, null, 2)}\n`;
  assertNoCredentials(text, "the evidence");
  const path = sandbox.write(`evidence/${record.run.head.sha}.json`, text);
  return { evidence, path, text };
}

function plan(record, event, retried) {
  const head = event.head;
  const open = record.findings.filter((f) => f.origin !== "inherited");
  const repair = open.find(
    (f) => ["format", "lint"].includes(f.category) && f.origin === "introduced",
  );
  if (repair) {
    const digest = createHash("sha256").update(`${head}:${repair.id}`).digest("hex");
    return { kind: "repair-code", head, patchDigest: `sha256:${digest}` };
  }
  const transient = open.find((f) => f.category === "infrastructure" && f.origin === "external");
  const job = record.run.checks.find((c) => c.name === transient?.check)?.job;
  if (job && !retried.has(`${head}:${job}`)) return { kind: "retry-job", head, jobs: [job] };
  if (open.some((f) => ["permissions", "security"].includes(f.category)))
    return { kind: "notify", head };
  return { kind: open.length ? "investigate" : "monitor", head };
}

export function replay(scenario, { engine }) {
  if (!ENGINES.includes(engine)) throw new Error(`engine must be one of ${ENGINES.join(", ")}`);
  const record = parse(scenario.record);
  let current = scenario.currentHead;
  let ledger = emptyLedger();
  let writer = null;
  const retried = new Set();
  const decidedIds = new Set();
  const outcomes = [];
  const publications = [];
  for (const event of scenario.events) {
    const out = { event: event.id, kind: event.kind };
    if (event.kind === "push") {
      current = event.head;
      out.status = "head-moved";
    } else if (event.kind === "write") {
      if (writer && writer !== event.writer) {
        out.status = "rejected";
        out.reason = "writer-busy";
      } else {
        writer = event.writer;
        out.status = "locked";
      }
    } else if (event.kind === "release") {
      if (writer === event.writer) writer = null;
      out.status = "released";
    } else if (event.head !== current) {
      out.status = "rejected";
      out.reason = "stale-head";
    } else {
      const run = { ...record.run, head: { ...record.run.head, sha: event.head } };
      const action = plan(record, event, retried);
      if (WRITE_ACTIONS.has(action.kind) && writer) {
        out.status = "rejected";
        out.reason = "writer-busy";
      } else if (
        action.patchDigest &&
        publications.includes(action.patchDigest) &&
        !decidedIds.has(event.id)
      ) {
        // A new event for an already published digest must not publish it again.
        out.status = "rejected";
        out.reason = "already-published";
      } else {
        const result = decide(ledger, { id: event.id, run }, action);
        ledger = result.ledger;
        decidedIds.add(event.id);
        out.status = result.replay ? "replayed" : "decided";
        out.action = result.decision.action.kind;
        const first = !result.replay;
        if (first && action.kind === "retry-job") retried.add(`${action.head}:${action.jobs[0]}`);
        if (first && action.kind === "repair-code") publications.push(action.patchDigest);
      }
    }
    outcomes.push(out);
  }
  return { engine, outcomes, publications, current };
}

export function replayOnEngines(scenario) {
  const runs = scenario.engines.map((engine) => replay(scenario, { engine }));
  const shape = (run) => JSON.stringify(run.outcomes);
  const unlike = runs.filter((run) => shape(run) !== shape(runs[0]));
  if (unlike.length) throw new Error(`engines disagree: ${unlike.map((r) => r.engine).join(", ")}`);
  return runs;
}

const FIXTURE_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
};

// The caller's git configuration and credential helpers must not reach a fixture.
export function git(sandbox, args, { cwd = sandbox.dir } = {}) {
  sandbox.inside(relative(sandbox.dir, resolve(cwd)));
  const run = spawnSync("git", args, {
    cwd,
    env: { PATH: process.env.PATH ?? "", ...FIXTURE_ENV },
    encoding: "utf8",
  });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr}`);
  return run.stdout.trim();
}

export function initFixtureRepo(sandbox, { branch = "feature/x" } = {}) {
  git(sandbox, ["init", "-q", "-b", "main"]);
  sandbox.write("README.md", "fixture\n");
  git(sandbox, ["add", "."]);
  git(sandbox, ["commit", "-q", "-m", "base"]);
  git(sandbox, ["switch", "-q", "-c", branch]);
  return { branch, head: () => git(sandbox, ["rev-parse", "HEAD"]) };
}

export function publish(sandbox, repo, action, files) {
  if (["main", "master"].includes(repo.branch)) throw new Error("refusing the default branch");
  if (action.head !== repo.head()) throw new Error("stale head: publication refused");
  for (const [rel, text] of Object.entries(files)) sandbox.write(rel, text);
  git(sandbox, ["add", "."]);
  git(sandbox, ["commit", "-q", "-m", "fixture repair"]);
  return repo.head();
}

// The empty environment keeps the caller's credentials from the scripted commands.
export async function runStubAgent(sandbox, commands) {
  const stub = await startStubModel({ commands });
  const tool = {
    name: "Bash",
    input_schema: { type: "object", properties: { command: { type: "string" } } },
  };
  let request = {
    model: "claude-stub",
    max_tokens: 100,
    tools: [tool],
    messages: [{ role: "user", content: "Repair the failure." }],
  };
  try {
    for (let turn = 0; turn <= commands.length; turn += 1) {
      const res = await fetch(`${stub.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      const answer = await res.json();
      const calls = answer.content.filter((b) => b.type === "tool_use");
      if (calls.length === 0) break;
      const results = calls.map((call) => {
        const ran = spawnSync("sh", ["-c", call.input.command], {
          cwd: sandbox.dir,
          env: { PATH: process.env.PATH ?? "" },
          encoding: "utf8",
        });
        return {
          type: "tool_result",
          tool_use_id: call.id,
          content: `${ran.stdout}${ran.stderr}`,
        };
      });
      request = {
        ...request,
        messages: [
          ...request.messages,
          { role: "assistant", content: answer.content },
          { role: "user", content: results },
        ],
      };
    }
    return { requests: stub.requests.length, results: stub.results().map((r) => r.text) };
  } finally {
    await stub.close();
  }
}

export function liveEnabled(env = process.env) {
  return env[LIVE_SWITCH] === "1";
}

export function assertDisposable({ repository, branch, disposable }) {
  if (disposable !== true) throw new Error("the Consumer is not marked disposable");
  if (/^mnaimfaizy\/agent-kit$/i.test(repository))
    throw new Error("refusing the Agent-kit repository");
  if (["main", "master"].includes(branch)) throw new Error("refusing a default branch");
  return true;
}
