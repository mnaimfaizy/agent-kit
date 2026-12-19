// Reporting must never be able to act on recovery, so this model imports nothing that could start,
// retry or publish: a record that cannot be read is shown as unknown and nothing else happens.

import { known, ratio, spanOf, unknown } from "../factory/report/recovery-figure.mjs";
import { BUDGET_VERSION, dayOf, parseBudget } from "./budget.mjs";
import { inert, sanitiseStepLog } from "./evidence.mjs";
import { INCIDENT_VERSION, parseIncidents, SEVERITIES } from "./incident.mjs";
import { MAX_ATTEMPTS, NOTIFY_VERSION, incidentRef, parseHistory } from "./notify.mjs";
import { isProposal, parseCiRecord } from "./proposal.mjs";
import { CONTROLS_VERSION, emptyControls, monitoringHealth, parseControls } from "./remind.mjs";

export const RECOVERY_REPORT_SCHEMA = "ci-recovery-report/1";
const DAY = 86_400_000;
const plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const time = (v) => Number.isFinite(v) && v >= 0;
const count = (v) => Number.isSafeInteger(v) && v >= 0;

/** A stored record the caller could not take in, with the reason: shown as unknown, never as zero. */
export const UNREADABLE = Symbol("unreadable recovery record");
export const unreadableRecord = (reason) => ({ [UNREADABLE]: String(reason) });

const WITHHELD = "[text withheld]";
// A branch, workflow or check name is untrusted text an agent may read later: one that carries an
// instruction is dropped, and the rest is made inert.
const withhold = (value) => {
  const read = sanitiseStepLog(String(value ?? ""));
  return "excluded" in read || read.withheld.instruction > 0 ? WITHHELD : inert(value);
};

/**
 * One stored record, or the reason it cannot be told: absent, damaged, or written by a later
 * version than this reader knows. Never a zero.
 */
function readRecord(input, supported, parse) {
  if (input === undefined || input === null) return { reason: "not provided" };
  if (plain(input) && typeof input[UNREADABLE] === "string") return { reason: input[UNREADABLE] };
  let raw = input;
  try {
    if (typeof raw === "string") raw = JSON.parse(raw);
    if (plain(raw) && Number.isInteger(raw.version) && raw.version > supported)
      return { reason: `written by a newer version (${raw.version})` };
    return { value: parse(raw) };
  } catch {
    return { reason: "unreadable" };
  }
}

const sound = (i) =>
  plain(i) &&
  (i.status === "open" || i.status === "resolved") &&
  typeof i.id === "string" &&
  Array.isArray(i.failures) &&
  i.failures.every((f) => plain(f) && time(f.at)) &&
  time(i.lastSeen) &&
  (i.status === "open" || time(i.resolvedAt));

function incidentsOf(ledger, since) {
  const all = Object.values(ledger.incidents);
  const readable = all.filter(sound);
  const inWindow = readable.filter((i) => i.status === "open" || i.resolvedAt >= since);
  const open = inWindow.filter((i) => i.status === "open");
  const resolved = inWindow.filter((i) => i.status === "resolved");
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  for (const i of inWindow) if (Object.hasOwn(bySeverity, i.severity)) bySeverity[i.severity] += 1;

  // A reopened incident is a new cycle and the ledger does not say which failure began it, so only an
  // incident that never reopened has a start that can be proved.
  const seconds = [];
  let unmeasured = 0;
  for (const i of resolved) {
    const start = i.failures[0]?.at;
    if ((i.reopened ?? 0) > 0 || !time(start) || i.resolvedAt < start) unmeasured += 1;
    else seconds.push(Math.round((i.resolvedAt - start) / 1000));
  }
  return {
    incidents: {
      state: "known",
      total: inWindow.length,
      open: open.length,
      resolved: resolved.length,
      resolved_share: ratio(resolved.length, inWindow.length),
      reopened_cycles: inWindow.reduce((n, i) => n + (count(i.reopened) ? i.reopened : 0), 0),
      by_severity: bySeverity,
      unreadable: all.length - readable.length,
    },
    recovery_seconds: { ...spanOf(seconds, unmeasured), of: resolved.length },
    openIncidents: open,
  };
}

function costsOf(ledger, { since, audits, estimates }) {
  const first = dayOf(since);
  const all = Object.values(ledger.reservations);
  const dated = all.filter((r) => plain(r) && typeof r.day === "string" && r.day !== "");
  const runs = dated.filter((r) => r.day >= first);
  const settled = runs.filter((r) => r.state === "settled");
  const ran = settled.filter((r) => r.started === true);
  const measured = ran.filter((r) => count(r.measured));
  const byOperation = new Map();
  for (const r of ran) {
    const row = byOperation.get(r.operation) ?? { runs: 0, measured_tokens: 0, unmeasured_runs: 0 };
    row.runs += 1;
    if (count(r.measured)) row.measured_tokens += r.measured;
    else row.unmeasured_runs += 1;
    byOperation.set(r.operation, row);
  }
  const refused = Array.isArray(audits) ? audits.filter((a) => plain(a) && plain(a.hold)) : null;
  return {
    state: "known",
    unreadable: all.length - dated.length,
    reservations: runs.length,
    settled: settled.length,
    still_reserved: runs.length - settled.length,
    model_started: ran.length,
    // Measured tokens are what the run reported; a run whose total never came back is counted apart
    // and charged at its reservation, never guessed below it.
    measured_tokens: {
      state: "known",
      value: measured.reduce((n, r) => n + r.measured, 0),
      runs: measured.length,
      of: ran.length,
    },
    unmeasured_runs: ran.length - measured.length,
    charged_tokens: settled.reduce((n, r) => n + (count(r.charged) ? r.charged : 0), 0),
    by_operation: Object.fromEntries(byOperation),
    refusals:
      refused === null
        ? unknown("no audit records were provided")
        : ratio(refused.length, audits.length),
    estimated_price: priceOf(estimates),
  };
}

function priceOf(estimates) {
  if (!Array.isArray(estimates) || estimates.length === 0)
    return unknown("no price estimate was provided");
  const priced = estimates.filter(
    (e) => plain(e) && e.kind === "estimate" && Number.isFinite(e.usd),
  );
  if (priced.length === 0)
    return unknown("no estimate in the records priced a run (not billed or no list price)");
  const kind = (k) => estimates.filter((e) => plain(e) && e.kind === k).length;
  return {
    state: "estimated",
    usd: priced.reduce((n, e) => n + e.usd, 0),
    basis: "list price times measured tokens; informational and enforced nowhere",
    priced: priced.length,
    not_billed: kind("not-billed"),
    unpriced: kind("no-price") + kind("unknown-usage"),
    of: estimates.length,
  };
}

function monitoringOf({ ledger, history, controls, now, lastObservation, permissionProblems }) {
  if (ledger.reason || history.reason)
    return unknown(
      `monitoring health needs the incident ledger and delivery history: ${ledger.reason ?? history.reason}`,
    );
  const given = controls?.value ?? emptyControls();
  const noControls = `the controls record is ${controls?.reason ?? "not provided"}`;
  const noObservation = unknown("no last observation record was provided");
  const noProblems = unknown("no permission problem record was provided");
  let health;
  try {
    health = monitoringHealth({
      ledger: ledger.value,
      history: history.value,
      controls: given,
      now,
      lastObservation,
      permissionProblems,
    });
  } catch {
    return unknown("monitoring health could not be built from the records");
  }
  const failures = health.notificationFailures;
  return {
    state: "known",
    status:
      lastObservation !== undefined && permissionProblems !== undefined ? health.status : "unknown",
    last_observation:
      lastObservation === undefined
        ? noObservation
        : health.lastObservation.seen
          ? {
              seen: true,
              stale: health.lastObservation.stale,
              age_seconds: Math.round(health.lastObservation.ageMs / 1000),
            }
          : { seen: false, stale: true },
    permission_problems:
      permissionProblems === undefined ? noProblems : known(health.permissionProblems.length),
    notification_failures: health.notificationFailureCount,
    gave_up: failures.filter((f) => f.exhausted).length,
    acknowledged: controls?.value ? known(health.incidents.acknowledged) : unknown(noControls),
    snoozed: controls?.value ? known(health.incidents.snoozed) : unknown(noControls),
    in_maintenance: controls?.value ? known(health.incidents.inMaintenance) : unknown(noControls),
    drilldown: health,
  };
}

function proposalsOf({ proposals, comments, isRecovery }) {
  const decisions = new Map();
  let unreadable = 0;
  const decide = (id, kind, at) => {
    const seen = decisions.get(id);
    if (!seen || at >= seen.at) decisions.set(id, { kind, at });
  };
  let pending = null;
  if (Array.isArray(proposals)) {
    pending = 0;
    for (const p of proposals) {
      if (!isProposal(p)) {
        unreadable += 1;
        continue;
      }
      if (p.state === "pending") pending += 1;
      if (p.state !== "approved" && p.state !== "rejected") continue;
      // A decided proposal with no readable decision cannot be counted either way.
      if (!plain(p.decision) || !time(p.decision.at)) unreadable += 1;
      else decide(p.id, p.state === "approved" ? "grant" : "reject", p.decision.at);
    }
  }
  const stored = new Set(decisions.keys());
  let fromComments = null;
  if (Array.isArray(comments) && typeof isRecovery === "function") {
    fromComments = 0;
    for (const c of comments) {
      // Only the recovery identity writes a decision line, and an edited comment is no evidence.
      if (!plain(c) || c.editedAt || !isRecovery(c.author)) continue;
      const record = parseCiRecord(c.body);
      if (!record || stored.has(record.proposal)) continue;
      decide(record.proposal, record.kind, record.at);
      fromComments += 1;
    }
  }
  if (pending === null && fromComments === null)
    return unknown("neither a proposal store nor the pull request comments were provided");
  const decided = [...decisions.values()];
  return {
    state: "known",
    decided: decided.length,
    accepted: ratio(decided.filter((d) => d.kind === "grant").length, decided.length),
    pending: pending === null ? unknown("no proposal store was provided") : known(pending),
    unreadable,
    // Not every approved proposal was published, and nothing here proves a published one passed.
    single_round_success: unknown("no stored record says whether a published repair passed CI"),
  };
}

/**
 * @param {{
 *   now: number, days: number,
 *   incidents?: unknown, budget?: unknown, history?: unknown, controls?: unknown,
 *   lastObservation?: { at: number }, permissionProblems?: string[],
 *   proposals?: unknown[], comments?: object[], isRecovery?: (login: string) => boolean,
 *   audits?: object[], estimates?: object[],
 * }} input every record is optional: one that is absent or cannot be read is unknown, never zero
 * @returns {{ report: object, drilldown: object }} the public figures, and the private names kept apart
 */
export function recoveryRecordsReport(input) {
  const { now, days } = input;
  if (!time(now) || !Number.isInteger(days) || days < 1)
    throw new Error("a report needs a time and a window of days");
  const since = now - days * DAY;
  const ledger = readRecord(input.incidents, INCIDENT_VERSION, parseIncidents);
  const budget = readRecord(input.budget, BUDGET_VERSION, parseBudget);
  const history = readRecord(input.history, NOTIFY_VERSION, parseHistory);
  const controls =
    input.controls === undefined
      ? undefined
      : readRecord(input.controls, CONTROLS_VERSION, parseControls);
  const fromLedger = ledger.value ? incidentsOf(ledger.value, since) : null;
  const report = {
    schema: RECOVERY_REPORT_SCHEMA,
    window: { days },
    incidents: fromLedger?.incidents ?? unknown(`the incident ledger is ${ledger.reason}`),
    recovery_seconds:
      fromLedger?.recovery_seconds ?? unknown(`the incident ledger is ${ledger.reason}`),
    costs: budget.value
      ? costsOf(budget.value, { since, audits: input.audits, estimates: input.estimates })
      : unknown(`the budget ledger is ${budget.reason}`),
    proposals: proposalsOf(input),
    monitoring: monitoringOf({
      ledger,
      history,
      controls,
      now,
      lastObservation: input.lastObservation,
      permissionProblems: input.permissionProblems,
    }),
  };
  // The health the monitoring figure was cut from holds names of its own: it stays out of the report.
  const health = report.monitoring.drilldown;
  delete report.monitoring.drilldown;
  return {
    report,
    drilldown: {
      incidents: (fromLedger?.openIncidents ?? []).map((i) => ({
        ref: incidentRef(i),
        branch: withhold(i.branch),
        workflow: withhold(i.workflow),
        check: withhold(i.check),
        severity: i.severity,
      })),
      notification_failures: health?.notificationFailures ?? [],
      max_attempts: MAX_ATTEMPTS,
    },
  };
}
