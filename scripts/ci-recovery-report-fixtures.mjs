// The fixed tracker events and records the CI recovery report suites compare their text, JSON and
// dashboard against. Dates are fixed so nothing here depends on the clock.

import { renderCiRecord } from "../cli/src/ci-recovery/proposal.mjs";
import { emptyBudget, reserve, settle } from "../cli/src/ci-recovery/budget.mjs";
import { emptyIncidents, observe } from "../cli/src/ci-recovery/incident.mjs";
import { emptyHistory, incidentRef } from "../cli/src/ci-recovery/notify.mjs";
import {
  renderClassification,
  renderRepairFailure,
  renderRepairIntent,
  renderUnknownPush,
} from "../cli/src/factory/ci-repair/notes.mjs";
import {
  renderInheritedFailure,
  renderInheritedRecovered,
} from "../cli/src/factory/sweep/inherited-hold.mjs";
import { ciFailedMarker, renderRepairSettled } from "../cli/src/factory/sweep/markers.mjs";

export const ENGINE = "github-actions[bot]";
export const RECOVERY = "agent-kit-recovery[bot]";
export const NOW = Date.parse("2026-12-20T12:00:00Z");
export const DAYS = 30;
const T0 = Date.parse("2026-12-10T09:00:00Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
export const sha = (c) => c.repeat(40);

const at = (ms) => new Date(ms).toISOString();
const note = (author, body, ms, extra = {}) => ({
  id: Math.floor(ms / 1000),
  author,
  body,
  createdAt: at(ms),
  editedAt: null,
  ...extra,
});

/** One closed task whose repairs end each way a note can show, beside three notes that must not count. */
export function closedTask() {
  const failed = (head, ms) => note(ENGINE, `${ciFailedMarker(head)}\nCI failed on the head.`, ms);
  const comments = [
    failed(sha("a"), T0),
    note(
      ENGINE,
      renderClassification({ repair: "r1", head: sha("a"), category: "test", transient: false }),
      T0 + MIN,
    ),
    note(
      ENGINE,
      renderRepairIntent({ repair: "r1", from: sha("a"), head: sha("b"), pull: 7 }),
      T0 + 10 * MIN,
    ),
    note(
      ENGINE,
      renderClassification({ repair: "r2", head: sha("b"), category: "lint", transient: true }),
      T0 + HOUR,
    ),
    note(
      ENGINE,
      renderClassification({ repair: "r3", head: sha("b"), category: "build", transient: false }),
      T0 + 2 * HOUR,
    ),
    note(
      ENGINE,
      renderRepairFailure({ claim: "r3", attempt: 1, reasons: ["no safe correction"] }),
      T0 + 2 * HOUR + MIN,
    ),
    failed(sha("c"), T0 + 3 * HOUR),
    note(
      ENGINE,
      renderClassification({ repair: "r4", head: sha("c"), category: "test", transient: false }),
      T0 + 3 * HOUR + MIN,
    ),
    note(
      ENGINE,
      renderRepairIntent({ repair: "r4", from: sha("c"), head: sha("d"), pull: 7 }),
      T0 + 3 * HOUR + 30 * MIN,
    ),
    note(ENGINE, renderRepairSettled({ claim: "x", repair: "r4" }), T0 + 4 * HOUR),
    note(
      ENGINE,
      // A later writer's category: the renderer refuses it, the reader must still count it.
      renderClassification({
        repair: "r5",
        head: sha("d"),
        category: "other",
        transient: false,
      }).replace("category=other", "category=constructor"),
      T0 + 5 * HOUR,
    ),
    note(
      ENGINE,
      renderUnknownPush({
        claim: "r5",
        pull: 7,
        branch: "feature/x",
        from: sha("d"),
        head: sha("e"),
      }),
      T0 + 5 * HOUR + MIN,
    ),
    // A person's note, an edited note and a note by another bot count for nothing.
    note(
      "somebody",
      renderClassification({ repair: "r6", head: sha("a"), category: "test", transient: false }),
      T0 + 6 * HOUR,
    ),
    note(
      ENGINE,
      renderClassification({ repair: "r7", head: sha("a"), category: "test", transient: false }),
      T0 + 6 * HOUR,
      {
        editedAt: at(T0 + 7 * HOUR),
      },
    ),
    note(
      "other-app[bot]",
      renderClassification({ repair: "r8", head: sha("a"), category: "test", transient: false }),
      T0 + 6 * HOUR,
    ),
  ];
  return {
    number: 100,
    state: "CLOSED",
    closedAt: at(NOW - 2 * 86_400_000),
    labels: ["factory:merged"],
    comments,
    events: [],
    refs: [],
    pulls: [],
  };
}

/** Three open tasks: a fresh hold, a hold past the escalation time, a recovered one, and a forged one. */
export function openTasks() {
  const hold = (n, hoursAgo, extra = []) => ({
    number: n,
    state: "OPEN",
    labels: ["factory:building"],
    comments: [
      note(
        ENGINE,
        renderInheritedFailure(`branch-main-${n}`, { checks: ["Tests"] }),
        NOW - hoursAgo * HOUR,
      ),
      ...extra,
    ],
    events: [],
    refs: [],
    pulls: [],
  });
  return [
    hold(201, 2),
    hold(202, 30),
    hold(203, 3, [note(ENGINE, renderInheritedRecovered("branch-main-203"), NOW - HOUR)]),
    {
      number: 204,
      state: "OPEN",
      labels: [],
      comments: [note("somebody", renderInheritedFailure("forged"), NOW - HOUR)],
      events: [],
      refs: [],
      pulls: [],
    },
  ];
}

const failureEvent = (over) => ({
  branch: "main",
  workflow: "CI",
  check: "Tests",
  sha: sha("1"),
  tip: sha("1"),
  conclusion: "failure",
  signature: "s",
  severity: "high",
  at: T0,
  ...over,
});

/** The stored records: incidents (one recovered in 15 minutes, one reopened, one open), budget, history. */
export function records() {
  let ledger = emptyIncidents();
  ledger = observe(ledger, failureEvent({ check: "Tests" })).ledger;
  ledger = observe(ledger, {
    ...failureEvent({ check: "Tests" }),
    conclusion: "success",
    at: T0 + 15 * MIN,
  }).ledger;
  ledger = observe(ledger, failureEvent({ check: "Lint", at: T0 + HOUR })).ledger;
  ledger = observe(ledger, {
    ...failureEvent({ check: "Lint" }),
    conclusion: "success",
    at: T0 + 2 * HOUR,
  }).ledger;
  ledger = observe(
    ledger,
    failureEvent({ check: "Lint", sha: sha("2"), tip: sha("2"), at: T0 + 3 * HOUR }),
  ).ledger;
  ledger = observe(ledger, {
    ...failureEvent({ check: "Lint", sha: sha("2"), tip: sha("2") }),
    conclusion: "success",
    at: T0 + 4 * HOUR,
  }).ledger;
  ledger = observe(
    ledger,
    failureEvent({ check: "Types", branch: "release/1", at: NOW - HOUR }),
  ).ledger;

  let budget = emptyBudget();
  const book = (id, operation, outcome, measured, started = true) => {
    budget = reserve(budget, { id, operation, nowMs: T0, cap: 5_000_000 }).ledger;
    budget = settle(budget, { id, outcome, measured, started }).ledger;
  };
  book("a1", "diagnosis", "done", 120_000);
  book("a2", "repair", "done", 800_000);
  book("a3", "repair", "error", "unknown");
  book("a4", "suggestion", "refused", 0, false);

  const history = emptyHistory();
  const open = Object.values(ledger.incidents).find((i) => i.status === "open");
  history.deliveries[`${incidentRef(open)}|c0|first|github`] = {
    status: "failed",
    attempts: 2,
    channel: "github",
    at: NOW - HOUR,
    error: "HTTP 502",
  };

  const grant = renderCiRecord({
    kind: "grant",
    proposal: "prop-1",
    digest: "d".repeat(64),
    head: sha("b"),
    approver: "maintainer",
    comment: 11,
    at: T0,
    expires: T0 + HOUR,
  });
  const reject = renderCiRecord({
    kind: "reject",
    proposal: "prop-2",
    digest: "e".repeat(64),
    head: sha("b"),
    approver: "maintainer",
    comment: 12,
    at: T0,
  });
  const comments = [
    note(RECOVERY, grant, T0),
    note(RECOVERY, reject, T0 + MIN),
    // A person pasting a record line, and an edited one, are not the recovery identity's evidence.
    note(
      "somebody",
      renderCiRecord({
        kind: "grant",
        proposal: "prop-3",
        digest: "f".repeat(64),
        head: sha("b"),
        approver: "maintainer",
        comment: 13,
        at: T0,
        expires: T0 + HOUR,
      }),
      T0,
    ),
    note(
      RECOVERY,
      renderCiRecord({
        kind: "grant",
        proposal: "prop-4",
        digest: "f".repeat(64),
        head: sha("b"),
        approver: "maintainer",
        comment: 14,
        at: T0,
        expires: T0 + HOUR,
      }),
      T0,
      { editedAt: at(T0 + MIN) },
    ),
  ];
  return {
    ledger,
    input: {
      now: NOW,
      days: DAYS,
      incidents: ledger,
      budget,
      history,
      comments,
      isRecovery: (login) => login === RECOVERY,
      lastObservation: { at: NOW - 30 * MIN },
      permissionProblems: [],
      estimates: [
        { kind: "estimate", usd: 1.5 },
        { kind: "not-billed" },
        { kind: "unknown-usage" },
      ],
      audits: [
        { hold: { reasons: ["recovery-cap-exhausted"] }, modelRan: false },
        { modelRan: true },
      ],
    },
  };
}
