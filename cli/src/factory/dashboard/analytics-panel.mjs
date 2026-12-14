// The Factory dashboard's Analytics panel: `factory report`'s own figures, over the report's
// window and by Risk tier, for each engine. Every figure comes out of `buildReport()` over what
// `readTracker()` read; this module adds, divides and averages nothing, and only chooses whose
// login the report trusts (one at a time, so each engine has its own).
// The report's reads are many (a search per state label and one for specs, a status query per
// pull request, a permission read per label mover), so they run on the first poll and then on
// every ANALYTICS_EVERY-th, inside the same one-at-a-time poll and with the dashboard's own `gh`.
// A failed read keeps the last good figures, marked stale with its error, and never fails the poll.

import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { buildReport } from "../report/build.mjs";
import { bare, DAY, stageRunsOf } from "../report/facts.mjs";
import { readTracker } from "../report/reads.mjs";
import { ORCHESTRATE, WORKFLOW } from "./model.mjs";

/** The window of the report's default: `factory report --since 30d`. */
export const ANALYTICS_DAYS = 30;
/** The report is read on every Nth poll: every 10 minutes at the default 2-minute interval. */
export const ANALYTICS_EVERY = 5;

const message = (error) => (error instanceof Error ? error.message : String(error));
/** The sections of the report this panel shows, as the report built them. */
const SHOWN_SECTIONS = ["window", "overall", "tiers", "token_totals", "specs", "warnings"];

/**
 * @param {{ readReport?: typeof readTracker, every?: number }} [options]
 * @returns {{ read: (input: { gh: Function, repo: string, now: number, identities: { workflow: string, orchestrate: string | null } }) => object }}
 */
export function createAnalyticsReader({ readReport = readTracker, every = ANALYTICS_EVERY } = {}) {
  let polls = 0;
  let last = null; // { engines, runs, readAt } of the last good read
  let error = null;

  return {
    read({ gh, repo, now, identities }) {
      const due = polls % every === 0;
      polls++;
      if (due) {
        try {
          // One read for both engines. Its identity is the Workflow engine's, so the
          // Orchestrate login's label moves are checked for write access like a person's.
          const read = readReport({
            gh,
            repo,
            since: now - ANALYTICS_DAYS * DAY,
            // The Kill switch is the repository variable: never this shell's environment.
            env: {},
            identity: WORKFLOW_IDENTITY,
            log: () => {},
          });
          const logins = [
            [WORKFLOW, WORKFLOW_IDENTITY],
            ...(identities.orchestrate && bare(identities.orchestrate) !== bare(WORKFLOW_IDENTITY)
              ? [[ORCHESTRATE, identities.orchestrate]]
              : []),
          ];
          const engines = logins.map(([engine, identity]) => {
            const report = buildReport(read, { repo, identity, now, days: ANALYTICS_DAYS });
            return {
              engine,
              identity,
              report: Object.fromEntries(SHOWN_SECTIONS.map((key) => [key, report[key]])),
            };
          });
          // The same read, for the Daily cap section's typical use: the finished runs of the
          // tasks closed in the window, each engine's by its own login, as the report counts them.
          const since = now - ANALYTICS_DAYS * DAY;
          const closed = (read.issues ?? []).filter((i) => {
            const at = Date.parse(i.closedAt);
            return i.state === "CLOSED" && at >= since && at <= now;
          });
          const runs = logins.flatMap(([, identity]) => {
            const ctx = { isEngine: (login) => bare(login) === bare(identity), cap: () => 0 };
            return closed.flatMap((issue) => {
              const found = stageRunsOf(issue, ctx);
              return found.runs.map((r) => ({ ...r, size: found.size }));
            });
          });
          last = { engines, runs, readAt: new Date(now).toISOString() };
          error = null;
        } catch (cause) {
          error = message(cause);
        }
      }
      return {
        days: ANALYTICS_DAYS,
        readAt: last?.readAt ?? null,
        engines: last?.engines ?? [],
        // The finished runs of the window, for `typicalUseOf()`: null until a read has landed.
        typical: last ? { days: ANALYTICS_DAYS, runs: last.runs } : null,
        stale: error !== null,
        error,
      };
    },
  };
}
