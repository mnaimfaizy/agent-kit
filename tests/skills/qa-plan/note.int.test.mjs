/**
 * GitLab runs a note line that starts with `/` as a quick action, also when a
 * note is edited. `note.mjs check` is what the skill runs before it sends.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const NOTE = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "skills",
  "qa-plan",
  "note.mjs",
);
const dir = mkdtempSync(join(tmpdir(), "qa-note-"));
after(() => rmSync(dir, { recursive: true, force: true }));

function check(text) {
  const file = join(dir, "n.md");
  writeFileSync(file, text);
  const run = spawnSync(process.execPath, [NOTE, "check", file], { encoding: "utf8" });
  return { status: run.status, out: run.stdout, err: run.stderr };
}

test("a plan with no line that starts with `/` passes", () => {
  const run = check("<!-- qa-plan format=5 subject=#1 -->\n1. Open /settings and click Save\n");
  assert.equal(run.status, 0);
  assert.equal(run.out, "");
});

test("a line that starts with `/` fails, with its number, after any spaces or tabs too", () => {
  const run = check("ok\n/close\n  /label ~bug\n\t/assign @a\n> /x\n");
  assert.equal(run.status, 1);
  assert.deepEqual(
    JSON.parse(run.out).problems.map((p) => p.line),
    [2, 3, 4],
  );
});

test("a line inside a code fence counts: GitLab does not tell it apart", () => {
  const run = check("```\n/rebase\n```\n");
  assert.equal(run.status, 1);
});

test("CRLF text is read line by line", () => {
  assert.equal(check("a\r\n/close\r\n").status, 1);
});

test("a missing file or a bad command is exit 2", () => {
  assert.equal(spawnSync(process.execPath, [NOTE, "check", join(dir, "none.md")]).status, 2);
  assert.equal(spawnSync(process.execPath, [NOTE]).status, 2);
});

test("it imports nothing but Node's modules, so a skill installed alone can carry a copy", async () => {
  const { readFileSync } = await import("node:fs");
  const imports = [...readFileSync(NOTE, "utf8").matchAll(/^import .* from "([^"]+)"/gm)].map(
    (m) => m[1],
  );
  assert.ok(imports.length > 0);
  for (const name of imports) assert.match(name, /^node:/);
});
