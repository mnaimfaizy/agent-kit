// A made-up tracker of one task in `checking` with a security Claim, and made-up
// answers of the evidence. The core is run over it and its actions applied.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { SECURITY_CONTEXT } from "../cli/src/factory/checks/security.mjs";
import { renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import {
  renderHoldRecord,
  renderSecurityClaimComment,
  withClaimBase,
} from "../cli/src/factory/sweep/security-hold.mjs";
import { releaseClaimBody } from "../cli/src/factory/sweep/markers.mjs";
import { sweep } from "../cli/src/factory/sweep/sweep-core.mjs";

export const BOT = "github-actions[bot]";
export const OWNER = "owner";
export const HEAD = "a".repeat(40);
export const OTHER_HEAD = "c3".repeat(20);
const BASE = "b2".repeat(20);
const FIXTURE = JSON.parse(
  readFileSync(
    new URL(
      "./fixtures/factory/sweep/checking-with-no-checks-starts-qa-and-security.json",
      import.meta.url,
    ),
    "utf8",
  ),
);
export const NOW = Date.parse(FIXTURE.now);
export const PAUSED = "factory:paused";

export const claimOf = (engine, { released = "held", head = HEAD, third = true } = {}) => {
  let body = renderSecurityClaimComment(
    {
      engine,
      claim: "s2",
      stage: "security",
      attempt: 1,
      run: "900",
      expires: "2026-12-02T11:00:00Z",
    },
    head,
  );
  if (third) body = withClaimBase(body, BASE);
  if (released) body = releaseClaimBody(body, released);
  return { id: 2, author: BOT, createdAt: "2026-12-02T09:00:00Z", body };
};
// A known total, so that no Usage hold is taken beside the ones under test.
export const total = {
  id: 3,
  author: BOT,
  createdAt: "2026-12-02T09:10:00Z",
  body: renderReleaseComment({
    claim: "s2",
    stage: "security",
    attempt: 1,
    outcome: "done",
    tokens: 100,
  }),
};
export const record = (kind, { id, engine = "workflow", head = HEAD, ended } = {}) => ({
  id: id ?? { delivery: 4, unattributed: 5, technical: 6 }[kind],
  author: BOT,
  createdAt: "2026-12-02T09:20:00Z",
  body: renderHoldRecord({ kind, claim: "s2", head, pull: 9, engine, ended }),
});
export const stopComment = {
  id: 10,
  author: OWNER,
  createdAt: "2026-12-02T09:50:00Z",
  body: "/agent stop",
};
export const qa = (state = "success") => ({
  context: "factory/qa",
  state,
  description: state === "success" ? "passed" : "failed",
  creator: BOT,
  createdAt: "2026-12-02T09:30:00Z",
});

export const judged = (given = {}) => ({
  state: "judged",
  authority: "attributed",
  delivery: "confirmed",
  completed: true,
  executed: true,
  result: "no-pass",
  reason: "made-up",
  ...given,
});
export const PASS = judged({ result: "pass" });
export const HELD = judged({ result: "held" });
export const NO_RECEIPT = judged({ delivery: "unconfirmed", reason: "no-receipt" });
export const FOREIGN = judged({ authority: "unattributed", reason: "chain" });
export const NEITHER = judged({
  delivery: "unconfirmed",
  authority: "unattributed",
  reason: "jobs",
});
export const WAIT = { state: "wait", running: false, reached: true, overdue: false };
export const OVERDUE = { ...WAIT, overdue: true };
export const NOT_IN_FORCE = { state: "not-in-force" };

const moved = (kind, label, time = "10:00") => ({
  kind,
  label,
  actor: BOT,
  at: `2026-12-02T${time}:00Z`,
});

/** A made-up tracker: one held task in `checking`, its label taken off. */
export function tracker(engine, given = {}) {
  const { kinds = ["delivery", "unattributed"], claimed, extra = [], labels = [] } = given;
  const read = structuredClone(FIXTURE.read);
  const issue = read.issues[0];
  // `claimed: null` is a task with no security Claim.
  const own = claimed === null ? [] : [claimOf(engine, claimed), total];
  issue.comments[0].body = issue.comments[0].body.replace("engine=workflow", `engine=${engine}`);
  issue.comments.push(
    ...own,
    ...kinds.map((kind) => record(kind, { engine })),
    ...structuredClone(extra),
  );
  if (given.state) issue.labels = [`factory:${given.state}`];
  issue.labels.push(...labels);
  issue.writers = [OWNER];
  read.writers = [OWNER];
  read.statuses = { [HEAD]: [qa()] };
  if (given.reviewed && !given.timeline) {
    read.statuses[HEAD].push({ ...qa(), context: "factory/review" });
  }
  if (given.timeline) {
    // A passed review is what supports `checking`; the engine moved the task there.
    read.statuses[HEAD].push({ ...qa(), context: "factory/review" });
    issue.timeline = issue.labels.map((label) => moved("labeled", label, "08:00"));
  }
  return read;
}

/**
 * One sweep as the shell makes it: the core plans with no answers, and only what that plan
 * asks for is answered, for a second plan. `evidence` answers for the Claim `s2`, and `null`
 * is a task that the shell does not reach. `given.answer` is what the shell would add,
 * given only where the plan asks for it.
 */
export function run(read, given = {}) {
  const { engine = "workflow", evidence = WAIT, policy = "confidential", now = NOW } = given;
  const sweepWith = (answers) =>
    sweep({
      read,
      config: {},
      killSwitch: "true",
      now,
      ctx: {
        engine: { name: engine, identity: BOT },
        run: "1001",
        nonce: (issue, attempt) => `n${issue}a${attempt}`,
        capabilities: {
          securityEvidence: {
            policy,
            records: given.records ?? [],
            ...(answers ? { answers } : {}),
          },
          // As the shell sets it: nothing differs when absent or private, and a policy that
          // cannot be read starts nothing.
          ...(["absent", "private"].includes(policy)
            ? {}
            : {
                securityStart: {
                  stop: policy === "confidential" ? null : { code: "stop", message: "made up" },
                  resume: { code: "resume", message: "made up" },
                },
              }),
        },
      },
    });
  const first = sweepWith();
  const ask = first.find((a) => a.type === "ask-evidence" && a.issue === 7);
  if (!ask) return first;
  if (evidence === null && !given.answer) return sweepWith({});
  const { writers: named, ...said } = given.answer ?? {};
  const claim = said.claim ?? given.claim ?? "s2";
  // A carried head is read by the look before a start; every other answer names its Claim.
  const isAsked = said.carried ? ask.look : ask.claim?.claim === claim;
  const about = given.answer ? said : evidence ? { claim, evidence } : {};
  // Of the authors asked about, those who may write.
  const writers = ask.authors?.length
    ? { writers: named ?? ask.authors.filter((login) => read.writers.includes(login)) }
    : {};
  return sweepWith({ 7: { looked: ask.look, ...writers, ...(isAsked ? about : {}) } });
}

/** Writes what the shell would write for each action. */
export function apply(read, actions) {
  const issue = read.issues[0];
  let next = Math.max(100, ...issue.comments.map((c) => c.id));
  for (const action of actions) {
    if (["comment", "post-decision-request", "claim"].includes(action.type)) {
      issue.comments.push({
        id: ++next,
        author: BOT,
        createdAt: "2026-12-02T10:00:00Z",
        // A confidential start's Claim names the pull request, and the shell adds the base.
        body: action.pull ? withClaimBase(action.body, BASE) : action.body,
      });
    } else if (action.type === "release") {
      const comment = issue.comments.find((c) => c.id === action.commentId);
      comment.body = releaseClaimBody(comment.body, action.reason);
    } else if (action.type === "edit-comment") {
      issue.comments.find((c) => c.id === action.commentId).body = action.body;
    } else if (action.type === "add-label") {
      issue.labels.push(action.label);
      issue.timeline?.push(moved("labeled", action.label));
    } else if (action.type === "set-state") {
      issue.timeline?.push(
        moved("unlabeled", `factory:${action.from}`),
        moved("labeled", `factory:${action.to}`),
      );
      issue.labels = issue.labels.map((l) =>
        l === `factory:${action.from}` ? `factory:${action.to}` : l,
      );
    } else if (action.type === "write-security-pass") {
      read.statuses[action.head].unshift({
        context: SECURITY_CONTEXT,
        state: "success",
        description: "passed",
        creator: BOT,
        createdAt: "2026-12-02T10:00:00Z",
        targetUrl: "https://github.com/o/r/issues/7#s2",
      });
    } else {
      assert.ok(
        ["cancel-stage", "start-stage", "notice", "ask-evidence"].includes(action.type),
        `the made-up tracker cannot write ${action.type}`,
      );
    }
  }
  return read;
}
