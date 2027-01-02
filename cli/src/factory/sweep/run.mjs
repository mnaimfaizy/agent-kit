// One sweep from an environment: the module `agent-kit factory sweep` and the
// Workflow engine's bundle both call. It resolves the repository, the Kill
// switch and the clock, builds the GitHub tracker and the Workflow engine over
// the `gh` function it is given, and runs the shell once.

import { budgetFromConfig } from "../budget/budget.mjs";
import { planApprovalFromConfig, UNREADABLE } from "../decision/plan.mjs";
import { mergeFromConfig } from "../gate/config.mjs";
import { sweepKnobsFromConfig } from "./knobs.mjs";
import { repairSupportOf } from "./repair-support.mjs";
import { securityStartsOf } from "./security-starts.mjs";
import { securityEvidence } from "../security/evidence.mjs";
import { createTrustedReads } from "../security/trusted-reads.mjs";
import { evidenceReadsOf } from "./evidence-reads.mjs";
import { TRIP_EVIDENCE_DAYS } from "../gate/trip-reads.mjs";
import { createWorkflowEngine, WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { readTracker } from "../report/reads.mjs";
import { DAY } from "../report/facts.mjs";
import { createGithubTracker } from "../tracker/github.mjs";
import { runSweep } from "./shell.mjs";

/** Where the factory config lives, read from the default branch. */
export const SWEEP_CONFIG_PATH = ".github/factory/config.json";

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const waitForTrusted = (tried) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, tried * 500);

/** The default branch's reporting policy, for a sweep that runs from no checkout of it. */
function deliveryOfBranch({ gh, slug }) {
  try {
    const { state } = createTrustedReads({ gh, wait: waitForTrusted }, slug).policyAt();
    return state === "unread" ? "unreadable" : state;
  } catch {
    return "unreadable";
  }
}

/**
 * @param {{
 *   gh: (args: string[]) => { status: number | null, stdout: string, stderr: string },
 *   env: Record<string, string | undefined>,
 *   repo?: string,
 *   identity?: string,
 *   dryRun?: boolean,
 *   clock?: () => number,
 *   nonce?: (issue: number, attempt: number) => string,
 *   tracker?: object,
 *   engine?: object,
 *   out: (line: string) => void,
 *   err: (line: string) => void,
 *   reporting?: { delivery: () => string, caller: () => string | null, append: (line: string) => void },
 *   host?: { read: Function, recorded: (claim: string) => boolean,
 *     running: (claim: string) => boolean, stateDir: string, settings: object },
 * }} io `reporting` is given only by the Dispatcher's bundle, and is asked only with the Kill switch on.
 *   `host` is what the Orchestrate engine reads of its own computer.
 * @returns {number} exit code: 0 swept (or drained), 1 an action failed, 2 not runnable
 */
export function runFromEnvironment({
  gh,
  env,
  repo,
  identity,
  dryRun = false,
  clock = Date.now,
  nonce,
  tracker: givenTracker,
  engine: givenEngine,
  out,
  err,
  reporting,
  host,
}) {
  const slug = repo ?? env.GITHUB_REPOSITORY;
  if (!slug || !REPO.test(slug)) {
    err(
      `factory sweep: no repository (pass --repo owner/name or set GITHUB_REPOSITORY), got ${JSON.stringify(slug)}`,
    );
    return 2;
  }
  const tracker = givenTracker ?? createGithubTracker({ gh, repo: slug });
  let ref;
  // The Orchestrate engine host hands in its own engine (and its tracker over the PAT).
  const engine =
    givenEngine ??
    createWorkflowEngine({
      gh,
      repo: slug,
      ref: () => (ref ??= tracker.defaultBranch()),
      identity: identity ?? env.AGENT_KIT_FACTORY_IDENTITY ?? WORKFLOW_IDENTITY,
    });
  // The factory config, from the default branch alone (a Guarded path). The sweep reads
  // `plan_approval`, `merge`, `budget`, `max_running`, `max_attempts`, `max_resolutions` and
  // the `minutes` of `limits` from it. A file it cannot read holds every plan, and says so.
  let configText = null;
  const killOn = env.AGENT_KIT_FACTORY_ENABLED === "true";
  if (killOn) {
    try {
      configText = tracker.readFile(SWEEP_CONFIG_PATH, tracker.defaultBranch());
    } catch (error) {
      out(`notice: ${SWEEP_CONFIG_PATH} could not be read (${error.message}): every plan is held`);
      configText = UNREADABLE;
    }
  }
  const approval = planApprovalFromConfig(configText);
  if (approval.problem) out(`notice: ${approval.problem}: every plan is held for approval`);
  // `merge` from the same file: `off` unless it says otherwise, and `off` when it cannot be read.
  const merge = mergeFromConfig(configText);
  if (merge.problem) out(`notice: ${merge.problem}: the merge gate stays off`);
  // `budget` and `limits` from the same file, and the owner's override: the Daily cap.
  const budget = budgetFromConfig(configText);
  if (budget.problem)
    out(`notice: ${budget.problem}: no new Claim until the Daily cap can be read`);
  // `max_running`, `max_attempts`, `max_resolutions` and the Claim-expiry minutes: a key that is wrong keeps its
  // default, and says so.
  const knobs = sweepKnobsFromConfig(configText);
  for (const problem of knobs.problems) out(`notice: ${problem}: the default stands`);
  const support = repairSupportOf({
    enabled: knobs.value.ci_repair?.enabled,
    engine,
    tracker,
    gh,
    slug,
  });
  if (support.why) out(`notice: ci_repair is on but ${support.why}: a red head is rebuilt`);
  const dailyOverride = killOn ? dailyOverrideOf({ gh, env, slug }) : undefined;
  const defaultBranch = () => (ref ??= tracker.defaultBranch());
  // With no `reporting` the sweep is by hand or the Orchestrate engine's, told apart by the engine.
  const policyGiven = () =>
    reporting
      ? {
          mode: "dispatcher",
          delivery: reporting.delivery(),
          caller: reporting.caller,
          append: reporting.append,
        }
      : {
          mode: engine.name === "orchestrate" ? "orchestrate" : "hand",
          delivery: deliveryOfBranch({ gh, slug }),
        };
  const given = killOn ? policyGiven() : null;
  const securityStarts = given
    ? securityStartsOf({ ...given, env, slug, gh, defaultBranch })
    : null;
  const evidenceReads = given
    ? evidenceReadsOf({
        policy: given.delivery,
        gh,
        wait: waitForTrusted,
        slug,
        tracker,
        engine,
        evidence: securityEvidence,
        host,
        log: out,
      })
    : null;
  const run = env.GITHUB_RUN_ID ?? `local-${Math.floor(clock() / 1000)}`;
  const { results } = runSweep({
    tracker,
    engine,
    config: {
      plan_approval: approval.value,
      merge: merge.value,
      budget: budget.value,
      ...knobs.value,
      daily_override: dailyOverride,
    },
    killSwitch: env.AGENT_KIT_FACTORY_ENABLED,
    repo: slug,
    capabilities: { ciRepair: support.ciRepair },
    clock,
    run,
    nonce:
      nonce ??
      ((issue, attempt) => `${issue}-${attempt}-${globalThis.crypto.randomUUID().slice(0, 8)}`),
    dryRun,
    log: out,
    securityStarts,
    evidenceReads,
    // The evidence of a revert or a regression: the report's own read of the closed tasks.
    readTripEvidence: () =>
      readTracker({
        gh,
        repo: slug,
        since: clock() - TRIP_EVIDENCE_DAYS * DAY,
        env,
        identity: engine.identity,
        log: () => {},
      }),
  });
  for (const { action, status, error } of results) {
    if (action.type === "notice") continue;
    out(
      `${status}: ${action.type}${action.issue ? ` #${action.issue}` : ""}${describe(action)}${error ? ` (${error})` : ""}`,
    );
  }
  const failed = results.filter((r) => r.status === "failed").length;
  out(
    `factory sweep: ${results.filter((r) => r.action.type !== "notice").length} actions, ${failed} failed`,
  );
  return failed ? 1 : 0;
}

function describe(action) {
  switch (action.type) {
    case "set-state":
      return ` ${action.from} -> ${action.to}`;
    case "start-stage":
      return ` ${action.stage} attempt ${action.attempt}`;
    case "cancel-stage":
      return ` ${action.stage} claim ${action.claim}`;
    case "post-decision-request":
      return "";
    case "gate-update":
    case "gate-comment":
      return ` pull #${action.pull}`;
    case "conflict-note":
      return ` pull #${action.pull} at ${action.head.slice(0, 7)}`;
    case "merge":
      return ` pull #${action.pull} at ${action.head.slice(0, 7)} (${action.method})`;
    case "trip-marker":
      return " (the merge gate tripped)";
    case "budget-notice":
      return ` (${action.threshold}% of the Daily cap)`;
    case "write-security-pass":
      return ` at ${action.head.slice(0, 7)}`;
    case "copy-stage-checks":
      return ` to ${action.head.slice(0, 7)} from ${action.from.slice(0, 7)}`;
    case "claim":
      return ` ${action.claim.stage} attempt ${action.claim.attempt}`;
    case "revert-label":
      return ` ${action.remove
        .map((l) => `-${l}`)
        .concat(action.add.map((l) => `+${l}`))
        .join(" ")} (by ${action.actor})`;
    case "remove-label":
      return ` ${action.label}`;
    case "add-label":
      return ` +${action.label} (${action.refusal})`;
    case "split":
      return ` into ${action.entries.length} sub-issues (plan ${action.plan})`;
    case "close-parent":
      return ` closes #${action.parent}`;
    default:
      return "";
  }
}

/**
 * The owner's override of the Daily cap: `AGENT_KIT_FACTORY_DAILY_TOKENS` from the environment (the
 * Workflow engine's dispatcher passes the repository variable in), else the repository variable
 * itself (the Orchestrate engine and `factory sweep`, which have a token that may read it).
 * A variable that is not there is no override; one that cannot be read is carried as text that is
 * not a number, which stops new Claims rather than lets the config's larger cap stand.
 */
function dailyOverrideOf({ gh, env, slug }) {
  if (env.AGENT_KIT_FACTORY_DAILY_TOKENS !== undefined) return env.AGENT_KIT_FACTORY_DAILY_TOKENS;
  const variable = gh(["api", `repos/${slug}/actions/variables/AGENT_KIT_FACTORY_DAILY_TOKENS`]);
  if (variable.status === 0) {
    try {
      const value = JSON.parse(variable.stdout)?.value;
      return typeof value === "string" ? value : undefined;
    } catch {
      return undefined;
    }
  }
  if (/\b404\b|Not Found/i.test(String(variable.stderr))) return undefined;
  return `unreadable: ${String(variable.stderr).trim().slice(0, 120)}`;
}
