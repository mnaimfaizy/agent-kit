import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");
const walk = (dir) =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
const imports = (rel) => [...read(rel).matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);

test("nothing in the CLI or the workflows reads the recovery budget until a later ticket opts in", () => {
  const readers = [...walk("cli"), ...walk(".github")].filter(
    (f) =>
      /\.(mjs|js|ya?ml|json)$/.test(f) && /ci-recovery\/budget|ci-recovery-budget/.test(read(f)),
  );
  assert.deepEqual(
    readers.filter((f) => !f.startsWith("cli/src/ci-recovery/budget")),
    [],
  );
});

test("enforcement never imports a price, and the Factory's own limits do not import recovery", () => {
  for (const file of ["budget.mjs", "budget-store.mjs"])
    assert.ok(
      !imports(`cli/src/ci-recovery/${file}`).some((i) => /prices/.test(i)),
      `${file} imports prices`,
    );
  for (const file of walk("cli/src/factory/limits"))
    assert.ok(!/ci-recovery/.test(read(file)), relative(ROOT, file));
});

test("the Factory's per-Stage limits and the recovery limits keep to ADR 0073's operations", async () => {
  const { RECOVERY_LIMITS } = await import("../cli/src/ci-recovery/budget.mjs");
  const adr = read("docs/adr/0073-ci-recovery-reserves-tokens-before-starting-work.md");
  const rows = {
    diagnosis: "Diagnosis",
    suggestion: "Suggestion",
    repair: "Repair",
    bisection: "Optional bisection",
  };
  for (const [key, label] of Object.entries(rows)) {
    const { minutes, turns, tokens } = RECOVERY_LIMITS[key];
    const cells = [minutes, turns, tokens.toLocaleString("en-US")].join(" | ");
    const row = adr.split("\n").find((l) => l.startsWith(`| ${label}`));
    assert.ok(row, label);
    assert.equal(
      row
        .replace(/\s+/g, " ")
        .replace(/^\| [^|]+\| /, "")
        .replace(/ \|$/, "")
        .replace(/\s*\|\s*/g, " | "),
      cells,
      label,
    );
  }
});

test("the budget page names the recovery section and no hand-copied limits", () => {
  const page = read("docs/factory/budget.md");
  assert.match(page, /## CI recovery/);
  const section = page.slice(page.indexOf("## CI recovery"));
  assert.doesNotMatch(section, /\b\d{1,3},\d{3},\d{3}\b|\b\d{3},000\b/);
});
