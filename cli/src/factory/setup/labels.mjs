// The labels `factory setup` creates, each one only when it is missing: the
// Factory states and the two modifiers, the three Risk tiers, and
// the two labels beside them the Dispatcher reads.

import { PAUSED_LABEL, READY_LABEL, SPEC_LABEL, STATES, stateLabel } from "../sweep/states.mjs";

const STATE_COLOR = "0E8A16";

// Created and required only once `ci_repair.enabled` is true: an installation that has not
// opted in sees the same labels, and the same doctor result, as before the repair Stage.
const REPAIR_STATE = "repairing-ci";

export const SETUP_LABELS = Object.freeze([
  ...STATES.filter((state) => state !== REPAIR_STATE)
    .map(stateLabel)
    .map((name) => ({
      name,
      color: STATE_COLOR,
      description: "Agent-kit Factory: the task's state (the Dispatcher moves it)",
    })),
  { name: PAUSED_LABEL, color: "FBCA04", description: "Agent-kit Factory: freeze this task" },
  {
    name: SPEC_LABEL,
    color: "1D76DB",
    description: "Agent-kit Factory: a spec, so queue its sub-issues",
  },
  { name: "risk:low", color: "C2E0C6", description: "Agent-kit Factory: Risk tier low" },
  { name: "risk:medium", color: "FEF2C0", description: "Agent-kit Factory: Risk tier medium" },
  { name: "risk:high", color: "F9D0C4", description: "Agent-kit Factory: Risk tier high" },
  {
    name: "regression",
    color: "D93F0B",
    description: "Agent-kit Factory: a task that undoes a merge",
  },
  { name: READY_LABEL, color: "5319E7", description: "Ready for an agent to pick up" },
]);

export const REPAIR_STATE_LABEL = Object.freeze({
  name: stateLabel(REPAIR_STATE),
  color: STATE_COLOR,
  description: "Agent-kit Factory: the task's state (the Dispatcher moves it)",
});

/** The labels a repository needs: the Factory's, and the repair state's when repairs are on. */
export const labelsFor = ({ ciRepair }) =>
  ciRepair ? Object.freeze([...SETUP_LABELS, REPAIR_STATE_LABEL]) : SETUP_LABELS;
