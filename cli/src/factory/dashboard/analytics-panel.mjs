// The Factory dashboard's Analytics panel: `factory report`'s own figures (merge rate, first
// pass, lead time, escalations, reverts, tokens per merged pull request), over the report's
// window and by Risk tier, for each engine. Every figure comes out of `buildReport()` over what
// `readTracker()` read; this module adds, divides and averages nothing, and only chooses whose
// login the report trusts (the report trusts one login at a time, so each engine has its own).
//
// The report's reads are many (four searches and their pages, a status query per pull request,
// a collaborator-permission read per label mover), so they run on the first poll and then on
// every ANALYTICS_EVERY-th poll, inside the same one-at-a-time poll and with the dashboard's own
// `gh`. Between them the last figures are carried. A failed read keeps the last good figures,
// marked stale with its error, and never fails the poll.

import { WORKFLOW_IDENTITY } from "../engine/workflow-engine.mjs";
import { buildReport } from "../report/build.mjs";
import { bare, DAY } from "../report/facts.mjs";
import { readTracker } from "../report/reads.mjs";
import { ORCHESTRATE, WORKFLOW } from "./model.mjs";

/** The window of the report's default: `factory report --since 30d`. */
export const ANALYTICS_DAYS = 30;
/** The report is read on every Nth poll: every 10 minutes at the default 2-minute interval. */
export const ANALYTICS_EVERY = 5;

const message = (error) => (error instanceof Error ? error.message : String(error));
/** The sections of the report this panel shows, as the report built them. */
const SHOWN_SECTIONS = ["window", "overall", "tiers", "token_totals", "warnings"];

/**
 * @param {{ readReport?: typeof readTracker, every?: number }} [options]
 * @returns {{ read: (input: { gh: Function, repo: string, now: number, identities: { workflow: string, orchestrate: string | null } }) => object }}
 */
export function createAnalyticsReader({ readReport = readTracker, every = ANALYTICS_EVERY } = {}) {
  let polls = 0;
  let last = null; // { engines, readAt } of the last good read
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
          last = { engines, readAt: new Date(now).toISOString() };
          error = null;
        } catch (cause) {
          error = message(cause);
        }
      }
      return {
        days: ANALYTICS_DAYS,
        readAt: last?.readAt ?? null,
        engines: last?.engines ?? [],
        stale: error !== null,
        error,
      };
    },
  };
}
