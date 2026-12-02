// The plan Stage's trusted step (ADR 0026, ADR 0034): it runs in a job where no
// agent ran, reads the Stage result as data, checks the Plan header, applies the
// risk rules from the base branch and posts the plan comment itself, as the job
// token's `github-actions[bot]`. The agent never writes to the tracker.
//
//   a valid plan  -> comment `plan=<n>` (the highest `n` plus one), the previous
//                    plan comment marked "Superseded by plan n"
//   anything else -> a failure note for the Claim, which the Dispatcher counts as
//                    one failed Attempt, and the plan is run again
//
// IO is the `gh` function it is given, so scripts/factory-plan-publish.test.mjs
// runs it over a fake. Nothing the agent wrote reaches a log.

import { acceptanceCriteria, checkPlanHeader, parseHeaderBlock } from "../checks/plan-header.mjs";
import {
  nextPlanNumber,
  latestPlan,
  renderPlanComment,
  renderPlanFailure,
  supersededBody,
} from "./comment.mjs";
import { parseRiskRules, riskTier } from "./risk.mjs";

/** Where the Consumer's risk rules live, read from the base branch. */
export const RISK_RULES_PATH = ".github/factory/risk-rules.json";

/** The most a Stage result holds. Past it, nothing is published. */
export const RESULT_BYTES_CAP = 256 * 1024;

const PLAIN = /^[A-Za-z0-9._:+-]+$/;
const ENGINE_LOGIN = "github-actions[bot]";
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * The refusals of a Stage result, in the kit's own words.
 * @returns {{ ok: true, header: object, prose: string } | { ok: false, reasons: string[] }}
 */
export function checkStageResult(result, { criteria }) {
  if (result === null || result === undefined) {
    return { ok: false, reasons: ["The Stage left no plan."] };
  }
  if (result.length > RESULT_BYTES_CAP) {
    return {
      ok: false,
      reasons: [`The plan is over the size cap of ${RESULT_BYTES_CAP / 1024} KiB.`],
    };
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(result);
  } catch {
    return { ok: false, reasons: ["The plan is not UTF-8."] };
  }
  if (/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) {
    return { ok: false, reasons: ["The plan holds a control character."] };
  }
  const block = parseHeaderBlock(text);
  if (!block.ok) return { ok: false, reasons: [`The ${block.error.replace(/^the /, "")}.`] };
  const checked = checkPlanHeader(block.data, { criteria });
  if (!checked.ok) return { ok: false, reasons: checked.errors };
  return { ok: true, header: checked.header, prose: block.prose };
}

/**
 * @param {{
 *   gh: (args: string[], input?: string) => { status: number | null, stdout: string, stderr: string },
 *   repo: string,
 *   issue: number,
 *   claim: string,
 *   attempt: number,
 *   result: Uint8Array | null,
 *   log: (line: string) => void,
 * }} deps `result` is the Stage result's bytes, or null when there is none
 * @returns {{ outcome: "published", n: number } | { outcome: "failed", reasons: string[] }}
 */
export function publishFactoryPlan({ gh, repo, issue, claim, attempt, result, log }) {
  if (!REPOSITORY.test(repo)) throw new Error(`not a repository: ${JSON.stringify(repo)}`);
  if (!PLAIN.test(claim)) throw new Error("the claim is not a plain value");
  if (!Number.isInteger(issue) || issue < 1) throw new Error("the issue is not a number");
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error("the attempt is not a number");

  const call = (args, input) => {
    const out = gh(args, input);
    if (out.status !== 0) {
      throw new Error(
        `gh ${args.slice(0, 3).join(" ")} failed: ${String(out.stderr).trim().slice(0, 200)}`,
      );
    }
    return out.stdout;
  };
  const json = (args, input) => JSON.parse(call(args, input) || "null");
  const issuePath = `repos/${repo}/issues/${issue}`;
  const isEngine = (login) => login === ENGINE_LOGIN;

  const post = (body) =>
    json(["api", "-X", "POST", `${issuePath}/comments`, "--input", "-"], JSON.stringify({ body }));
  const failWith = (reasons) => {
    post(renderPlanFailure({ claim, attempt, reasons }));
    log(`The plan could not be published: attempt ${attempt} is recorded as failed.`);
    return { outcome: "failed", reasons };
  };

  const info = json(["api", issuePath]);
  const checked = checkStageResult(result, { criteria: acceptanceCriteria(info?.body) });
  if (!checked.ok) return failWith(checked.reasons);

  // The risk rules, from the base branch alone: a person's pull request cannot lower its own risk.
  const base = call(["api", `repos/${repo}`, "--jq", ".default_branch"]).trim();
  const rulesText = readRiskRules({ gh, repo, base });
  const { risk, raisedBy } = riskTier({
    planner: checked.header.risk,
    parsed: parseRiskRules(rulesText),
    allowedPaths: checked.header.allowed_paths,
    size: checked.header.size,
    labels: (info?.labels ?? []).map((l) => (typeof l === "string" ? l : l.name)),
  });
  const header = {
    ...checked.header,
    risk,
    ...(raisedBy.length ? { risk_raised_by: raisedBy } : {}),
  };

  const comments = (json(["api", `${issuePath}/comments`, "--paginate", "--slurp"]) ?? [])
    .flat()
    .map((c) => ({ id: c.id, author: c.user?.login ?? "", body: c.body ?? "" }));
  const n = nextPlanNumber(comments, isEngine);
  const previous = latestPlan(comments, isEngine);
  const posted = post(renderPlanComment({ n, claim, header, prose: checked.prose }));
  if (previous) {
    // The new plan stands first; marking the old one is best-effort, and only the highest n is read.
    const body = supersededBody(
      comments.find((c) => c.id === previous.commentId)?.body,
      n,
      posted.html_url,
    );
    if (body !== null) {
      try {
        json(
          [
            "api",
            "-X",
            "PATCH",
            `repos/${repo}/issues/comments/${previous.commentId}`,
            "--input",
            "-",
          ],
          JSON.stringify({ body }),
        );
      } catch {
        log(`Plan ${previous.n} could not be marked superseded; plan ${n} is still the one read.`);
      }
    }
  }
  log(`Plan ${n} published${raisedBy.length ? `, risk raised to ${risk}` : ""}.`);
  return { outcome: "published", n };
}

/** Text no risk rules file can parse from: stands for a file that exists and could not be read. */
const UNREADABLE_FILE = "(the risk rules file could not be read)";

/** The risk rules file's text from the base branch: null when it is missing. */
function readRiskRules({ gh, repo, base }) {
  const out = gh([
    "api",
    "-H",
    "Accept: application/vnd.github.raw",
    `repos/${repo}/contents/${RISK_RULES_PATH}?ref=${encodeURIComponent(base)}`,
  ]);
  if (out.status === 0) return out.stdout;
  // A 404 is a missing file; any other failure is a file that could not be read. Both make the plan high.
  return /\b404\b|Not Found/i.test(String(out.stderr)) ? null : UNREADABLE_FILE;
}
