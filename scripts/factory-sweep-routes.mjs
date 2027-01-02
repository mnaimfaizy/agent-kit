// One sweep of a core fixture over the GitHub stand-in, by each of the three
// routes: the Dispatcher's bundle, a sweep by hand and the Orchestrate engine's
// sweep. It gives every request and write, what was printed and the exit code.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { runFactorySweep } from "../cli/src/factory/sweep/command.mjs";
import { runFromEnvironment } from "../cli/src/factory/sweep/run.mjs";
import { gitHolding, loadBundle, sweepFixture } from "./factory-bundle-driver.mjs";
import { createStandIn, stateOfFixture } from "./factory-github-stand-in.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const FIXTURES = join(ROOT, "scripts/fixtures/factory/sweep");
const IDENTITY = "github-actions[bot]";

let built;
const bundle = () =>
  (built ??= loadBundle(readFileSync(join(ROOT, ".github/agent-factory/sweep.mjs"), "utf8")));

/** The fixture, with its Claims the Orchestrate engine's for that route. */
export function fixtureOf(name, route) {
  const text = readFileSync(join(FIXTURES, name), "utf8");
  return JSON.parse(
    route === "engine" ? text.replaceAll("engine=workflow", "engine=orchestrate") : text,
  );
}

/**
 * An edit of a fixture that makes its first Claim a security Claim of head `head`, with the
 * third line for `base` when one is given, and with `expires` in place of its own.
 */
export function securityClaim({ head = "a".repeat(40), base, expires } = {}) {
  return (fixture) => {
    const [comment] = fixture.read.issues[0].comments;
    let body = comment.body.replace("stage=plan", "stage=security");
    if (expires) body = body.replace(/expires=\S+/, `expires=${expires}`);
    body += `\n<!-- factory:claim-head v=1 head=${head} -->`;
    if (base) body += `\n<!-- factory:claim-delivery v=1 confidential base=${base} -->`;
    comment.body = body;
  };
}

/**
 * The sweeps whose requests, writes, output and engine calls are recorded from before the
 * policy was read. `dryRun` is by hand or the Orchestrate engine's alone.
 */
export const RECORDED_CASES = Object.freeze({
  "a resumed security claim without line 3": {
    name: "queued-with-a-live-claim-resumes-it.json",
    edit: securityClaim(),
  },
  "a live QA claim": { name: "checking-with-a-live-qa-claim-starts-only-security.json" },
  "no checks": { name: "checking-with-no-checks-starts-qa-and-security.json" },
  "a security fix": {
    name: "checking-a-security-fix-runs-every-stage-again-on-the-new-head.json",
  },
  "a resumed claim without line 3": { name: "queued-with-a-live-claim-resumes-it.json" },
  "an expired security claim": {
    name: "checking-with-an-expired-security-claim-and-no-release-is-a-technical-and-a-usage-hold.json",
  },
  "a drain": { name: "drain-does-not-expire-a-claim.json" },
  "a dry run": {
    name: "checking-with-a-live-qa-claim-starts-only-security.json",
    dryRun: true,
    routes: ["hand", "engine"],
  },
  "a default branch that is not main": {
    name: "checking-with-a-live-qa-claim-starts-only-security.json",
    branch: "trunk",
  },
});

/**
 * @param {"dispatcher" | "hand" | "engine"} route
 * @param {string} name the fixture's file
 * @param {{ policy?: string, onCall?: (call: object) => object | undefined, dryRun?: boolean,
 *   branch?: string, edit?: (fixture: object) => void }} [given]
 *   `policy` is the reporting policy's text, or none. `onCall` may answer a request first.
 *   `branch` is the default branch's name, and `edit` changes the fixture before the sweep.
 *   `host` is what the Orchestrate engine reads of its computer, and `log` takes each request,
 *   engine call and printed line as it happens.
 */
export function sweepBy(
  route,
  name,
  { policy, onCall, dryRun = false, branch, edit, host, log } = {},
) {
  const fixture = fixtureOf(name, route);
  if (branch) fixture.branch = branch;
  edit?.(fixture);
  if (route === "dispatcher") {
    const got = sweepFixture(bundle(), fixture, { git: gitHolding(policy), onCall, log });
    return {
      requests: got.calls,
      out: got.out,
      exit: got.exit,
      stages: [],
      unknown: got.unknown,
    };
  }
  const standIn = createStandIn({ ...stateOfFixture(fixture), onCall });
  const now = Date.parse(fixture.now);
  let nonces = 0;
  const out = [];
  const stages = [];
  const env = {
    GITHUB_REPOSITORY: "o/r",
    GITHUB_RUN_ID: "1001",
    AGENT_KIT_FACTORY_ENABLED: fixture.killSwitch ?? "",
    AGENT_KIT_FACTORY_DAILY_TOKENS: fixture.config?.daily_override ?? "",
    AGENT_KIT_FACTORY_IDENTITY: IDENTITY,
  };
  const common = {
    env,
    clock: () => now,
    nonce: (issue, attempt) => `${issue}-${attempt}-${++nonces}`,
    out: (line) => (log?.(["line", line]), out.push(line)),
    err: (line) => (log?.(["error", line]), out.push(`stderr: ${line}`)),
  };
  const gh = (args, input) => (log?.(["request", args, input ?? null]), standIn.gh(args, input));
  const noted = (what) => (given) => {
    log?.([what, given]);
    stages.push([what, given]);
  };
  const exit =
    route === "hand"
      ? runFactorySweep({ ...common, dryRun, runner: (_, args) => gh(args) })
      : runFromEnvironment({
          ...common,
          gh,
          dryRun,
          ...(host ? { host } : {}),
          repo: "o/r",
          identity: IDENTITY,
          engine: {
            name: "orchestrate",
            identity: IDENTITY,
            startStage: noted("start"),
            cancelStage: noted("cancel"),
            startMerge: noted("merge"),
          },
        });
  return { requests: standIn.calls, out: out.join("\n"), exit, stages, unknown: standIn.unknown };
}
