import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SKILL } from "./repo.mjs";

function linkedSkill(t) {
  const tmp = mkdtempSync(join(tmpdir(), "entry-point-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  try {
    symlinkSync(SKILL, join(tmp, "resolve-merge-conflicts"), "junction");
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    t.skip("cannot create a link here");
    return null;
  }
  return tmp;
}

const CASES = [
  ["resolve.mjs", /usage: resolve\.mjs/],
  ["result.mjs", /usage: result\.mjs/],
];

for (const [script, usage] of CASES) {
  test(`${script} runs when started by a relative path through a symlink`, (t) => {
    const tmp = linkedSkill(t);
    if (!tmp) return;
    const run = spawnSync(process.execPath, [join("resolve-merge-conflicts", script)], {
      cwd: tmp,
      encoding: "utf8",
    });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, usage);
  });
}
