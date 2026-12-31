// Every tracker marker the Factory writes carries a format version, and a reader
// reads the previous version (spec #500, Markers; docs/factory/markers.md). For
// each marker: the writer names `v=1` right after the marker's name, the same
// text with no `v` (the previous version) reads back the same, and a version this
// reader does not know is not read. A scan holds the list complete: a marker the
// Kit writes that this file does not name fails it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  renderBuildFailure,
  buildFailureFor,
  buildQuestionsFor,
  renderBuildQuestions,
  renderWiderPathsRequest,
  widerPathsRequestFor,
} from "../cli/src/factory/build/notes.mjs";
import {
  parseDecisionRequest,
  renderDecisionRequest,
} from "../cli/src/factory/decision/request.mjs";
import { reviewResponseNotes } from "../cli/src/factory/sweep/review-response-notes.mjs";
import { parseLease, renderLease } from "../cli/src/factory/engine/lease.mjs";
import { CONTROL_MARKER, isControlBody } from "../cli/src/factory/init/blueprint.mjs";
import {
  isTriggerRefused,
  parseRevert,
  renderRestart,
  renderRevert,
  renderTriggerRefused,
  restartsOf,
} from "../cli/src/factory/labels/revert.mjs";
import {
  parsePlanComment,
  planFailureFor,
  renderPlanComment,
  renderPlanFailure,
} from "../cli/src/factory/plan/comment.mjs";
import { INCIDENT_STALE_HOURS } from "../cli/src/factory/sweep/incident-record.mjs";
import { MARKER_VERSION, VERSION_TOKEN } from "../cli/src/factory/sweep/marker-version.mjs";
import {
  conflictNoteMarker,
  hasNote,
  noteMarker,
  parseClaim,
  parseConflictNote,
  renderClaimMarker,
} from "../cli/src/factory/sweep/markers.mjs";
import {
  parseSpecEntered,
  renderSpecEnteredComment,
  renderSpecOnTaskNote,
  saidSpecOnTask,
  renderSpecIncompleteNote,
  saidSpecIncomplete,
} from "../cli/src/factory/sweep/spec.mjs";

const SRC = join(fileURLToPath(new URL("..", import.meta.url)), "cli", "src");
const BOT = "github-actions[bot]";
const isEngine = (login) => login === BOT;

/** The text the previous version wrote: the first marker's ` v=1` gone. */
const previous = (text) => {
  assert.ok(text.includes(VERSION_TOKEN), "the writer names its version");
  return text.replace(VERSION_TOKEN, "");
};
/** The text a later version would write: a version this reader does not know. */
const later = (text) => text.replace(VERSION_TOKEN, " v=2");
const comment = (body) => [{ id: 1, author: BOT, body }];

const CLAIM = {
  engine: "workflow",
  claim: "n7",
  stage: "build",
  attempt: 2,
  run: "99",
  expires: "2026-12-02T10:45:00Z",
};
const HEADER = {
  plan_version: 1,
  risk: "low",
  risk_reason: "Docs only.",
  allowed_paths: ["docs/**"],
  size: "s",
  qa: "none",
  test_plan: [{ criterion: "It exists", check: "manual", how: "Open it." }],
};
const QUESTIONS = [{ question: "Which?", options: ["a", "b"], recommendation: "a", evidence: "x" }];

test("the version this Kit writes is 1", () => {
  assert.equal(MARKER_VERSION, 1);
  assert.equal(VERSION_TOKEN, " v=1");
});

test("the Claim marker: versioned, the previous form read, a later version not", () => {
  const marker = renderClaimMarker(CLAIM);
  assert.match(marker, /^<!-- factory:claim v=1 /);
  assert.deepEqual(parseClaim(marker), CLAIM);
  assert.deepEqual(parseClaim(previous(marker)), CLAIM);
  assert.equal(parseClaim(later(marker)), null);
});

test("the Engine lease: versioned, the previous form read, a later version not", () => {
  const body = renderLease({ id: "e1", host: "laptop", expires: "2026-12-02T10:45:00Z" });
  assert.match(body, /^<!-- factory:engine v=1 id=e1 /);
  const lease = { id: "e1", host: "laptop", expires: "2026-12-02T10:45:00Z", released: false };
  assert.deepEqual(parseLease(body), lease);
  assert.deepEqual(parseLease(previous(body)), lease);
  assert.equal(parseLease(later(body)), null);
});

test("the Decision Request marker: versioned, the previous form read, a later version not", () => {
  const body = renderDecisionRequest({
    attempt: 2,
    plan: 1,
    kinds: ["questions"],
    title: "t",
    intro: "i",
    questions: QUESTIONS,
  });
  assert.match(body, /^<!-- factory:decision-request v=1 attempt=2 -->/);
  assert.equal(parseDecisionRequest(body).attempt, 2);
  assert.equal(parseDecisionRequest(previous(body)).attempt, 2);
  assert.equal(parseDecisionRequest(later(body)), null);
});

test("the verified plan marker: versioned, the previous form read, a later version not", () => {
  const body = renderPlanComment({ n: 3, claim: "c1", header: HEADER, prose: "Do it." });
  assert.match(body, /^<!-- agent-kit-plan v=1 plan=3 claim=c1 -->/);
  assert.equal(parsePlanComment(body).n, 3);
  assert.equal(parsePlanComment(previous(body)).n, 3);
  assert.equal(parsePlanComment(later(body)), null);
});

test("the plan-failed note: versioned, the previous form read, a later version not", () => {
  const body = renderPlanFailure({ claim: "c7", attempt: 1, reasons: ["no header"] });
  assert.match(body, /^<!-- factory:plan-failed v=1 claim=c7 -->/);
  assert.deepEqual(planFailureFor(comment(body), isEngine, "c7"), { commentId: 1 });
  assert.deepEqual(planFailureFor(comment(previous(body)), isEngine, "c7"), { commentId: 1 });
  assert.equal(planFailureFor(comment(later(body)), isEngine, "c7"), null);
});

test("the build-failed note: versioned, the previous form read, a later version not", () => {
  const body = renderBuildFailure({ claim: "b7", attempt: 1, reasons: ["x"] });
  assert.match(body, /^<!-- factory:build-failed v=1 claim=b7 -->/);
  assert.deepEqual(buildFailureFor(comment(body), isEngine, "b7"), { commentId: 1 });
  assert.deepEqual(buildFailureFor(comment(previous(body)), isEngine, "b7"), { commentId: 1 });
  assert.equal(buildFailureFor(comment(later(body)), isEngine, "b7"), null);
});

test("the wider-paths request: versioned, the previous form read, a later version not", () => {
  const body = renderWiderPathsRequest({
    claim: "b7",
    attempt: 1,
    currentPaths: ["docs/**"],
    request: { paths: ["src/**"], reason: "needs it" },
  });
  assert.match(body, /^<!-- factory:decision-request v=1 kind=wider-paths claim=b7 -->/);
  assert.ok(widerPathsRequestFor(comment(body), isEngine, "b7"));
  assert.ok(widerPathsRequestFor(comment(previous(body)), isEngine, "b7"));
  assert.equal(widerPathsRequestFor(comment(later(body)), isEngine, "b7"), null);
});

test("the build-questions marker: versioned, the previous form read, a later version not", () => {
  const body = renderBuildQuestions({ claim: "c1", attempt: 1, plan: 1, questions: QUESTIONS });
  assert.match(
    body,
    /^<!-- factory:decision-request v=1 attempt=1 -->\n<!-- factory:build-questions v=1 claim=c1 -->/,
  );
  assert.ok(buildQuestionsFor(comment(body), isEngine, "c1"));
  const old = body
    .replace("decision-request v=1", "decision-request")
    .replace("build-questions v=1", "build-questions");
  assert.ok(
    buildQuestionsFor(comment(old), isEngine, "c1"),
    "a request with the previous build-questions marker",
  );
  assert.equal(
    buildQuestionsFor(
      comment(body.replace("build-questions v=1", "build-questions v=2")),
      isEngine,
      "c1",
    ),
    null,
  );
});

test("the revert, restart and Trigger-refused comments: versioned, the previous form read, a later version not", () => {
  const revert = renderRevert({
    label: "factory:building",
    count: 1,
    actor: "bob",
    at: "2026-12-02T10:00:00Z",
  });
  assert.match(revert, /^<!-- factory:revert v=1 label=/);
  assert.equal(parseRevert(revert).count, 1);
  assert.equal(parseRevert(previous(revert)).count, 1);
  assert.equal(parseRevert(later(revert)), null);

  const restart = renderRestart({ at: "2026-12-02T10:00:00Z", kind: "restart", actor: "bob" });
  assert.match(restart, /^<!-- factory:restart v=1 at=/);
  assert.equal(restartsOf(comment(restart), isEngine).length, 1);
  assert.equal(restartsOf(comment(previous(restart)), isEngine).length, 1);
  assert.equal(restartsOf(comment(later(restart)), isEngine).length, 0);

  const refused = renderTriggerRefused(["agent:plan"]);
  assert.match(refused, /^<!-- factory:trigger-refused v=1 -->/);
  assert.ok(isTriggerRefused(refused));
  assert.ok(isTriggerRefused(previous(refused)));
  assert.ok(!isTriggerRefused(later(refused)));
});

test("the note marker: versioned, the previous form read, a later version not", () => {
  const marker = noteMarker("not-ready");
  assert.equal(marker, "<!-- factory:note v=1 reason=not-ready -->");
  assert.ok(hasNote(`${marker}\nx`, "not-ready"));
  assert.ok(hasNote("<!-- factory:note reason=not-ready -->\nx", "not-ready"));
  assert.ok(!hasNote(`${later(marker)}\nx`, "not-ready"));
  assert.ok(!hasNote(`${marker}\nx`, "empty-answer"));
});

test("the conflict note: versioned, with its head and base tip, a later version not (#827)", () => {
  const head = "a".repeat(40);
  const base = "b".repeat(40);
  const marker = conflictNoteMarker(head, base);
  assert.equal(marker, `<!-- factory:note v=1 reason=conflict head=${head} base=${base} -->`);
  assert.deepEqual(parseConflictNote(`${marker}\ntext`), { head, base });
  assert.deepEqual(parseConflictNote(previous(marker)), { head, base });
  assert.equal(parseConflictNote(later(marker)), null);
  // Quoted further down a comment, or with a value that is not a sha: not a note.
  assert.equal(parseConflictNote(`> ${marker}`), null);
  assert.equal(parseConflictNote(conflictNoteMarker("abc", base)), null);
});

test("docs/factory/markers.md gives the conflict note's fields", () => {
  const doc = readFileSync(join(SRC, "..", "..", "docs", "factory", "markers.md"), "utf8");
  assert.ok(doc.includes("<!-- factory:note v=1 reason=conflict head=<sha> base=<sha> -->"));
});

test("the spec-entered list: versioned, with the sub-issues it queued, a later version not", () => {
  const body = renderSpecEnteredComment([11, 12]);
  assert.match(body, /^<!-- factory:note v=1 reason=spec-entered children=11,12 -->\n/);
  assert.deepEqual(parseSpecEntered(body), { children: [11, 12] });
  assert.deepEqual(parseSpecEntered(previous(body)), { children: [11, 12] });
  assert.equal(parseSpecEntered(later(body)), null);
  assert.deepEqual(parseSpecEntered(renderSpecEnteredComment([])), { children: [] });
  assert.equal(parseSpecEntered(`> ${body}`), null, "a quoted marker is not the list");
});

test("the spec-label-on-task note: versioned, the previous form read, a later version not", () => {
  const body = renderSpecOnTaskNote();
  assert.match(body, /^<!-- factory:note v=1 reason=spec-label-on-task -->\n/);
  assert.ok(saidSpecOnTask(comment(body), isEngine));
  assert.ok(saidSpecOnTask(comment(previous(body)), isEngine));
  assert.ok(!saidSpecOnTask(comment(later(body)), isEngine));
});

test("the spec-incomplete note: versioned, the previous form read, a later version not", () => {
  const body = renderSpecIncompleteNote([11, 12]);
  assert.match(body, /^<!-- factory:note v=1 reason=spec-incomplete -->\n/);
  assert.ok(saidSpecIncomplete(comment(body), isEngine));
  assert.ok(saidSpecIncomplete(comment(previous(body)), isEngine));
  assert.ok(!saidSpecIncomplete(comment(later(body)), isEngine));
});

test("docs/factory/markers.md gives the spec's note reasons", () => {
  const doc = readFileSync(join(SRC, "..", "..", "docs", "factory", "markers.md"), "utf8");
  assert.ok(doc.includes("<!-- factory:note v=1 reason=spec-entered children=<a>,<b>,... -->"));
  assert.ok(doc.includes("`spec-label-on-task`"));
  assert.ok(doc.includes("`spec-incomplete`"));
});

test("the control issue marker: versioned, the previous form read, a later version not", () => {
  assert.equal(CONTROL_MARKER, "<!-- factory:control v=1 -->");
  assert.ok(isControlBody(`${CONTROL_MARKER}\ntext`));
  assert.ok(isControlBody("<!-- factory:control -->\ntext"));
  assert.ok(!isControlBody("<!-- factory:control v=2 -->\ntext"));
});

/** Every marker name the Kit writes, and the test above (or the contract of its own suite) that holds it. */
const MARKERS = {
  "factory:claim": "this file",
  "factory:engine": "this file",
  "factory:decision-request": "this file",
  "factory:decision-context": "scripts/factory-decision-request.static.test.mjs",
  "factory:note": "this file",
  "factory:revert": "this file",
  "factory:restart": "this file",
  "factory:trigger-refused": "this file",
  "factory:plan-failed": "this file",
  "factory:build-failed": "this file",
  "factory:resolved": "scripts/factory-sweep-core.static.test.mjs",
  "factory:resolve-failed": "scripts/factory-sweep-core.static.test.mjs",
  "factory:build-questions": "this file",
  "factory:check-failed": "scripts/factory-sweep-core.static.test.mjs",
  "factory:review-findings": "scripts/factory-sweep-core.static.test.mjs",
  "factory:review-response": "this file",
  "factory:claim-head": "scripts/factory-security-hold.static.test.mjs",
  "factory:claim-delivery": "scripts/factory-security-starts-routes.int.test.mjs",
  "factory:hold": "scripts/factory-security-hold.static.test.mjs",
  "factory:review-response-refused": "scripts/factory-sweep-core.static.test.mjs",
  "factory:review-respond-caller-missing": "scripts/factory-sweep-shell.test.mjs",
  "factory:ci-failed": "scripts/factory-sweep-core.static.test.mjs",
  "factory:repair-link": "scripts/factory-ci-repair-readers.test.mjs",
  "factory:ci-classification": "scripts/factory-ci-repair-stage.int.test.mjs",
  "factory:ci-repaired": "scripts/factory-ci-repair-stage.int.test.mjs",
  "factory:ci-repair-failed": "scripts/factory-ci-repair-stage.int.test.mjs",
  "factory:handoff": "scripts/factory-ci-repair-readers.test.mjs",
  "factory:repair-settled": "scripts/factory-ci-repair-readers.test.mjs",
  "factory:inherited-failure": "scripts/factory-ci-repair-readers.test.mjs",
  "factory:inherited-recovered": "scripts/factory-ci-repair-readers.test.mjs",
  "factory:incident": "scripts/factory-incident-priority.test.mjs",
  "factory:incident-recovered": "scripts/factory-incident-priority.test.mjs",
  "factory:control": "this file",
  "agent-kit-plan": "this file",
  "factory:release": "scripts/factory-limits.static.test.mjs",
  "factory:usage": "scripts/factory-limits.static.test.mjs",
  "factory:gate": "scripts/factory-gate-merge.static.test.mjs",
  "factory:trip": "scripts/factory-gate-merge.static.test.mjs",
  "factory:budget-notice": "scripts/factory-budget.static.test.mjs",
  "factory:rulings": "scripts/factory-outbox-rulings.static.test.mjs",
  "factory:security-fix": "scripts/factory-check-security.static.test.mjs",
  "factory:security-suggest": "scripts/factory-check-security.static.test.mjs",
  // Not tracker markers of the Factory: a Stage's own report markers, read from a pull request.
  "agent-kit-review": "scripts/factory-check-review.static.test.mjs",
  "qa-report": "scripts/factory-check-qa.static.test.mjs",
};

const sourceFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sourceFiles(join(dir, e.name))
      : e.name.endsWith(".mjs")
        ? [join(dir, e.name)]
        : [],
  );

test("no marker is written that this suite does not name, and each writes `v=1` in its source", () => {
  const found = new Set();
  for (const file of sourceFiles(join(SRC, "factory"))) {
    const text = readFileSync(file, "utf8");
    // A marker a template writes: `<!-- factory:name` followed by `${VERSION_TOKEN}` or ` v=1`.
    for (const m of text.matchAll(
      /`<!-- (factory:[a-z-]+|agent-kit-plan|agent-kit-review|qa-report)(\$\{VERSION_TOKEN\}|\(\?: v=|\$\{VERSION_PATTERN\}| v=\d+| v=\$\{[A-Z_]+\})?/g,
    )) {
      found.add(m[1]);
      if (m[1].startsWith("factory:") || m[1] === "agent-kit-plan") {
        // A reader's pattern (`${VERSION_PATTERN}`) takes the version or none.
        assert.ok(m[2], `${file}: a ${m[1]} marker is written with no version`);
      }
    }
  }
  for (const name of found) assert.ok(MARKERS[name], `${name} is written but not named in MARKERS`);
});

test("docs/factory/slots.md states the age at which an incident record is stale", () => {
  const doc = readFileSync(join(SRC, "..", "..", "docs", "factory", "slots.md"), "utf8");
  const stale = doc.split("\n").find((line) => line.startsWith("| Stale"));
  assert.ok(stale?.includes(`more than ${INCIDENT_STALE_HOURS} hours old`), stale);
});

test("docs/factory/markers.md names every marker the Kit writes", () => {
  const doc = readFileSync(join(SRC, "..", "..", "docs", "factory", "markers.md"), "utf8");
  for (const name of Object.keys(MARKERS)) {
    if (name === "agent-kit-review" || name === "qa-report") continue;
    assert.ok(doc.includes(`\`${name}`), `markers.md does not name ${name}`);
  }
});

test("a review-response note is read from the engine alone, at v=1 or with no version, and an unknown version reads as none", () => {
  const head = "a".repeat(40);
  const next = "b".repeat(40);
  const isEngine = (login) => login === "github-actions[bot]";
  const comment = (id, author, body) => ({ id, author, body });
  const notes = reviewResponseNotes(
    [
      comment(
        1,
        "github-actions[bot]",
        `<!-- factory:review-response v=1 head=${head} next=${next} -->`,
      ),
      comment(
        2,
        "github-actions[bot]",
        `<!-- factory:review-response head=${head} next=${next} -->`,
      ),
      comment(3, "mallory", `<!-- factory:review-response v=1 head=${head} next=${next} -->`),
      comment(
        4,
        "github-actions[bot]",
        `<!-- factory:review-response v=2 head=${head} next=${next} -->`,
      ),
      comment(
        5,
        "github-actions[bot]",
        `<!-- factory:review-response v=1 head=${head} next=bad -->`,
      ),
    ],
    isEngine,
  );
  assert.deepEqual(notes, [
    { commentId: 1, head, next },
    { commentId: 2, head, next },
  ]);
});
