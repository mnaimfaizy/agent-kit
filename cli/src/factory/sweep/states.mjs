// The Factory's vocabulary as constants: the nine Factory states and the
// modifier, the one label the sweep reads besides them, and the Stage names.
// Pure data. GLOSSARY.md (Factory section) names each term.

export const STATE_PREFIX = "factory:";

/** The nine Factory states, in lifecycle order (ADR 0034). */
export const STATES = Object.freeze([
  "queued",
  "planning",
  "planned",
  "building",
  "reviewing",
  "checking",
  "ready-to-merge",
  "merged",
  "needs-decision",
]);

/** The states in which a Stage runs under a Claim, so a slot is in use. */
export const RUNNING_STATES = Object.freeze(["planning", "building", "reviewing", "checking"]);

/** The modifier a person sets to freeze one task. */
export const PAUSED_LABEL = "factory:paused";
export const READY_LABEL = "ready-for-agent";

/** The state label of a state name. */
export const stateLabel = (state) => `${STATE_PREFIX}${state}`;

/** Every label the sweep reads an issue by. */
export const FACTORY_LABELS = Object.freeze([...STATES.map(stateLabel), PAUSED_LABEL]);

/** The state a label names, or null when it is not a Factory state label. */
export function stateOfLabel(label) {
  if (typeof label !== "string" || !label.startsWith(STATE_PREFIX)) return null;
  const name = label.slice(STATE_PREFIX.length);
  return STATES.includes(name) ? name : null;
}

/** The Stage that works in each running state. Only `plan` runs in the tracer. */
export const STAGE_OF_STATE = Object.freeze({
  planning: "plan",
  building: "build",
  reviewing: "review",
  checking: "qa",
});

export const DEFAULT_CONFIG = Object.freeze({
  max_running: 3,
  max_attempts: 3,
  // Minutes a Stage's job may run, by Stage. The Claim expires this long after
  // it is written, plus CLAIM_GRACE_MINUTES.
  limits: Object.freeze({ plan: Object.freeze({ minutes: 30 }) }),
});

export const CLAIM_GRACE_MINUTES = 15;
