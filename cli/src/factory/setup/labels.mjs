// The labels `factory setup` creates, each one only when it is missing: the
// nine Factory states and the modifier (ADR 0034), the three Risk tiers, and
// the two labels beside them the Dispatcher reads.

import { FACTORY_LABELS, PAUSED_LABEL, READY_LABEL } from "../sweep/states.mjs";

const STATE_COLOR = "0E8A16";

export const SETUP_LABELS = Object.freeze([
  ...FACTORY_LABELS.filter((l) => l !== PAUSED_LABEL).map((name) => ({
    name,
    color: STATE_COLOR,
    description: "Agent-kit Factory: the task's state (the Dispatcher moves it)",
  })),
  { name: PAUSED_LABEL, color: "FBCA04", description: "Agent-kit Factory: freeze this task" },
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
