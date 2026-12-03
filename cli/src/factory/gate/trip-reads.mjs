// The shell side of the gate's trip (ADR 0041): in `merge.mode: on` it reads the
// Factory control issue's comments, the evidence of a revert or regression of one
// of the gate's merges, and (only while a person's clearing is being judged) who
// has write access and whether the shadow bar is met again since the trip. It
// attaches the answer to the sweep's read as `read.trip`. Any read that fails
// leaves the trip `unreadable`, which makes the gate act as `shadow`.
//
//   read.trip = { state, at, barMet?, why?, write?, controlIssue, body? }

import { autoTiersOf } from "./gate-core.mjs";
import { isoOf } from "../report/facts.mjs";
import { shadowBarOf } from "../report/gate-section.mjs";
import { renderTripComment, tripState } from "./trip.mjs";

/** The shadow bar's window in days: the report's own default. */
export const TRIP_EVIDENCE_DAYS = 30;

const tripLogin = (login) =>
  String(login ?? "")
    .toLowerCase()
    .replace(/\[bot\]$/, "");

/**
 * @param {object} read the sweep's read, changed in place
 * @param {{
 *   tracker: { readControl: Function, readWriters?: Function },
 *   engine: { identity: string },
 *   readEvidence: () => { issues: object[] },
 *   autoTiers: string[],
 *   now: number,
 *   log: (line: string) => void,
 * }} deps
 */
export function attachTrip(read, { tracker, engine, readEvidence, autoTiers, now, log }) {
  const isEngine = (login) => tripLogin(login) === tripLogin(engine.identity);
  const unreadable = (why) => {
    log(`notice: merge gate could not read its trip (${why}): it acts as shadow`);
    read.trip = { state: "unreadable", at: null, why, controlIssue: null };
  };
  let control;
  let evidence;
  try {
    control = tracker.readControl();
    evidence = readEvidence();
  } catch (error) {
    return unreadable(error instanceof Error ? error.message : String(error));
  }
  const bar = (tripAt) =>
    shadowBarOf(evidence.issues, { isEngine }, { now, days: TRIP_EVIDENCE_DAYS, tripAt });
  const seen = bar(null).trip;
  const comments = control?.comments ?? [];
  const editors = [...new Set(comments.map((c) => c.editor).filter((e) => e && !isEngine(e)))];
  let writers = [];
  if (editors.length) {
    try {
      writers = tracker.readWriters(editors);
    } catch (error) {
      log(
        `notice: merge gate could not read who has write access (${error instanceof Error ? error.message : error}): a cleared trip marker does not count this sweep`,
      );
    }
  }
  const facts = { evidenceAt: seen?.at ?? null, comments, writers, isEngine, barMet: null };
  let state = tripState(facts);
  if (state.state === "cleared") {
    const tiers = autoTiersOf(autoTiers);
    const met = tiers.length
      ? tiers.every((t) => bar(state.at).section.tiers[t]?.met === true)
      : false;
    state = tripState({ ...facts, barMet: met });
  }
  read.trip = {
    ...state,
    controlIssue: control?.number ?? null,
    ...(state.write && control
      ? { body: renderTripComment({ atIso: isoOf(state.at), pull: seen?.pull ?? null }) }
      : { write: false }),
  };
  if (state.write && !control) {
    read.trip.why = "no Factory control issue to hold the marker";
  }
}
