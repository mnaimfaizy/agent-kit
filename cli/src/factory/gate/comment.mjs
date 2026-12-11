// The gate comment (spec #500, Markers): one per pull request, edited in place,
// found by its marker among the engine's own comments. Pure: the sweep core
// renders the text, the shell posts or edits it.
//
//   <!-- factory:gate v=1 head=<sha> [updating=1] [carried-from=<sha>] -->
//
// `head` is the head the comment judged. `updating=1` says the gate has just
// asked GitHub to update the branch from that head, so a different head next
// sweep is that update's result and its Stage checks may be carried over.
// `carried-from` says the Stage checks on `head` were copied from that earlier
// head, which the gate needs to read their ` (carried from <sha7>)` suffix.

export const GATE_MARKER_PREFIX = "<!-- factory:gate ";
const MARKER =
  /^<!-- factory:gate v=1 head=([0-9a-f]{40})( updating=1)?( carried-from=([0-9a-f]{40}))? -->$/m;

/** The marker's fields, or null when the text holds no readable one. */
export function parseGateComment(body) {
  const m = MARKER.exec(String(body ?? ""));
  if (!m) return null;
  return { head: m[1], updating: Boolean(m[2]), carriedFrom: m[4] ?? null };
}

export function renderGateMarker({ head, updating = false, carriedFrom = null }) {
  return `<!-- factory:gate v=1 head=${head}${updating ? " updating=1" : ""}${carriedFrom ? ` carried-from=${carriedFrom}` : ""} -->`;
}

/** What the gate's comment says when it has decided to merge in `on`; the merge job checks for it. */
export const MERGING_TEXT = "the merge job merges that exact head";

const code = (sha) => `\`${sha}\``;

/**
 * The comment's text for one decision.
 * @param {{ mode: "off" | "shadow" | "on", decision: object, head: string, updating?: boolean, carriedFrom?: string | null }} input
 */
export function renderGateComment({ mode, decision, head, updating = false, carriedFrom = null }) {
  const marker = renderGateMarker({ head, updating, carriedFrom });
  const tier = `Risk tier: ${decision.tier}${decision.tierReasons?.length ? ` (${decision.tierReasons.join("; ")})` : ""}.`;
  const title = `**Merge gate** (${mode})`;
  let line;
  switch (decision.decision) {
    case "back-to-checking":
      line = `The head ${code(head)} has no passing QA and security checks, so the task goes back to \`factory:checking\`.`;
      break;
    case "update":
      line = `Behind the base branch with nothing else in the way: updating the branch from ${code(head)}. Its Stage checks are carried over only if the base side changed none of this pull request's files.`;
      break;
    case "resolve":
      line = `Conflicts with the base at ${code(head)}: the resolve Stage merges the base in, and every Stage check is earned again on the new head.`;
      break;
    case "merge":
      line =
        mode === "shadow"
          ? `Would merge at ${code(decision.head)}.`
          : mode === "on"
            ? `Every fact holds at ${code(decision.head)}: ${MERGING_TEXT}.`
            : `Every fact holds at ${code(decision.head)}. A person merges.`;
      break;
    default: {
      const reasons = decision.reasons ?? [];
      if (mode === "off") {
        const others = reasons.filter((r) => r !== "mode off");
        line = `${others.length ? `Holds: ${others.join("; ")}.` : "No holds."} Mode is off: a person merges.`;
      } else if (decision.tierOnly) {
        line = `Held: tier ${decision.tier} only (would merge at ${code(head)}).`;
      } else {
        line = `Held: ${reasons.join("; ")}.`;
      }
    }
  }
  const tripped = decision.tripped
    ? `The gate is tripped${decision.tripped === "tripped" ? "" : ` (${decision.tripped})`}: it acts as shadow and merges nothing.\n`
    : "";
  return `${marker}\n${title} for ${code(head)}\n${tier}\n${line}\n${tripped}`;
}

/**
 * The gate comment once the merge job has merged the head: the marker, title and
 * tier lines stay (the report reads the tier and the head from them), and the
 * decision line becomes "merged at `<sha>`". Null when the comment is not the
 * gate's own for that head.
 */
export function renderMergedComment(oldBody, sha) {
  const marker = parseGateComment(oldBody);
  if (!marker || marker.head !== sha) return null;
  const lines = String(oldBody).split("\n");
  const keep = lines.slice(0, lines.findIndex((l) => /^Risk tier: /.test(l)) + 1);
  if (keep.length < 3) return null;
  return `${keep.join("\n")}\nAuto-merged: merged at ${code(sha)} by the merge gate.\n`;
}
