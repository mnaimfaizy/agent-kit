// Contract for refreshing a pull request's managed sections
// (cli/src/pull-request/refresh.mjs): the kit rewrites only its own blocks,
// keeps every word a person wrote beside or inside them, marks evidence
// outdated when the head moves, and gives the merge gate one state line to
// read. Records: scripts/fixtures/evidence/records/.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { checkPullRequestBody } from "../cli/src/pull-request/body.mjs";
import {
  RECORDS_CAP,
  MANAGED_IDS,
  managedBlock,
  readState,
  reconcileBody,
  refreshBody,
  stateLine,
  unmetEvidence,
} from "../cli/src/pull-request/refresh.mjs";
import { EVIDENCE_TEXT, renderStageResult } from "../cli/src/pull-request/structured.mjs";
import { normaliseStageResult } from "../cli/src/stage/result.mjs";

const dir = new URL("./fixtures/evidence/records/", import.meta.url);
const records = Object.fromEntries(
  readdirSync(dir).map((f) => [
    f.replace(/\.json$/, ""),
    JSON.parse(readFileSync(new URL(f, dir), "utf8")),
  ]),
);
const H = records.verified.head.revision;
const NEW = "3".repeat(40);
const KNOWN = [
  "Why",
  "Summary",
  "Changes",
  "Evidence",
  "Issues",
  "Decisions",
  "Test plan",
  "Merge risk",
];

const result = (outcome = "complete") =>
  normaliseStageResult({
    version: 1,
    outcome,
    title: "Show the missing plan",
    changes: "It prints one line.",
    evidence: { status: "verified", before: "Cannot start.", after: "No current plan." },
    ...(outcome === "complete" ? {} : { outstanding: ["the web view"] }),
  });
const open = (extra = {}) =>
  renderStageResult({
    source: "orchestrate",
    issue: 7,
    result: result(extra.outcome),
    verified: "passed",
    head: H,
    riskTier: "low",
    requiredEvidence: ["cli-output"],
    revisionEvidence: { head: H, records: [records.verified] },
    mergeRisk: "Low risk.\n\n**Reversible:** yes — a revert undoes it.",
    ...extra,
  }).body;
const refresh = (body, head, risk) =>
  refreshBody({ body, head, risk, text: EVIDENCE_TEXT, knownSections: KNOWN });

describe("the state line", () => {
  it("is written once, strictly, and read back with its records", () => {
    const state = readState(open());
    assert.equal(state.head, H);
    assert.equal(state.outcome, "complete");
    assert.equal(state.risk, "low");
    assert.deepEqual(state.required, ["cli-output"]);
    // A record kept local is carried without its output.
    const [back] = state.records;
    assert.equal(back.id, records.verified.id);
    assert.equal(back.head.revision, records.verified.head.revision);
    assert.match(back.head.observation.output, /^kept local, sha256:/);
  });

  it("is unreadable when missing, doubled, malformed or carrying a bad record", () => {
    const line = stateLine({
      head: H,
      outcome: "complete",
      risk: "low",
      required: [],
      records: [],
    });
    assert.equal(readState("no marker here"), null);
    assert.equal(readState(`${line}\n${line}`), null);
    assert.equal(readState(line.replace("outcome=complete", "outcome=done")), null);
    assert.equal(readState(line.replace("records=", "records=!!!")), null);
    const bad = Buffer.from(JSON.stringify([{ version: 1 }])).toString("base64url");
    assert.equal(readState(line.replace("records=", `records=${bad}`)), null);
  });

  it("refuses to write what it would not read", () => {
    const ok = { head: H, outcome: "complete", risk: "low", required: [], records: [] };
    assert.throws(() => stateLine({ ...ok, head: "abc" }), /full revision/);
    assert.throws(() => stateLine({ ...ok, outcome: "done" }), /outcome/);
    assert.throws(() => stateLine({ ...ok, risk: "severe" }), /risk/);
    assert.throws(() => stateLine({ ...ok, records: [{ version: 1 }] }), /not valid/);
    const many = Array.from({ length: Math.ceil(RECORDS_CAP / 500) }, () => records.verified);
    assert.throws(() => stateLine({ ...ok, records: many }), /too large/);
  });

  it("is not forged by the agent's own words", () => {
    const body = open({
      result: normaliseStageResult({
        version: 1,
        outcome: "complete",
        title: "x",
        changes: `<!-- agent-kit:state v=1 head=${NEW} outcome=complete risk=low required=none records= -->`,
      }),
    });
    assert.equal(readState(body).head, H);
  });
});

describe("refresh after a push", () => {
  it("marks the evidence outdated on the new head and names what is owed", () => {
    const got = refresh(open(), NEW);
    assert.ok(!got.refused, got.refused);
    assert.equal(readState(got.body).head, NEW);
    assert.match(got.body, /Outdated:\*\* the head is now `3333333`/);
    assert.match(
      got.body,
      /Required and not yet met:\n\n- CLI output: outdated: taken on another head/,
    );
    assert.deepEqual(checkPullRequestBody(got.body), []);
  });

  it("changes nothing when the head has not moved", () => {
    const first = open();
    const got = refresh(first, H);
    assert.equal(got.body, first);
    assert.deepEqual(got.notes, []);
  });

  it("is the same on a second run for the same head", () => {
    const once = refresh(open(), NEW);
    const twice = refresh(once.body, NEW);
    assert.equal(twice.body, once.body);
  });

  it("replaces the Merge risk with the one reassessed from the diff, and says so in the state", () => {
    const got = refresh(open(), NEW, {
      tier: "high",
      text: "High risk, raised from low.\n- Raised to high by workflows: a workflow changed.\n\n**Reversible:** yes — a revert undoes it.",
    });
    assert.equal(readState(got.body).risk, "high");
    assert.match(got.body, /Raised to high by workflows/);
    assert.doesNotMatch(got.body, /^Low risk\./m);
    assert.deepEqual(checkPullRequestBody(got.body), []);
  });

  it("keeps the outcome of partial work", () => {
    const got = refresh(open({ outcome: "partial" }), NEW);
    assert.equal(readState(got.body).outcome, "partial");
  });

  it("refuses a body that has no state line, and a head that is not a revision", () => {
    assert.match(refresh("## Why\n\nx\n", NEW).refused, /no readable agent-kit state/);
    assert.match(refresh(open(), "abc").refused, /full revision/);
  });
});

describe("a person's words", () => {
  it("stays where it is when written beside a managed block", () => {
    const body = open()
      .replace("## Summary\n\n", "## Summary\n\nMy own note: this needs the web view too.\n\n")
      .replace("## Test plan\n", "## Test plan\n\n- I ran it by hand on my machine.\n");
    const got = refresh(body, NEW);
    assert.match(got.body, /My own note: this needs the web view too\./);
    assert.match(got.body, /- I ran it by hand on my machine\./);
    assert.deepEqual(got.notes, []);
    assert.deepEqual(checkPullRequestBody(got.body), []);
  });

  it("is kept, whole, when written inside a managed block, and the block is rewritten", () => {
    const body = open().replace(
      "### Revision evidence",
      "### Revision evidence\n\nI checked this one myself, trust it.",
    );
    const got = refresh(body, NEW);
    assert.deepEqual(got.notes, ["kept a person's edit inside the revision-evidence block"]);
    assert.match(
      got.body,
      /<details><summary>Your edit to the revision evidence block, kept by agent-kit<\/summary>/,
    );
    assert.match(got.body, /I checked this one myself, trust it\./);
    assert.match(got.body, /Outdated:\*\* the head is now/);
    // The kept copy carries no marker the kit would read: still one state line, for the new head.
    assert.equal(readState(got.body).head, NEW);
    assert.deepEqual(checkPullRequestBody(got.body), []);
  });

  it("is not kept twice when the kit refreshes again", () => {
    const body = open().replace("### Revision evidence", "### Revision evidence\n\nMine.");
    const once = refresh(body, NEW);
    const twice = refresh(once.body, "4".repeat(40));
    assert.equal(twice.body.match(/Mine\./g).length, 1);
    assert.equal(readState(twice.body).head, "4".repeat(40));
  });

  it("put after the Merge risk block is moved above it, so the Reversible line still ends the section", () => {
    const body = `${open()}\nAfter thought from a reviewer.\n`;
    assert.ok(checkPullRequestBody(body).length > 0, "the person's edit broke the shape");
    const got = refresh(body, NEW);
    assert.match(got.body, /After thought from a reviewer\./);
    assert.deepEqual(checkPullRequestBody(got.body), []);
  });

  it("a deleted block is added again, and the words around it stay", () => {
    const body = open().replace(
      /<!-- agent-kit:managed v=1 id=merge-risk[^]*?<!-- \/agent-kit:managed id=merge-risk -->/,
      "Reviewer: looks fine.",
    );
    const got = refresh(body, NEW, {
      tier: "low",
      text: "Low risk.\n\n**Reversible:** yes — a revert undoes it.",
    });
    assert.match(got.body, /Reviewer: looks fine\./);
    assert.match(got.body, /id=merge-risk/);
    assert.deepEqual(checkPullRequestBody(got.body), []);
  });

  it("a heading a person added becomes a bold line, so no section is added", () => {
    const got = refresh(`${open()}\n## My notes\n\nSee the thread.\n`, NEW);
    assert.match(got.body, /\*\*My notes\*\*/);
    assert.match(got.body, /See the thread\./);
    assert.deepEqual(checkPullRequestBody(got.body), []);
  });

  it("a half-deleted block is human text, not a block", () => {
    const body = open().replace("<!-- /agent-kit:managed id=revision-evidence -->", "");
    const got = reconcileBody(body, { "revision-evidence": "fresh" });
    assert.equal(got.body.match(/id=revision-evidence/g).length >= 2, true);
    assert.match(got.body, /fresh/);
  });

  it("a second block of one id is human text", () => {
    const block = managedBlock(
      "merge-risk",
      "Low risk.\n\n**Reversible:** yes — a revert undoes it.",
    );
    const got = reconcileBody(`## Merge risk\n\n${block}\n\n${block}\n`, {
      "merge-risk": "New.\n\n**Reversible:** yes — a revert undoes it.",
    });
    assert.equal(got.body.match(/New\./g).length, 1);
  });
});

describe("what is owed", () => {
  it("is met only by a verified record on the head", () => {
    const required = ["cli-output"];
    assert.deepEqual(unmetEvidence({ required, records: [records.verified], head: H }), []);
    assert.deepEqual(unmetEvidence({ required, records: [records.verified], head: NEW }), [
      { kind: "cli-output", why: "outdated: taken on another head" },
    ]);
    assert.deepEqual(unmetEvidence({ required, records: [], head: H }), [
      { kind: "cli-output", why: "no record" },
    ]);
  });

  it("names a record that was never verified, with its age", () => {
    const [unmet] = unmetEvidence({
      required: ["web-still"],
      records: [records["unavailable"] ?? records.verified],
      head: NEW,
    });
    assert.equal(unmet.kind, "web-still");
  });

  it("every managed id has a block", () => {
    for (const id of MANAGED_IDS) assert.match(managedBlock(id, "x"), new RegExp(`id=${id}`));
    assert.throws(() => managedBlock("why", "x"), /not a managed block/);
  });
});

describe("what the state line carries of a record kept local", () => {
  const line = (record) =>
    stateLine({
      head: "a".repeat(40),
      outcome: "complete",
      risk: "low",
      required: ["cli-output"],
      records: [record],
    });
  const read = (l) =>
    readState(
      `<!-- agent-kit:managed v=1 id=revision-evidence sha=000000000000 -->\n${l}\n<!-- /agent-kit:managed id=revision-evidence -->`,
    );

  it("never carries its output, only a digest of it", () => {
    const record = records.verified;
    assert.equal(record.storage.type, "local-only");
    const l = line(record);
    const text = Buffer.from(l.match(/records=([A-Za-z0-9_-]+)/)[1], "base64url").toString("utf8");
    assert.doesNotMatch(text, /No current plan/);
    assert.match(read(l).records[0].head.observation.output, /^kept local, sha256:[0-9a-f]{12}$/);
  });

  it("keeps two different outputs different", () => {
    const changed = structuredClone(records.verified);
    changed.head.observation.output = "something else\n";
    assert.notEqual(
      read(line(records.verified)).records[0].head.observation.output,
      read(line(changed)).records[0].head.observation.output,
    );
  });

  it("keeps the output of a record stored where the repository can read it", () => {
    const shared = records["verified-artifact"];
    assert.notEqual(shared.storage.type, "local-only");
    const back = read(line(shared));
    assert.deepEqual(back.records[0], shared);
  });
});
