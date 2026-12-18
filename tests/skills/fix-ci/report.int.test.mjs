import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { SKILL, SHA, jobs, makeWorld, pull, run } from "./repo.mjs";

const { problemsIn, render } = await import(join(SKILL, "report.mjs"));

const evidence = (extra = {}) => ({
  access: "metadata",
  head: SHA,
  subject: { kind: "pull-request", number: 3, fork: false },
  failed: ["CI / Tests"],
  unavailable: [{ kind: "logs-not-read", reason: "metadata-only" }],
  ...extra,
});
const diagnosis = (extra = {}) => ({
  causes: [{ check: "CI / Tests", cause: "The test step failed.", confidence: "medium" }],
  unavailable: [{ kind: "logs-not-read" }],
  nextAction: { kind: "investigate", detail: "Read the log." },
  ...extra,
});

test("a complete diagnosis passes", () =>
  assert.deepEqual(problemsIn(diagnosis(), evidence()), []));

test("each rule has a failing case", () => {
  const cases = [
    [diagnosis({ causes: [] }), /no cause/],
    [
      diagnosis({ causes: [{ check: "CI / Lint", cause: "x", confidence: "low" }] }),
      /not a failing check/,
    ],
    [
      diagnosis({ causes: [{ check: "CI / Tests", cause: "x", confidence: "high" }] }),
      /cannot be high/,
    ],
    [diagnosis({ causes: [{ check: "CI / Tests", cause: " ", confidence: "low" }] }), /non-empty/],
    [
      diagnosis({ causes: [{ check: "CI / Tests", cause: "x".repeat(601), confidence: "low" }] }),
      /longer than/,
    ],
    [diagnosis({ unavailable: [] }), /does not mention logs-not-read/],
    [diagnosis({ unavailable: [{ kind: "logs-not-read" }, null] }), /unavailable\[1\]\.kind/],
    [diagnosis({ unavailable: [{ kind: "x".repeat(601) }] }), /unavailable\[0\]\.kind is longer/],
    [
      diagnosis({ unavailable: [{ kind: "logs-not-read", reason: "y".repeat(601) }] }),
      /\.reason is longer/,
    ],
    [diagnosis({ unavailable: [{ kind: "logs-not-read", reason: 5 }] }), /\.reason must be/],
    [diagnosis({ nextAction: { kind: "push-a-fix", detail: "x" } }), /nextAction\.kind/],
    [diagnosis({ nextAction: { kind: "wait" } }), /nextAction\.detail/],
    [null, /not an object/],
  ];
  for (const [input, expected] of cases)
    assert.match(problemsIn(input, evidence()).join("\n"), expected);
});

test("a cause is not required for a check that did not fail, and a second failure needs its own", () => {
  const two = evidence({ failed: ["CI / Tests", "CI / Lint"] });
  assert.match(problemsIn(diagnosis(), two).join("\n"), /"CI \/ Lint" has no cause/);
});

test("the agent's words cannot mention, embed or add a marker", () => {
  const hostile = diagnosis({
    causes: [
      {
        check: "CI / Tests",
        cause:
          "see @octocat ![x](https://evil.example/p.png) <img src=x> <!-- agent-kit:marker --> `tick`\nnext line",
        confidence: "low",
      },
    ],
    nextAction: { kind: "wait", detail: "@admin <script>" },
  });
  const text = render(hostile, evidence());
  assert.doesNotMatch(text, /@octocat|@admin|!\[|<img|<script|<!--/);
  assert.ok(!text.includes("next line\n"), "free text stays on one line");
});

test("a fork is named in the heading", () => {
  const text = render(
    diagnosis(),
    evidence({ subject: { kind: "pull-request", number: 3, fork: true } }),
  );
  assert.match(text, /^### CI diagnosis for pull request #3 \(from a fork\)/);
});

test(
  "unattended path with a Stub model: collect, stub writes the diagnosis, check passes",
  { skip: process.platform === "win32" },
  (t) => {
    const world = makeWorld(t);
    world.answer("/repos/octo/app/pulls/3", pull(3));
    world.answer(`/repos/octo/app/actions/runs?head_sha=${SHA}&per_page=100`, {
      total_count: 1,
      workflow_runs: [run(1, "CI", "failure")],
    });
    world.answer(
      "/repos/octo/app/actions/runs/1/attempts/1/jobs?per_page=100",
      jobs(["Tests", "failure"]),
    );
    world.run(["collect", "--dir", world.dir, "--target", "3"]);

    const stub = (found) => ({
      causes: found.failed.map((check) => ({ check, cause: "Stubbed cause.", confidence: "low" })),
      unavailable: found.unavailable.map(({ kind }) => ({ kind })),
      nextAction: { kind: "ask-a-person", detail: "Stubbed." },
    });
    const found = JSON.parse(readFileSync(join(world.dir, "evidence.json"), "utf8"));
    writeFileSync(join(world.dir, "diagnosis.json"), JSON.stringify(stub(found)));
    assert.equal(world.run(["check", world.dir], "report.mjs").status, 0);
    assert.match(world.run(["comment", world.dir], "report.mjs").stdout, /Stubbed cause/);

    writeFileSync(
      join(world.dir, "diagnosis.json"),
      JSON.stringify({ ...stub(found), causes: [] }),
    );
    const refused = world.run(["check", world.dir], "report.mjs");
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /no cause/);
    assert.equal(world.run([], "report.mjs").status, 2);
  },
);
