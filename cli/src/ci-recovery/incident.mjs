// Tracks each distinct failure on a monitored branch until the affected check passes on the branch's
// current tip. It is pure: it returns a ledger and the actions a caller may take, and holds no provider call.

export const INCIDENT_VERSION = 1;
export const INCIDENT_LABEL = "ci-incident";
export const DEFAULT_GRACE_MS = 5 * 60 * 1000;
export const DEFAULT_RECURRENCE_DAYS = 7;
export const SEVERITIES = Object.freeze(["critical", "high", "medium", "low"]);
export const MODES = Object.freeze(["off", "notify", "issue"]);

const DAY_MS = 24 * 60 * 60 * 1000;
export const INCIDENT_MARKER = (id) => `<!-- ci-recovery:incident id=${id} -->`;

export const emptyIncidents = () => ({ version: INCIDENT_VERSION, incidents: {} });

export function parseIncidents(input) {
  const raw = typeof input === "string" ? JSON.parse(input) : input;
  if (!raw || raw.version !== INCIDENT_VERSION || typeof raw.incidents !== "object")
    throw new Error("unsupported incident ledger");
  return raw;
}

const time = (value, what) => {
  const at = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(at)) throw new Error(`${what} must be a time`);
  return at;
};

const text = (event, key) => {
  if (typeof event[key] !== "string" || event[key] === "")
    throw new Error(`event.${key} must be a non-empty string`);
  return event[key];
};

/** One incident per branch, workflow, check and cause: the same cause updates it, another opens its own. */
export const incidentKey = (branch, workflow, check, signature) =>
  `${branch}|${workflow}|${check}|${signature ?? "unclassified"}`;

// A cause that recurs after its window is a new incident, so the resolved one keeps its own record.
function latest(ledger, key) {
  let found;
  for (const i of Object.values(ledger.incidents))
    if (i.key === key && (!found || i.generation > found.generation)) found = i;
  return found;
}

function severityOf(event, options) {
  const { severity = {} } = options;
  const level = event.severity ?? severity.branches?.[event.branch] ?? severity.default ?? "medium";
  if (!SEVERITIES.includes(level)) throw new Error(`unknown severity ${level}`);
  return level;
}

// An unclassified or low-impact failure waits out the grace period; a critical or high one does not.
const graceFor = (severity, options) =>
  severity === "critical" || severity === "high" ? 0 : (options.graceMs ?? DEFAULT_GRACE_MS);

const sameKind = (i, e) =>
  i.branch === e.branch && i.workflow === e.workflow && i.check === e.check;

const noop = (ledger, ignored) => ({ ledger, ignored, actions: [] });

/**
 * Apply one check result for a branch. A failure opens, extends or reopens an incident; a pass resolves
 * incidents only when it is the result for the branch's current tip. Cancelled, superseded and
 * out-of-order results change nothing.
 * @param {object} ledger from `emptyIncidents`
 * @param {{ branch: string, workflow: string, check: string, sha: string, tip: string, runId?: string|number,
 *   conclusion: string, at: number|Date, signature?: string, superseded?: boolean, severity?: string }} event
 *   `tip` is the branch's head when the result was read, never inferred from the result itself.
 * @param {{ mode?: string, graceMs?: number, recurrenceDays?: number, severity?: object }} [options]
 * @returns {{ ledger: object, incident?: object, ignored?: string, actions: object[] }}
 */
export function observe(ledger, event, options = {}) {
  const { mode = "issue", recurrenceDays = DEFAULT_RECURRENCE_DAYS } = options;
  if (!MODES.includes(mode)) throw new Error(`unknown mode ${mode}`);
  const branch = text(event, "branch");
  const workflow = text(event, "workflow");
  const check = text(event, "check");
  const sha = text(event, "sha");
  const tip = text(event, "tip");
  const at = time(event.at, "event.at");
  if (mode === "off") return noop(ledger, "monitoring-off");
  if (event.superseded === true) return noop(ledger, "superseded");
  if (event.conclusion === "success") {
    return resolve(ledger, { ...event, branch, workflow, check, sha, tip, at });
  }
  if (event.conclusion !== "failure") return noop(ledger, `not-a-result:${event.conclusion}`);

  const key = incidentKey(branch, workflow, check, event.signature);
  const prior = latest(ledger, key);
  const id = prior?.id ?? key;
  const failure = { sha, at, ...(event.runId === undefined ? {} : { runId: event.runId }) };
  if (prior && at < (prior.resolvedAt ?? prior.lastSeen)) return noop(ledger, "out-of-order");

  const put = (incident) => ({
    ...ledger,
    incidents: { ...ledger.incidents, [id]: incident },
  });

  if (prior?.status === "open") {
    const known = prior.failures.some((f) => f.sha === sha);
    const incident = {
      ...prior,
      lastSeen: at,
      tip,
      failures: known ? prior.failures : [...prior.failures, failure],
    };
    return { ledger: put(incident), incident, actions: [] };
  }

  // A rerun on an old commit says nothing about the tip that already passed.
  if (prior?.status === "resolved" && sha !== tip) return noop(ledger, "not-current-tip");

  if (prior?.status === "resolved" && at - prior.resolvedAt <= recurrenceDays * DAY_MS) {
    const severity = severityOf(event, options);
    const incident = {
      ...prior,
      status: "open",
      severity,
      lastSeen: at,
      tip,
      reopened: (prior.reopened ?? 0) + 1,
      // An incident that cleared before any issue opened waits out its grace again, at its new severity.
      ...(prior.issue === undefined ? { notifyAt: at + graceFor(severity, options) } : {}),
      failures: [...prior.failures, failure],
    };
    delete incident.resolution;
    delete incident.resolvedAt;
    const actions =
      mode === "issue" && prior.issue !== undefined
        ? [{ kind: "reopen-issue", id, issue: prior.issue }]
        : [];
    return { ledger: put(incident), incident, actions };
  }

  const severity = severityOf(event, options);
  const generation = (prior?.generation ?? 0) + 1;
  const newId = generation === 1 ? key : `${key}#${generation}`;
  const related = Object.values(ledger.incidents)
    .filter((i) => i.status === "open" && i.key !== key && sameKind(i, { branch, workflow, check }))
    .map((i) => i.id);
  const incident = {
    id: newId,
    key,
    generation,
    branch,
    workflow,
    check,
    signature: event.signature ?? "unclassified",
    status: "open",
    severity,
    openedAt: at,
    notifyAt: at + graceFor(severity, options),
    lastSeen: at,
    tip,
    failures: [failure],
    related,
    ...(prior ? { follows: prior.id } : {}),
  };
  const linked = { ...ledger.incidents };
  for (const other of related)
    linked[other] = { ...linked[other], related: [...new Set([...linked[other].related, newId])] };
  return {
    ledger: { ...ledger, incidents: { ...linked, [newId]: incident } },
    incident,
    actions: [],
  };
}

function resolve(ledger, event) {
  const { branch, workflow, check, sha, tip, at } = event;
  if (sha !== tip) return noop(ledger, "not-current-tip");
  const incidents = { ...ledger.incidents };
  const resolved = [];
  for (const [id, incident] of Object.entries(incidents)) {
    if (incident.status !== "open" || !sameKind(incident, { branch, workflow, check })) continue;
    // A result older than the failure it would clear says nothing about the branch now.
    if (at < incident.lastSeen) continue;
    incidents[id] = {
      ...incident,
      status: "resolved",
      resolvedAt: at,
      resolution: { sha, tip, at, via: "check-pass" },
    };
    resolved.push(id);
  }
  if (resolved.length === 0) return noop(ledger, "nothing-to-resolve");
  return { ledger: { ...ledger, incidents }, resolved, actions: [] };
}

/**
 * A close, merge or comment says nothing about the branch, so no incident changes. A closed issue whose
 * incident is still open is reopened by the caller.
 * @param {{ kind: "issue-closed" | "pr-merged" | "acknowledged" | "snoozed", issue?: number }} signal
 */
export function externalSignal(ledger, signal) {
  const actions = [];
  if (signal.kind === "issue-closed") {
    for (const incident of Object.values(ledger.incidents))
      if (incident.status === "open" && incident.issue === signal.issue)
        actions.push({ kind: "reopen-issue", id: incident.id, issue: incident.issue });
  }
  return { ledger, ignored: signal.kind, actions };
}

/** Open incidents whose grace period is over and which have no issue yet, in opening order. */
export function dueForIssue(ledger, now, { mode = "issue" } = {}) {
  if (mode !== "issue") return [];
  const at = time(now, "now");
  return Object.values(ledger.incidents)
    .filter((i) => i.status === "open" && i.issue === undefined && i.notifyAt <= at)
    .sort((a, b) => a.openedAt - b.openedAt);
}

export function incidentIssue(incident) {
  return {
    marker: INCIDENT_MARKER(incident.id),
    title: `CI incident on ${incident.branch}: ${incident.check} (${incident.workflow})`,
    body: [
      INCIDENT_MARKER(incident.id),
      `Branch \`${incident.branch}\`, workflow \`${incident.workflow}\`, check \`${incident.check}\`, severity ${incident.severity}.`,
      `First failed on \`${incident.failures[0].sha}\`; ${incident.failures.length} failing commit(s) so far.`,
      incident.related.length > 0
        ? `Related incidents with other causes: ${incident.related.map((r) => `\`${r}\``).join(", ")}.`
        : "No other incident is open for this check.",
      "Closing this issue does not resolve the incident: it stays open until the check passes on the branch's current tip.",
    ].join("\n\n"),
    // Intake takes only issues labelled ready-for-agent, which an incident issue never carries.
    labels: [INCIDENT_LABEL],
  };
}

/**
 * Opens the issue of each incident that is due, once, through `open` (the tracker's `openRecurrenceIssue`
 * with the repository bound), and records its number. `open` finds an open issue by marker, so a rerun
 * after a crash joins it rather than opening a second.
 */
export function openDueIssues(ledger, now, open, options = {}) {
  let next = ledger;
  const opened = [];
  for (const due of dueForIssue(ledger, now, options)) {
    const { number } = open(incidentIssue(due));
    next = {
      ...next,
      incidents: { ...next.incidents, [due.id]: { ...next.incidents[due.id], issue: number } },
    };
    opened.push({ id: due.id, issue: number });
  }
  return { ledger: next, opened };
}
