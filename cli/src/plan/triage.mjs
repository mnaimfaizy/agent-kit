// The triage change a published plan makes: which role label it adds and which
// it removes. Pure: no IO, and no import, so a publisher that runs from a
// copied folder can carry it. Roles the Consumer leaves empty change nothing, so
// an installation with the five original roles and no `needs-decision` keeps
// its behaviour. Human-set labels and the Factory's `factory:*` lifecycle
// labels are never changed. Contract suite: scripts/plan-triage.test.mjs.

/** The roles a plan can set, each a Consumer's own label (empty: the role is off). */
export const ROLES = Object.freeze([
  "needs-triage",
  "needs-info",
  "needs-decision",
  "ready-for-agent",
  "ready-for-human",
  "wontfix",
]);

const foldLabel = (label) => String(label).toLowerCase();

/**
 * Why the roles cannot be used, or null: two roles on one label, or a role on
 * a Factory lifecycle label. A caller still checks the labels it adds against
 * `protectedLabels`, which needs the issue's own labels.
 * @param {Record<string, string>} roles
 */
export function refuseRoles(roles) {
  const named = ROLES.filter((r) => roles[r]).map((r) => [r, foldLabel(roles[r])]);
  if (new Set(named.map(([, l]) => l)).size !== named.length) {
    return "the triage label inputs must name distinct labels";
  }
  if (named.some(([, l]) => l.startsWith("factory:"))) {
    return "a triage label may not be one of the Factory's lifecycle labels";
  }
  return null;
}

/**
 * The labels to add and remove for a published result.
 * @param {{ outcome: string, replan?: boolean } | { questions: true }} result an evaluation, or `{ questions: true }`
 * @param {Record<string, string>} roles role name to the label the Consumer uses ("" when off)
 * @returns {{ add: string, remove: string[] }}
 */
export function triageChange(result, roles) {
  const label = (role) => roles[role] || "";
  const none = { add: "", remove: [] };
  const change = (add, ...remove) => ({
    add: label(add),
    remove: remove.map(label).filter(Boolean),
  });
  if ("questions" in result) {
    return change("needs-info", "needs-triage", "ready-for-agent", "needs-decision");
  }
  switch (result.outcome) {
    case "eligible":
      return change("ready-for-agent", "needs-triage", "needs-info", "needs-decision");
    case "clarification_required":
      return change("needs-info", "needs-triage", "ready-for-agent", "needs-decision");
    case "approval_required":
    case "split_required":
      // Without the optional role the five original roles stay as they are, bar the stale ready.
      return label("needs-decision")
        ? change("needs-decision", "needs-triage", "needs-info", "ready-for-agent")
        : change("", "ready-for-agent");
    case "ineligible":
      return result.replan
        ? change("", "ready-for-agent")
        : change("ready-for-human", "ready-for-agent", "needs-decision");
    default:
      return none;
  }
}

/** The labels that, when on the issue, leave its triage exactly as a person set it. */
export const protectedLabels = (roles) =>
  ["ready-for-human", "wontfix"]
    .map((r) => roles[r])
    .filter(Boolean)
    .map(foldLabel);
