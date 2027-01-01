// What the maintainer's tool for signed files may reach: the caller's PATH and
// no other variable, one process of its own, and no option that changes the
// key, the clock or a check.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const source = readFileSync(join(ROOT, "scripts/signed-files.mjs"), "utf8");

describe("scripts/signed-files.mjs", () => {
  it("reads no variable of the environment but PATH", () => {
    assert.deepEqual(source.match(/process\.env(\.\w+)?/g), ["process.env.PATH"]);
  });

  it("starts one process itself, release-approval.mjs with that PATH alone", () => {
    assert.deepEqual(source.match(/(?<![.\w])(spawn|spawnSync|exec|execSync|execFile|fork)\(/g), [
      "spawnSync(",
    ]);
    assert.match(
      source,
      /spawnSync\(process\.execPath, \[RELEASE_TOOL, "check", folder\], \{\s+env: \{ PATH: process\.env\.PATH \?\? "" \},/,
    );
  });

  it("opens no connection", () => {
    assert.equal(/node:(http|https|net|tls|dgram)|\bfetch\(/.test(source), false);
  });

  it("takes these options and no other", () => {
    const lists = [...source.matchAll(/^const \w+_OPTIONS = \[([^;]*)\];$/gm)];
    const names = lists.flatMap(([, body]) => [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
    assert.deepEqual([...new Set(names)].sort(), [
      "admission",
      "admission-sha256",
      "approver",
      "copy-commit",
      "destination",
      "end",
      "expires",
      "file",
      "kind",
      "out",
      "path",
      "runs",
      "set",
      "shown",
      "signature",
      "source",
      "start",
      "subject",
      "under-test",
      "use",
    ]);
    assert.match(source, /\[\.\.\.SESSION_OPTIONS, "candidate", "set", \.\.\.COPY_OPTIONS\]/);
  });
});
