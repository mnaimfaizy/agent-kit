// Reporting eligibility in a preview stage, through the test factory and a
// fake verifier: what the three answers must say (rows 15 to 18), the facts
// (rows 19 and 20), and what alone is admitted. Unit: it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createReportingEligibility } from "../cli/src/security/eligibility.mjs";
import { CLI_VERSION } from "../cli/src/tags.mjs";
import { resultLine } from "./host-package.mjs";
import {
  ALL_DEMONSTRATED,
  ARCHIVE,
  COMMIT,
  DEMONSTRATED,
  DESTINATION,
  END,
  INSPECTED,
  NOW,
  OTHER,
  PREVIEW,
  SOURCE,
  START,
  admitting,
  expect,
  fakeVerifier,
  input,
  keyOf,
  policyText,
  records,
  refused,
  verified,
} from "./reporting-eligibility-fixtures.mjs";

const QUESTIONS = ["qualification", "publication", "session"];

function check(answers = admitting(), now = () => NOW) {
  const verifier = fakeVerifier(answers);
  return { verifier, ...createReportingEligibility({ stage: PREVIEW, verifier, now }) };
}

const admit = (c, value) => expect(c, value, "admitted");
const withRecord = (profile, question, over) =>
  admitting(profile, { [question]: verified({ ...records(profile)[question], ...over }) });

test("every field matching, for each profile and each kit identity, is admitted", () => {
  for (const profile of ["workflow", "orchestrate"]) {
    for (const kit of [
      { commit: COMMIT },
      { archive: ARCHIVE },
      { commit: COMMIT, archive: ARCHIVE },
    ]) {
      const c = check(admitting(profile));
      const result = admit(c, input(profile, { kit }));
      assert.deepEqual(c.verifier.asked, QUESTIONS);
      assert.deepEqual(Object.keys(result.facts.inspected).sort(), [...INSPECTED].sort());
      assert.deepEqual(
        Object.keys(result.facts.demonstrated).sort(),
        [...DEMONSTRATED[profile]].sort(),
      );
      assert.ok(Object.values(result.facts.inspected).every((v) => v === true));
    }
  }
});

test("the digest of the host package check's line is accepted as it stands", () => {
  const line = JSON.parse(
    resultLine({
      archiveSha256: ARCHIVE.slice("sha256:".length),
      package: "release",
      product: { name: "@mnaimfaizy/agent-kit", version: "1.0.0" },
      expectedSha256: "1".repeat(64),
      approvalSha256: "2".repeat(64),
      verifierCommit: "3".repeat(40),
      consumerCommit: null,
      packageRoot: "/made-up",
    }),
  );
  const kit = { archive: `sha256:${line.archive.sha256}` };
  admit(check(), input("workflow", { kit }));
});

test("the verifier is asked about this release only", () => {
  const seen = [];
  const answers = admitting();
  const c = check(
    Object.fromEntries(QUESTIONS.map((q) => [q, (release) => (seen.push(release), answers[q])])),
  );
  admit(c, input());
  assert.equal(seen.length, 3);
  for (const release of seen) {
    assert.deepEqual(release, { version: CLI_VERSION });
    assert.ok(Object.isFrozen(release));
  }
});

test("row 15: the verifier answers none, for each question, and later ones go unasked", () => {
  QUESTIONS.forEach((question, i) => {
    const c = check(admitting("workflow", { [question]: { status: "none" } }));
    refused(c, input(), "preview-unqualified");
    assert.deepEqual(c.verifier.asked, QUESTIONS.slice(0, i + 1));
  });
});

test("row 15: the default verifier answers none", () => {
  refused(createReportingEligibility({ stage: PREVIEW }), input(), "preview-unqualified");
  refused(
    createReportingEligibility({ stage: PREVIEW }),
    input("orchestrate"),
    "preview-unqualified",
  );
});

test("row 16: an unverified, thrown or malformed answer, for each question", () => {
  const odd = [
    { status: "unverified" },
    { status: "verified" },
    { status: "Verified", record: records().qualification },
    { status: "verified", record: null },
    { status: "verified", record: "ok" },
    "verified",
    null,
    undefined,
    true,
    [],
    () => {
      throw new Error("verifier failed");
    },
  ];
  for (const [i, question] of QUESTIONS.entries()) {
    for (const answer of odd) {
      const c = check(admitting("workflow", { [question]: answer }));
      refused(c, input(), "proof-missing");
      assert.deepEqual(c.verifier.asked, QUESTIONS.slice(0, i + 1));
    }
  }
});

test("row 16: a verified record with a field missing or malformed", () => {
  const r = records();
  const drop = (record, key) =>
    Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
  const bad = {
    qualification: [
      drop(r.qualification, "tag"),
      drop(r.qualification, "commit"),
      { ...r.qualification, tag: CLI_VERSION },
      { ...r.qualification, tag: "vnext" },
      { ...r.qualification, tag: 1 },
      { ...r.qualification, commit: COMMIT.toUpperCase() },
      { ...r.qualification, commit: COMMIT.slice(2) },
    ],
    publication: [
      drop(r.publication, "digest"),
      drop(r.publication, "unexplained_difference"),
      { ...r.publication, digest: "d1".repeat(32) },
      { ...r.publication, unexplained_difference: "no" },
      { ...r.publication, unexplained_difference: 0 },
    ],
    session: [
      ...["source", "destination", "profile", "window", "facts"].map((k) => drop(r.session, k)),
      { ...r.session, window: { start: START } },
      { ...r.session, window: { end: END } },
      { ...r.session, window: { start: String(START), end: END } },
      { ...r.session, window: { start: START, end: Number.POSITIVE_INFINITY } },
      { ...r.session, window: [START, END] },
      { ...r.session, source: String(SOURCE) },
      { ...r.session, destination: { id: DESTINATION } },
      { ...r.session, profile: "cli" },
      { ...r.session, facts: { "publisher-isolation": true } },
      { ...r.session, facts: [{ id: "publisher-isolation", value: "yes" }] },
      { ...r.session, facts: [{ id: "publisher-isolation" }] },
      {
        ...r.session,
        facts: [
          { id: "publisher-isolation", value: true },
          { id: "publisher-isolation", value: true },
        ],
      },
    ],
  };
  for (const [question, list] of Object.entries(bad)) {
    for (const record of list) {
      refused(
        check(admitting("workflow", { [question]: verified(record) })),
        input(),
        "proof-missing",
      );
    }
  }
});

test("row 16: an answer that is not plain data", () => {
  const getter = { status: "verified" };
  Object.defineProperty(getter, "record", { get: () => records().qualification, enumerable: true });
  const proxy = new Proxy(verified(records().qualification), {});
  class Answer {
    status = "verified";
    record = records().qualification;
  }
  for (const answer of [getter, proxy, new Answer()]) {
    refused(check(admitting("workflow", { qualification: answer })), input(), "proof-missing");
  }
});

test("row 17: the Qualification record does not match the running Kit", () => {
  const cases = [
    [withRecord("workflow", "qualification", { tag: "v0.0.1" }), input()],
    [withRecord("workflow", "qualification", { tag: "v9.9.9-rc.1" }), input()],
    [withRecord("workflow", "qualification", { commit: "e".repeat(40) }), input()],
    [
      withRecord("workflow", "qualification", { commit: "e".repeat(40) }),
      input("workflow", { kit: { commit: COMMIT } }),
    ],
    [admitting(), input("workflow", { kit: {} })],
    [admitting(), input("workflow", { kit: { commit: "e".repeat(40), archive: ARCHIVE } })],
  ];
  for (const [answers, value] of cases) {
    const c = check(answers);
    refused(c, value, "qualification-mismatch");
    assert.deepEqual(c.verifier.asked, ["qualification"]);
  }
});

test("row 17: only the commit given, a differing Qualification commit refuses", () => {
  const c = check(admitting());
  admit(c, input("workflow", { kit: { archive: ARCHIVE } }));
  refused(
    check(withRecord("workflow", "qualification", { commit: "e".repeat(40) })),
    input("workflow", { kit: { commit: COMMIT } }),
    "qualification-mismatch",
  );
});

test("row 17: the Publication record does not match", () => {
  const otherDigest = `sha256:${"e".repeat(64)}`;
  const cases = [
    [withRecord("workflow", "publication", { digest: otherDigest }), input()],
    [
      withRecord("workflow", "publication", { digest: otherDigest }),
      input("workflow", { kit: { archive: ARCHIVE } }),
    ],
    [withRecord("workflow", "publication", { unexplained_difference: true }), input()],
    [
      withRecord("workflow", "publication", { unexplained_difference: true }),
      input("workflow", { kit: { commit: COMMIT } }),
    ],
    [admitting(), input("workflow", { kit: { commit: COMMIT, archive: otherDigest } })],
  ];
  for (const [answers, value] of cases) {
    const c = check(answers);
    refused(c, value, "qualification-mismatch");
    assert.deepEqual(c.verifier.asked, ["qualification", "publication"]);
  }
  admit(
    check(withRecord("workflow", "publication", { digest: otherDigest })),
    input("workflow", { kit: { commit: COMMIT } }),
  );
});

test("row 17: the session is for another source, destination or profile", () => {
  for (const over of [
    { source: OTHER },
    { destination: OTHER },
    { destination: SOURCE },
    { profile: "orchestrate" },
  ]) {
    const c = check(withRecord("workflow", "session", over));
    refused(c, input(), "qualification-mismatch");
    assert.deepEqual(c.verifier.asked, QUESTIONS);
  }
});

test("a session for one profile never admits a run of the other", () => {
  refused(check(admitting("workflow")), input("orchestrate"), "qualification-mismatch");
  refused(check(admitting("orchestrate")), input("workflow"), "qualification-mismatch");
});

test("a cli run is unsupported-profile whatever the verifier answers", () => {
  for (const profile of ["workflow", "orchestrate"]) {
    for (const answers of [
      admitting(profile),
      {},
      admitting(profile, { session: { status: "none" } }),
    ]) {
      const c = check(answers);
      refused(
        c,
        input(profile, { run: { ...input(profile).run, kind: "cli" } }),
        "unsupported-profile",
      );
      assert.deepEqual(c.verifier.asked, []);
    }
  }
});

test("row 18: the time is outside start <= time < end", () => {
  for (const now of [START - 1, END, END + 1, 0, Number.NaN, "1500000", undefined]) {
    refused(
      check(admitting(), () => now),
      input(),
      "qualification-stale",
    );
  }
  refused(
    check(admitting(), () => {
      throw new Error("no clock");
    }),
    input(),
    "qualification-stale",
  );
  admit(
    check(admitting(), () => START),
    input(),
  );
  admit(
    check(admitting(), () => END - 1),
    input(),
  );
  refused(
    check(withRecord("workflow", "session", { window: { start: END, end: START } })),
    input(),
    "qualification-stale",
  );
});

test("row 19: protection not true, at its level", () => {
  const facts = (value) =>
    INSPECTED.filter((id) => id !== "protection")
      .map((id) => ({ id, value: true }))
      .concat(value === undefined ? [] : [{ id: "protection", value }]);
  for (const value of [false, "unknown", undefined]) {
    const result = refused(
      check(),
      input("workflow", { facts: facts(value) }),
      "protection-missing",
    );
    assert.deepEqual(result.facts, {
      inspected: { protection: value ?? "unknown" },
      demonstrated: {},
    });
  }
  const session = {
    ...records().session,
    facts: [...records().session.facts, { id: "protection", value: true }],
  };
  refused(
    check(admitting("workflow", { session: verified(session) })),
    input("workflow", { facts: facts(undefined) }),
    "protection-missing",
  );
});

test("row 20: removing any one other required fact, or making it false or unknown", () => {
  for (const profile of ["workflow", "orchestrate"]) {
    for (const id of INSPECTED.filter((f) => f !== "protection")) {
      for (const value of [undefined, false, "unknown"]) {
        const facts = INSPECTED.filter((f) => f !== id)
          .map((f) => ({ id: f, value: true }))
          .concat(value === undefined ? [] : [{ id, value }]);
        const result = refused(
          check(admitting(profile)),
          input(profile, { facts }),
          "capability-missing",
        );
        assert.equal(result.facts.inspected[id], value ?? "unknown");
      }
    }
    for (const id of DEMONSTRATED[profile]) {
      for (const value of [undefined, false, "unknown"]) {
        const sessionFacts = DEMONSTRATED[profile]
          .filter((f) => f !== id)
          .map((f) => ({ id: f, value: true }))
          .concat(value === undefined ? [] : [{ id, value }]);
        const answers = withRecord(profile, "session", { facts: sessionFacts });
        const result = refused(check(answers), input(profile), "capability-missing");
        assert.equal(result.facts.demonstrated[id], value ?? "unknown");
      }
    }
  }
});

test("levels are not ordered: a fact meets a requirement only at its own level", () => {
  const inspectedInSession = INSPECTED.map((id) => ({ id, value: true }));
  const answers = withRecord("workflow", "session", {
    facts: [...records().session.facts, ...inspectedInSession],
  });
  refused(
    check(answers),
    input("workflow", { facts: [{ id: "protection", value: true }] }),
    "capability-missing",
  );
  for (const id of ALL_DEMONSTRATED) {
    refused(
      check(),
      input("workflow", { facts: [...input().facts, { id, value: true }] }),
      "input-invalid",
    );
  }
});

test("a demonstrated fact the profile does not need is ignored, and another fact in the session too", () => {
  const extra = [
    { id: "teardown-first", value: false },
    { id: "something-else", value: "unknown" },
  ];
  const answers = withRecord("workflow", "session", {
    facts: [...records().session.facts, ...extra],
  });
  const result = admit(check(answers), input());
  assert.deepEqual(
    Object.keys(result.facts.demonstrated).sort(),
    [...DEMONSTRATED.workflow].sort(),
  );
});

test("changing any one field of what admits gives the row that covers it", () => {
  const r = records();
  const revoked = policyText("workflow", {
    transfer_keys: { version: 1, keys: [keyOf("q", "revoked")] },
  });
  const changes = [
    [
      "no-active-key",
      { value: input("workflow", { policy: { state: "present", text: revoked } }) },
    ],
    ["interim-release", { stage: { kind: "preview", version: "0.0.0" } }],
    [
      "qualification-mismatch",
      { answers: withRecord("workflow", "qualification", { tag: "v0.0.0" }) },
    ],
    [
      "qualification-mismatch",
      { answers: withRecord("workflow", "qualification", { commit: "e".repeat(40) }) },
    ],
    [
      "qualification-mismatch",
      { answers: withRecord("workflow", "publication", { digest: `sha256:${"e".repeat(64)}` }) },
    ],
    [
      "qualification-mismatch",
      { answers: withRecord("workflow", "publication", { unexplained_difference: true }) },
    ],
    ["qualification-mismatch", { answers: withRecord("workflow", "session", { source: OTHER }) }],
    [
      "qualification-mismatch",
      { answers: withRecord("workflow", "session", { destination: OTHER }) },
    ],
    [
      "qualification-mismatch",
      { answers: withRecord("workflow", "session", { profile: "orchestrate" }) },
    ],
    [
      "qualification-stale",
      { answers: withRecord("workflow", "session", { window: { start: NOW + 1, end: END } }) },
    ],
    [
      "qualification-stale",
      { answers: withRecord("workflow", "session", { window: { start: START, end: NOW } }) },
    ],
    ["qualification-stale", { now: END }],
    [
      "qualification-mismatch",
      { value: input("workflow", { kit: { commit: "e".repeat(40), archive: ARCHIVE } }) },
    ],
    [
      "qualification-mismatch",
      {
        value: input("workflow", { kit: { commit: COMMIT, archive: `sha256:${"e".repeat(64)}` } }),
      },
    ],
    ["proof-missing", { answers: withRecord("workflow", "session", { window: { start: START } }) }],
    [
      "proof-missing",
      { answers: admitting("workflow", { publication: { status: "unverified" } }) },
    ],
  ];
  assert.ok(r.session);
  for (const [
    reason,
    { stage = PREVIEW, answers = admitting(), now = NOW, value = input() },
  ] of changes) {
    const c = createReportingEligibility({
      stage,
      verifier: fakeVerifier(answers),
      now: () => now,
    });
    refused(c, value, reason);
  }
});

test("silent fallback: removing any one input rows 5 to 20 read leaves the result refused", () => {
  const base = input();
  admit(check(), base);
  const removals = [];
  for (const part of ["run", "kit", "facts"]) {
    const { [part]: _gone, ...rest } = base;
    removals.push(rest);
  }
  for (const key of Object.keys(base.run)) {
    const { [key]: _gone, ...run } = base.run;
    removals.push({ ...base, run });
  }
  removals.push({ ...base, kit: {} });
  for (const id of INSPECTED)
    removals.push({ ...base, facts: base.facts.filter((f) => f.id !== id) });
  for (const key of ["destination", "source", "profile", "transfer_keys"]) {
    const doc = JSON.parse(base.policy.text);
    delete doc[key];
    removals.push({ ...base, policy: { state: "present", text: JSON.stringify(doc) } });
  }
  for (const value of removals) {
    const result = check().guarded(value, () => assert.fail("started"));
    assert.equal(result.result.outcome, "refused");
  }
  for (const question of QUESTIONS) {
    for (const key of Object.keys(records()[question])) {
      const { [key]: _gone, ...record } = records()[question];
      refused(
        check(admitting("workflow", { [question]: verified(record) })),
        base,
        "proof-missing",
      );
    }
    refused(check(admitting("workflow", { [question]: undefined })), base, "proof-missing");
  }
});

test("a valid confidential policy never gives not-in-force, in any stage", () => {
  const stages = [{ kind: "dormant" }, PREVIEW, { kind: "preview", version: "0.0.0" }];
  const answerSets = [admitting(), {}, admitting("workflow", { session: { status: "none" } })];
  const values = [
    input(),
    input("workflow", { facts: [] }),
    input("workflow", { kit: {} }),
    input("workflow", { run: { ...input().run, email: true } }),
    input("workflow", { run: { ...input().run, kind: "cli" } }),
    input("workflow", { run: { ...input().run, source: OTHER } }),
    input("workflow", { run: null }),
    input("workflow", {
      policy: {
        state: "present",
        text: policyText("workflow", { transfer_keys: { version: 1, keys: [] } }),
      },
    }),
  ];
  for (const stage of stages) {
    for (const answers of answerSets) {
      for (const value of values) {
        const c = createReportingEligibility({
          stage,
          verifier: fakeVerifier(answers),
          now: () => NOW,
        });
        assert.notEqual(c.reportingEligibility(value).outcome, "not-in-force");
      }
    }
  }
});
