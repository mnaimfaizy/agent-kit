import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const code = (path) => read(path).replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
const importsOf = (path) => [...read(path).matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
const SRC = "cli/src/ci-recovery";

test("the ref store reaches git only through the injected runner", () => {
  assert.deepEqual(importsOf(`${SRC}/ref-store.mjs`).sort(), [
    "../factory/checks/bundle-paths.mjs",
    "node:crypto",
    "node:fs",
    "node:os",
    "node:path",
  ]);
  assert.doesNotMatch(
    code(`${SRC}/ref-store.mjs`),
    /child_process|\bspawn|\bexec(?:File)?Sync?\b|\bfetch\(|node:net|node:http|\bgh\b|model/i,
  );
});

test("no push of the store is forced, and every one carries a lease", () => {
  const source = code(`${SRC}/ref-store.mjs`);
  assert.doesNotMatch(source, /["'`]--force["'`]|["'`]-f["'`]|["'`]\+\$\{|--mirror|--delete/);
  assert.match(source, /--force-with-lease=\$\{ref\}:\$\{expect \?\? ""\}/);
  assert.equal([...source.matchAll(/"push"/g)].length, 1);
});

test("the patch store and the record kinds import no store, workflow or network", () => {
  assert.deepEqual(importsOf(`${SRC}/patch-store.mjs`), []);
  for (const path of ["ref-store.mjs", "record-store.mjs", "patch-store.mjs"])
    for (const spec of importsOf(`${SRC}/${path}`)) assert.doesNotMatch(spec, /\.github|prices/);
});

test("no workflow, runtime or installation file refers to the store", () => {
  for (const path of [
    ".github/agent-runtime/agent-command.mjs",
    ".github/agent-runtime/implement-publish.mjs",
    ".github/agent-factory/sweep.mjs",
    ".github/workflows/dogfood-review-response.yml",
  ])
    assert.doesNotMatch(read(path), /ci-recovery\/(?:ref|record|patch)-store/);
});

test("the store module that holds the ledger adapter keeps the budget guard's allowance", () => {
  assert.match(read(`${SRC}/budget-store.mjs`), /export function refStore/);
  for (const path of ["ref-store.mjs", "record-store.mjs", "patch-store.mjs"])
    assert.doesNotMatch(read(`${SRC}/${path}`), /ci-recovery\/budget|ci-recovery-budget/);
});

test("the docs map names the store once, and the security model and the ADRs say what secure means", () => {
  const rows = read("docs/agents/docs-map.md")
    .split("\n")
    .filter((l) => l.includes("cli/src/ci-recovery/ref-store.mjs"));
  assert.equal(rows.length, 1);
  assert.match(read("docs/security-model.md"), /## CI recovery store/);
  for (const adr of [
    "docs/adr/0066-ci-recovery-separates-failure-evidence-from-repair-authority.md",
    "docs/adr/0068-pull-request-ci-recovery-publishes-the-approved-patch-once.md",
  ])
    assert.match(read(adr), /\*\*What `secure` means/);
});

test("the changelog holds one line for the store", () => {
  const unreleased = read("CHANGELOG.md").split(/^## /m)[1];
  assert.equal(unreleased.split("\n").filter((l) => l.includes("ref-store.mjs")).length, 1);
});
