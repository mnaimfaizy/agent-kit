// Evidence last edited by someone other than its trusted writer is void
// (ADR 0038). The read carries each comment's `editor` (the last person to
// edit it); a comment the engine wrote is trusted only while the engine is also
// its last editor. Pure.
//
//   a Claim comment   -> kept, flagged `voided`: the sweep reads it as expired
//   a Plan comment    -> kept with its header block removed: it reads as a plan
//                        the sweep cannot read, one failed Attempt
//   any other comment of the engine's (a Decision Request, a release comment,
//     a note) -> dropped: it is not there
//   a reply carrying `A<n>:` answers, edited by someone other than its author
//     -> dropped: the answer counts only as its writer left it

import { parseAnswers } from "../decision/answers.mjs";
import { parsePlanComment } from "../plan/comment.mjs";
import { parseClaim } from "../sweep/markers.mjs";

const baseLogin = (login) =>
  String(login ?? "")
    .replace(/\[bot\]$/, "")
    .toLowerCase();

/** Whether someone other than `author` was the last to edit the comment. */
export const editedByOther = (comment) =>
  Boolean(comment.editor) && baseLogin(comment.editor) !== baseLogin(comment.author);

/**
 * The issue with its voided evidence applied. A read with no `editor` anywhere
 * comes back unchanged.
 * @param {{ comments?: object[] }} issue
 * @param {(login: string) => boolean} isEngine
 */
export function applyVoid(issue, isEngine) {
  const comments = [];
  let changed = false;
  for (const comment of issue.comments ?? []) {
    if (!editedByOther(comment)) {
      comments.push(comment);
      continue;
    }
    changed = true;
    if (isEngine(comment.author)) {
      if (parseClaim(comment.body)) {
        comments.push({ ...comment, voided: true });
      } else if (parsePlanComment(comment.body)) {
        const first = String(comment.body).split("\n", 1)[0];
        comments.push({
          ...comment,
          voided: true,
          body: `${first}\nVoided: edited by someone else.`,
        });
      }
      continue;
    }
    if (parseAnswers(comment.body).size > 0) continue;
    comments.push(comment);
  }
  return changed ? { ...issue, comments } : issue;
}
