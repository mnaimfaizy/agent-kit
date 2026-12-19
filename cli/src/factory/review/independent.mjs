// What the review is told, from the kit and not from the pull request's own
// words, about the head under review: whether the text was written for this
// head, which evidence is owed and unmet, whether the diff stays inside the
// plan's Allowed paths, the Risk tier the diff gives against the one the text
// records, and the recovery line. The agent confirms or contradicts each
// against the diff; a line marked `finding` is blocking unless the diff shows
// it wrong. Pure. Contract suite: scripts/factory-review-independent.static.test.mjs.

import { assessChange } from "../../pull-request/refresh-assess.mjs";
import { readState, unmetEvidence } from "../../pull-request/refresh.mjs";
import { checkAllowedPaths } from "../checks/allowed-paths.mjs";
import { checkPlanHeader } from "../checks/plan-header.mjs";
import { latestPlan } from "../plan/comment.mjs";

const TIERS = ["low", "medium", "high"];
const REVERSIBLE = /^\*\*Reversible:\*\* (yes|no) — (.+)$/m;

/**
 * @param {{ head: string, body: string, files: string[] | null, lines: number | null, rulesText: string | null, allowedPaths: string[] | null }} input
 * @returns {Array<{ check: "text" | "evidence" | "scope" | "risk" | "recovery", status: "ok" | "finding", text: string }>}
 */
export function independentChecks({ head, body, files, lines, rulesText, allowedPaths }) {
  const out = [];
  const add = (check, status, text) => out.push({ check, status, text });
  const state = readState(body);
  if (!state) {
    add(
      "text",
      "finding",
      "The pull request text carries no readable agent-kit state line, so its evidence, risk and head cannot be checked against the kit's records.",
    );
  } else if (state.head !== head) {
    add(
      "text",
      "finding",
      `The pull request text was written for ${state.head.slice(0, 7)}, not for ${head.slice(0, 7)}: anything it says of evidence or risk is out of date.`,
    );
  } else {
    add("text", "ok", "The pull request text was written for this head.");
  }

  if (state) {
    const unmet = unmetEvidence({ required: state.required, records: state.records, head });
    if (unmet.length) {
      add(
        "evidence",
        "finding",
        `Required evidence is not met on this head: ${unmet.map((u) => `${u.kind} (${u.why})`).join(", ")}.`,
      );
    } else {
      add(
        "evidence",
        "ok",
        state.required.length
          ? `Required evidence (${state.required.join(", ")}) is verified on this head.`
          : "No evidence is required of this change.",
      );
    }
  }

  if (!Array.isArray(files)) {
    add("scope", "finding", "The changed files could not be read, so the scope was not checked.");
  } else if (!Array.isArray(allowedPaths)) {
    add(
      "scope",
      "finding",
      "The plan's Allowed paths could not be read, so the scope was not checked.",
    );
  } else {
    const outside = checkAllowedPaths({ allowedPaths, changedPaths: files }).outside;
    add(
      "scope",
      outside.length ? "finding" : "ok",
      outside.length
        ? `The diff changes paths outside the plan's Allowed paths: ${outside.join(", ")}.`
        : "Every changed path is inside the plan's Allowed paths.",
    );
  }

  const recorded = state?.risk ?? "unknown";
  const assessed = assessChange({
    proposed: TIERS.includes(recorded) ? recorded : "low",
    rulesText,
    paths: files,
    lines,
    reversibleLine: null,
  });
  const rose = TIERS.includes(recorded) && TIERS.indexOf(assessed.tier) > TIERS.indexOf(recorded);
  if (recorded === "unknown") {
    add(
      "risk",
      "finding",
      `The Merge risk was not assessed; the diff gives ${assessed.tier} at least.`,
    );
  } else if (rose) {
    add(
      "risk",
      "finding",
      `The diff gives ${assessed.tier} risk, above the ${recorded} the text records: a risk increase the text does not state.`,
    );
  } else {
    add(
      "risk",
      "ok",
      `The diff gives ${assessed.tier} risk at most, within the ${recorded} the text records.`,
    );
  }

  const line = REVERSIBLE.exec(body);
  if (!line) add("recovery", "finding", "The Merge risk has no `**Reversible:**` line.");
  else if (/^no — unknown:/.test(`${line[1]} — ${line[2]}`))
    add(
      "recovery",
      "ok",
      "The kit wrote recovery as unknown: no finding, a person assesses it before the merge.",
    );
  else
    add(
      "recovery",
      "ok",
      `The Merge risk says reversible: ${line[1]}. Confirm it against what the diff persists.`,
    );
  return out;
}

/** The checks as the brief's fenced section. */
export function renderIndependentChecks(checks) {
  return [
    "<kit_checks>",
    "Computed by the kit from the head, not from the pull request's words. Confirm or contradict each against the diff. A `finding` is a blocking finding unless the diff shows it wrong.",
    "",
    ...checks.map((c) => `- [${c.status}] ${c.check}: ${c.text}`),
    "</kit_checks>",
  ].join("\n");
}

/** The newest Verified plan's Allowed paths from an issue's comments, or null when none can be read. */
export function allowedPathsOf(comments, identity) {
  const bare = (login) =>
    String(login ?? "")
      .replace(/\[bot\]$/, "")
      .toLowerCase();
  const plan = latestPlan(comments ?? [], (login) => bare(login) === bare(identity));
  const checked = plan ? checkPlanHeader(plan.data, { trusted: true }) : null;
  return checked?.ok ? checked.header.allowed_paths : null;
}
