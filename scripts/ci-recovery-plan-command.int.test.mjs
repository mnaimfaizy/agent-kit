import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { runRecoveryPlan } from "../cli/src/recovery/command.mjs";

const dir = mkdtempSync(join(tmpdir(), "agent-kit-recovery-plan-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const policyFile = join(dir, "policy.yml");
writeFileSync(
  policyFile,
  'version: 1\nworkflows:\n  - "flow"\nbranches:\n  default: main\npull_requests:\n  mode: repair\n  forks: "off"\ndefault_branch:\n  mode: draft-pr\nevidence:\n  access: metadata\n',
);
const HEAD = "b".repeat(40);
const OTHER = "c".repeat(40);
const values = {
  repo: "o/r",
  issue: "5",
  head: HEAD,
  "run-kind": "implementation",
  workflow: "flow",
  "policy-file": policyFile,
};
const ENABLED = { AGENT_KIT_CI_RECOVERY_ENABLED: "true" };

/** A `gh` that holds one issue's comments, and records each write. */
function fakeGh({ comments = [], failOn } = {}) {
  const calls = [];
  const store = [...comments];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args]);
    const text = args.join(" ");
    if (failOn && text.includes(failOn)) return { status: 1, stdout: "", stderr: "boom" };
    if (cmd !== "gh") return { status: 1, stdout: "", stderr: "not gh" };
    if (text === "api repos/o/r --jq .default_branch")
      return { status: 0, stdout: "main\n", stderr: "" };
    if (text === "api --paginate repos/o/r/branches --jq .[].name")
      return { status: 0, stdout: "main\ndev\n", stderr: "" };
    if (args.includes("repos/o/r/issues/5/comments") && !args.includes("-X")) {
      const marker = /<!-- ci-recovery:plan[^"]*-->/.exec(args.at(-1))[0];
      const own = store
        .filter(
          (c) => c.user === "github-actions[bot]" && c.type === "Bot" && c.body.startsWith(marker),
        )
        .map((c) => c.id);
      return { status: 0, stdout: own.map((id) => `${id}\n`).join(""), stderr: "" };
    }
    if (args[0] === "api" && args[1] === "-X") {
      const body = args.find((a) => a.startsWith("body=")).slice(5);
      if (args[2] === "POST")
        store.push({ id: 100 + store.length, user: "github-actions[bot]", type: "Bot", body });
      else {
        const id = Number(args[3].split("/").at(-1));
        store.find((c) => c.id === id).body = body;
      }
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 1, stdout: "", stderr: `unexpected ${text}` };
  };
  return { runner, calls, store };
}

const run = (gh, over = {}, env = ENABLED) => {
  const out = [];
  const err = [];
  const status = runRecoveryPlan({
    values: { ...values, ...over },
    runner: gh.runner,
    cwd: dir,
    env,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
  });
  return { status, out: out.join("\n"), err: err.join("\n") };
};
const writes = (gh) => gh.calls.filter((c) => c.includes("-X"));

test("a failed verify head gets one comment, found again by its marker on a re-run", () => {
  const gh = fakeGh();
  assert.equal(run(gh).status, 0);
  assert.equal(writes(gh).length, 1);
  assert.equal(writes(gh)[0][3], "POST");
  assert.equal(gh.store.length, 1);
  assert.ok(gh.store[0].body.includes("Adapter answer for the failed verify: blocked"));
  assert.equal(run(gh).status, 0);
  assert.equal(run(gh).status, 0);
  assert.equal(gh.store.length, 1, "a re-run or duplicate run posts no second comment");
  assert.deepEqual(
    writes(gh).map((c) => c[3]),
    ["POST", "PATCH", "PATCH"],
  );
});

test("another head gets its own comment", () => {
  const gh = fakeGh();
  run(gh);
  assert.equal(run(gh, { head: OTHER }).status, 0);
  assert.equal(gh.store.length, 2);
  assert.ok(gh.store[1].body.includes(`head=${OTHER}`));
});

test("a comment that quotes the marker but is not the job's own is not counted", () => {
  const marker = `<!-- ci-recovery:plan v=1 issue=5 head=${HEAD} -->`;
  const gh = fakeGh({
    comments: [
      { id: 1, user: "mallory", type: "User", body: `${marker}\nfake` },
      { id: 2, user: "github-actions[bot]", type: "Bot", body: `see ${marker}` },
    ],
  });
  assert.equal(run(gh).status, 0);
  assert.equal(gh.store.length, 3);
  assert.equal(writes(gh)[0][3], "POST");
  assert.equal(gh.store[0].body, `${marker}\nfake`, "another author's comment is never edited");
});

test("with recovery off it reads and writes nothing on the issue", () => {
  const gh = fakeGh();
  const result = run(gh, {}, {});
  assert.equal(result.status, 0);
  assert.match(result.out, /recovery-not-enabled/);
  assert.equal(gh.calls.length, 0);
});

test("a run kind other than implementation is refused, and nothing is posted", () => {
  for (const kind of ["factory", "bogus", ""]) {
    const gh = fakeGh();
    const result = run(gh, { "run-kind": kind });
    assert.equal(result.status, 1, kind);
    assert.match(result.err, /implementation/);
    assert.equal(writes(gh).length, 0);
  }
});

test("a bad issue, head or repository is a usage error and reaches nothing", () => {
  for (const over of [
    { issue: "0" },
    { issue: "x" },
    { head: "abc" },
    { repo: "nope" },
    { workflow: undefined },
  ]) {
    const gh = fakeGh();
    assert.equal(run(gh, over).status, 2, JSON.stringify(over));
    assert.equal(gh.calls.length, 0);
  }
});

test("a gh failure ends the run without a write", () => {
  const gh = fakeGh({ failOn: "branches" });
  assert.equal(run(gh).status, 1);
  assert.equal(writes(gh).length, 0);
});

test("the command runs only gh, and writes only the issue's own comment", () => {
  const gh = fakeGh();
  run(gh);
  run(gh);
  assert.ok(gh.calls.every((c) => c[0] === "gh"));
  for (const call of writes(gh)) {
    const target = call[4];
    assert.match(target, /^repos\/o\/r\/issues\/(5\/comments|comments\/\d+)$/);
  }
});
