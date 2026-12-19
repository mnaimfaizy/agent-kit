// The whole report as one plain object (`factory-report/1`), from what the reads
// found. Pure: the tracker's evidence, the identity of the engine and the clock
// in, the report out, so a suite drives it over fixtures and `--json` prints it.

import { planApprovalFromConfig, UNREADABLE } from "../decision/plan.mjs";
import { mergeFromConfig } from "../gate/config.mjs";
import { sweepKnobsFromConfig } from "../sweep/knobs.mjs";
import { DEFAULT_CONFIG } from "../sweep/states.mjs";
import { DEFAULT_STAGE_LIMITS, limitKeyOf, stageLimits } from "../limits/limits.mjs";
import { bare, DAY, gateDecisions, isoOf, taskFacts } from "./facts.mjs";
import { gateSection } from "./gate-section.mjs";
import { computeMetrics } from "./metrics.mjs";
import { unknown } from "./recovery-figure.mjs";
import { recoveryFactsOf } from "./recovery-facts.mjs";
import { rolloutOf } from "./rollout.mjs";
import { countSpecs } from "./specs.mjs";

export const REPORT_SCHEMA = "factory-report/1";

/** The tokens of a Stage's cap: the configured limit, else the starting one. */
function capOf(configText) {
  return (name, size) => {
    const stage = limitKeyOf(name);
    const read = stageLimits({ configText, stage, size });
    if (read.limits) return read.limits.tokens;
    const fallback = DEFAULT_STAGE_LIMITS[stage];
    return (stage === "build" ? fallback[size] : fallback).tokens;
  };
}

/** The hours the sweep itself waits on a hold: the config's, else the sweep's own starting value. */
const escalationOf = (configText) =>
  sweepKnobsFromConfig(configText).value.inherited_holds?.escalate_after_hours ??
  DEFAULT_CONFIG.inherited_holds.escalate_after_hours;

/**
 * @param {{ issues: object[], openIssues?: object[] | null, openIssuesProblem?: string | null, recoveryRecords?: object, specs?: object[], writers?: string[], configText?: string | null, configProblem?: string | null, killSwitch?: "true" | "false" | null, warnings?: string[] }} read
 * @param {{ repo: string, identity: string, recoveryIdentity?: string, now: number, days: number, gate?: boolean }} options
 */
export function buildReport(read, { repo, identity, recoveryIdentity, now, days, gate = false }) {
  const since = now - days * DAY;
  const ctx = {
    isEngine: (login) => bare(login) === bare(identity),
    writers: new Set((read.writers ?? []).map((w) => String(w).toLowerCase())),
    cap: capOf(read.configText ?? null),
  };
  const terminal = (read.issues ?? []).filter((i) => {
    const closed = Date.parse(i.closedAt);
    return i.state === "CLOSED" && closed >= since && closed <= now;
  });
  const tasks = terminal.map((i) => taskFacts(i, ctx));
  const metrics = computeMetrics(tasks, now);
  const specs = countSpecs(read.specs ?? [], ctx, { since, until: now });
  const gateRead = gateSection(
    terminal.flatMap((i) => gateDecisions(i, ctx)),
    { now },
  );

  // CI recovery shows only where the tracker or a supplied record holds some: otherwise the report is
  // the one it always was.
  const records = read.recoveryRecords ?? null;
  const facts = recoveryFactsOf({
    issues: terminal,
    open: read.openIssues ?? null,
    openProblem: read.openIssuesProblem ?? null,
    isTrusted: (login) =>
      ctx.isEngine(login) || (recoveryIdentity ? bare(login) === bare(recoveryIdentity) : false),
    now,
    escalateAfterHours: read.configProblem ? null : escalationOf(read.configText ?? null),
    force: records !== null,
  });
  const ciRecovery =
    facts || records
      ? { tracker: facts, records: records ?? unknown("no CI recovery records were provided") }
      : null;

  const problems = [];
  const text = read.configProblem ? UNREADABLE : (read.configText ?? null);
  const approval = planApprovalFromConfig(text);
  const merge = mergeFromConfig(text);
  if (read.configProblem) problems.push("the factory config could not be read");
  else {
    if (approval.problem) problems.push(approval.problem);
    if (merge.problem) problems.push(merge.problem);
  }
  const effective = {
    kill_switch: read.killSwitch ?? null,
    plan_approval: approval.value,
    merge_mode: merge.value.mode,
    auto_tiers: merge.value.auto_tiers,
  };
  const rollout = problems.length
    ? { phase: null, name: null, candidates: [], effective, next: null, problems }
    : {
        ...rolloutOf({
          effective: {
            killSwitch: effective.kill_switch,
            planApproval: effective.plan_approval,
            mergeMode: effective.merge_mode,
            autoTiers: effective.auto_tiers,
          },
          tasks,
          gate: gateRead,
        }),
        problems,
      };
  // `effective` is spelled the same way in both branches.
  rollout.effective = effective;

  return {
    schema: REPORT_SCHEMA,
    repo,
    generated_at: isoOf(now),
    window: { since: isoOf(since), until: isoOf(now), days },
    ...metrics,
    specs,
    rollout,
    ...(gate ? { gate: gateRead } : {}),
    ...(ciRecovery ? { ci_recovery: ciRecovery } : {}),
    warnings: read.warnings ?? [],
  };
}
