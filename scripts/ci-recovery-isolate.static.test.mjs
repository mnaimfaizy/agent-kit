import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");

test("nothing ships or runs the isolation module yet: only its tests import it", () => {
  const search = spawnSync(
    "git",
    ["grep", "-l", "ci-recovery/isolate", "--", "cli", ".github", "examples"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(search.status, 1, "git grep must find nothing");
  const found = search.stdout.trim();
  assert.equal(found, "");
});

test("the module reads no environment of its own beyond the PATH it hands on", () => {
  const source = read("cli/src/ci-recovery/isolate.mjs");
  const reads = source.match(/process\.env[^\n]*/g) ?? [];
  assert.ok(
    reads.every((line) => /process\.env\.PATH/.test(line)),
    reads.join("\n"),
  );
});

test("the module does not touch the policy, the contracts or a publisher", () => {
  const imports = [...read("cli/src/ci-recovery/isolate.mjs").matchAll(/from "([^"]+)"/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(imports.sort(), [
    "../harness-live/harnesses.mjs",
    "./budget-store.mjs",
    "./budget.mjs",
    "./policy.mjs",
  ]);
});

test("the security model and the limits page describe the isolation and name its revert", () => {
  const security = read("docs/security-model.md");
  const limits = read("docs/factory/limits.md");
  assert.match(security, /## CI recovery isolation/);
  assert.match(limits, /## CI recovery/);
  for (const page of [security, limits]) assert.match(page, /cli\/src\/ci-recovery\/isolate\.mjs/);
  assert.match(security, /To revert this slice/);
});

test("the docs map has one row for the isolation area", () => {
  const rows = read("docs/agents/docs-map.md")
    .split("\n")
    .filter((line) => line.includes("cli/src/ci-recovery/isolate"));
  assert.equal(rows.length, 1);
  assert.match(rows[0], /docs\/security-model\.md/);
  assert.match(rows[0], /docs\/factory\/limits\.md/);
});

test("the docs copy no operation, git subcommand or bisect step from the code", async () => {
  const { OPERATIONS } = await import("../cli/src/ci-recovery/budget.mjs");
  const { READ_ONLY_GIT, BISECT_STEPS } = await import("../cli/src/ci-recovery/isolate.mjs");
  const security = read("docs/security-model.md");
  const section = security.slice(security.indexOf("## CI recovery isolation"));
  const mine = section.slice(0, section.indexOf("\n## ", 5));
  const limits = read("docs/factory/limits.md");
  const limitsSection = limits.slice(limits.indexOf("## CI recovery"));
  for (const name of [...READ_ONLY_GIT, ...BISECT_STEPS, ...OPERATIONS])
    for (const text of [mine, limitsSection])
      assert.ok(!text.includes(`\`${name}\``) && !text.includes(`\`git ${name}\``), name);
  for (const name of OPERATIONS)
    assert.ok(!limitsSection.includes(`${name},`), `${name} listed in limits.md`);
});

test("the revert note names every file the slice adds", () => {
  const mine = read("docs/security-model.md");
  assert.match(mine, /scripts\/ci-recovery-isolate\*/);
  assert.doesNotMatch(mine, /Nothing else imports them/);
});
