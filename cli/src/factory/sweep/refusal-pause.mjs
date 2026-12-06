// The refusal pause (#687, ADR 0038, docs/factory/pause.md): what the sweep does
// with a running Stage whose newest engine-created check says it was refused
// before the Launcher started, for a reason only a maintainer can fix.
//
//   comment      one engine comment naming the Stage, the refusal and the fix
//                (its marker names the Claim, so a later sweep writes no second)
//   pause        the engine adds `factory:paused`: the one label it may add, on
//                this evidence only (labels/evidence.mjs `refusal`)
//   release      the Stage's live Claim, `paused`: never an Attempt
//
// In that order, so a sweep that stops half way is finished by the next one: the
// Claim stays live until the label is on, and a comment already written is found
// again by its marker. Everything written comes from the closed list
// (checks/refusal.mjs) and the Stage's name: nothing a run, a pull request or a log said.

import { refusalFix, SETUP_DOCS_URL } from "../checks/refusal.mjs";
import { hasNote, noteMarker } from "./markers.mjs";
import { PAUSED_LABEL } from "./states.mjs";

const STAGE_NAMES = Object.freeze({ review: "review", security: "security" });

/**
 * The marker of the engine's refusal comment for one Claim of one Stage: the sweep's note
 * marker (`factory:note`, docs/factory/markers.md) with the reason `refused-<stage>-<claim>`.
 */
export const refusalReason = (stage, claim) => `refused-${stage}-${claim}`;
export const refusalMarker = (stage, claim) => noteMarker(refusalReason(stage, claim));

/** The refusal comment: the Stage, the refusal, the fix, the setup page and how to resume. */
export function renderRefusalComment({ stage, claim, value }) {
  const name = STAGE_NAMES[stage];
  const fix = refusalFix(value);
  if (!name || !fix) throw new Error("not a refusal the engine can name");
  return [
    refusalMarker(stage, claim),
    `The ${name} Stage was refused before it started (\`${value}\`), for a reason only a maintainer can fix. The task is paused with \`${PAUSED_LABEL}\`; no Attempt was used and nothing was retried.`,
    "",
    fix,
    "",
    `Setup: ${SETUP_DOCS_URL}`,
    "",
    `Remove \`${PAUSED_LABEL}\` once it is fixed: the same Stage runs again on the same head.`,
  ].join("\n");
}

/**
 * The actions that pause a task for a refusal: the comment (unless this Claim's is
 * already on the issue), the label, then the Stage's live Claim released `paused`.
 * @param {{ issue: { number: number, comments?: object[] }, claim: { stage: string, claim: string, commentId: string|number }, value: string, isEngine: (login: string) => boolean }} input
 */
export function refusalPauseActions({ issue, claim, value, isEngine }) {
  const reason = refusalReason(claim.stage, claim.claim);
  const said = (issue.comments ?? []).some((c) => isEngine(c.author) && hasNote(c.body, reason));
  return [
    ...(said
      ? []
      : [
          {
            type: "comment",
            issue: issue.number,
            body: renderRefusalComment({ stage: claim.stage, claim: claim.claim, value }),
          },
        ]),
    {
      type: "add-label",
      issue: issue.number,
      label: PAUSED_LABEL,
      reason: "refused",
      refusal: value,
    },
    { type: "release", issue: issue.number, commentId: claim.commentId, reason: "paused" },
  ];
}
