// Contract for where evidence is kept (cli/src/evidence/policy.mjs and
// storage.mjs): the policy fails closed to local-only, and nothing leaves the
// machine unless Manual QA's own upload check (`evidenceUpload` in the
// manual-qa skill) accepted every file. The suite runs that real check, so the
// two can never disagree.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_EVIDENCE_POLICY,
  evaluateRequirements,
  parseEvidencePolicy,
} from "../cli/src/evidence/policy.mjs";
import { decideStorage } from "../cli/src/evidence/storage.mjs";
import { evidenceUpload, readReport } from "../skills/manual-qa/report.mjs";

const HEAD = "2".repeat(40);
const ROWS = [
  "| S1: An admin invites a new member | PASS | `qa-report-pr-57/s1-storyboard.png` `qa-report-pr-57/s1.png` `qa-report-pr-57/s1-before.png` | invite sent |",
];
const REPORT = [
  "# QA Report: Members can be invited by email",
  "",
  "**QA passed**",
  "",
  `- **Plan:** \`tmp/qa/qa-plan-pr-57.md\`, subject #42, pull request #57, head \`${HEAD}\``,
  "- **Build check:** verified by `gh`",
  "- **Run:** `stack`, `web`, driven by the built-in browser, on 2026-11-10 10:00",
  "- **Accounts:** admin",
  "- **Teardown:** `down` run; nothing else started",
  "",
  "## Results",
  "",
  "| Scenario | Result | Evidence | Notes |",
  "| -------- | ------ | -------- | ----- |",
  ...ROWS,
  "",
  "## Follow-ups",
  "",
  "None.",
  "",
  "## Execution record",
  "",
  "- S1: PASS",
  "",
].join("\n");
const check = (picks, more = {}) =>
  evidenceUpload({
    upload: "gh-release:qa-artifacts",
    report: readReport(REPORT).report,
    picks,
    exists: () => true,
    read: () => "",
    visibility: "PRIVATE",
    release: "missing",
    github: "o/r",
    ...more,
  });
const f = (n) => `qa-report-pr-57/${n}`;
const REF = "https://github.com/o/r/releases/tag/qa-artifacts";
const policyOf = (value) => parseEvidencePolicy(value).policy;

describe("the evidence policy", () => {
  it("defaults to local-only with the built-in requirements when the Consumer set nothing", () => {
    assert.deepEqual(parseEvidencePolicy(undefined), {
      policy: DEFAULT_EVIDENCE_POLICY,
      problems: [],
    });
    assert.deepEqual(DEFAULT_EVIDENCE_POLICY.require.web, ["web-still"]);
  });

  it("falls back to local-only, and says why, for a value it cannot trust", () => {
    for (const value of [
      null,
      3,
      [],
      "github",
      { storage: "ftp" },
      { storage: "artifact" },
      { storage: "artifact", artifact: { retention_days: 0 } },
      { storage: "artifact", artifact: { retention_days: 91 } },
      { storage: "consumer" },
      {
        storage: "consumer",
        consumer: { hosts: ["Bad Host"], access: "public", retention_days: 5 },
      },
      {
        storage: "consumer",
        consumer: { hosts: ["s.example"], access: "this-machine", retention_days: 5 },
      },
    ]) {
      const { policy, problems } = parseEvidencePolicy(value);
      assert.equal(policy.storage, "local-only", JSON.stringify(value));
      assert.ok(problems.length, JSON.stringify(value));
    }
  });

  it("reads a Consumer's storage and requirements", () => {
    const { policy, problems } = parseEvidencePolicy({
      storage: "consumer",
      consumer: { hosts: ["files.example.com"], access: "organization", retention_days: 14 },
      require: { cli: ["cli-output", "web-still"], docs: [] },
    });
    assert.deepEqual(problems, []);
    assert.equal(policy.storage, "consumer");
    assert.deepEqual(policy.require.cli, ["cli-output", "web-still"]);
    assert.deepEqual(policy.require.web, ["web-still"]);
  });

  it("refuses an unknown key, change type or kind, and keeps the defaults for it", () => {
    const { policy, problems } = parseEvidencePolicy({
      merge: "auto",
      require: { robot: ["cli-output"], web: ["video"], cli: "cli-output" },
    });
    assert.equal(problems.length, 4);
    assert.deepEqual(policy.require, DEFAULT_EVIDENCE_POLICY.require);
  });
});

describe("what a change owes", () => {
  const rec = (kind, status, head = HEAD) => ({ kind, status, head: { revision: head } });
  const ask = (changeType, records, policy = DEFAULT_EVIDENCE_POLICY) =>
    evaluateRequirements({ policy, changeType, records, head: HEAD });

  it("is satisfied by a verified record of each required kind on the current head", () => {
    assert.deepEqual(ask("cli", [rec("cli-output", "verified")]), {
      required: ["cli-output"],
      unmet: [],
      satisfied: true,
    });
    assert.equal(ask("docs", []).satisfied, true);
  });

  it("names what is unmet and why: missing, pending, partial, unavailable, inapplicable or outdated", () => {
    assert.deepEqual(ask("web", []).unmet, [{ kind: "web-still", why: "no record" }]);
    for (const status of ["pending", "partial", "unavailable", "inapplicable"])
      assert.deepEqual(ask("web", [rec("web-still", status)]).unmet, [
        { kind: "web-still", why: status },
      ]);
    assert.deepEqual(ask("web", [rec("web-still", "verified", "3".repeat(40))]).unmet, [
      { kind: "web-still", why: "outdated: taken on another head" },
    ]);
  });

  it("follows the Consumer's own requirements", () => {
    const policy = policyOf({ require: { cli: ["cli-output", "web-still"] } });
    assert.deepEqual(ask("cli", [rec("cli-output", "verified")], policy).unmet, [
      { kind: "web-still", why: "no record" },
    ]);
  });
});

describe("storage", () => {
  const policy = (value) => policyOf(value);

  it("keeps everything local under the default policy, asking nothing of the check", () => {
    const got = decideStorage({
      policy: DEFAULT_EVIDENCE_POLICY,
      files: [f("s1-storyboard.png")],
      verdict: null,
    });
    assert.deepEqual(got.storage, {
      type: "local-only",
      access: "this-machine",
      retention: { policy: "working-folder" },
    });
    assert.deepEqual(got.refused, []);
  });

  it("stores in approved GitHub when the upload check accepted the Storyboard", () => {
    const verdict = check([f("s1-storyboard.png")]);
    assert.equal(verdict.accepted.length, 1);
    const got = decideStorage({
      policy: policy({ storage: "github" }),
      files: [f("s1-storyboard.png")],
      verdict,
      ref: REF,
      visibility: "PRIVATE",
    });
    assert.deepEqual(got.storage, {
      type: "github",
      ref: REF,
      access: "repository",
      retention: { policy: "until-deleted" },
    });
  });

  it("says who can open it from the repository's visibility, public when unknown", () => {
    const verdict = check([f("s1-storyboard.png")]);
    const access = (visibility) =>
      decideStorage({
        policy: policy({ storage: "github" }),
        files: [f("s1-storyboard.png")],
        verdict,
        ref: REF,
        visibility,
      }).storage.access;
    assert.deepEqual(
      [access("INTERNAL"), access("PUBLIC"), access(null), access("weird")],
      ["organization", "public", "public", "public"],
    );
  });

  it("keeps a lone Before still local: Manual QA never uploads one", () => {
    const files = [f("s1-before.png"), f("s1.png")];
    const verdict = check(files);
    assert.equal(verdict.accepted.length, 0);
    const got = decideStorage({ policy: policy({ storage: "github" }), files, verdict, ref: REF });
    assert.equal(got.storage.type, "local-only");
    assert.deepEqual(
      got.refused.map((r) => r.file),
      files,
    );
    assert.match(got.refused[0].why, /Before|Storyboard/);
  });

  it("stores all of a record or none: one refused file keeps the others local too", () => {
    const files = [f("s1-storyboard.png"), f("s1-before.png")];
    const got = decideStorage({
      policy: policy({ storage: "github" }),
      files,
      verdict: check(files),
      ref: REF,
    });
    assert.equal(got.storage.type, "local-only");
    assert.deepEqual(
      got.refused.map((r) => r.file),
      [f("s1-before.png")],
    );
  });

  it("keeps a file local when uploads are off (`run.evidence.upload` is none)", () => {
    const verdict = check([f("s1-storyboard.png")], { upload: "none" });
    const got = decideStorage({
      policy: policy({ storage: "github" }),
      files: [f("s1-storyboard.png")],
      verdict,
      ref: REF,
    });
    assert.equal(got.storage.type, "local-only");
    assert.match(got.refused[0].why, /none/);
  });

  it("keeps a file local when the release is not a prerelease", () => {
    const verdict = check([f("s1-storyboard.png")], { release: "release" });
    assert.equal(
      decideStorage({
        policy: policy({ storage: "github" }),
        files: [f("s1-storyboard.png")],
        verdict,
        ref: REF,
      }).storage.type,
      "local-only",
    );
  });

  it("stays local when no check ran, nothing was picked, or the location is no https URL", () => {
    const p = policy({ storage: "github" });
    const verdict = check([f("s1-storyboard.png")]);
    assert.match(
      decideStorage({ policy: p, files: [f("s1-storyboard.png")], verdict: null }).refused[0].why,
      /no upload check/,
    );
    assert.match(decideStorage({ policy: p, files: [], verdict }).refused[0].why, /no file/);
    for (const ref of [
      null,
      "",
      "not a url",
      "http://github.com/x",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ])
      assert.equal(
        decideStorage({ policy: p, files: [f("s1-storyboard.png")], verdict, ref }).storage.type,
        "local-only",
        String(ref),
      );
  });

  it("keeps a record local when the location is a URL the record cannot hold", () => {
    const files = [f("s1-storyboard.png")];
    const verdict = check(files);
    for (const ref of ["https://h.example/a|b", `https://h.example/${"a".repeat(600)}`]) {
      const got = decideStorage({ policy: policy({ storage: "github" }), files, verdict, ref });
      assert.equal(got.storage.type, "local-only", ref.slice(0, 30));
      assert.match(got.refused[0].why, /cannot be recorded/);
    }
  });

  it("stores an artifact with its access and retention days from the policy", () => {
    const verdict = check([f("s1-storyboard.png")]);
    const got = decideStorage({
      policy: policy({ storage: "artifact", artifact: { retention_days: 30 } }),
      files: [f("s1-storyboard.png")],
      verdict,
      ref: "https://github.com/o/r/actions/runs/1/artifacts/2",
    });
    assert.deepEqual(got.storage, {
      type: "artifact",
      ref: "https://github.com/o/r/actions/runs/1/artifacts/2",
      access: "repository",
      retention: { policy: "days", days: 30 },
    });
  });

  it("stores in Consumer storage only on a host the policy names", () => {
    const p = policy({
      storage: "consumer",
      consumer: { hosts: ["files.example.com"], access: "organization", retention_days: 14 },
    });
    const files = [f("s1-storyboard.png")];
    const verdict = check(files);
    const ok = decideStorage({ policy: p, files, verdict, ref: "https://files.example.com/pr/57" });
    assert.deepEqual(ok.storage, {
      type: "consumer",
      ref: "https://files.example.com/pr/57",
      access: "organization",
      retention: { policy: "days", days: 14 },
    });
    const other = decideStorage({
      policy: p,
      files,
      verdict,
      ref: "https://evil.example.net/pr/57",
    });
    assert.equal(other.storage.type, "local-only");
    assert.match(other.refused[0].why, /hosts/);
  });
});
