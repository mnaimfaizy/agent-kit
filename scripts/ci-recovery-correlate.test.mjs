import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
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
} from "../cli/src/ci-recovery/correlate.mjs";
import { ACTION_KINDS } from "../cli/src/ci-recovery/contracts.mjs";
import * as correlate from "../cli/src/ci-recovery/correlate.mjs";

const T0 = Date.parse("2026-12-01T00:00:00Z");
const ev = (...lines) => ({ excerpts: [{ lines }] });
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
