// Assessing a diff for a pull request's text: the Risk tier and the Merge risk
// the repository's rules give the real paths, read from git or handed in. The
// kit's own recovery line is carried over, since a revert's effect cannot be
// read from a diff. Contract suite: scripts/cli-pull-request-refresh.int.test.mjs.
// See ADR 0063.

import { assessRisk, renderMergeRisk } from "../plan/risk-assessment.mjs";
import { evidenceBlockText, readState, reconcileBody } from "./refresh.mjs";
import { EVIDENCE_TEXT } from "./structured.mjs";

export const PULL_RISK_RULES_PATH = ".github/factory/risk-rules.json";
export const REVERSIBLE = /^\*\*Reversible:\*\* (?:yes|no) — \S.*$/m;
const SIZE_LARGE_LINES = 400;

/**
 * The Merge risk text and tier for a diff: the repository's rules on the real
 * paths, a Guarded path, and a diff over 400 lines. The recovery line is the
 * caller's own (what the body already says), because a revert's effect cannot
 * be read from a diff.
 * @param {{ proposed: string, rulesText: string | null, paths: string[] | null, lines: number | null, reversibleLine: string | null }} input
 */
export function assessChange({ proposed, rulesText, paths, lines, reversibleLine }) {
  const assessment = assessRisk({
    proposed: ["low", "medium", "high"].includes(proposed) ? proposed : "low",
    rulesText,
    paths,
    size: lines !== null && lines > SIZE_LARGE_LINES ? "l" : undefined,
    recovery: { reversible: "unknown" },
  });
  const text = renderMergeRisk(assessment);
  const kept = reversibleLine && REVERSIBLE.test(reversibleLine) ? reversibleLine : null;
  const body = kept ? text.replace(/\n\n\*\*Reversible:\*\*.*$/s, `\n\n${kept}`) : text;
  return { tier: assessment.tier, text: body };
}

/**
 * The Risk tier and Merge risk of a diff read from git: `mergeBase..from`, the rules file as the
 * base branch has it. No rules file at all gives null: nothing is assessed. Any other failed read is
 * an unreadable fact, which the assessment raises to high.
 */
export function assessFromGit({ git, base, mergeBase, from }) {
  const names = git(["diff", "--name-only", "--no-renames", `${mergeBase}..${from}`]);
  const stat = git(["diff", "--numstat", `${mergeBase}..${from}`]);
  const rules = git(["show", `refs/remotes/origin/${base}:${PULL_RISK_RULES_PATH}`]);
  // A repository with no rules file has not set the Factory up, so its pull requests stay unassessed.
  if (
    rules.status !== 0 &&
    git(["rev-parse", "--verify", `refs/remotes/origin/${base}`]).status === 0
  ) {
    return null;
  }
  const changed = (row, at) => Number(row.split("\t")[at]) || 0;
  return assessChange({
    proposed: "low",
    rulesText: rules.status === 0 ? rules.stdout : null,
    paths: names.status === 0 ? names.stdout.split("\n").filter(Boolean) : null,
    lines:
      stat.status === 0
        ? stat.stdout
            .split("\n")
            .filter(Boolean)
            .reduce((n, row) => n + changed(row, 0) + changed(row, 1), 0)
        : null,
    reversibleLine: null,
  });
}

/**
 * A body the kit wrote with its risk still `unknown` gets the Merge risk and tier of the diff it
 * is opened for. A caller that assessed its own risk, or a body with no state line, is left alone.
 */
export function assessInto(body, assessment) {
  const state = readState(body);
  if (!assessment || !state || state.risk !== "unknown") return body;
  const fresh = {
    "revision-evidence": evidenceBlockText({
      state: { ...state, risk: assessment.tier },
      text: EVIDENCE_TEXT,
    }),
    "merge-risk": assessment.text,
  };
  return reconcileBody(body, fresh).body;
}
