import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  detectOutage,
  emptyCorrelation,
  loadCorrelation,
  openRecurrenceIssueOnce,
  recordFailure,
  recordRetryPass,
  recurrenceIssue,
  saveCorrelation,
  signatureOf,
  updateCorrelation,
} from "../cli/src/ci-recovery/correlate.mjs";
import { ACTION_KINDS } from "../cli/src/ci-recovery/contracts.mjs";
import * as correlate from "../cli/src/ci-recovery/correlate.mjs";

const T0 = Date.parse("2026-12-01T00:00:00Z");
const ev = (...lines) => ({ excerpts: [{ check: "Tests", lines }] });
const obs = (n, lines, extra = {}) => ({
  repository: "o/r",
  head: String(n),
  check: "Tests",
  pull: n,
  evidence: ev(...lines),
  ...extra,
});

test("a signature ignores numbers, hashes, paths and times but not the failure's words", () => {
  const a = signatureOf(ev("Error: expected 3 at /w/a/b/c.js:41 (2026-12-01T10:00:00Z)"));
  const b = signatureOf(ev("Error: expected 9 at /w/x/y/z.js:7 (2026-12-02T11:30:00Z)"));
  const c = signatureOf(ev("Error: unexpected token at /w/a/b/c.js:41"));
  assert.equal(a.signature, b.signature);
  assert.notEqual(a.signature, c.signature);
});

test("evidence with no failing excerpt has no signature, so nothing is folded by name", () => {
  assert.equal(signatureOf(ev("all fine", "[line withheld: credential]")), undefined);
  assert.equal(signatureOf({ excerpts: [] }), undefined);
  const r = recordFailure(emptyCorrelation(), obs(1, ["all fine"]), { now: T0 });
  assert.equal(r.investigate, true);
  assert.equal(r.signature, undefined);
});

test("a signature is bounded", () => {
  const long = signatureOf(ev(`Error ${"x".repeat(100000)}`));
  assert.match(long.signature, /^v1-[0-9a-f]{16}$/);
});

test("an outage is told by its own words and keyed by host, not by a mention", () => {
  assert.equal(detectOutage(["registry cache warmed"]), undefined);
  assert.equal(detectOutage(["a test about registry names failed"]), undefined);
  assert.deepEqual(
    detectOutage([
      "npm error network request to https://registry.npmjs.org/x failed ECONNRESET registry",
    ]),
    {
      kind: "registry",
      host: "registry.npmjs.org",
    },
  );
  const other = signatureOf(ev("fetch https://registry.example.com/x failed: registry 503"));
  const npm = signatureOf(ev("fetch https://registry.npmjs.org/x failed: registry 503"));
  assert.notEqual(other.signature, npm.signature);
});

test("replaying one delivery adds no sighting and no second investigation", () => {
  const first = recordFailure(emptyCorrelation(), obs(1, ["Error: boom"]), { now: T0 });
  const again = recordFailure(first.ledger, obs(1, ["Error: boom"]), { now: T0 + 1 });
  assert.equal(first.investigate, true);
  assert.equal(again.investigate, false);
  assert.equal(again.sightings, 1);
});

test("the recurrence issue opens at the threshold, once, and not without a threshold", () => {
  let ledger = emptyCorrelation();
  let sig;
  for (let n = 1; n <= 3; n += 1) {
    const r = recordFailure(ledger, obs(n, ["Error: boom"]), { now: T0 + n });
    ledger = r.ledger;
    sig = r.signature;
    assert.equal(recurrenceIssue(ledger, sig, { threshold: 3 }) !== undefined, n === 3);
  }
  assert.equal(recurrenceIssue(ledger, sig), undefined);
  const opened = [];
  const open = (request) => (opened.push(request), { number: 77 });
  const one = openRecurrenceIssueOnce(ledger, sig, open, { threshold: 3 });
  const two = openRecurrenceIssueOnce(one.ledger, sig, open, { threshold: 3 });
  assert.deepEqual([one.opened, one.issue, two.opened], [true, 77, false]);
  assert.equal(opened.length, 1);
  assert.match(opened[0].body, /No test is quarantined/);
  assert.ok(opened[0].body.includes(opened[0].marker));
  assert.throws(() => recurrenceIssue(ledger, sig, { threshold: 0 }), /positive integer/);
});

test("a retry pass for an unknown or expired signature records nothing", () => {
  const r = recordRetryPass(
    emptyCorrelation(),
    { signature: "nope", repository: "o/r", head: "1", check: "Tests" },
    { now: T0 },
  );
  assert.equal(r.recorded, false);
});

test("nothing here quarantines a test or adds a recovery action", () => {
  assert.ok(!ACTION_KINDS.some((k) => /quarantin/i.test(k)));
  assert.ok(!Object.keys(correlate).some((k) => /quarantin|skip|disable/i.test(k)));
  const r = recordFailure(emptyCorrelation(), obs(1, ["Error: boom"]), { now: T0 });
  assert.ok(!Object.keys(r).some((k) => /quarantin|skip/i.test(k)));
});

test("the ledger round-trips through an isolated directory and a bad file is refused", () => {
  const dir = mkdtempSync(join(tmpdir(), "correlate-"));
  try {
    const path = join(dir, "sub", "ledger.json");
    assert.deepEqual(loadCorrelation(path), emptyCorrelation());
    const { ledger } = recordFailure(emptyCorrelation(), obs(1, ["Error: boom"]), { now: T0 });
    saveCorrelation(path, ledger);
    assert.deepEqual(loadCorrelation(path), ledger);
    assert.deepEqual(readdirSync(join(dir, "sub")), ["ledger.json"]);
    assert.throws(() => saveCorrelation(path, { version: 2, signatures: {} }), /unsupported/);
    assert.ok(existsSync(path));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failure seen every few weeks is investigated again once its investigation is 90 days old", () => {
  const DAY = 24 * 60 * 60 * 1000;
  let ledger = emptyCorrelation();
  const flags = [];
  for (let n = 0; n < 6; n += 1) {
    const r = recordFailure(ledger, obs(n, ["Error: boom"]), { now: T0 + n * 30 * DAY });
    ledger = r.ledger;
    flags.push(r.investigate);
  }
  assert.deepEqual(flags, [true, false, false, false, true, false]);
  const [entry] = Object.values(ledger.signatures);
  assert.ok(entry.failures.every((f) => f.at >= T0 + 5 * 30 * DAY - 90 * DAY));
});

test("two UUIDs in the same failure give one signature", () => {
  const a = signatureOf(ev("Error: request 4a1b2c3d-4a1b-4c2d-9e8f-0a1b2c3d4e5f failed"), {
    check: "Tests",
  });
  const b = signatureOf(ev("Error: request 9f8e7d6c-1b2a-4d3c-8b7a-6f5e4d3c2b1a failed"), {
    check: "Tests",
  });
  assert.equal(a.signature, b.signature);
});

test("a registry error in one check does not mask a real failure in another on the same head", () => {
  const evidence = {
    excerpts: [
      {
        check: "Lint",
        lines: [
          "npm error network request to https://registry.npmjs.org/x failed ECONNRESET registry",
        ],
      },
      { check: "Tests", lines: ["AssertionError: expected 3 but got 4"] },
    ],
  };
  const lint = signatureOf(evidence, { check: "Lint", repository: "o/r" });
  const tests = signatureOf(evidence, { check: "Tests", repository: "o/r" });
  assert.equal(lint.outage.kind, "registry");
  assert.equal(tests.outage, undefined);
  assert.notEqual(lint.signature, tests.signature);
  assert.equal(signatureOf(evidence, { check: "Build", repository: "o/r" }), undefined);
});

test("closing boilerplate alone gives no signature, so unrelated failures never merge", () => {
  const closing = [
    "##[error]Process completed with exit code 1.",
    "npm ERR! code ELIFECYCLE",
    "npm ERR! errno 1",
  ];
  assert.equal(signatureOf(ev(...closing), { check: "Tests", repository: "o/r" }), undefined);
  const a = signatureOf(ev("Error: cannot find module a", ...closing), {
    check: "Tests",
    repository: "o/r",
  });
  const b = signatureOf(ev("Error: cannot find module a", ...closing), {
    check: "Tests",
    repository: "o/other",
  });
  const inBuild = {
    excerpts: [{ check: "Build", lines: ["Error: cannot find module a", ...closing] }],
  };
  const c = signatureOf(inBuild, { check: "Build", repository: "o/r" });
  assert.ok(a.signature !== b.signature && a.signature !== c.signature);
  const matrix = (name) =>
    signatureOf(
      { excerpts: [{ check: name, lines: ["Error: cannot find module a"] }] },
      { check: name, repository: "o/r" },
    );
  assert.equal(matrix("Tests (node 22)").signature, matrix("Tests (node 20)").signature);
});

test("the threshold counts distinct heads, not the checks that failed on one head", () => {
  let ledger = emptyCorrelation();
  let sig;
  for (const check of ["A", "B", "C"]) {
    const o = {
      repository: "o/r",
      head: "1",
      check,
      pull: 1,
      evidence: { excerpts: [{ check, lines: ["Error: boom"] }] },
    };
    const r = recordFailure(ledger, o, { now: T0 });
    ledger = r.ledger;
    if (r.signature === sig || sig === undefined) sig = r.signature;
  }
  const same = Object.values(ledger.signatures);
  assert.ok(same.every((e) => e.failures.length === 1));
  const entry = {
    ...same[0],
    failures: ["A", "B", "C"].map((check) => ({ repository: "o/r", head: "1", check, at: T0 })),
  };
  const forced = { ...ledger, signatures: { x: entry } };
  assert.equal(recurrenceIssue(forced, "x", { threshold: 3 }), undefined);
  entry.failures.push(
    { repository: "o/r", head: "2", check: "A", at: T0 },
    { repository: "o/r", head: "3", check: "A", at: T0 },
  );
  assert.match(
    recurrenceIssue(forced, "x", { threshold: 3 }).body,
    /failed on 3 heads \(threshold 3\)/,
  );
});

test("two interleaved writers see each other: the second waits, then is suppressed", () => {
  const dir = mkdtempSync(join(tmpdir(), "correlate-"));
  try {
    const path = join(dir, "ledger.json");
    let inner;
    const first = updateCorrelation(path, (ledger) => {
      assert.throws(() => updateCorrelation(path, () => ({ ledger }), { lockTries: 2 }), {
        reason: "ledger-locked",
      });
      const r = recordFailure(ledger, obs(1, ["Error: boom"]), { now: T0 });
      inner = r.signature;
      return r;
    });
    const second = updateCorrelation(path, (ledger) =>
      recordFailure(ledger, obs(2, ["Error: boom"]), { now: T0 + 1 }),
    );
    assert.equal(first.investigate, true);
    assert.equal(second.investigate, false);
    assert.equal(second.sightings, 2);
    assert.equal(second.signature, inner);
    assert.equal(existsSync(`${path}.lock`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("twenty writers in separate processes lose no sighting and investigate once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "correlate-"));
  try {
    const path = join(dir, "ledger.json");
    const script = `
      import { updateCorrelation, recordFailure } from ${JSON.stringify(new URL("../cli/src/ci-recovery/correlate.mjs", import.meta.url).href)};
      const n = Number(process.argv[1]);
      const o = { repository: "o/r", head: String(n), check: "Tests", pull: n, evidence: { excerpts: [{ check: "Tests", lines: ["Error: boom"] }] } };
      const r = updateCorrelation(${JSON.stringify(path)}, (l) => recordFailure(l, o, { now: 1000 + n }));
      process.stdout.write(String(r.investigate));`;
    const outputs = await Promise.all(
      Array.from(
        { length: 20 },
        (_, n) =>
          new Promise((resolve, reject) => {
            const child = spawn(process.execPath, ["--input-type=module", "-e", script, String(n)]);
            let out = "";
            child.stdout.on("data", (d) => (out += d));
            child.on("error", reject);
            child.on("close", (code) =>
              code === 0 ? resolve(out) : reject(new Error(`exit ${code}`)),
            );
          }),
      ),
    );
    assert.equal(outputs.filter((o) => o === "true").length, 1);
    const [entry] = Object.values(loadCorrelation(path).signatures);
    assert.equal(entry.failures.length, 20);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a lock a dead writer left is broken, and a held lock is refused after bounded tries", () => {
  const dir = mkdtempSync(join(tmpdir(), "correlate-"));
  try {
    const path = join(dir, "ledger.json");
    writeFileSync(`${path}.lock`, JSON.stringify({ pid: 1, at: Date.now() - 60_000 }));
    assert.equal(updateCorrelation(path, (ledger) => ({ ledger, ok: true })).ok, true);
    writeFileSync(`${path}.lock`, JSON.stringify({ pid: 1, at: Date.now() }));
    assert.throws(() => updateCorrelation(path, (ledger) => ({ ledger }), { lockTries: 2 }), {
      reason: "ledger-locked",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a change that throws releases the lock", () => {
  const dir = mkdtempSync(join(tmpdir(), "correlate-"));
  try {
    const path = join(dir, "ledger.json");
    assert.throws(
      () =>
        updateCorrelation(path, () => {
          throw new Error("boom");
        }),
      /boom/,
    );
    assert.equal(existsSync(`${path}.lock`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
