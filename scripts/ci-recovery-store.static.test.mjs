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
  for (const path of [
    "ref-store.mjs",
    "record-store.mjs",
    "patch-store.mjs",
    "artifact-patch-store.mjs",
  ])
    for (const spec of importsOf(`${SRC}/${path}`)) assert.doesNotMatch(spec, /\.github|prices/);
});

test("no workflow, runtime or installation file refers to the store", () => {
  for (const path of [
    ".github/agent-runtime/agent-command.mjs",
    ".github/agent-runtime/implement-publish.mjs",
    ".github/agent-factory/sweep.mjs",
    ".github/workflows/dogfood-review-response.yml",
  ])
    assert.doesNotMatch(read(path), /ci-recovery\/(?:ref|record|patch|artifact-patch)-store/);
});

test("the store module that holds the ledger adapter keeps the budget guard's allowance", () => {
  assert.match(read(`${SRC}/budget-store.mjs`), /export function refStore/);
  for (const path of [
    "ref-store.mjs",
    "record-store.mjs",
    "patch-store.mjs",
    "artifact-patch-store.mjs",
  ])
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
  // The release moves [Unreleased] into a dated section, so the line is counted across the file.
  const changelog = read("CHANGELOG.md");
  assert.equal(changelog.split("\n").filter((l) => l.includes("ref-store.mjs")).length, 1);
});

test("the security model's kinds and limits are the code's", async () => {
  const { recordKinds, CLAIM_RETENTION_MS, IDLE_RETENTION_MS, LEDGER_RETENTION_MS } =
    await import("../cli/src/ci-recovery/record-store.mjs");
  const { MAX_RECORD_BYTES, MAX_STRING_LENGTH } =
    await import("../cli/src/ci-recovery/ref-store.mjs");
  const section = read("docs/security-model.md").split("## CI recovery store")[1].split("\n## ")[0];
  const where = section.split("\n").find((l) => l.startsWith("- **Where.**"));
  const named = [...where.matchAll(/`([a-z-]+)`/g)].map((m) => m[1]);
  for (const kind of Object.keys(recordKinds())) assert.ok(named.includes(kind), `kind ${kind}`);
  const hours = CLAIM_RETENTION_MS / 3_600_000;
  assert.match(section, new RegExp(`${hours} hours after its last write`));
  assert.match(section, new RegExp(`${IDLE_RETENTION_MS / 86_400_000} idle days`));
  assert.match(
    section,
    new RegExp(`${LEDGER_RETENTION_MS / 86_400_000 === 2 ? "two" : "\\d+"} UTC days`),
  );
  assert.match(section, new RegExp(`over ${MAX_STRING_LENGTH / 1024} KiB`));
  assert.match(section, new RegExp(`over ${MAX_RECORD_BYTES / 1024} KiB`));
});
