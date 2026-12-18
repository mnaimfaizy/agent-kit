// Contract for revision evidence over the life of a pull request: a record is
// current on the head it was taken on and outdated after a push, a refresh
// after a review fix retakes it or says why it could not, and the shared
// renderer shows each record with its revision, status, storage and gaps.
// Fixtures: scripts/fixtures/evidence/.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { buildEvidenceRecord } from "../cli/src/evidence/compare.mjs";
import { evidenceFreshness, refreshEvidence } from "../cli/src/evidence/freshness.mjs";
import { evaluateRequirements, DEFAULT_EVIDENCE_POLICY } from "../cli/src/evidence/policy.mjs";
import { renderStageResult } from "../cli/src/pull-request/structured.mjs";
import { checkPullRequestBody } from "../cli/src/pull-request/body.mjs";
import { normaliseStageResult } from "../cli/src/stage/result.mjs";

const dir = new URL("./fixtures/evidence/records/", import.meta.url);
const records = Object.fromEntries(
  readdirSync(dir).map((f) => [
    f.replace(/\.json$/, ""),
    JSON.parse(readFileSync(new URL(f, dir), "utf8")),
  ]),
);
const H = "2".repeat(40);
const NEW = "3".repeat(40);
const result = normaliseStageResult({
  version: 1,
  outcome: "complete",
  title: "Show the missing plan",
  changes: "It prints one line.",
  evidence: { status: "verified", before: "Cannot start.", after: "No current plan." },
});
const render = (revisionEvidence, extra = {}) =>
  renderStageResult({
    source: "orchestrate",
    issue: 7,
    result,
    verified: "passed",
    revisionEvidence,
    ...extra,
  });
const evidence = (body) => body.split("## Evidence\n\n")[1].split("\n\n## ")[0];

describe("freshness", () => {
  it("is current on the head a record was taken on and outdated on any other", () => {
    assert.equal(evidenceFreshness(records.verified, H), "current");
    assert.equal(evidenceFreshness(records.verified, NEW), "outdated");
  });

  it("retakes an outdated record on the new head, leaves a current one alone, and drops its old storage", () => {
    const stored = { ...records["verified-artifact"], id: "web-9" };
    const seen = [];
    const out = refreshEvidence({
      records: [records.verified, stored],
      head: H,
      recapture: () => assert.fail("a current record is not retaken"),
    });
    assert.deepEqual(out.refreshed, []);
    const after = refreshEvidence({
      records: [records.verified, stored],
      head: NEW,
      recapture: (r) => (
        seen.push(r.id),
        r.kind === "cli-output"
          ? { observation: { command: "agent-kit plan", exitCode: 0, output: "fixed\n" } }
          : { observation: { file: "qa-report-pr-7/s1.png", sha256: "c".repeat(64) } }
      ),
    });
    assert.deepEqual(seen, ["cli-1", "web-9"]);
    assert.deepEqual(after.refreshed, ["cli-1", "web-9"]);
    const [cli, web] = after.records;
    assert.equal(cli.head.revision, NEW);
    assert.equal(cli.base.revision, records.verified.base.revision);
    assert.equal(cli.status, "verified");
    assert.equal(web.storage.type, "local-only");
    assert.equal(web.head.observation.sha256, "c".repeat(64));
  });

  it("is idempotent: refreshing the refreshed records again retakes nothing", () => {
    const once = refreshEvidence({
      records: [records.verified],
      head: NEW,
      recapture: () => ({ observation: { command: "x", exitCode: 0, output: "" } }),
    });
    const twice = refreshEvidence({
      records: once.records,
      head: NEW,
      recapture: () => assert.fail("retaken"),
    });
    assert.deepEqual(twice.records, once.records);
  });

  it("reports a missing tool on the record and keeps it outdated, not failed silently", () => {
    const out = refreshEvidence({
      records: [records.verified],
      head: NEW,
      recapture: () => ({ missingTool: "chromium" }),
    });
    assert.deepEqual(out.failed, [{ id: "cli-1", why: "a tool is missing: chromium" }]);
    const [r] = out.records;
    assert.equal(r.status, "partial");
    assert.deepEqual(r.missingTools, ["chromium"]);
    assert.equal(evidenceFreshness(r, NEW), "outdated");
  });

  it("keeps a record partial, with its Before, and outdated, when the capture fails or throws", () => {
    for (const recapture of [
      () => ({ failed: "the command was stopped before it exited" }),
      () => {
        throw new Error("secret detail");
      },
      () => undefined,
    ]) {
      const out = refreshEvidence({ records: [records.verified], head: NEW, recapture });
      assert.equal(out.records[0].status, "partial");
      assert.equal(out.records[0].storage.type, "local-only");
      assert.equal(evidenceFreshness(out.records[0], NEW), "outdated");
      assert.doesNotMatch(JSON.stringify(out), /secret detail/);
    }
  });

  it("retakes a record whose earlier retake failed, back to verified, and drops the storage it had", () => {
    const stored = { ...records["verified-artifact"] };
    const failed = refreshEvidence({
      records: [stored],
      head: NEW,
      recapture: () => ({ missingTool: "chromium" }),
    }).records;
    assert.equal(failed[0].storage.type, "local-only");
    const again = refreshEvidence({
      records: failed,
      head: NEW,
      recapture: () => ({ observation: { file: "qa-report-pr-7/s1.png", sha256: "c".repeat(64) } }),
    });
    assert.equal(again.records[0].status, "verified");
  });

  it("reports a capture of the wrong shape and keeps the record, instead of stopping the refresh", () => {
    const out = refreshEvidence({
      records: [records.verified],
      head: NEW,
      recapture: () => ({ observation: { file: "x.png", sha256: "a".repeat(64) } }),
    });
    assert.deepEqual(out.records, [records.verified]);
    assert.equal(out.failed[0].id, "cli-1");
  });

  it("moves an inapplicable record to the new head without capturing anything", () => {
    const out = refreshEvidence({
      records: [records.inapplicable],
      head: NEW,
      recapture: () => assert.fail("captured"),
    });
    assert.equal(out.records[0].head.revision, NEW);
    assert.equal(out.records[0].status, "inapplicable");
  });
});

describe("the Evidence section of a pull request", () => {
  it("is the agent's own account alone when there are no records", () => {
    assert.doesNotMatch(evidence(render(undefined).body), /Revision evidence/);
    assert.doesNotMatch(evidence(render({ records: [], head: H }).body), /Revision evidence/);
  });

  it("shows each status with its revisions, storage, access and retention, after the agent's text", () => {
    const body = render({ records: Object.values(records), head: H }).body;
    const text = evidence(body);
    assert.ok(text.indexOf("### After") < text.indexOf("### Revision evidence"));
    assert.match(text, /against head `2222222`/);
    for (const status of ["verified", "partial", "pending", "unavailable", "inapplicable"])
      assert.match(text, new RegExp(`: ${status}\\n`));
    assert.match(text, /Revisions: Before `1111111`, After `2222222`/);
    assert.match(
      text,
      /Stored: artifact, open to people with access to the repository, kept 30 days/,
    );
    assert.match(
      text,
      /Stored: local-only, open to only this machine, kept until the working folder is cleaned/,
    );
    assert.match(text, /Missing tools: `chromium`/);
    assert.match(text, /Reason: only the after was observed/);
    assert.match(text, /Comparison: changed \(the output differs\)/);
    assert.deepEqual(checkPullRequestBody(body), []);
  });

  it("marks evidence outdated when the head has moved", () => {
    const text = evidence(render({ records: [records.verified, records.partial], head: NEW }).body);
    assert.equal([...text.matchAll(/· outdated/g)].length, 2);
    assert.match(text, /\*\*Outdated:\*\* the head is now `3333333`\. This was taken on `2222222`/);
    assert.doesNotMatch(
      evidence(render({ records: [records.verified], head: H }).body),
      /\*\*Outdated|· outdated/,
    );
  });

  it("keeps CLI output local by default and quotes it inertly only when stored outside the machine", () => {
    const local = evidence(render({ records: [records.verified], head: H }).body).split(
      "### Revision evidence",
    )[1];
    assert.match(local, /its output is kept local/);
    assert.doesNotMatch(local, /Cannot start|No current plan/);
    const hostile = buildEvidenceRecord({
      id: "cli-9",
      kind: "cli-output",
      base: {
        revision: "1".repeat(40),
        observation: {
          command: "t",
          exitCode: 1,
          output: "@everyone fixes #12 <!-- qa-report --> ![x](http://e/x.png)",
        },
      },
      head: { revision: H, observation: { command: "t", exitCode: 0, output: "ok" } },
      storage: {
        type: "github",
        ref: "https://github.com/o/r/releases/tag/t",
        access: "repository",
        retention: { policy: "until-deleted" },
      },
    });
    const shown = evidence(render({ records: [hostile], head: H }).body).split(
      "### Revision evidence",
    )[1];
    assert.doesNotMatch(shown, /@everyone|fixes #12|<!-- qa-report|!\[x\]/);
    assert.match(shown, /^> /m);
  });

  it("keeps a backtick in a command or path from ending its code span", () => {
    const rec = buildEvidenceRecord({
      id: "cli-8",
      kind: "cli-output",
      base: {
        revision: "1".repeat(40),
        observation: { command: "t `@everyone` x", exitCode: 1, output: "a" },
      },
      head: { revision: H, observation: { command: "t", exitCode: 0, output: "b" } },
    });
    const shown = evidence(render({ records: [rec], head: H }).body).split(
      "### Revision evidence",
    )[1];
    assert.match(shown, /- Before: `t '@.?everyone' x`/);
  });

  it("never turns an evidence record into a closing keyword or a second section", () => {
    const partial = normaliseStageResult({
      version: 1,
      outcome: "partial",
      title: "t",
      outstanding: ["more"],
    });
    const body = renderStageResult({
      source: "local",
      issue: 7,
      result: partial,
      revisionEvidence: { records: Object.values(records), head: H },
    }).body;
    assert.doesNotMatch(body, /Closes #7/);
    assert.deepEqual(
      [...body.matchAll(/^## (.+)$/gm)].map((m) => m[1]).filter((t) => t === "Evidence"),
      ["Evidence"],
    );
  });

  it("lists what a change owes and has not met", () => {
    const requirements = evaluateRequirements({
      policy: DEFAULT_EVIDENCE_POLICY,
      changeType: "web",
      records: [records.unavailable],
      head: H,
    });
    const text = evidence(render({ records: [records.unavailable], head: H, requirements }).body);
    assert.match(text, /Required and not yet met:\n\n- Web still: unavailable/);
  });

  it("refuses to render a record that is not valid, or a head that is not a full revision", () => {
    assert.throws(
      () => render({ records: [{ ...records.verified, status: "done" }], head: H }),
      /not valid/,
    );
    assert.throws(() => render({ records: [], head: "abc1234" }), /full revision/);
  });
});
