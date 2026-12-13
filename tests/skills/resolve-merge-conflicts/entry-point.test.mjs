import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { isEntryPoint } from "../../../skills/resolve-merge-conflicts/entry-point.mjs";
import { SKILL } from "./repo.mjs";

const MODULE = join(SKILL, "entry-point.mjs");
const URL_OF_MODULE = pathToFileURL(MODULE).href;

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

test("isEntryPoint is true for the module's own file", () => {
  assert.equal(isEntryPoint(URL_OF_MODULE, MODULE), true);
});

test("isEntryPoint is false for another file", () => {
  assert.equal(isEntryPoint(URL_OF_MODULE, join(SKILL, "resolve.mjs")), false);
});

test("isEntryPoint is false for an empty or missing script path", () => {
  assert.equal(isEntryPoint(URL_OF_MODULE, ""), false);
  assert.equal(isEntryPoint(URL_OF_MODULE, undefined), false);
});

test("isEntryPoint is true when the script path goes through a symlink", (t) => {
  const tmp = linkedSkill(t);
  if (!tmp) return;
  assert.equal(
    isEntryPoint(URL_OF_MODULE, join(tmp, "resolve-merge-conflicts", "entry-point.mjs")),
    true,
  );
});

const CASES = [
  ["resolve.mjs", /usage: resolve\.mjs/],
  ["result.mjs", /usage: result\.mjs/],
];

for (const [script, usage] of CASES) {
  test(`${script} runs when started through a symlinked skill folder`, (t) => {
    const tmp = linkedSkill(t);
    if (!tmp) return;
    const run = spawnSync(process.execPath, [join(tmp, "resolve-merge-conflicts", script)], {
      encoding: "utf8",
    });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, usage);
  });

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
