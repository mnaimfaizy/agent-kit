// A note exists only for a failure confirmed on the base, so an impact that is merely unknown holds
// nothing, and the hold stays apart from `factory:paused`.
// See ADR 0071.

import { VERSION_PATTERN, VERSION_TOKEN } from "./marker-version.mjs";

export const DEFAULT_HOLD_ESCALATE_HOURS = 24;

const HOLD_VALUE = "[A-Za-z0-9._:+-]+";
const HOLD_CONFIRMED = new RegExp(
  `^<!-- factory:inherited-failure${VERSION_PATTERN} incident=(${HOLD_VALUE})(?: checks=([A-Za-z0-9%._~!*'()-]+(?:,[A-Za-z0-9%._~!*'()-]+)*))? -->`,
);
const HOLD_RECOVERED = new RegExp(
  `^<!-- factory:inherited-recovered${VERSION_PATTERN} incident=(${HOLD_VALUE}) -->`,
);

const plainIncident = (incident) => {
  if (!new RegExp(`^${HOLD_VALUE}$`).test(String(incident)))
    throw new Error("incident is not a plainIncident value");
  return incident;
};

/**
 * The engine's note that a failure on the task's base is confirmed inherited. `checks` names the
 * base's failing checks it covers; a note without them covers every red head of the task.
 */
export const renderInheritedFailure = (incident, { checks } = {}) =>
  `<!-- factory:inherited-failure${VERSION_TOKEN} incident=${plainIncident(incident)}${
    checks?.length ? ` checks=${checks.map(encodeURIComponent).join(",")}` : ""
  } -->\nFactory hold: a CI failure inherited from the base is confirmed, so no new build starts.`;

/** The engine's note that the incident recovered: the hold ends and the task is judged afresh. */
export const renderInheritedRecovered = (incident) =>
  `<!-- factory:inherited-recovered${VERSION_TOKEN} incident=${plainIncident(incident)} -->\nFactory hold: the inherited CI failure recovered.`;

const decodeChecks = (text) => {
  if (text === undefined) return null;
  try {
    return text.split(",").map(decodeURIComponent);
  } catch {
    // A name that does not decode is no evidence it covers anything: the note then covers nothing.
    return [];
  }
};

/**
 * `failedChecks`, when given, is the names of the checks that failed on a head being judged: only a
 * note that covers them counts, and with no names read (an empty list) a note that names checks
 * covers nothing, so the failure is charged as before.
 *
 * @param {{ comments: object[], isEngine: (login: string) => boolean, nowMs: number, enabled?: boolean, escalateAfterHours?: number, failedChecks?: string[] }} input
 * @returns {{ kind: "none" } | { kind: "recovered" } | { kind: "hold" | "ask", incident: string, why: "disabled" | "overdue" | "waiting", sinceMs: number }}
 *   `recovered` names no base or head: the caller reads the current ones, never the incident's.
 *   `ask` is a Decision Request due now (holds off or unsupported, or the threshold passed); `hold`
 *   waits. Whether the request was already posted is the caller's to say (`asked`).
 */
export function inheritedHold({
  comments,
  isEngine,
  nowMs,
  enabled = false,
  escalateAfterHours,
  failedChecks,
}) {
  const hours =
    Number.isFinite(escalateAfterHours) && escalateAfterHours > 0
      ? escalateAfterHours
      : DEFAULT_HOLD_ESCALATE_HOURS;
  const open = new Map();
  let recovered = false;
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author) || comment.voided) continue;
    const confirmed = HOLD_CONFIRMED.exec(String(comment.body ?? ""));
    if (confirmed) {
      const sinceMs = Date.parse(comment.createdAt);
      open.set(confirmed[1], {
        id: comment.id,
        sinceMs: Number.isNaN(sinceMs) ? nowMs : sinceMs,
        checks: decodeChecks(confirmed[2]),
      });
      continue;
    }
    const done = HOLD_RECOVERED.exec(String(comment.body ?? ""));
    if (done && open.has(done[1])) {
      open.delete(done[1]);
      recovered = true;
    }
  }
  if (Array.isArray(failedChecks)) {
    for (const [incident, { checks }] of [...open]) {
      const covers =
        checks === null ||
        (failedChecks.length > 0 && failedChecks.every((name) => checks.includes(name)));
      if (!covers) open.delete(incident);
    }
  }
  if (open.size === 0) return recovered ? { kind: "recovered" } : { kind: "none" };
  const [incident, { sinceMs }] = [...open.entries()].sort(
    (a, b) => a[1].sinceMs - b[1].sinceMs,
  )[0];
  if (enabled !== true) return { kind: "ask", incident, why: "disabled", sinceMs };
  if (nowMs - sinceMs >= hours * 3_600_000)
    return { kind: "ask", incident, why: "overdue", sinceMs };
  return { kind: "hold", incident, why: "waiting", sinceMs };
}
