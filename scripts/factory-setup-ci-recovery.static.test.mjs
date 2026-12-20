// Existing installations stay as they are until their maintainer opts in: no installer, upgrader or
// example writes the CI recovery policy or turns either switch on.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  MONITORING_VARIABLE,
  CI_RECOVERY_POLICY_PATH,
  RECOVERY_VARIABLE,
} from "../cli/src/ci-recovery/policy.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function files(dir) {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const path = join(dir, name);
    return statSync(join(ROOT, path)).isDirectory() ? files(path) : [path];
  });
}
const text = (path) => readFileSync(join(ROOT, path), "utf8");
const NAMES = [MONITORING_VARIABLE, RECOVERY_VARIABLE, CI_RECOVERY_POLICY_PATH];

describe("the code that installs, sets up and upgrades", () => {
  const installers = [
    ...files("cli/src/factory/setup"),
    ...files("cli/src/factory/init"),
    ...files("cli/src/factory/upgrade"),
    "cli/src/init.mjs",
    "cli/src/upgrade.mjs",
  ];

  it("never names a CI recovery switch or its policy file, so it can write neither", () => {
    assert.ok(installers.length > 10);
    for (const path of installers) {
      const source = text(path);
      for (const name of NAMES) assert.ok(!source.includes(name), `${path} names ${name}`);
    }
  });
});

describe("the examples", () => {
  it("never set either switch: only the presets name them, and only to say they are set by hand", () => {
    for (const path of files("examples")) {
      const source = text(path);
      for (const name of [MONITORING_VARIABLE, RECOVERY_VARIABLE]) {
        if (!source.includes(name)) continue;
        assert.ok(path.startsWith("examples/ci-recovery-presets/"), `${path} names ${name}`);
        for (const line of source.split("\n").filter((l) => l.includes(name))) {
          assert.match(line, /^#/, `${relative(ROOT, path)}: ${line}`);
        }
      }
    }
  });

  it("hold no policy file at the root that a copy of examples/ would install", () => {
    assert.ok(!files("examples").some((p) => p.endsWith(CI_RECOVERY_POLICY_PATH)));
  });
});

describe("the doctor page", () => {
  it("names every CI recovery check id", async () => {
    const { CI_RECOVERY_CHECKS } = await import("../cli/src/factory/doctor/ci-recovery.mjs");
    const page = text("docs/factory/doctor.md");
    for (const [id] of CI_RECOVERY_CHECKS) assert.ok(page.includes(`\`${id}\``), id);
  });

  it("lists no CI recovery check id that doctor no longer has", async () => {
    const { CI_RECOVERY_CHECKS } = await import("../cli/src/factory/doctor/ci-recovery.mjs");
    const known = new Set(CI_RECOVERY_CHECKS.map(([id]) => id));
    const rows = text("docs/factory/doctor.md").match(/^\| `ci-recovery-[a-z-]+`/gm) ?? [];
    assert.equal(rows.length, known.size);
    for (const row of rows) assert.ok(known.has(row.slice(3, -1)), row);
  });
});
