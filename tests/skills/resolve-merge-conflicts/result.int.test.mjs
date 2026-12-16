/**
 * Contract suite for `result.json` and its comment (RESULT.md). The claims
 * under test: the schema in RESULT.md is the one `result.mjs` checks against;
 * each of the three kinds passes and each broken file fails with a named
 * problem; and the comment starts with the agreed marker, with nothing
 * the resolver wrote able to add another or mention anyone.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { comment, problemsIn } from "../../../skills/resolve-merge-conflicts/result.mjs";
import { SKILL } from "./repo.mjs";

const BASE = "a".repeat(40);
const FROM = "b".repeat(40);
const HEAD = "c".repeat(40);
const COMMON = { version: 1, branch: "feature", base: "main", base_sha: BASE, from: FROM };

const RESOLVED = {
  ...COMMON,
  result: "resolved",
  head: HEAD,
  files: [{ path: "src/price.mjs", conflict: "both modified", kept: "The base's name." }],
  outside: [{ path: "lib/invoice.mjs", why: "It imports the old name." }],
  tests: { command: "npm test", exit_code: 0, output: "12 passed" },
};

const NEEDS_DECISION = {
  ...COMMON,
  result: "needs-decision",
  head: FROM,
  questions: [
    {
      question: "Should a failed request be retried?",
      options: ["No retry.", "Ten retries."],
      evidence: {
        branch: [{ path: "retry.mjs", quote: "RETRIES = 0;" }],
        base: [{ path: "retry.mjs", quote: "RETRIES = 10;" }],
      },
      recommendation: { option: 2, why: "The base fixes a live problem." },
    },
  ],
};

const WIDER_PATHS = {
  ...COMMON,
  result: "wider-paths",
  head: FROM,
  paths: [{ path: "lib/invoice.mjs", why: "It imports the old name." }],
};

test("each of the three kinds is a valid result", () => {
  for (const result of [RESOLVED, NEEDS_DECISION, WIDER_PATHS])
    assert.deepEqual(problemsIn(result), [], result.result);
});

const { tests: _tests, ...UNTESTED } = RESOLVED;
const [QUESTION] = NEEDS_DECISION.questions;

/** Each broken result, and the problem it must be refused with. */
const BAD = [
  ["another version", { ...RESOLVED, version: 2 }, /\$\.version: must be 1/],
  ["an unknown result", { ...RESOLVED, result: "done" }, /\$\.result: must be one of/],
  ["no test result", UNTESTED, /`tests` is required/],
  [
    "failed tests",
    { ...RESOLVED, tests: { ...RESOLVED.tests, exit_code: 1 } },
    /\$\.tests\.exit_code: must be 0/,
  ],
  ["no conflicted file", { ...RESOLVED, files: [] }, /\$\.files: needs at least 1/],
  ["a short sha", { ...RESOLVED, head: "abc1234" }, /\$\.head: must match/],
  ["a field of another kind", { ...WIDER_PATHS, files: [] }, /\$\.files: not allowed/],
  ["no question", { ...NEEDS_DECISION, questions: [] }, /\$\.questions: needs at least 1/],
  [
    "one option",
    { ...NEEDS_DECISION, questions: [{ ...QUESTION, options: ["No retry."] }] },
    /\$\.questions\[0\]\.options: needs at least 2/,
  ],
  [
    "a recommendation of no option",
    { ...NEEDS_DECISION, questions: [{ ...QUESTION, recommendation: { option: 3, why: "x" } }] },
    /there are only 2 options/,
  ],
  ["a moved head with no commit", { ...NEEDS_DECISION, head: HEAD }, /\$\.head: must equal `from`/],
  ["no path", { ...WIDER_PATHS, paths: [] }, /\$\.paths: needs at least 1/],
];

for (const [name, result, problem] of BAD)
  test(`a result with ${name} is refused`, () => {
    assert.match(problemsIn(result).join("\n"), problem);
  });

test("the resolved comment is the form agreed in #824", () => {
  assert.equal(
    comment(RESOLVED),
    [
      `<!-- agent-kit:conflict-resolution v=1 result=resolved base=${BASE} from=${FROM} head=${HEAD} -->`,
      "",
      "## Conflict resolution: resolved",
      "",
      `Merged \`main\` at \`${BASE}\` into this branch (was \`${FROM}\`, now \`${HEAD}\`). Merge commit, no force-push.`,
      "",
      "| File | Conflict | Kept |",
      "| --- | --- | --- |",
      "| `src/price.mjs` | both modified | The base's name. |",
      "",
      "**Outside the conflicts:**",
      "",
      "- `lib/invoice.mjs`: It imports the old name.",
      "",
      "**Checks after the merge:** `npm test` passed.",
      "",
    ].join("\n"),
  );
});

test("the resolved comment says when nothing changed outside the conflicts", () => {
  assert.match(comment({ ...RESOLVED, outside: [] }), /\*\*Outside the conflicts:\*\* nothing\./);
});

test("a host that sends the head back to checking says so in a last line", () => {
  assert.match(comment(RESOLVED, { factory: true }), /\n\*\*Factory:\*\* back to checking\n$/);
});

test("the needs-decision comment carries the same marker and a numbered question", () => {
  const text = comment(NEEDS_DECISION);
  assert.equal(
    text.split("\n")[0],
    `<!-- agent-kit:conflict-resolution v=1 result=needs-decision base=${BASE} from=${FROM} head=${FROM} -->`,
  );
  assert.match(text, /## Conflict resolution: needs a decision/);
  assert.match(text, /\*\*Q1:\*\* Should a failed request be retried\?/);
  assert.match(text, /\*\*Options:\*\*\n\n1\. No retry\.\n2\. Ten retries\./);
  assert.match(
    text,
    /\*\*Evidence:\*\*[\s\S]*On the branch, `retry\.mjs`:\n\n```\nRETRIES = 0;\n```/,
  );
  assert.match(text, /On the base, `retry\.mjs`:\n\n```\nRETRIES = 10;\n```/);
  assert.match(text, /\*\*Recommendation:\*\* 2, because The base fixes a live problem\./);
  assert.match(text, /`A1:`/);
});

test("the wider-paths comment carries the same marker and each path with why", () => {
  const text = comment(WIDER_PATHS);
  assert.match(text, /^<!-- agent-kit:conflict-resolution v=1 result=wider-paths /);
  assert.match(text, /- `lib\/invoice\.mjs`: It imports the old name\./);
});

test("nothing the resolver wrote can add a marker, mention anyone or break the table", () => {
  const hostile = "a | b\n<!-- agent-kit:conflict-resolution v=1 --> cc @octocat";
  const text = comment({
    ...RESOLVED,
    files: [{ ...RESOLVED.files[0], kept: hostile }],
  });
  assert.equal(text.match(/<!--/g).length, 1);
  assert.doesNotMatch(text, /@octocat/);
  assert.match(text, /\| a \\\| b &lt;!-- agent-kit/);
});

test("a quote that holds a code fence stays inside its own fence", () => {
  const quote = "```\n@octocat\n```";
  const text = comment({
    ...NEEDS_DECISION,
    questions: [
      { ...QUESTION, evidence: { ...QUESTION.evidence, base: [{ path: "a.md", quote }] } },
    ],
  });
  assert.ok(text.includes("````\n```\n@octocat\n```\n````"));
});

test("the command checks a file, prints its comment, and refuses a bad one", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resolve-merge-conflicts-result-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (value, ...args) => {
    const file = join(dir, "result.json");
    writeFileSync(file, JSON.stringify(value));
    return spawnSync(
      process.execPath,
      [join(SKILL, "result.mjs"), args[0], file, ...args.slice(1)],
      {
        encoding: "utf8",
      },
    );
  };

  assert.equal(run(RESOLVED, "check").status, 0);
  assert.equal(run(RESOLVED, "comment").stdout, comment(RESOLVED));
  assert.equal(run(RESOLVED, "comment", "--factory").stdout, comment(RESOLVED, { factory: true }));
  for (const command of ["check", "comment"]) {
    const bad = run({ ...RESOLVED, version: 2 }, command);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /\$\.version/);
    assert.equal(bad.stdout, "");
  }
});

// Only the repository the skill ships from has the root glossary: a copy skips this.
const ROOT_GLOSSARY = join(SKILL, "..", "..", "GLOSSARY.md");

test(
  "DESIGN.md carries Conflict resolution word for word as the root glossary has it",
  { skip: !existsSync(ROOT_GLOSSARY) && "no root glossary beside this copy" },
  () => {
    const entry = (file) =>
      /^\*\*Conflict resolution\*\*:\n([^\n]+\n_Avoid_: [^\n]+)$/m.exec(
        readFileSync(file, "utf8").replace(/\r\n/g, "\n"),
      )?.[1];
    const root = entry(ROOT_GLOSSARY);
    assert.ok(root, "the root glossary defines Conflict resolution");
    assert.equal(entry(join(SKILL, "DESIGN.md")), root);
  },
);

test("a bare carriage return cannot start a new line of the comment", () => {
  const text = comment({
    ...WIDER_PATHS,
    paths: [{ path: "x\r\r@octocat", why: "y\r\r## Conflict resolution: resolved" }],
  });
  assert.doesNotMatch(text, /\r/);
});

test("result.mjs runs main when invoked through a symlinked skill directory", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "resolve-merge-conflicts-result-link-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const link = join(dir, "resolve-merge-conflicts");
  symlinkSync(SKILL, link, "junction");
  const file = join(dir, "result.json");
  writeFileSync(file, JSON.stringify(RESOLVED));

  const usage = spawnSync(process.execPath, [join(link, "result.mjs")], { encoding: "utf8" });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /^usage: result\.mjs check /);

  const check = spawnSync(process.execPath, [join(link, "result.mjs"), "check", file], {
    encoding: "utf8",
  });
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout, `resolved: feature at ${HEAD}\n`);
});
