// The merge gate's trip (spec #500, Merge gate specifics; ADR 0041). A revert of a
// pull request the gate merged, or a `regression` issue that links one, within 7
// days of the merge, makes the gate act as `shadow`. The trip is remembered as an
// engine comment on the Factory control issue, its marker:
//
//   <!-- factory:trip v=1 at=<ISO time of the revert or regression> state=tripped -->
//
// A person clears it by editing `state=tripped` to `state=cleared` in that comment.
// The gate leaves the trip only when the marker is cleared by someone with write
// access AND the shadow bar is met again, counted from the trip (`at`). Pure: the
// shell reads the control issue's comments and the evidence, this decides.
//
//   no evidence, no marker                  -> none
//   evidence newer than any marker          -> tripped, and a new marker is written
//   the newest marker says tripped          -> tripped
//   the newest marker says cleared          -> cleared, with `barMet`; a clearing by
//                                              the engine or by someone without write
//                                              access does not count: tripped

export const TRIP_PREFIX = "<!-- factory:trip ";
const TRIP_MARKER =
  /^<!-- factory:trip v=1 at=(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z) state=(tripped|cleared) -->$/m;

/** The marker's fields, or null when the text holds no readable one. */
export function parseTripComment(body) {
  const m = TRIP_MARKER.exec(String(body ?? ""));
  return m ? { at: Date.parse(m[1]), atIso: m[1], state: m[2] } : null;
}

const tripCode = (iso) => `\`${iso}\``;

/** The comment the gate writes on the control issue for a new trip. */
export function renderTripComment({ atIso, pull = null }) {
  const named = pull ? `pull request #${pull}` : "a pull request";
  return `<!-- factory:trip v=1 at=${atIso} state=tripped -->
**Merge gate tripped** at ${tripCode(atIso)}: a revert or a regression names ${named}, which the gate merged, within 7 days of its merge. The gate acts as \`shadow\` and merges nothing.

To leave the trip, edit this comment and change \`state=tripped\` to \`state=cleared\` in the marker line (a person with write access). The gate then returns to \`on\` only once the shadow bar is met again, counted from the trip. \`agent-kit factory report --gate\` shows the bar.
`;
}

const tripLower = (login) =>
  String(login ?? "")
    .toLowerCase()
    .replace(/\[bot\]$/, "");

/**
 * @param {{
 *   evidenceAt: number | null | undefined,
 *   comments: Array<{ id: number, author: string, editor?: string | null, body: string }> | null | undefined,
 *   writers: string[] | null | undefined,
 *   isEngine: (login: string) => boolean,
 *   barMet: boolean | null | undefined,
 * }} facts
 *   `evidenceAt` is the latest revert or regression time (ms), null for none, undefined when unread.
 *   `comments` are the control issue's comments, null when unread. `writers` are the logins with write
 *   access among the editors of those comments. `barMet` is the shadow bar on every auto tier since `at`.
 * @returns {{ state: "none" | "tripped" | "cleared" | "unreadable", at: number | null, barMet?: boolean | null, write?: boolean, why?: string }}
 */
export function tripState({ evidenceAt, comments, writers, isEngine, barMet }) {
  if (evidenceAt === undefined || comments === null || comments === undefined) {
    return { state: "unreadable", at: null, why: "the trip could not be read" };
  }
  const markers = comments
    .filter((c) => isEngine(c.author))
    .map((c) => ({ comment: c, marker: parseTripComment(c.body) }))
    .filter((x) => x.marker)
    .sort((a, b) => a.marker.at - b.marker.at || a.comment.id - b.comment.id);
  const newest = markers.at(-1) ?? null;
  if (evidenceAt !== null && (!newest || newest.marker.at < evidenceAt)) {
    return { state: "tripped", at: evidenceAt, write: true };
  }
  if (!newest) return { state: "none", at: null };
  const at = newest.marker.at;
  if (newest.marker.state === "tripped") return { state: "tripped", at };
  // Cleared: by a person with write access, never by the engine's own edit.
  const editor = newest.comment.editor;
  if (
    !editor ||
    isEngine(editor) ||
    !Array.isArray(writers) ||
    !writers.map(tripLower).includes(tripLower(editor))
  ) {
    return { state: "tripped", at, why: "cleared by someone without write access" };
  }
  return { state: "cleared", at, barMet: barMet ?? null };
}
