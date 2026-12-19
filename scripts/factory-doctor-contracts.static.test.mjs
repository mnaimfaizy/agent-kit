// The Consumer docs copy constants the contract checks read: the check ids, the scope modes and the
// built-in evidence policy. A change to one that leaves its page behind fails here.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { CONTRACT_FILE_CHECKS } from "../cli/src/factory/doctor/contracts.mjs";
import { DEFAULT_EVIDENCE_POLICY, DEFAULT_REQUIREMENTS } from "../cli/src/evidence/policy.mjs";
import { SCOPE_MODES } from "../cli/src/plan/scope-mode.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const page = (p) => readFileSync(join(ROOT, p), "utf8");

describe("the contract checks' docs", () => {
  it("list every check id and title in doctor.md and adopt.md", () => {
    const doctor = page("docs/factory/doctor.md");
    const adopt = page("docs/adopt.md");
    for (const [id] of CONTRACT_FILE_CHECKS) assert.ok(doctor.includes(`\`${id}\``), id);
    for (const [, title] of CONTRACT_FILE_CHECKS) {
      const name = title.replace(/ (is|are|assess).*$/, "");
      assert.ok(adopt.toLowerCase().includes(name.toLowerCase()), name);
    }
  });

  it("name every scope mode and the built-in evidence policy", () => {
    const doctor = page("docs/factory/doctor.md");
    for (const mode of SCOPE_MODES) assert.ok(doctor.includes(`\`${mode}\``), mode);
    assert.ok(doctor.includes(DEFAULT_EVIDENCE_POLICY.storage));
    for (const kind of Object.values(DEFAULT_REQUIREMENTS).flat()) {
      assert.ok(doctor.includes(kind), kind);
    }
  });
});
