// The Factory dashboard's model, pure: what the tracker read says, as plain data the page renders.
// Keyed by repository, so a later version can hold several. Each panel is one key under `panels`
// (`running`, `budget`, `feed`, `specs`, `analytics`); another panel adds its own and touches
// nothing here. Running comes from `liveClaimsOf()`, the Engine lease and the Kill switch; the Daily
// cap from `budgetOf()` and `admissionOf()`; the feed from `feedOf()`; the specs from the open spec
// parents and the sub-issues the shell read; the analytics are `factory report`'s. Nothing here
// reads a clock, the Sink or the network.

import { standingLease } from "../engine/lease.mjs";
import { feedOf } from "../sweep/feed.mjs";
import { liveClaimsOf } from "../sweep/sweep-core.mjs";
import { bare } from "../report/facts.mjs";
import { trustedBy } from "../report/recovery-facts.mjs";
import { runOfClaim } from "./actions-run.mjs";
import { budgetPanelOf } from "./budget-panel.mjs";
import { recoveryPanelOf } from "./recovery-panel.mjs";
import { specParentsOf, specsPanelOf } from "./specs-panel.mjs";

export const DASHBOARD_SCHEMA = "factory-dashboard/1";
export const WORKFLOW = "workflow";
export const ORCHESTRATE = "orchestrate";

const withoutTypical = ({ typical, ...analytics }) => analytics;

/**
 * @param {{
 *   issues: object[], statuses?: object, config?: object,
 *   killSwitch: string | null, control: { number: number, comments: object[] } | null,
 *   identities: { workflow: string, orchestrate: string | null },
 *   runs?: Record<string, object[] | { error: string }>,
 *   recoveryEngine?: string, recoveryIdentity?: string, escalateAfterHours?: number | null, recoveryRecords?: object, // `recoveryRecordsReport()`'s report, read by the shell
 *   analytics?: object, // the Analytics reader's answer; its `typical` feeds the Daily cap section
 *   spend?: { comments: object[] } | { error: string },
 *   specs?: Record<number, { children: object[] } | { error: string }>,
 *   warnings?: string[],
 *   priceList?: object,
 * }} read
 * @param {{ repo: string, now: number }} options
 */
export function dashboardOf(read, { repo, now }) {
  const warnings = [...(read.warnings ?? [])];
  const tracker = { issues: read.issues ?? [], statuses: read.statuses ?? {} };
  const claims = [];
  const checks = [];
  for (const [name, identity] of Object.entries(read.identities)) {
    if (!identity) continue;
    const live = liveClaimsOf({
      read: tracker,
      config: read.config,
      engine: { name, identity },
      now,
    });
    claims.push(...live.claims);
    checks.push(...live.checks);
  }
  claims.sort((a, b) => a.issue - b.issue || Date.parse(a.claimedAt) - Date.parse(b.claimedAt));
  checks.sort((a, b) => a.issue - b.issue || a.stage.localeCompare(b.stage));
  const runs = read.runs ?? {};
  const withRun = claims.map((claim) => {
    if (claim.engine !== WORKFLOW) return claim;
    const listed = runs[claim.stage];
    if (listed === undefined) return { ...claim, actionsRun: { unread: "not read" } };
    if (!Array.isArray(listed)) return { ...claim, actionsRun: { unread: listed.error } };
    return { ...claim, actionsRun: runOfClaim(listed, claim.claim) };
  });
  const lease = read.identities.orchestrate
    ? standingLease(read.control?.comments ?? [], now, read.identities.orchestrate)
    : null;
  return {
    schema: DASHBOARD_SCHEMA,
    repos: {
      [repo]: {
        repo,
        readAt: new Date(now).toISOString(),
        warnings,
        panels: {
          budget: budgetPanelOf({
            read: { ...tracker, spend: read.spend },
            config: read.config,
            engines: Object.entries(read.identities)
              .filter(([, identity]) => identity)
              .map(([name, identity]) => ({ name, identity })),
            now,
            priceList: read.priceList,
            analytics: read.analytics,
          }),
          feed: {
            items: feedOf({
              read: { issues: tracker.issues, control: read.control },
              identities: Object.values(read.identities),
              repo,
              now,
            }),
          },
          // Only a read that asked for the specs has this panel, as with the analytics.
          ...(read.specs
            ? {
                specs: specsPanelOf({
                  parents: specParentsOf(tracker.issues, (login) =>
                    Object.values(read.identities).some((id) => id && bare(id) === bare(login)),
                  ),
                  read: read.specs,
                }),
              }
            : {}),
          // `typical` is the Daily cap section's input, not the Analytics panel's: it stays out of the page's data.
          ...(read.analytics ? { analytics: withoutTypical(read.analytics) } : {}),
          // Only where the tracker or a supplied record holds some CI recovery, as with the analytics.
          ...recoveryPanelOf({
            open: read.openProblem ? null : tracker.issues,
            openProblem: read.openProblem ?? null,
            isTrusted: trustedBy({
              engine: read.recoveryEngine ?? read.identities.workflow,
              recoveryIdentity: read.recoveryIdentity,
            }),
            now,
            escalateAfterHours: read.escalateAfterHours ?? null,
            records: read.recoveryRecords ?? null,
          }),
          running: {
            claims: withRun,
            checks,
            workflow: { killSwitch: read.killSwitch ?? null },
            orchestrate: {
              identity: read.identities.orchestrate ?? null,
              lease: lease ? { id: lease.id, host: lease.host, expires: lease.expires } : null,
              controlIssue: read.control?.number ?? null,
            },
          },
        },
      },
    },
  };
}
