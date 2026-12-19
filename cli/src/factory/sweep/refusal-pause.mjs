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

import { refusalFix, refusalOfDescription, SETUP_DOCS_URL } from "../checks/refusal.mjs";
import { parseReleaseComment } from "../claims/release.mjs";
import { hasNote, noteMarker } from "./markers.mjs";
import { PAUSED_LABEL } from "./states.mjs";

/** The Stages a refusal can pause: the seven that start a Launcher run. */
const REFUSABLE_STAGES = Object.freeze([
  "plan",
  "build",
  "review",
  "review-respond",
  "security",
  "resolve",
  "ci-repair",
]);

/**
 * The refusal a Stage check says for a Claim, or null: the check is `error`, newer than the
 * Claim, and its description is one of the closed list. The caller passes only an engine-created
 * check (`engineStageCheck`); one of anyone else's is no evidence.
 */
export function checkRefusal(check, claim) {
  if (check?.state !== "error" || !claim) return null;
  if (!(Date.parse(check.createdAt) >= Date.parse(claim.createdAt))) return null;
  return refusalOfDescription(check.description);
}

/**
 * The refusal a Claim's release comment carries (`Refused:` line, claims/release.mjs),
 * or null. Plan, build, review-respond, resolve and ci-repair have no Stage check, so the engine's
 * own release comment for this Claim and Stage is the evidence: a comment of anyone else's is none.
 * @param {{ comments?: object[] }} issue
 * @param {{ stage: string, claim: string }} claim
 * @param {(login: string) => boolean} isEngine
 */
export function releaseRefusal(issue, claim, isEngine) {
  for (const comment of issue.comments ?? []) {
    if (!isEngine(comment.author)) continue;
    const release = parseReleaseComment(comment.body);
    if (release?.refused && release.claim === claim.claim && release.stage === claim.stage) {
      return release.refused;
    }
  }
  return null;
}

/**
 * The marker of the engine's refusal comment for one Claim of one Stage: the sweep's note
 * marker (`factory:note`, docs/factory/markers.md) with the reason `refused-<stage>-<claim>`.
 */
export const refusalReason = (stage, claim) => `refused-${stage}-${claim}`;
export const refusalMarker = (stage, claim) => noteMarker(refusalReason(stage, claim));

/** The refusal comment: the Stage, the refusal, the fix, the setup page and how to resume. */
export function renderRefusalComment({ stage, claim, value, engine }) {
  const fix = refusalFix(value, engine, stage);
  if (!REFUSABLE_STAGES.includes(stage) || !fix)
    throw new Error("not a refusal the engine can name");
  return [
    refusalMarker(stage, claim),
    `The ${stage} Stage was refused before it started (\`${value}\`), for a reason only a maintainer can fix. The task is paused with \`${PAUSED_LABEL}\`; no Attempt was used and nothing was retried.`,
    "",
    fix,
    "",
    `Setup: ${SETUP_DOCS_URL}`,
    "",
    `Remove \`${PAUSED_LABEL}\` once it is fixed: ${RESUMES[stage]}`,
  ].join("\n");
}

/**
 * What removing the label does, by Stage: plan resumes from `queued` and build from
 * `planned` under a new Claim on a new attempt branch, and so does a refused repair (the build
 * Stage, not the repair); review, security and resolve run again on the same head (sweep-core's
 * resume rules).
 */
const RESUMES = Object.freeze({
  plan: "the plan Stage runs again.",
  build: "the build Stage runs again, on a new branch.",
  review: "the review Stage runs again on the same head.",
  "review-respond": "the review-respond Stage runs again on the same head.",
  security: "the security Stage runs again on the same head.",
  resolve: "the resolve Stage runs again on the same head.",
  "ci-repair": "the build Stage runs again, on a new branch; the repair is not retried.",
});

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
            body: renderRefusalComment({
              stage: claim.stage,
              claim: claim.claim,
              value,
              engine: claim.engine,
            }),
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
