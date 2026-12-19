// The review's independent checks: what the kit tells the reviewer of the head
// under review from its own reads, so a pull request's words alone never pass
// it. Each case is the one thing that differs from a body that checks out.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  allowedPathsOf,
  independentChecks,
  renderIndependentChecks,
} from "../cli/src/factory/review/independent.mjs";
import { kitBody } from "./fixtures/factory/gate/kit-body.mjs";

const rulesText = readFileSync(
  new URL("../.github/factory/risk-rules.json", import.meta.url),
  "utf8",
);
const record = JSON.parse(
  readFileSync(new URL("./fixtures/evidence/records/verified.json", import.meta.url), "utf8"),
);
const H = "a".repeat(40);
const onHead = { ...structuredClone(record), head: { ...record.head, revision: H } };
const base = {
  head: H,
  body: kitBody({ head: H }),
  files: ["docs/a.md"],
  lines: 10,
  rulesText,
  allowedPaths: ["docs/**"],
};
const statusOf = (checks, name) => checks.find((c) => c.check === name);

describe("independentChecks", () => {
  it("passes a change whose text, evidence, scope, risk and recovery check out", () => {
    const checks = independentChecks(base);
    assert.deepEqual(
      checks.map((c) => c.status),
      ["ok", "ok", "ok", "ok", "ok"],
    );
    assert.deepEqual(
      checks.map((c) => c.check),
      ["text", "evidence", "scope", "risk", "recovery"],
    );
  });

  it("finds text written for another head", () => {
    const got = independentChecks({ ...base, body: kitBody({ head: "b".repeat(40) }) });
    assert.match(statusOf(got, "text").text, /written for bbbbbbb, not for aaaaaaa/);
    assert.equal(statusOf(got, "text").status, "finding");
  });

  it("finds a body with no state line, and skips the checks that need one", () => {
    const got = independentChecks({ ...base, body: "A person's own words." });
    assert.equal(statusOf(got, "text").status, "finding");
    assert.equal(statusOf(got, "evidence"), undefined);
    assert.equal(statusOf(got, "risk").status, "finding");
  });

  it("finds stale evidence and evidence that is owed and missing", () => {
    const stale = independentChecks({
      ...base,
      body: kitBody({ head: H, required: ["cli-output"], records: [record] }),
    });
    assert.match(
      statusOf(stale, "evidence").text,
      /cli-output \(outdated: taken on another head\)/,
    );
    const missing = independentChecks({
      ...base,
      body: kitBody({ head: H, required: ["cli-output"] }),
    });
    assert.match(statusOf(missing, "evidence").text, /cli-output \(no record\)/);
    const met = independentChecks({
      ...base,
      body: kitBody({ head: H, required: ["cli-output"], records: [onHead] }),
    });
    assert.equal(statusOf(met, "evidence").status, "ok");
  });

  it("finds a diff outside the Allowed paths, and a scope that cannot be read", () => {
    const outside = independentChecks({ ...base, files: ["docs/a.md", "cli/x.mjs"] });
    assert.match(statusOf(outside, "scope").text, /outside the plan's Allowed paths: cli\/x\.mjs/);
    assert.equal(
      statusOf(independentChecks({ ...base, allowedPaths: null }), "scope").status,
      "finding",
    );
    assert.equal(statusOf(independentChecks({ ...base, files: null }), "scope").status, "finding");
  });

  it("finds a risk increase the text does not state, whatever the plan said", () => {
    const got = independentChecks({
      ...base,
      files: ["docs/a.md", ".github/workflows/ci.yml"],
      allowedPaths: ["**"],
    });
    assert.match(
      statusOf(got, "risk").text,
      /diff gives high risk, above the low the text records/,
    );
    assert.equal(statusOf(got, "risk").status, "finding");
  });

  it("does not count a tier the text already records as an increase", () => {
    const got = independentChecks({
      ...base,
      body: kitBody({ head: H, risk: "high" }),
      files: [".github/workflows/ci.yml"],
      allowedPaths: ["**"],
    });
    assert.equal(statusOf(got, "risk").status, "ok");
  });

  it("treats a rules file it cannot read, and a diff of over 400 lines, as raising the risk", () => {
    assert.equal(
      statusOf(independentChecks({ ...base, rulesText: null }), "risk").status,
      "finding",
    );
    assert.equal(statusOf(independentChecks({ ...base, lines: 900 }), "risk").status, "finding");
  });

  it("finds a Merge risk that was never assessed", () => {
    const got = independentChecks({ ...base, body: kitBody({ head: H, risk: "unknown" }) });
    assert.match(statusOf(got, "risk").text, /was not assessed/);
  });

  it("leaves recovery the kit wrote as unknown to a person, and finds a body with no Reversible line", () => {
    const unknown = independentChecks({
      ...base,
      body: base.body.replace(
        "**Reversible:** yes — a revert undoes it.",
        "**Reversible:** no — unknown: not stated, so a person must assess it before merging.",
      ),
    });
    // The kit wrote it, so it is a note for a person, not a finding that fails every review.
    assert.equal(statusOf(unknown, "recovery").status, "ok");
    assert.match(statusOf(unknown, "recovery").text, /person assesses/);
    const none = independentChecks({
      ...base,
      body: base.body.replace("**Reversible:**", "Reversible:"),
    });
    assert.match(statusOf(none, "recovery").text, /no `\*\*Reversible:\*\*` line/);
  });
});

describe("the brief section", () => {
  it("is fenced, and says a finding blocks unless the diff shows it wrong", () => {
    const text = renderIndependentChecks(independentChecks(base));
    assert.match(text, /^<kit_checks>\nComputed by the kit/);
    assert.match(text, /A `finding` is a blocking finding unless the diff shows it wrong\./);
    assert.match(text, /- \[ok\] scope: Every changed path is inside/);
    assert.ok(text.endsWith("</kit_checks>"));
  });
});

describe("allowedPathsOf", () => {
  it("is null when the issue has no readable plan from the engine", () => {
    assert.equal(allowedPathsOf([], "github-actions[bot]"), null);
    assert.equal(
      allowedPathsOf(
        [{ author: "someone", body: "<!-- agent-kit-plan v=1 -->" }],
        "github-actions[bot]",
      ),
      null,
    );
  });
});
