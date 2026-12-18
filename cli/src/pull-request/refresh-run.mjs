// Refreshing an open pull request: read it, reassess its Merge risk from the
// diff it has now, and write the body back only when a managed block changed.
// `gh(args, input)` is the process boundary; nothing here holds a token of its
// own. Contract suite: scripts/cli-pull-request-refresh.int.test.mjs.
// See ADR 0063.

import { checkPullRequestBody, PR_SECTIONS } from "./body.mjs";
import { assessChange, REVERSIBLE, PULL_RISK_RULES_PATH } from "./refresh-assess.mjs";
import { readState, refreshBody } from "./refresh.mjs";
import { patchPullBody } from "./runner.mjs";
import { EVIDENCE_TEXT } from "./structured.mjs";

function api(gh, path) {
  const result = gh(["api", path]);
  if (result.status !== 0)
    throw new Error(
      `gh api ${path.split("?")[0]} failed: ${String(result.stderr).trim().slice(0, 200)}`,
    );
  return JSON.parse(result.stdout || "null");
}

/** The kit's last `**Reversible:**` line in a body's Merge risk block, or null. */
function reversibleOf(body) {
  const block =
    /<!-- agent-kit:managed v=1 id=merge-risk [^>]*-->\n([\s\S]*?)\n<!-- \/agent-kit:managed id=merge-risk -->/.exec(
      body,
    );
  const lines = (block?.[1] ?? "").split("\n").filter((l) => REVERSIBLE.test(l));
  return lines.at(-1) ?? null;
}

/**
 * Refresh one open pull request after a push, a QA result or a conflict
 * resolution. Returns what happened; throws when GitHub refuses a read or write.
 * @param {{ gh: Function, repo: string, number: number }} input
 * @returns {{ result: "refreshed" | "unchanged" | "refused", reason?: string, notes: string[], head?: string, tier?: string }}
 */
export function refreshPullRequest({ gh, repo, number }) {
  const pull = api(gh, `repos/${repo}/pulls/${Number(number)}`);
  if (pull.state !== "open")
    return { result: "refused", reason: "the pull request is not open", notes: [] };
  const head = pull.head?.sha;
  const state = readState(pull.body ?? "");
  if (!state)
    return {
      result: "refused",
      reason: "the body has no readable agent-kit state line",
      notes: [],
    };

  let rulesText = null;
  try {
    const file = api(
      gh,
      `repos/${repo}/contents/${PULL_RISK_RULES_PATH}?ref=${encodeURIComponent(pull.base.ref)}`,
    );
    rulesText = Buffer.from(file.content ?? "", "base64").toString("utf8");
  } catch {
    rulesText = null;
  }
  let paths = null;
  try {
    const files = [];
    for (let page = 1; page <= 30; page++) {
      const batch = api(
        gh,
        `repos/${repo}/pulls/${Number(number)}/files?per_page=100&page=${page}`,
      );
      files.push(...batch);
      if (batch.length < 100) break;
    }
    if (files.length >= (pull.changed_files ?? 0)) {
      paths = [...new Set(files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)))];
    }
  } catch {
    paths = null;
  }
  const lines =
    Number.isInteger(pull.additions) && Number.isInteger(pull.deletions)
      ? pull.additions + pull.deletions
      : null;
  const risk = assessChange({
    proposed: state.risk,
    rulesText,
    paths,
    lines,
    reversibleLine: reversibleOf(pull.body),
  });
  const refreshed = refreshBody({
    body: pull.body,
    head,
    risk,
    text: EVIDENCE_TEXT,
    knownSections: PR_SECTIONS.map((s) => s.title),
  });
  if (refreshed.refused) return { result: "refused", reason: refreshed.refused, notes: [] };
  const problems = checkPullRequestBody(refreshed.body);
  if (problems.length) {
    return {
      result: "refused",
      reason: `the refreshed body would be refused: ${problems.join("; ")}`,
      notes: refreshed.notes,
    };
  }
  if (refreshed.body === pull.body.replace(/\r\n?/g, "\n").replace(/\n*$/, "\n")) {
    return { result: "unchanged", notes: refreshed.notes, head, tier: risk.tier };
  }
  patchPullBody({ gh, repo, number, body: refreshed.body });
  return { result: "refreshed", notes: refreshed.notes, head, tier: risk.tier };
}
