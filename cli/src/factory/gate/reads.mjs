// The merge gate's reads (the shell side of the gate): for each `ready-to-merge`
// task that has an open pull request, the facts the decision core needs, read
// through the tracker adapter's named operations and attached to the sweep's
// read as `read.gate`. Every read is its own try: one that fails leaves that
// fact `null`, which the core holds on (spec #500: a fact it cannot read holds).
// A tracker without these operations (a fake in a suite) leaves every fact unread.
//
//   read.gate = { byIssue: { [issue]: { pull, rulesText, gateComment, required,
//                 headChecks, baseGreen, behind, conflict, carry } } }

import { attemptOfBranch } from "../build/attempt-branch.mjs";
import { parseGateComment } from "./comment.mjs";

/** The risk rules, read from the base branch only, never from a pull request. */
export const RISK_RULES_FILE = ".github/factory/risk-rules.json";

const gateLogin = (login) =>
  String(login ?? "")
    .toLowerCase()
    .replace(/\[bot\]$/, "");

/** The open pull request of the newest build Attempt's branch (`factory/<issue>/attempt-<n>`). */
function pullOf(issue) {
  const attempt = (p) => attemptOfBranch(p.branch, issue.number) ?? -1;
  return (
    (issue.pulls ?? [])
      .filter((p) => p.state === "OPEN" && attempt(p) >= 0)
      .sort((x, y) => attempt(y) - attempt(x))[0] ?? null
  );
}

/**
 * @param {object} read the sweep's read, changed in place
 * @param {object} tracker
 * @param {{ identity: string }} engine
 * @param {(line: string) => void} log
 */
export function attachGateFacts(read, tracker, engine, log) {
  const tasks = (read.issues ?? []).filter(
    (i) => (i.labels ?? []).includes("factory:ready-to-merge") && i.state !== "CLOSED",
  );
  read.gate = { byIssue: {} };
  const tried = (what, fn) => {
    try {
      return fn();
    } catch (error) {
      log(
        `notice: merge gate could not read ${what} (${error instanceof Error ? error.message : error})`,
      );
      return null;
    }
  };
  const rules = new Map();
  for (const issue of tasks) {
    const open = pullOf(issue);
    if (!open || !tracker.readPull) continue;
    const g = (read.gate.byIssue[issue.number] = {});
    g.pull = tried(`pull request #${open.number}`, () => tracker.readPull(open.number));
    if (!g.pull || g.pull.state !== "OPEN") continue;
    const { base, head } = g.pull;
    g.gateComment = tried(`the comments of #${open.number}`, () => {
      const mine = tracker
        .readComments(open.number)
        .filter(
          (c) => gateLogin(c.author) === gateLogin(engine.identity) && parseGateComment(c.body),
        );
      return mine.at(-1) ?? null;
    });
    if (!rules.has(base)) {
      try {
        rules.set(base, tracker.readFile(RISK_RULES_FILE, base));
      } catch (error) {
        log(
          `notice: merge gate could not read ${RISK_RULES_FILE} on ${base} (${error instanceof Error ? error.message : error})`,
        );
        // Not JSON, so the rules are unreadable and the tier is `high`.
        rules.set(base, "unreadable");
      }
    }
    g.rulesText = rules.get(base);
    const compare = tried(`${base}...${head}`, () => tracker.readCompare(base, head));
    g.behind = compare ? compare.behindBy > 0 : null;
    g.conflict = g.pull.mergeable === true ? false : g.pull.mergeable === false ? true : null;
    g.required = tried(`the ruleset of ${base}`, () => tracker.readRequiredContexts(base));
    g.headChecks = tried(`the checks of ${head}`, () => tracker.readChecks(head).contexts);
    g.baseGreen = tried(
      `the checks of ${base}`,
      () => tracker.readChecks(`refs/heads/${base}`).state === "success",
    );
    const marker = g.gateComment ? parseGateComment(g.gateComment.body) : null;
    if (marker?.updating && marker.head !== head) {
      const since = tried(`${marker.head}...${head}`, () => tracker.readCompare(marker.head, head));
      const oldStatuses = tried(
        `the checks of ${marker.head}`,
        () => tracker.readHeadStatuses([marker.head])[marker.head],
      );
      g.carry = {
        descends: since ? since.aheadBy >= 1 && since.behindBy === 0 : null,
        // Files the update brought in are the base side's; none may be one of the pull request's.
        overlap: since ? since.files.some((f) => g.pull.files.includes(f)) : null,
        oldStatuses,
      };
    }
  }
}
