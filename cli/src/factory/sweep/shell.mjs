// The sweep's IO shell: it reads the tracker, hands the read to the pure core,
// and applies the ordered actions through the tracker adapter and the engine.
// All the IO is in the two objects it is given, so the shell's own suite runs
// over fakes (scripts/factory-sweep-shell.test.mjs).
//
// Failure rule: when an action fails, the issue's later actions in this sweep
// are skipped, and the sweep goes on with the next issue. A Claim that is not
// read back as the winner fails the same way, so the issue is never moved.

import { claimsOf, sweep } from "./sweep-core.mjs";

class ClaimLost extends Error {}

/** Which Claim stands for an issue: the oldest one that is live and unexpired. */
export function winningClaim(comments, engine, nowMs) {
  const claims = claimsOf({ comments }, engine)
    .filter((c) => c.released === undefined && Date.parse(c.expires) > nowMs)
    .sort((a, b) => Number(a.commentId) - Number(b.commentId));
  return claims[0] ?? null;
}

/**
 * @param {{
 *   tracker: { readState: Function, readHeadStatuses?: Function, setState: Function, claim: Function, readClaim: Function, release: Function, comment: Function },
 *   engine: { name: string, identity: string, startStage: Function },
 *   config?: object,
 *   killSwitch?: string | undefined,
 *   clock: () => number,
 *   run: string,
 *   nonce: (issue: number, attempt: number) => string,
 *   dryRun?: boolean,
 *   log?: (line: string) => void,
 * }} deps
 * @returns {{ actions: object[], results: Array<{ action: object, status: "done" | "failed" | "skipped" | "planned", error?: string }> }}
 */
export function runSweep({
  tracker,
  engine,
  config,
  killSwitch,
  clock,
  run,
  nonce,
  dryRun = false,
  log = () => {},
}) {
  // The Kill switch drains before any read: a sweep that is off reads nothing.
  const off = killSwitch !== "true";
  const read = off ? { issues: [] } : tracker.readState();
  if (!off && read.truncated?.length) {
    log(
      `notice: more than 100 open issues in ${read.truncated.join(", ")}; the rest wait for a later sweep`,
    );
  }
  for (const issue of read.issues ?? []) {
    if (issue.commentsTruncated) {
      log(`notice #${issue.number}: more than 100 comments; only the newest 100 are read`);
    }
  }
  if (!off && tracker.readHeadStatuses) {
    const heads = read.issues.flatMap((i) => (i.pulls ?? []).map((p) => p.head)).filter(Boolean);
    if (heads.length) read.statuses = tracker.readHeadStatuses(heads);
  }
  const actions = sweep({
    read,
    config,
    killSwitch,
    now: clock(),
    ctx: { engine: { name: engine.name, identity: engine.identity }, run, nonce },
  });

  const results = [];
  const failed = new Set();
  for (const action of actions) {
    if (action.type === "notice") {
      log(`notice${action.issue ? ` #${action.issue}` : ""}: ${action.message}`);
      results.push({ action, status: "done" });
      continue;
    }
    if (failed.has(action.issue)) {
      results.push({ action, status: "skipped" });
      continue;
    }
    if (dryRun) {
      results.push({ action, status: "planned" });
      continue;
    }
    try {
      apply(action, { tracker, engine, clock });
      results.push({ action, status: "done" });
    } catch (err) {
      failed.add(action.issue);
      const message = err instanceof Error ? err.message : String(err);
      log(`#${action.issue} ${action.type} failed: ${message}`);
      results.push({ action, status: "failed", error: message });
    }
  }
  return { actions, results };
}

function apply(action, { tracker, engine, clock }) {
  switch (action.type) {
    case "claim": {
      const id = tracker.claim(action.issue, action.body);
      // Read it back, fresh: a Claim stands only if ours is the oldest live one.
      const winner = winningClaim(tracker.readClaim(action.issue), engine, clock());
      if (!winner || winner.claim !== action.claim.claim) {
        tracker.release(id, "lost-race");
        throw new ClaimLost(`Claim ${action.claim.claim} was not read back as the winner`);
      }
      return;
    }
    case "release":
      return tracker.release(action.commentId, action.reason);
    case "set-state":
      return tracker.setState(action.issue, action.from, action.to);
    case "comment":
      return tracker.comment(action.issue, action.body);
    case "start-stage":
      return engine.startStage(action);
    default:
      throw new Error(`unknown action type ${JSON.stringify(action.type)}`);
  }
}
