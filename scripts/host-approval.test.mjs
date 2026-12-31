// What the tool makes of `release-approval.mjs`'s process: its output has to
// name the bytes the tool read itself.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { readApproval } from "./host-approval.mjs";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const APPROVAL = JSON.stringify({
  product: { name: "n", version: "1.0.0" },
  release_commit: "a".repeat(40),
  expected_sha256: "b".repeat(64),
  verifier: { commit: "c".repeat(40), files: [] },
});
const EXPECTED = JSON.stringify({ archive: { sha256: "d".repeat(64) }, repository: {}, tag: "v1" });
const LINES = [
  "version: 1.0.0",
  `release commit: ${"a".repeat(40)}`,
  `verifier commit: ${"c".repeat(40)}`,
  `approval.json sha256: ${sha256(APPROVAL)}`,
  `expected.json sha256: ${sha256(EXPECTED)}`,
];

let folder;
before(() => {
  folder = mkdtempSync(join(tmpdir(), "host-approval-"));
  writeFileSync(join(folder, "approval.json"), APPROVAL);
  writeFileSync(join(folder, "expected.json"), EXPECTED);
});
after(() => rmSync(folder, { recursive: true, force: true }));

class Refused extends Error {}
const read = (run) => {
  try {
    return readApproval({
      folder,
      now: 0,
      after: false,
      releaseCheck: () => ({ status: 0, stderr: "", stdout: LINES.join("\n"), ...run }),
      refuse: (detail) => {
        throw new Refused(detail);
      },
    });
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    return e.message;
  }
};

test("output that names what was read passes", () => {
  assert.equal(read({}).approvalSha256, sha256(APPROVAL));
});

test("any other output or exit status refuses", () => {
  for (let i = 0; i < LINES.length; i++) {
    const other = LINES.with(i, `${LINES[i]}0`).join("\n");
    assert.equal(read({ stdout: other }), "release-approval.mjs", LINES[i]);
  }
  assert.equal(read({ stderr: "warning\n" }), "release-approval.mjs");
  assert.equal(read({ status: 1, stderr: "failed: unexpected error\n" }), "release-approval.mjs");
  assert.equal(read({ status: null }), "release-approval.mjs");
  assert.equal(read({ status: 1, stderr: "refused: digest: x\n" }), "digest: x");
});
