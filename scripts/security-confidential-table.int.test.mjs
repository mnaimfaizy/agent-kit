// Every way in which `start` and `audit` can end, with every hand-over, policy
// and place where `publish` can end: the workflow's own conditions and scripts
// go through each, and the answer is compared with the rules as they are
// written here by hand. Then two runs of one group with another word, which
// must look the same until the report is delivered. A script runs once for
// each environment it is given; what GitHub's own actions do is made up.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { ACTIVE_KEY, DESTINATION, SOURCE, policyText } from "./reporting-eligibility-fixtures.mjs";
import {
  holdsAny,
  kept,
  parseWorkflow,
  repository,
  runStep,
  runner,
  standIn,
} from "./security-confidential-fixtures.mjs";
import { evaluate, holds, needsOf, runJob } from "./security-confidential-run.mjs";

const WF = parseWorkflow();
const hex = (bytes) => randomBytes(bytes).toString("hex");

// The outputs each step can give, by the step's id.
const OUTPUTS = {
  preparing: ["phase"],
  check: ["refused"],
  brief: ["path"],
  launching: ["phase"],
  launch: [
    "phase",
    "refused",
    "stage_code",
    "stage_usage",
    "ciphertext_size",
    "ciphertext_sha256",
    "expires_at",
    "word",
  ],
  cli: ["bin"],
  before: [],
  after: ["checked"],
  age: ["file"],
  facts: ["handover", "no_execution"],
  app: ["token"],
  publish: ["delivered", "receipt_delivery", "receipt_destination", "receipt_confirmed"],
  judge: ["result", "refused"],
  word: ["result"],
};
const SECRETS = Object.fromEntries(
  Object.keys(WF.on.workflow_call.secrets).map((name) => [name, hex(16)]),
);
const APP_TOKEN = hex(16);

const HEAD = hex(20);
const BASE = hex(20);
const STARTED = {
  head: HEAD,
  base: BASE,
  harness: "claude-code",
  reporting_app_client_id: "client",
  destination_owner: "owner",
  destination_name: "name",
};

const usage = (tokens) => JSON.stringify({ credential: "api-key", model: null, tokens });
const EXPIRES = "1900000000000";
const SIZE = "4096";
const SHA256 = hex(32);
const handed = (word, tokens, sealed = true) => ({
  stage_code: "0",
  stage_usage: usage(tokens),
  ciphertext_size: sealed ? SIZE : "",
  ciphertext_sha256: sealed ? SHA256 : "",
  expires_at: EXPIRES,
  word,
});
const HANDOVERS = [
  { name: "no hand-over", outputs: {}, word: null, sealed: false, tokens: null },
  ...[1200, null].flatMap((tokens) => [
    {
      name: `nothing sealed, ${tokens} tokens`,
      outputs: handed("incomplete", tokens, false),
      word: "incomplete",
      sealed: false,
      tokens,
    },
    ...["clean", "held", "incomplete"].map((word) => ({
      name: `sealed, ${word}, ${tokens} tokens`,
      outputs: handed(word, tokens),
      word,
      sealed: true,
      tokens,
    })),
  ]),
];

// The policy at the trusted commit, and what the facts step then knows.
const POLICIES = {
  valid: { text: policyText(), known: "confidential" },
  "without an active key": {
    text: policyText("workflow", { transfer_keys: { version: 1, keys: [] } }),
    known: "none",
  },
  "not valid": { text: policyText("other"), known: "none" },
  private: { text: JSON.stringify({ version: 1, delivery: "private" }), known: "none" },
  missing: { text: null, known: "none" },
  "without its commit": { text: policyText(), commit: hex(20), known: "nothing" },
};

// The publisher's receipt as far as the step reads it: made-up values.
const RECEIPT = JSON.stringify({
  delivery: hex(32),
  destination: DESTINATION,
  confirmed: 1766000000000,
});

// Where `publish` ends. `facts` is whether it comes to the facts step, and
// `delivered` whether the publisher ended with exit 0 and a receipt, which it
// does not when the facts name a file that did not arrive.
const PLACES = {
  "never started": { facts: false, delivered: false },
  "no install": { fails: "Install the CLI (pinned)", facts: false, delivered: false },
  "no upload of the facts": { fails: "Upload the Execution facts", facts: true, delivered: false },
  "no file to download": {
    fails: "Download the ciphertext",
    exit: 0,
    receipt: RECEIPT,
    facts: true,
    delivered: "without a file",
  },
  "a changed CLI before the delivery": {
    fails: "Check the CLI before the delivery",
    facts: true,
    delivered: false,
  },
  "no token": { fails: "Mint the reporting token", facts: true, delivered: false },
  "cancelled before the call": {
    fails: "Mint the reporting token",
    outcome: "cancelled",
    facts: true,
    delivered: false,
  },
  refused: { exit: 1, facts: true, delivered: false },
  "wrong usage": { exit: 2, facts: true, delivered: false },
  pending: { exit: 3, facts: true, delivered: false },
  suspended: { exit: 4, facts: true, delivered: false },
  "no receipt": { exit: 0, receipt: "", facts: true, delivered: false },
  delivered: { exit: 0, receipt: RECEIPT, facts: true, delivered: true },
  "lost once delivered": { exit: 0, receipt: RECEIPT, facts: true, delivered: true, lost: true },
};

const checkouts = {};
/** A runner with the policy's checkout, made once for each policy. */
function checkoutOf(policy) {
  if (checkouts[policy]) return checkouts[policy];
  const at = runner();
  const { text, commit } = POLICIES[policy];
  const files = text === null ? {} : { ".github/agent-kit/reporting-policy.json": text };
  const sha = repository(at).commit({ a: "1", ...files });
  return (checkouts[policy] = { at, sha: commit ?? sha });
}

const ran = new Map();
const onceFor = (key, run) => {
  const text = JSON.stringify(key);
  if (!ran.has(text)) ran.set(text, run());
  return ran.get(text);
};
// The runner's own folder has another name in each run.
const plain = (at, log) => log.replaceAll(at.root, "<runner>");
const answer = (at, run) => ({
  outcome: run.code === 0 ? "success" : "failure",
  outputs: run.outputs,
  log: plain(at, run.log),
});

function writeFacts(step, env, policy) {
  return onceFor(["facts", env, policy], () => {
    const { at } = checkoutOf(policy);
    // A runner of its own but for the checkout, so that no run finds the facts of another.
    const mine = { ...runner(), work: at.work };
    writeFileSync(join(mine.temp, "kit-version"), "1.2.3\n");
    const run = runStep(mine, step, {
      ...env,
      GITHUB_REPOSITORY_ID: String(SOURCE),
      GITHUB_RUN_ID: "7000000001",
      GITHUB_RUN_ATTEMPT: "1",
    });
    const file = join(mine.temp, "execution-facts.json");
    const facts = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
    return { ...answer(mine, run), facts };
  });
}

function deliver(step, env, { exit = 0, receipt = "" }, arrived) {
  return onceFor(["deliver", env, exit, receipt, arrived], () => {
    const at = runner();
    const calls = join(at.root, "calls");
    const cli = standIn(
      at,
      "publisher",
      `printf '%s\\n' "$@" > '${calls}'
while [ $# -gt 0 ]; do [ "$1" = --receipt ] && at="$2"; shift; done
printf '%s' '${receipt}' > "$at"
echo "security publish: a line"
exit ${arrived ? exit : 1}`,
    );
    const run = runStep(at, step, { ...env, AGENT_KIT: cli });
    const args = kept(calls).trimEnd().split("\n");
    return { ...answer(at, run), notAfter: args[args.indexOf("--not-after") + 1], args };
  });
}

const context = (needs, attempt) => ({
  needs,
  github: {
    run_attempt: attempt,
    repository: "owner/source",
    event: { repository: { default_branch: "trunk" } },
  },
  runner: { temp: "<temp>" },
  vars: { ACTIONS_RUNNER_DEBUG: "" },
  secrets: SECRETS,
});

/** What the last step of `audit` and of `publish` does. */
const lastCheck = (passes) =>
  passes ? { outputs: { checked: "true" } } : { outcome: "failure", log: "refused: installed\n" };

/** `publish` after `start` and `audit` ended as given: its result, outputs, trace and facts. */
function runPublish({ ended, attempt, policy, place, checked = true }) {
  const how = PLACES[place];
  const at = context(needsOf(WF, "publish", ended), attempt);
  at.github.sha = checkoutOf(policy).sha;
  if (place === "never started") {
    const runs = holds(WF.jobs.publish.if, { ...at, success: false });
    return { result: runs ? "failure" : "skipped", outputs: {}, trace: [], facts: null, runs };
  }
  let facts = null;
  let notAfter = null;
  let called = false;
  let arrived = true;
  const act = (step, { env }) => {
    if (step.name === how.fails) {
      if (step.name === "Download the ciphertext") arrived = false;
      return { outcome: how.outcome ?? "failure" };
    }
    if (step.id === "cli") return { outputs: { bin: "<bin>" } };
    if (step.id === "before") return {};
    if (step.id === "after") return lastCheck(checked);
    if (step.id === "age") return { outputs: { file: "<age>" } };
    if (step.id === "app") return { outputs: { token: APP_TOKEN } };
    if (step.id === "facts") {
      const { facts: written, ...done } = writeFacts(step, env, policy);
      facts = written;
      return done;
    }
    if (step.id === "publish") {
      const { notAfter: until, args, ...done } = deliver(step, env, how, arrived);
      called = true;
      notAfter = until;
      assert.equal(args.includes("--transfer"), facts.handover.state === "transfer");
      return done;
    }
    assert.ok(step.uses, `${step.name} has no stand-in`);
    return {};
  };
  const job = runJob(WF, "publish", { context: at, outputsOf: OUTPUTS, act });
  const runs = job.result !== "skipped";
  if (runs && how.lost && job.result === "success") job.result = "cancelled";
  return { ...job, facts, called, notAfter, runs };
}

/** `result`, and the workflow's outputs, after the three jobs before it. */
function runResult({ ended, attempt, cancelled }) {
  const at = context(needsOf(WF, "result", ended), attempt);
  const act = (step, { env }) =>
    onceFor([step.id, env], () => {
      const one = runner();
      return answer(one, runStep(one, step, env));
    });
  const job = runJob(WF, "result", { context: at, outputsOf: OUTPUTS, act, cancelled });
  const jobs = { result: { outputs: job.outputs } };
  const given = Object.entries(WF.on.workflow_call.outputs).map(([name, { value }]) => {
    const expression = /^\$\{\{(.*)\}\}$/.exec(value)[1];
    return [name, evaluate(expression, { jobs })];
  });
  return { ...job, given: Object.fromEntries(given) };
}

// The rules, written by hand and not taken from the workflow.
function rules(row) {
  const { start, audit, refused, phase, handover, policy, place, attempt } = row;
  const { auditChecked, publishChecked } = row;
  const executed = start === "success" && audit !== "skipped" && !refused && phase !== "preparing";
  const runs = executed && attempt !== "2";
  const how = PLACES[place];
  const reached = runs && how.facts;
  const { known } = POLICIES[policy];
  const facts = reached && known === "confidential";
  const noExecution = reached && known === "none";
  const delivered =
    facts && (how.delivered === "without a file" ? !handover.sealed : how.delivered);
  // A repeat keeps nothing of a `publish` that is skipped in it.
  const repeated = attempt !== "1" && !runs;
  let result;
  if (!executed || noExecution || repeated) result = "";
  else if (!delivered) result = "undelivered";
  else if (audit !== "success" || !auditChecked) result = "incomplete";
  else if (handover.word === "held") result = "held";
  else if (how.fails || how.lost || !publishChecked || attempt !== "1") result = "incomplete";
  else result = handover.word ?? "incomplete";
  const passes = result === "clean";
  let says;
  if (attempt !== "1" && (start === "skipped" || audit === "skipped" || repeated))
    says = "Not the first attempt";
  else if (result === "") says = "No audit";
  else if (result === "undelivered") says = "Undelivered";
  else says = passes ? "" : "Not clean";
  return {
    runs,
    facts,
    noExecution,
    delivered,
    result,
    refused: start === "failure" || refused ? "reporting-eligibility" : "",
    passes,
    says,
  };
}

/** The title of each error that a job's steps printed. */
const titlesOf = (trace) =>
  trace
    .flatMap(({ log = "" }) => [...log.matchAll(/^::error title=([^:]*)::/gm)].map((m) => m[1]))
    .join();

/** Every combination of the lists' values, one at a time. */
function* product([list, ...others]) {
  if (list === undefined) yield [];
  else for (const x of list) for (const rest of product(others)) yield [x, ...rest];
}
const RESULTS = ["success", "failure", "cancelled", "skipped"];
// A third attempt stands for a repeat of `result` alone, which finds what the
// first attempt of the other jobs left.
const ATTEMPTS = ["1", "2", "2, of `result` alone"];

/** The whole run after `start` and `audit` ended as `row` says. */
function runAll(row) {
  const { start, audit, refused, phase, handover, policy, place, attempt } = row;
  const ended = {
    start: { result: start, outputs: start === "success" ? STARTED : {} },
    audit: {
      result: audit,
      outputs: {
        phase,
        refused: refused ? "reporting-eligibility" : "",
        ...handover.outputs,
        package_checked: row.auditChecked ? "true" : "",
      },
    },
  };
  const number = attempt === "1" ? "1" : "2";
  const publish = runPublish({
    ended,
    policy,
    place,
    attempt: attempt === "2" ? "2" : "1",
    checked: row.publishChecked,
  });
  ended.publish = { result: publish.result, outputs: publish.outputs };
  return { publish, result: runResult({ ended, attempt: number }) };
}

describe("every combination", () => {
  it("gives the facts, the word and the result that the rules give", () => {
    const passing = new Set();
    const seen = new Set();
    let rows = 0;
    for (const values of product([
      RESULTS,
      RESULTS,
      [false, true],
      ["", "preparing", "launching"],
      HANDOVERS,
      Object.keys(POLICIES),
      Object.keys(PLACES),
      ATTEMPTS,
      [true, false],
      [true, false],
    ])) {
      const [start, audit, refused, phase, handover, policy, place, attempt] = values;
      const [auditChecked, publishChecked] = values.slice(8);
      const row = {
        ...{ start, audit, refused, phase, handover, policy, place, attempt },
        ...{ auditChecked, publishChecked },
      };
      const want = rules(row);
      const { publish, result } = runAll(row);
      const got = {
        runs: publish.runs,
        facts: publish.facts !== null,
        noExecution: publish.outputs.no_execution === "true",
        delivered: publish.outputs.delivered === "true",
        result: result.given.result,
        refused: result.given.refused,
        passes: result.result === "success",
        says: titlesOf(result.trace),
      };
      const label = () => JSON.stringify({ ...row, handover: handover.name });
      for (const name of Object.keys(want)) {
        assert.ok(got[name] === want[name], `${name} at ${label()}: ${got[name]}`);
      }
      if (result.trace[0].outcome !== "success") {
        assert.ok(!got.passes && got.result !== "clean", `the first step failed: ${label()}`);
      }
      // An audit that counts as executed is never without a word.
      if (want.runs && !want.noExecution) assert.notEqual(got.result, "", label());
      if (publish.facts) {
        const { usage: used, handover: said } = publish.facts;
        const known = handover.tokens === null ? "unknown" : "known";
        assert.ok(used.state === known && used.tokens === (handover.tokens ?? undefined), label());
        assert.ok(said.state === (handover.sealed ? "transfer" : "none"), label());
      }
      if (publish.called && handover.outputs.expires_at) {
        assert.ok(Number(publish.notAfter) >= Number(handover.outputs.expires_at), label());
      }
      assert.ok(!(publish.called && !publish.facts), "no call without facts");
      assert.ok(result.given.stage_usage === (handover.outputs.stage_usage ?? ""));
      assert.ok(result.given.stage_code === (handover.outputs.stage_code ?? ""));
      if (got.passes) {
        passing.add(
          [
            ...[start, audit, publish.result, got.delivered, handover.word, attempt],
            ...[auditChecked, publishChecked],
          ].join(", "),
        );
      }
      seen.add(got.result);
      rows += 1;
    }
    assert.deepEqual([...passing], ["success, success, success, true, clean, 1, true, true"]);
    assert.deepEqual([...seen].sort(), ["", "clean", "held", "incomplete", "undelivered"]);
    assert.ok(rows > 800_000);
  });

  // No `publish` gives these: the word's step does not rest on that.
  it("never succeeds once the first step failed, also with a report said to be delivered", () => {
    const outputs = {
      phase: "launching",
      refused: "",
      ...handed("clean", 1),
      package_checked: "true",
    };
    const good = {
      start: { result: "success", outputs: STARTED },
      audit: { result: "success", outputs },
      publish: { result: "success", outputs: { delivered: "true", package_checked: "true" } },
    };
    assert.equal(runResult({ ended: good, attempt: "1" }).result, "success");
    for (const wrong of [
      { start: { result: "failure" } },
      { start: { result: "skipped" } },
      { audit: { result: "skipped", outputs } },
      { audit: { result: "success", outputs: { ...outputs, refused: "reporting-eligibility" } } },
      { audit: { result: "success", outputs: { ...outputs, phase: "preparing" } } },
      {
        publish: { result: "success", outputs: { ...good.publish.outputs, no_execution: "true" } },
      },
    ]) {
      const { trace, result, given } = runResult({ ended: { ...good, ...wrong }, attempt: "1" });
      const label = Object.keys(wrong)[0];
      if (label === "start") assert.equal(given.result, "incomplete");
      assert.deepEqual([trace[0].outcome, result], ["failure", "failure"], label);
    }
  });

  // Also what no `publish` gives, such as one that ended well without its
  // last check: the word's step does not rest on that.
  it("gives `clean` for one combination of the jobs' answers, and the same after a cancel", () => {
    const clean = [];
    let rows = 0;
    for (const [start, audit, publish, attempt, delivered, word, ...checks] of product([
      RESULTS,
      RESULTS,
      RESULTS,
      ["1", "2"],
      ["true", ""],
      ["clean", "held", "incomplete", "", "Clean"],
      ["true", ""],
      ["true", ""],
    ])) {
      const ended = {
        start: { result: start, outputs: STARTED },
        audit: {
          result: audit,
          outputs: { phase: "launching", word, package_checked: checks[0] },
        },
        publish: { result: publish, outputs: { delivered, package_checked: checks[1] } },
      };
      let want;
      if (delivered !== "true") {
        const repeated = attempt !== "1" && publish === "skipped";
        const ran = start === "success" && audit !== "skipped" && !repeated;
        want = ran ? "undelivered" : "";
      } else if (start !== "success" || audit !== "success" || checks[0] !== "true")
        want = "incomplete";
      else if (word === "held") want = "held";
      else if (publish !== "success" || checks[1] !== "true" || attempt !== "1")
        want = "incomplete";
      else want = word === "clean" ? "clean" : "incomplete";
      const label = () =>
        JSON.stringify({ start, audit, publish, attempt, delivered, word, checks });
      for (const cancelled of [false, true]) {
        const { given, result } = runResult({ ended, attempt, cancelled });
        assert.ok(given.result === want, `${given.result} at ${label()}`);
        assert.ok((result === "success") === (want === "clean"), `${result} at ${label()}`);
      }
      if (want === "clean") clean.push(label());
      rows += 1;
    }
    assert.equal(rows, 4 ** 3 * 2 * 2 * 5 * 4);
    assert.deepEqual(clean, [
      JSON.stringify({
        ...{ start: "success", audit: "success", publish: "success", attempt: "1" },
        ...{ delivered: "true", word: "clean", checks: ["true", "true"] },
      }),
    ]);
  });

  it("a repeat never calls a report undelivered that the first attempt delivered", () => {
    const start = { result: "success", outputs: STARTED };
    const audited = { phase: "launching", refused: "", ...handed("clean", 1) };
    const audit = { result: "success", outputs: { ...audited, package_checked: "true" } };
    for (const [place, checked, first] of [
      ["delivered", false, "incomplete"],
      ["pending", true, "undelivered"],
    ]) {
      const ended = { start, audit };
      const run = (attempt) => runPublish({ ended, attempt, policy: "valid", place, checked });
      const publish = run("1");
      assert.equal(publish.result, "failure", place);
      const answer = (of, attempt) => {
        const { given, result, trace } = runResult({ ended: { ...ended, publish: of }, attempt });
        assert.equal(result, "failure", place);
        return [given.result, titlesOf(trace)];
      };
      const says = first === "undelivered" ? "Undelivered" : "Not clean";
      assert.deepEqual(answer(publish, "1"), [first, says]);
      // "Re-run failed jobs" keeps the two that passed and skips `publish`.
      const again = run("2");
      assert.deepEqual([again.result, again.outputs.delivered ?? ""], ["skipped", ""]);
      assert.deepEqual(answer(again, "2"), ["", "Not the first attempt"], place);
      // A repeat of `result` alone finds the first attempt's answer.
      assert.deepEqual(answer(publish, "2"), [first, says], place);
    }
  });

  it("shows no secret in any script's answer", () => {
    const values = [...Object.values(SECRETS), APP_TOKEN];
    for (const { log, outputs } of ran.values()) {
      assert.ok(!holdsAny(`${log}${JSON.stringify(outputs)}`, values), "no value of a secret");
    }
    assert.ok(ran.size > 100);
  });
});

/**
 * `audit` as a whole, its own scripts run as written: `check` is the exit code
 * of `security start-check`, `exit` the Launcher's, which hands over `word`,
 * and `before` and `after` whether the two checks of the CLI pass.
 */
function runAudit({ word = "clean", exit = 0, check = 0, before = true, after = true }) {
  const start = { result: "success", outputs: { ...STARTED, limit_flags: LIMITS } };
  const at = context(needsOf(WF, "audit", { start }), "1");
  at.github.sha = HEAD;
  const made = JSON.stringify({
    ciphertext: { size: Number(SIZE), sha256: SHA256 },
    expires_at: Number(EXPIRES),
    usage: {
      credential: "api-key",
      model: null,
      split: { cache_read: 0, cache_write: 0, input: 1, output: 2 },
      stopped: null,
      tokens: 3,
    },
    word,
  });
  const CLI = {
    check: `exit ${check}`,
    launch: `while [ $# -gt 0 ]; do [ "$1" = --handover ] && at="$2"; shift; done
printf '%s' '${made}' > "$at"
echo "a line"
exit ${exit}`,
  };
  const act = (step, { env }) => {
    if (step.id === "before") return before ? {} : { outcome: "failure" };
    if (step.id === "after") return lastCheck(after);
    if (!["preparing", "check", "launching", "launch"].includes(step.id)) return {};
    return onceFor(["audit", step.id, env, CLI[step.id]], () => {
      const one = runner();
      const cli = CLI[step.id] && { AGENT_KIT: standIn(one, "kit", CLI[step.id]) };
      return answer(one, runStep(one, step, { ...env, ...cli }));
    });
  };
  return runJob(WF, "audit", { context: at, outputsOf: OUTPUTS, act });
}
const LIMITS = "--max-turns 1 --max-tokens 2 --scan-minutes 3";

describe("the job `audit` as a whole", () => {
  it("says for each exit whether anything may have been executed, and whether it was refused", () => {
    const refused = "reporting-eligibility";
    for (const [ends, phase, refusal, publishes] of [
      [{ check: 1 }, "preparing", "", false],
      [{ check: 2 }, "preparing", "", false],
      [{ check: 20 }, "preparing", refused, false],
      [{ before: false }, "preparing", "", false],
      [{ exit: 1 }, "preparing", "", false],
      [{ exit: 2 }, "preparing", "", false],
      [{ exit: 20 }, "preparing", refused, false],
      [{ exit: 3 }, "launching", "", true],
      [{ exit: 143 }, "launching", "", true],
      [{ after: false }, "launching", "", true],
      [{}, "launching", "", true],
    ]) {
      const label = JSON.stringify(ends);
      const { result, outputs, trace } = runAudit(ends);
      const passed = Object.keys(ends).length === 0;
      assert.equal(result, passed ? "success" : "failure", label);
      assert.deepEqual([outputs.phase, outputs.refused], [phase, refusal], label);
      const launched = trace.find((s) => s.name.startsWith("Run the sealed security audit"));
      const reached = ends.check === undefined && ends.before === undefined;
      assert.equal(launched.outcome === "skipped", !reached, label);
      assert.equal(outputs.package_checked, ends.after === false ? "" : "true", label);
      const ended = {
        start: { result: "success", outputs: STARTED },
        audit: { result, outputs },
      };
      const publish = runPublish({ ended, attempt: "1", policy: "valid", place: "delivered" });
      assert.equal(publish.runs, publishes, label);
    }
  });
});

describe("two runs of one group with another word", () => {
  /** All a log can show of a run, and the outputs of its workflow. It holds the
   * made-up secrets, so no assertion may print it. */
  const shown = (word, policy, place, exit, { after = true, checked = true } = {}) => {
    const audit = runAudit({ word, exit, after });
    if (exit === 0) assert.equal(audit.outputs.word, word);
    const ended = {
      start: { result: "success", outputs: STARTED },
      audit: { result: audit.result, outputs: audit.outputs },
    };
    const publish = runPublish({ ended, attempt: "1", policy, place, checked });
    ended.publish = { result: publish.result, outputs: publish.outputs };
    const result = runResult({ ended, attempt: "1" });
    // The one output that is the word itself, which no later step reads yet.
    const traces = [audit, publish, result].map(({ trace }) =>
      trace.map(({ outputs: { word: _, ...outputs } = {}, ...step }) => ({ ...step, outputs })),
    );
    return {
      delivered: publish.outputs.delivered === "true",
      traces,
      ends: [audit, publish, result].map((job) => job.result),
      facts: publish.facts,
      given: result.given,
    };
  };

  it("look the same until the report is delivered", () => {
    let undelivered = 0;
    for (const place of Object.keys(PLACES)) {
      for (const policy of Object.keys(POLICIES)) {
        for (const [exit, after, checked] of product([
          [0, 130],
          [true, false],
          [true, false],
        ])) {
          const [first, ...others] = ["clean", "held", "incomplete"].map((word) =>
            shown(word, policy, place, exit, { after, checked }),
          );
          for (const other of others) {
            assert.equal(first.delivered, other.delivered);
            if (first.delivered) {
              // All but the step that reads the word, which is the last one.
              const read = first.traces[2].pop();
              assert.equal(read.name, "Read the word of a delivered audit");
              first.traces[2].push(read);
              other.traces[2].splice(-1, 1, read);
              assert.ok(isDeepStrictEqual(other.traces, first.traces), place);
            } else {
              assert.ok(isDeepStrictEqual(other, first), `${place}, ${policy}`);
              undelivered += 1;
            }
          }
        }
      }
    }
    assert.ok(undelivered > 100);
  });

  it("differ once it is delivered, in the step that reads the word", () => {
    for (const [checks, said] of [
      [{}, ["clean", "held", "incomplete"]],
      [{ after: false }, ["incomplete", "incomplete", "incomplete"]],
      [{ checked: false }, ["incomplete", "held", "incomplete"]],
      [{ after: false, checked: false }, ["incomplete", "incomplete", "incomplete"]],
    ]) {
      ["clean", "held", "incomplete"].forEach((word, i) => {
        const { given, ends } = shown(word, "valid", "delivered", 0, checks);
        const end = said[i] === "clean" ? "success" : "failure";
        assert.deepEqual([given.result, ends.at(-1)], [said[i], end]);
      });
    }
  });
});

describe("the reader of the workflow's conditions", () => {
  const at = { success: true, needs: { a: { result: "success" } }, github: { run_attempt: "1" } };

  it("reads the forms the workflow uses", () => {
    for (const [text, value] of [
      ["needs.a.result == 'SUCCESS'", true],
      ["needs.a.result != 'success'", false],
      ["always() && github.run_attempt == '2'", false],
      ["github.run_attempt == '2' || needs.a.result == 'success'", true],
      ["'' || 'b'", "b"],
      ["'a' && '' || 'c'", "c"],
      ["'it''s'", "it's"],
    ]) {
      assert.equal(evaluate(text, at), value, text);
    }
    assert.equal(holds("${{ always() }}", { ...at, success: false }), true);
    assert.equal(holds("${{ needs.a.result == 'success' }}", { ...at, success: false }), false);
    assert.equal(holds(undefined, { ...at, success: false }), false);
  });

  it("refuses every other form", () => {
    for (const text of [
      "",
      "cancelled()",
      "failure()",
      "toJSON(needs)",
      "contains('a', 'b')",
      "!always()",
      "needs.a.result == 1",
      "needs.a.result < 'b'",
      "needs['a'].result",
      "needs.a.*",
      "needs.a.outcome",
      "needs.b.result",
      "inputs.x",
      "needs.a == 'x'",
      "'a' == 'b' == 'c'",
      "('a')",
      "'a' 'b'",
      "'a",
      "always(",
      "true",
    ]) {
      assert.throws(() => evaluate(text, at), text);
    }
    for (const text of ["always()", "x ${{ always() }}", "${{ always() }} || ${{ always() }}"]) {
      assert.throws(() => holds(text, at), text);
    }
  });
});
