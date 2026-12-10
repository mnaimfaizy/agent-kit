// Conflicts, found before a Stage runs (#827). GitHub's `mergeable` for a pull request head,
// as the tracker read carries it on the pull request: `false` is a conflict, `null` is not yet
// known, `true` merges cleanly. Pure: the sweep core calls it before it starts review, QA or
// security on a head, and at the merge gate. A read that does not carry the field at all (an
// adapter with no mergeability) holds nothing.

import { STAGE_SHA } from "../checks/stage-check.mjs";
import { conflictNoteMarker, parseConflictNote } from "./markers.mjs";

/** Whether no Stage may start on this head: it conflicts, or GitHub has not said. */
export const mergeHeld = (pull) => pull.mergeable === false || pull.mergeable === null;

/** Whether the engine runs the resolve Stage: an engine with no Stage list runs every Stage. */
export function runsResolve(engine) {
  return !Array.isArray(engine.stages) || engine.stages.includes("resolve");
}

/**
 * The engine's note of this head's conflict, as an action, unless one is already on the issue:
 * one per head, whatever the base did since. No note without the base tip it names; the next
 * sweep reads it again. `resolves` says whether the engine runs the resolve Stage, which
 * decides what the note tells a person to expect.
 */
export function conflictNoteActions(issue, pull, isEngine, resolves) {
  if (!STAGE_SHA.test(String(pull.head)) || !STAGE_SHA.test(String(pull.baseTip))) return [];
  const noted = (issue.comments ?? []).some(
    (c) => isEngine(c.author) && parseConflictNote(c.body)?.head === pull.head,
  );
  if (noted) return [];
  return [
    {
      type: "conflict-note",
      issue: issue.number,
      pull: pull.number,
      head: pull.head,
      base: pull.baseTip,
      body:
        `${conflictNoteMarker(pull.head, pull.baseTip)}\n` +
        `Pull request #${pull.number} conflicts with its base at \`${pull.head.slice(0, 7)}\`. ` +
        "The Factory starts no review, QA or security Stage on this head and does not merge it. " +
        (resolves
          ? "The resolve Stage merges the base into the branch (no rebase)."
          : "To go on, merge the base into the branch (no rebase) and push."),
    },
  ];
}

/** The notice of a task held because its head conflicts. */
export const conflictHoldNotice = (issue, pull) => ({
  type: "notice",
  issue: issue.number,
  code: "conflict-hold",
  message: `Pull request #${pull.number} conflicts with its base: no review, QA or security Stage starts on this head.`,
});

/** The notice of a Stage held because GitHub has not said whether the head merges. */
export const unknownMergeableNotice = (issue, pull) => ({
  type: "notice",
  issue: issue.number,
  code: "mergeable-unknown-hold",
  message: `GitHub has not said whether pull request #${pull.number} merges cleanly: no Stage starts, and it is read again next sweep.`,
});
