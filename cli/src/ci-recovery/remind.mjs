// Quiets the notices `planNotices` returns and reports how healthy monitoring is. It reads the incident
// ledger and the delivery history and never writes either, so a snooze cannot hide or clear an incident.

import { MAX_ATTEMPTS, incidentRef } from "./notify.mjs";
import { inert, sanitiseStepLog } from "./evidence.mjs";

export const CONTROLS_VERSION = 1;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
export const MAX_SNOOZE_MS = 7 * 24 * HOUR;
export const MAX_MAINTENANCE_MS = 7 * 24 * HOUR;
export const DEFAULT_STALE_MS = 6 * HOUR;
const MAX_LISTED = 20;

const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const WINDOW_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const SELECTORS = ["branch", "workflow", "check"];

const own = (table, key) => (Object.hasOwn(table, key) ? table[key] : undefined);
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const cycleOf = (incident) => incident.reopened ?? 0;

export const emptyControls = () => ({
  version: CONTROLS_VERSION,
  acknowledgements: {},
  snoozes: {},
  maintenance: [],
});

const time = (value, what) => {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${what} must be a time`);
  return value;
};

const actor = (by) => {
  if (typeof by !== "string" || !LOGIN.test(by)) throw new Error("by must be a GitHub login");
  return by;
};

function selectors(match) {
  if (!plain(match)) throw new Error("a maintenance window needs a match");
  const chosen = {};
  for (const [field, value] of Object.entries(match)) {
    if (!SELECTORS.includes(field)) throw new Error(`unknown selector ${inert(field)}`);
    if (typeof value !== "string" || value === "")
      throw new Error(`match.${field} must be a non-empty string`);
    chosen[field] = value;
  }
  if (Object.keys(chosen).length === 0)
    throw new Error("a maintenance window must select a branch, workflow or check");
  return chosen;
}

function checkAcknowledgement(entry) {
  actor(entry.by);
  time(entry.at, "acknowledgement.at");
  time(entry.cycle, "acknowledgement.cycle");
  if (entry.withdrawnAt !== undefined) time(entry.withdrawnAt, "acknowledgement.withdrawnAt");
}

function checkSnooze(entry) {
  actor(entry.by);
  time(entry.at, "snooze.at");
  time(entry.until, "snooze.until");
  if (entry.until <= entry.at || entry.until - entry.at > MAX_SNOOZE_MS)
    throw new Error("a snooze must end after it starts and within the limit");
}

function checkWindow(entry) {
  if (typeof entry.id !== "string" || !WINDOW_ID.test(entry.id))
    throw new Error("a maintenance window needs a short lowercase id");
  actor(entry.by);
  time(entry.from, "maintenance.from");
  time(entry.until, "maintenance.until");
  if (entry.until <= entry.from || entry.until - entry.from > MAX_MAINTENANCE_MS)
    throw new Error("a maintenance window must end after it starts and within the limit");
  if (entry.cancelledAt !== undefined) time(entry.cancelledAt, "maintenance.cancelledAt");
  selectors(entry.match);
}

/** A damaged or unknown record is refused whole: a half-read control could silence a real incident. */
export function parseControls(input) {
  const raw = typeof input === "string" ? JSON.parse(input) : input;
  if (
    !plain(raw) ||
    raw.version !== CONTROLS_VERSION ||
    !plain(raw.acknowledgements) ||
    !plain(raw.snoozes) ||
    !Array.isArray(raw.maintenance)
  )
    throw new Error("unsupported reminder controls");
  for (const entry of Object.values(raw.acknowledgements)) {
    if (!plain(entry)) throw new Error("unsupported reminder controls");
    checkAcknowledgement(entry);
  }
  for (const entry of Object.values(raw.snoozes)) {
    if (!plain(entry)) throw new Error("unsupported reminder controls");
    checkSnooze(entry);
  }
  const ids = new Set();
  for (const entry of raw.maintenance) {
    if (!plain(entry)) throw new Error("unsupported reminder controls");
    checkWindow(entry);
    if (ids.has(entry.id)) throw new Error("maintenance window ids must be unique");
    ids.add(entry.id);
  }
  return raw;
}

const openOnly = (incident) => {
  if (incident.status !== "open") throw new Error("only an open incident can be controlled");
  return incidentRef(incident);
};

/** `by` is vetted by the caller that writes the record; the module only checks that it is a login. */
export function acknowledge(controls, incident, by, now) {
  const ref = openOnly(incident);
  const entry = { by: actor(by), at: time(now, "now"), cycle: cycleOf(incident) };
  return { ...controls, acknowledgements: { ...controls.acknowledgements, [ref]: entry } };
}

export function withdraw(controls, incident, by, now) {
  const ref = incidentRef(incident);
  const prior = own(controls.acknowledgements, ref);
  if (!prior || prior.withdrawnAt !== undefined) return controls;
  const entry = { ...prior, withdrawnAt: time(now, "now"), withdrawnBy: actor(by) };
  return { ...controls, acknowledgements: { ...controls.acknowledgements, [ref]: entry } };
}

export function snooze(controls, incident, by, now, durationMs) {
  const ref = openOnly(incident);
  if (!Number.isInteger(durationMs) || durationMs < MINUTE || durationMs > MAX_SNOOZE_MS)
    throw new Error("a snooze lasts at least a minute and at most the limit");
  const at = time(now, "now");
  const entry = { by: actor(by), at, until: at + durationMs };
  return { ...controls, snoozes: { ...controls.snoozes, [ref]: entry } };
}

export function scheduleMaintenance(controls, window) {
  const entry = {
    id: window.id,
    by: window.by,
    from: window.from,
    until: window.until,
    match: window.match && selectors(window.match),
  };
  checkWindow(entry);
  if (controls.maintenance.some((w) => w.id === entry.id))
    throw new Error("a maintenance window with this id exists");
  return { ...controls, maintenance: [...controls.maintenance, entry] };
}

export function cancelMaintenance(controls, id, by, now) {
  const found = controls.maintenance.find((w) => w.id === id);
  if (!found || found.cancelledAt !== undefined) return controls;
  const cancelledAt = time(now, "now");
  actor(by);
  return {
    ...controls,
    maintenance: controls.maintenance.map((w) => (w === found ? { ...w, cancelledAt } : w)),
  };
}

const covers = (window, incident) =>
  Object.entries(window.match).every(([field, want]) => incident[field] === want);

// An instant is inside a window from its start up to, not including, its end, so an expiry is never late.
const live = (window, now) =>
  now >= window.from && now < window.until && !(window.cancelledAt <= now);

export function activeMaintenance(controls, incident, now) {
  return controls.maintenance.filter((w) => live(w, now) && covers(w, incident)).map((w) => w.id);
}

export function activeSnooze(controls, incident, now) {
  const entry = own(controls.snoozes, incidentRef(incident));
  return Boolean(entry) && now >= entry.at && now < entry.until;
}

// An acknowledgement belongs to the cycle it was given in, so a recovery or a reopen ends it.
export function activeAcknowledgement(controls, incident, now) {
  const entry = own(controls.acknowledgements, incidentRef(incident));
  return (
    Boolean(entry) &&
    incident.status === "open" &&
    entry.cycle === cycleOf(incident) &&
    now >= entry.at &&
    !(entry.withdrawnAt <= now)
  );
}

export function controlState(controls, incident, now) {
  return {
    acknowledged: activeAcknowledgement(controls, incident, now),
    snoozed: activeSnooze(controls, incident, now),
    maintenance: activeMaintenance(controls, incident, now),
  };
}

/**
 * Whether automated repair is paused for an incident. It only ever answers "pause": nothing here grants
 * permission to repair, and an acknowledgement changes nothing.
 */
export function repairSuppression(controls, incident, now) {
  const state = controlState(controls, incident, now);
  if (state.maintenance.length > 0) return { suppressed: true, reason: "maintenance" };
  if (state.snoozed) return { suppressed: true, reason: "snooze" };
  return { suppressed: false };
}

const REASON_FOR = { first: ["maintenance"], reminder: ["maintenance", "snooze", "acknowledged"] };

/**
 * Drop the planned notices the controls quiet.
 * @param {{ plan: { notices: object[], skipped: object[] }, ledger: object, controls: object, now: number }} input
 */
export function filterNotices({ plan, ledger, controls, now }) {
  const byRef = new Map(Object.values(ledger.incidents).map((i) => [incidentRef(i), i]));
  const notices = [];
  const suppressed = [];
  for (const notice of plan.notices) {
    const incident = byRef.get(notice.incident);
    const quiet = REASON_FOR[notice.kind] ?? [];
    if (!incident || quiet.length === 0) {
      notices.push(notice);
      continue;
    }
    const state = controlState(controls, incident, now);
    const reason = quiet.find((r) =>
      r === "maintenance" ? state.maintenance.length > 0 : state[r === "snooze" ? "snoozed" : r],
    );
    if (reason)
      suppressed.push({ key: notice.key, kind: notice.kind, incident: notice.incident, reason });
    else notices.push(notice);
  }
  return { notices, suppressed, skipped: plan.skipped };
}

/** The failures that landed inside a window, kept in the ledger and quiet in the notices. */
export function failuresDuring(ledger, controls) {
  const found = [];
  for (const window of controls.maintenance) {
    for (const incident of Object.values(ledger.incidents)) {
      if (!covers(window, incident)) continue;
      const end = Math.min(window.until, window.cancelledAt ?? Infinity);
      const failures = incident.failures.filter((f) => f.at >= window.from && f.at < end);
      if (failures.length > 0)
        found.push({
          window: window.id,
          incident: incidentRef(incident),
          failures: failures.map((f) => ({ sha: inert(f.sha), at: f.at })),
        });
    }
  }
  return found;
}

// A name or a message is untrusted text an agent may read later, so one that carries an instruction is dropped.
const WITHHELD = "[text withheld]";
const clean = (value) => {
  const read = sanitiseStepLog(String(value ?? ""));
  return "excluded" in read || read.withheld.instruction > 0 ? WITHHELD : inert(value);
};

/**
 * Monitoring health as plain data. It is a report about monitoring: it holds no incident and no action, so
 * a failed delivery or a permission problem can never open an incident or start a repair.
 * @param {{ ledger: object, history: object, controls: object, now: number,
 *   lastObservation?: { at: number }, permissionProblems?: string[], staleAfterMs?: number }} input
 */
export function monitoringHealth({
  ledger,
  history,
  controls,
  now,
  lastObservation,
  permissionProblems = [],
  staleAfterMs = DEFAULT_STALE_MS,
}) {
  if (!plain(history?.deliveries) || !plain(ledger?.incidents))
    throw new Error("monitoring health needs a ledger and a delivery history");
  const at = Number.isInteger(lastObservation?.at) ? lastObservation.at : undefined;
  const observation =
    at === undefined
      ? { seen: false, stale: true }
      : { seen: true, at, ageMs: Math.max(0, now - at), stale: now - at > staleAfterMs };

  const problems = (Array.isArray(permissionProblems) ? permissionProblems : [])
    .slice(0, MAX_LISTED)
    .map(clean);

  const open = Object.values(ledger.incidents).filter((i) => i.status === "open");
  const openByRef = new Map(open.map((i) => [incidentRef(i), i]));
  const failures = [];
  for (const [key, entry] of Object.entries(history.deliveries)) {
    if (!plain(entry) || entry.status !== "failed") continue;
    const [ref, cycle, ...rest] = key.split("|");
    // A failure on a recovered incident or an older cycle is never planned again, so it no longer matters.
    const incident = openByRef.get(ref);
    if (!incident || cycle !== `c${cycleOf(incident)}`) continue;
    const exhausted = entry.attempts >= MAX_ATTEMPTS;
    failures.push({
      incident: clean(ref),
      notice: clean([cycle, ...rest.slice(0, -1)].join(" ")),
      channel: clean(entry.channel),
      attempts: Number.isInteger(entry.attempts) ? entry.attempts : 0,
      exhausted,
      retrying: !exhausted && incident.issue !== undefined && now >= incident.notifyAt,
      at: entry.at,
      error: clean(entry.error),
    });
  }
  failures.sort((a, b) => a.at - b.at);

  const states = open.map((i) => controlState(controls, i, now));
  const status =
    problems.length > 0 ? "fail" : observation.stale || failures.length > 0 ? "warn" : "pass";
  return {
    status,
    lastObservation: observation,
    permissionProblems: problems,
    notificationFailures: failures.slice(0, MAX_LISTED),
    notificationFailureCount: failures.length,
    incidents: {
      open: open.length,
      acknowledged: states.filter((s) => s.acknowledged).length,
      snoozed: states.filter((s) => s.snoozed).length,
      inMaintenance: states.filter((s) => s.maintenance.length > 0).length,
    },
  };
}

const when = (ms) => new Date(ms).toISOString();

export function healthLines(health) {
  const lines = [];
  const obs = health.lastObservation;
  lines.push(
    obs.seen
      ? `Last observation: ${when(obs.at)}${obs.stale ? " (stale)" : ""}`
      : "Last observation: none recorded",
  );
  lines.push(
    health.permissionProblems.length === 0
      ? "Permission problems: none"
      : `Permission problems: ${health.permissionProblems.join("; ")}`,
  );
  lines.push(`Notification failures: ${health.notificationFailureCount}`);
  for (const f of health.notificationFailures)
    lines.push(
      `- ${f.channel} ${f.notice} on incident ${f.incident}: ${f.exhausted ? "gave up" : f.retrying ? "will retry" : "waiting"} after ${f.attempts} attempt(s): ${f.error}`,
    );
  const i = health.incidents;
  lines.push(
    `Incidents: ${i.open} open, ${i.acknowledged} acknowledged, ${i.snoozed} snoozed, ${i.inMaintenance} in maintenance`,
  );
  return lines;
}

/**
 * The workflow summary. The check's own conclusion is passed through untouched: nothing about notification
 * state can change it.
 * @param {{ check: { conclusion: string }, health: ReturnType<typeof monitoringHealth> }} input
 */
export function workflowSummary({ check, health }) {
  return {
    conclusion: check.conclusion,
    markdown: [
      "## CI monitoring health",
      "",
      ...healthLines(health).map((l) => (l.startsWith("- ") ? l : `- ${l}`)),
    ].join("\n"),
  };
}
