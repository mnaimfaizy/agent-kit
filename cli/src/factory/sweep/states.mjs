// The Factory's vocabulary as constants: the twelve Factory states and the two
// modifier labels, the one label the sweep reads besides them, and the Stage names.
// Pure data. GLOSSARY.md (Factory section) names each term.

export const STATE_PREFIX = "factory:";

/** The twelve Factory states, in lifecycle order. */
export const STATES = Object.freeze([
  "queued",
  "planning",
  "planned",
  "building",
  "reviewing",
  "review-responding",
  "checking",
  "resolving",
  "repairing-ci",
  "ready-to-merge",
  "merged",
  "needs-decision",
]);

/** The states in which a Stage runs under a Claim, so a slot is in use. */
export const RUNNING_STATES = Object.freeze([
  "planning",
  "building",
  "reviewing",
  "review-responding",
  "checking",
  "resolving",
  "repairing-ci",
]);

/**
 * The states in which a task holds a build: its Allowed paths keep any planned task
 * with an overlapping path from building (#507).
 */
export const HELD_STATES = Object.freeze([
  "building",
  "reviewing",
  "review-responding",
  "checking",
  "resolving",
  "repairing-ci",
  "ready-to-merge",
]);

export const PAUSED_LABEL = "factory:paused";
export const SPEC_LABEL = "factory:spec";
/** The labels that sit beside the state labels: only a person moves them. */
export const MODIFIER_LABELS = Object.freeze([PAUSED_LABEL, SPEC_LABEL]);
export const READY_LABEL = "ready-for-agent";

/** The state label of a state name. */
export const stateLabel = (state) => `${STATE_PREFIX}${state}`;

/** Every label the sweep reads an issue by. */
export const FACTORY_LABELS = Object.freeze([...STATES.map(stateLabel), ...MODIFIER_LABELS]);

/** The state a label names, or null when it is not a Factory state label. */
export function stateOfLabel(label) {
  if (typeof label !== "string" || !label.startsWith(STATE_PREFIX)) return null;
  const name = label.slice(STATE_PREFIX.length);
  return STATES.includes(name) ? name : null;
}

/** The Stage that works in each running state: planning, building, reviewing, answering a failed review, checking (QA; security runs beside it) and resolving. */
export const STAGE_OF_STATE = Object.freeze({
  planning: "plan",
  building: "build",
  reviewing: "review",
  "review-responding": "review-respond",
  checking: "qa",
  resolving: "resolve",
  "repairing-ci": "ci-repair",
});

export const DEFAULT_CONFIG = Object.freeze({
  max_running: 3,
  max_attempts: 3,
  // Successful resolutions a task may have before its next conflict asks a person.
  max_resolutions: 3,
  // The threads a round of the review-respond Stage answers: `blocking`, or `all` (the Nits too).
  review_respond: Object.freeze({ findings: "blocking" }),
  // The lowest Risk tier whose plans wait for a person (`none | low | medium | high`).
  plan_approval: "high",
  // The merge gate: `off` until a person changes the factory config.
  merge: Object.freeze({ mode: "off", auto_tiers: Object.freeze(["low"]), method: "squash" }),
  // Holds a confirmed inherited CI failure puts on new builds: off until a person turns them on.
  // A task waiting this many hours on one asks a person instead.
  inherited_holds: Object.freeze({ enabled: false, escalate_after_hours: 24 }),
  // Minutes a Stage's job may run, by Stage. The Claim expires this long after
  // it is written, plus CLAIM_GRACE_MINUTES. The same as `limits.<stage>.minutes` of
  // `examples/factory/factory-config.json`; the build row is keyed by Task size.
  limits: Object.freeze({
    plan: Object.freeze({ minutes: 30 }),
    // The build Stage runs the implementer and then waits for the pull request's CI,
    // which the Claim also covers (the grace).
    build: Object.freeze({
      s: Object.freeze({ minutes: 60 }),
      m: Object.freeze({ minutes: 90 }),
      l: Object.freeze({ minutes: 120 }),
    }),
    review: Object.freeze({ minutes: 45 }),
    // The same as `limits.review_respond.minutes` of DEFAULT_STAGE_LIMITS, which says why.
    review_respond: Object.freeze({ minutes: 120 }),
    qa: Object.freeze({ minutes: 45 }),
    security: Object.freeze({ minutes: 45 }),
    // The resolve Stage runs the agent, pushes, and then waits for the resolved head's CI.
    resolve: Object.freeze({ minutes: 60 }),
    // The same as `limits.ci_repair.minutes` of DEFAULT_STAGE_LIMITS, which says why.
    ci_repair: Object.freeze({ minutes: 60 }),
  }),
});

export const CLAIM_GRACE_MINUTES = 15;

// What a security Claim written under a confidential policy lasts beyond the grace. The
// confidential workflow's jobs `start` 5, `audit` 70, `publish` 20 and `result` 5 make 100
// minutes; the rest is for a Caller's own jobs and the wait for each job's machine.
export const CONFIDENTIAL_CLAIM_EXTRA_MINUTES = 120;

/**
 * The branch a build Stage's Attempt pushes to. The `factory-build` Caller names
 * it by this rule (its `branch_name_template`), so the sweep can tell one
 * Attempt's pull request from an earlier Attempt's: a contract test holds the
 * two equal.
 */
export const buildBranch = (issue, attempt) => `factory/${issue}/attempt-${attempt}`;
