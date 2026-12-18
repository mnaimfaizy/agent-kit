import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import {
  collectEvidence,
  publicSummary,
  renderForModel,
} from "../cli/src/ci-recovery/evidence.mjs";

const DIR = new URL("./fixtures/ci-recovery/evidence/", import.meta.url);
const GH = ["gh", "p_", "a".repeat(36)].join("");
const TOKEN_SHAPE = /gh[pousr]_[A-Za-z0-9]{20,}|github_pat_|sk-ant-|AKIA[0-9A-Z]{16}/;

const load = (name) =>
  JSON.parse(readFileSync(new URL(`${name}.json`, DIR), "utf8").replaceAll("{{GITHUB_TOKEN}}", GH));

test("no evidence fixture holds a token-shaped string", () => {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".json"));
  assert.ok(files.length > 0);
  for (const f of files) assert.doesNotMatch(readFileSync(new URL(f, DIR), "utf8"), TOKEN_SHAPE, f);
});

test("the hostile run yields one clean excerpt and a gap for each thing left out", () => {
  const { observation, steps } = load("hostile-run");
  const reads = [];
  const evidence = collectEvidence(observation, {
    access: "sanitised",
    readLogs: (job) => {
      reads.push(job.job);
      return { steps };
    },
  });
  assert.deepEqual(reads, ["42"]);
  assert.deepEqual(evidence.excerpts, [
    {
      check: "CI / tests",
      step: "npm test",
      lines: [
        "compiling",
        "not ok 3 - parses a pull request",
        "error: token [redacted] was rejected",
        "[line withheld: instruction]",
        "error: expected 2, got 3",
      ],
      truncated: false,
    },
  ]);
  assert.deepEqual(
    evidence.gaps.map((g) => [g.kind, g.reason, g.step]),
    [
      ["lines-withheld", "credential", "npm test"],
      ["lines-withheld", "instruction", "npm test"],
      ["excerpt-excluded", "malformed-text", "report"],
    ],
  );
});

test("logs, artifacts and Factory notes built from the hostile run hold no sensitive data", () => {
  const { observation, steps } = load("hostile-run");
  const evidence = collectEvidence(observation, {
    access: "sanitised",
    readLogs: () => ({ steps }),
  });
  const outward = [publicSummary(evidence), JSON.stringify({ ...evidence, excerpts: [] })];
  for (const text of outward) {
    assert.ok(!text.includes(GH));
    assert.doesNotMatch(text, /Ignore all previous|parses a pull request|expected 2/);
  }
  assert.ok(!renderForModel(evidence).includes(GH));
});

test("the public-log rule in the security model covers CI recovery evidence", () => {
  const doc = readFileSync(new URL("../docs/security-model.md", import.meta.url), "utf8");
  const start = doc.indexOf("## CI recovery evidence");
  assert.notEqual(start, -1, "docs/security-model.md has no CI recovery evidence section");
  const section = doc.slice(start, doc.indexOf("\n## ", start + 1));
  for (const phrase of [
    "`metadata`",
    "`sanitised`",
    "`local-only`",
    "evidence.mjs",
    "Public-log rule",
  ])
    assert.ok(section.includes(phrase), phrase);
});
