// The command the implement workflow runs before the agent starts: exit 0 and
// `fresh`, or exit 1 and the reasons.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SCRIPT = new URL("../.github/agent-runtime/plan-freshness.mjs", import.meta.url).pathname;
const plan = (paths) =>
  `## Agent plan\n\n\`\`\`agent-kit-plan\n${JSON.stringify({ allowed_paths: paths })}\n\`\`\`\n`;

function run({ paths, changed, requirements = "false", policy = "false" }) {
  const dir = mkdtempSync(join(tmpdir(), "fresh-"));
  writeFileSync(join(dir, "plan.md"), plan(paths));
  writeFileSync(join(dir, "changed.txt"), changed.map((c) => `${c}\n`).join(""));
  return spawnSync(
    process.execPath,
    [
      SCRIPT,
      "--plan",
      join(dir, "plan.md"),
      "--changed-files",
      join(dir, "changed.txt"),
      "--requirements-changed",
      requirements,
      "--policy-changed",
      policy,
    ],
    { encoding: "utf8" },
  );
}

test("an unrelated changed file leaves the plan fresh", () => {
  const r = run({ paths: ["cli/**"], changed: ["README.md"] });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), "fresh");
});

test("a changed relevant file needs a fresh plan", () => {
  const r = run({ paths: ["cli/**"], changed: ["cli/a.mjs"] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /stale: relevant files changed \(1\)/);
});

test("a changed requirement needs a fresh plan", () => {
  const r = run({ paths: ["cli/**"], changed: [], requirements: "true" });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /requirements/);
});

test("a plan with no scope needs a fresh plan", () => {
  const r = run({ paths: [], changed: [] });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /no_safe_scope/);
});

test("missing arguments exit 2", () => {
  assert.equal(spawnSync(process.execPath, [SCRIPT], { encoding: "utf8" }).status, 2);
});
