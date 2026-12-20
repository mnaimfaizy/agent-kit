// What the Factory dashboard reads of the tracker, once, and nothing else. Every call is a `gh`
// GET or a GraphQL query; nothing is posted (a `-f` field on `gh api graphql` is a query
// variable). Never the Sink (ADR 0044). The reads run one after another, so a tab or a slow
// poll never makes two at once (GitHub's secondary limits).
//
// A failure of the tracker read itself (the issues) throws: the server then keeps its last good
// read as stale. A failure of a smaller read (the config, the Kill switch, the lease, a Stage's
// Actions runs) becomes a warning or an `unread` note, and the rest still shows.

import { budgetDayStart, budgetFromConfig, effectiveCap } from "../budget/budget.mjs";
import { UNREADABLE } from "../decision/plan.mjs";
import { sweepKnobsFromConfig } from "../sweep/knobs.mjs";
import { DEFAULT_CONFIG } from "../sweep/states.mjs";
import { pricesFromConfig, SHIPPED_PRICE_LIST } from "../prices/prices.mjs";
import { SWEEP_CONFIG_PATH } from "../sweep/run.mjs";
import { createGithubTracker } from "../tracker/github.mjs";
import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { unknown } from "../report/recovery-figure.mjs";
import { runsPath } from "./actions-run.mjs";
import { dashboardOf, WORKFLOW } from "./model.mjs";
import { specParentsOf } from "./specs-panel.mjs";

const message = (error) => (error instanceof Error ? error.message : String(error));

/**
 * @param {{
 *   gh: (args: string[]) => { status: number | null, stdout: string, stderr: string },
 *   repo: string,
 *   env: Record<string, string | undefined>,
 *   clock?: () => number,
 *   tracker?: object,
 * }} deps
 * @returns {object} the read `dashboardOf()` takes, plus `now` (synchronous, not a Promise)
 */
export function readDashboard({
  gh,
  repo,
  env,
  clock = Date.now,
  tracker: given,
  priceList = SHIPPED_PRICE_LIST,
}) {
  const tracker = given ?? createGithubTracker({ gh, repo });
  const warnings = [];
  const now = clock();

  const state = tracker.readState();
  const read = { issues: state.issues ?? [] };
  if (state.truncated?.length) {
    warnings.push(
      `more than 100 open issues in ${state.truncated.join(", ")}: the rest are not shown`,
    );
  }
  if (state.truncated?.length) {
    read.openProblem = `more than 100 open issues in ${state.truncated.join(", ")}: the rest were not read`;
  }
  const heads = read.issues
    .flatMap((i) =>
      (i.pulls ?? [])
        .filter((p) => p.state !== "CLOSED" && p.state !== "MERGED")
        .map((p) => p.head),
    )
    .filter(Boolean);
  try {
    read.statuses = heads.length ? tracker.readHeadStatuses(heads) : {};
  } catch (error) {
    read.statuses = {};
    warnings.push(`pending Stage checks unread (${message(error)})`);
  }

  // The `minutes` that decide "overdue", from the config on the default branch.
  let config;
  let configText = UNREADABLE;
  try {
    const text = tracker.readFile(SWEEP_CONFIG_PATH, tracker.defaultBranch());
    configText = text;
    const knobs = sweepKnobsFromConfig(text);
    config = knobs.value;
    for (const problem of knobs.problems) warnings.push(`${SWEEP_CONFIG_PATH}: ${problem}`);
  } catch (error) {
    warnings.push(
      `${SWEEP_CONFIG_PATH} unread (${message(error)}): the default minutes decide overdue`,
    );
  }

  // The sweep's own hold limit, or null when the config could not be read: no hold is then called late.
  const escalateAfterHours =
    configText === UNREADABLE
      ? null
      : (config?.inherited_holds?.escalate_after_hours ??
        DEFAULT_CONFIG.inherited_holds.escalate_after_hours);

  // The Kill switch is the repository variable: the tracker's word, never this shell's environment.
  let killSwitch = null;
  const variable = gh([
    "api",
    `repos/${repo}/actions/variables/AGENT_KIT_FACTORY_ENABLED`,
    "--jq",
    ".value",
  ]);
  if (variable.status === 0)
    killSwitch = variable.stdout.replace(/\n$/, "") === "true" ? "true" : "false";
  // GitHub answers 404 for a variable that is not set, which the sweep reads as off.
  else if (/\b404\b|Not Found/i.test(variable.stderr ?? "")) killSwitch = "false";
  else warnings.push("the Kill switch variable was not readable (needs Variables: read)");

  // The Orchestrate engine writes as a login the tracker alone cannot name.
  let orchestrate = env.AGENT_KIT_FACTORY_IDENTITY || null;
  if (!orchestrate) {
    const who = gh(["api", "user", "--jq", ".login"]);
    if (who.status === 0 && who.stdout.trim()) orchestrate = who.stdout.trim();
    else warnings.push("who the Orchestrate engine is could not be read: its Claims are not shown");
  }

  let control = null;
  try {
    control = tracker.readControl();
  } catch (error) {
    warnings.push(`the control issue is unread (${message(error)}): no Engine lease is shown`);
  }

  const identities = { workflow: WORKFLOW_IDENTITY, orchestrate };
  // Notes count as `factory report` counts them: the configured engine only, never the viewer's own
  // login that `orchestrate` falls back to.
  const recoveryEngine = env.AGENT_KIT_FACTORY_IDENTITY || WORKFLOW_IDENTITY;

  // The Daily cap's inputs, read as the sweep reads them: `budget` and `limits` of the same
  // config, the owner's variable, and (only when a cap can be read) today's release comments.
  // A failure is carried in the read, and `budgetOf()` turns it into the reason a Claim waits.
  const budget = budgetFromConfig(configText);
  config = {
    ...config,
    budget: budget.value,
    daily_override: dailyOverrideOf({ gh, repo }),
    prices: typeof configText === "string" ? pricesFromConfig(configText) : {},
  };
  const cap = effectiveCap({ budget: config.budget, override: config.daily_override });
  if (!cap.none && !cap.error) {
    read.spend = readSpend({ tracker, identities, now });
  }

  // The open spec parents' sub-issues, one read each, as the sweep reads a spec. A parent that
  // cannot be read is carried as its error: its counts show as unread and the rest still show.
  const logins = Object.values(identities).filter(Boolean).map(bare);
  const specs = {};
  for (const parent of specParentsOf(read.issues, (login) => logins.includes(bare(login)))) {
    // A Spec plan has no sub-issue yet: nothing to read.
    if (parent.subIssueCount === 0) {
      specs[parent.number] = { children: [] };
      continue;
    }
    try {
      specs[parent.number] = { children: tracker.readSplitParent(parent.number).children };
    } catch (error) {
      specs[parent.number] = { error: message(error) };
    }
  }
  return {
    ...read,
    specs,
    config,
    escalateAfterHours,
    killSwitch,
    control,
    identities,
    recoveryEngine,
    warnings,
    now,
    priceList,
  };
}

/**
 * The owner's override of the Daily cap: the repository variable, read with the dashboard's own
 * token, never this shell's environment. Undefined when none is set; a read that fails other
 * than for "not found" is carried as text `effectiveCap()` refuses, so the cap shows as unreadable.
 */
function dailyOverrideOf({ gh, repo }) {
  const variable = gh(["api", `repos/${repo}/actions/variables/AGENT_KIT_FACTORY_DAILY_TOKENS`]);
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

const bare = (login) =>
  String(login)
    .toLowerCase()
    .replace(/\[bot\]$/, "");

/** The release and Claim comments posted since 00:00 UTC, the read the sweep's spend uses. */
function readSpend({ tracker, identities, now }) {
  const since = new Date(budgetDayStart(now)).toISOString().replace(/\.\d+Z$/, "Z");
  const logins = Object.values(identities).filter(Boolean).map(bare);
  try {
    if (typeof tracker.readReleases !== "function") {
      throw new Error("the tracker cannot read releases");
    }
    return { comments: tracker.readReleases(since, { isEngine: (l) => logins.includes(bare(l)) }) };
  } catch (error) {
    return { error: message(error) };
  }
}

/**
 * Adds each Workflow-engine Stage's Actions runs to a read: one listing per distinct Stage of a
 * live Claim, newest first. A listing that fails (no Actions: read) is noted per Stage.
 * Called with the claims `dashboardOf()` found, so only Stages that are running are listed.
 */
export function readRuns({ gh, repo, stages }) {
  const runs = {};
  for (const stage of stages) {
    const listed = gh(["api", runsPath(repo, stage)]);
    if (listed.status !== 0) {
      runs[stage] = {
        error: `Actions runs unread (needs Actions: read): ${String(listed.stderr).trim().slice(0, 160)}`,
      };
      continue;
    }
    try {
      runs[stage] = JSON.parse(listed.stdout || "{}").workflow_runs ?? [];
    } catch {
      runs[stage] = { error: "Actions runs unread (not JSON)" };
    }
  }
  return runs;
}

/**
 * One whole read, to the model: the tracker, then the Actions runs of the Stages that have a live
 * Workflow-engine Claim. Throws when the tracker itself could not be read.
 */
export function readModel(deps) {
  const read = readDashboard(deps);
  // The Analytics panel: `factory report`'s reads, on their own cadence, through the same `gh`.
  if (deps.analytics) {
    read.analytics = deps.analytics.read({
      gh: deps.gh,
      repo: deps.repo,
      now: read.now,
      identities: read.identities,
    });
  }
  // The recovery records, on their own: a copy that cannot be read is one unknown figure, never a failed poll.
  if (deps.recoveryIdentity) read.recoveryIdentity = deps.recoveryIdentity;
  if (deps.recovery) {
    const loaded = deps.recovery({ now: read.now });
    read.recoveryRecords = loaded.refusal ? unknown(loaded.refusal) : loaded.report;
  }
  const options = { repo: deps.repo, now: read.now };
  const first = dashboardOf(read, options);
  const stages = [
    ...new Set(
      first.repos[deps.repo].panels.running.claims
        .filter((c) => c.engine === WORKFLOW)
        .map((c) => c.stage),
    ),
  ];
  if (!stages.length) return first;
  return dashboardOf(
    { ...read, runs: readRuns({ gh: deps.gh, repo: deps.repo, stages }) },
    options,
  );
}
