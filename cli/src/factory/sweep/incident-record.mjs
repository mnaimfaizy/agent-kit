// The engine's record, on the Factory control issue, of a confirmed CI incident and the one task that
// fixes it. Nothing in the Kit writes it yet; a writer must use the renderers here. Comments are
// never edited: a writer renews a record by posting it again, because the read carries no edit time.
// See ADR 0071.

import { editedByOther } from "../labels/voided.mjs";
import { VERSION_TOKEN } from "./marker-version.mjs";

/** A record is stale once the newest one for its incident is older than this. */
export const INCIDENT_STALE_HOURS = 24;

const INCIDENT_VALUE = "[A-Za-z0-9%._~!*'()-]+";
const INCIDENT_RECORD = new RegExp(
  `^<!-- factory:incident${VERSION_TOKEN} incident=(${INCIDENT_VALUE}) task=([1-9]\\d{0,14}) -->`,
);
const INCIDENT_RECOVERY = new RegExp(
  `^<!-- factory:incident-recovered${VERSION_TOKEN} incident=(${INCIDENT_VALUE}) -->`,
);

const encodeIncident = (incident) => {
  if (typeof incident !== "string" || incident === "")
    throw new Error("incident must be a non-empty string");
  return encodeURIComponent(incident);
};

const decodeIncident = (value) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

/** @param {{ incident: string, task: number }} record `task` is the number of the issue that fixes it */
export const renderIncidentRecord = ({ incident, task }) => {
  if (!Number.isSafeInteger(task) || task < 1) throw new Error("task must be an issue number");
  return `<!-- factory:incident${VERSION_TOKEN} incident=${encodeIncident(incident)} task=${task} -->\nFactory incident: a CI failure is confirmed and #${task} fixes it, so that task is considered first for the next free Slot.`;
};

export const renderIncidentRecovery = (incident) =>
  `<!-- factory:incident-recovered${VERSION_TOKEN} incident=${encodeIncident(incident)} -->\nFactory incident: the CI failure recovered, so its task has no priority any more.`;

/** @returns {{ incident: string, task: number } | null} */
export function parseIncidentRecord(body) {
  const found = INCIDENT_RECORD.exec(String(body ?? ""));
  const incident = found && decodeIncident(found[1]);
  return incident ? { incident, task: Number(found[2]) } : null;
}

/** @returns {string | null} the id of the incident that recovered */
export function parseIncidentRecovery(body) {
  const found = INCIDENT_RECOVERY.exec(String(body ?? ""));
  return found && decodeIncident(found[1]);
}

/**
 * The tasks that fix a confirmed incident: each incident's newest record, unless a later recovery
 * ended it or it is stale. Only a comment the engine wrote, and nobody else edited, counts.
 *
 * @param {{ comments: object[] | undefined, isEngine: (login: string) => boolean, nowMs: number }} input
 *   `comments` are the control issue's, oldest first
 * @returns {Set<number>}
 */
export function fixingTasks({ comments, isEngine, nowMs }) {
  const open = new Map();
  for (const comment of comments ?? []) {
    if (!isEngine(comment.author) || editedByOther(comment)) continue;
    const record = parseIncidentRecord(comment.body);
    if (record) {
      open.set(record.incident, { task: record.task, at: Date.parse(comment.createdAt) });
      continue;
    }
    const recovered = parseIncidentRecovery(comment.body);
    if (recovered !== null) open.delete(recovered);
  }
  return new Set(
    [...open.values()]
      .filter(({ at }) => nowMs - at <= INCIDENT_STALE_HOURS * 3_600_000)
      .map(({ task }) => task),
  );
}
