import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CONTRACT_VERSION,
  headId,
  runAttemptId,
  serialise,
  parse,
  parseOwner,
  parseAction,
  decide,
  emptyLedger,
} from "../cli/src/ci-recovery/contracts.mjs";

const fixture = () =>
  JSON.parse(
    readFileSync(new URL("./fixtures/ci-recovery/mixed-failure.json", import.meta.url), "utf8"),
  );

test("a mixed failure with several origins round-trips", () => {
  const record = parse(fixture());
  assert.equal(record.version, CONTRACT_VERSION);
  assert.deepEqual(
    new Set(record.findings.map((f) => f.origin)),
    new Set(["inherited", "introduced", "external"]),
  );
  assert.deepEqual(parse(serialise(record)), record);
  assert.equal(serialise(parse(serialise(record))), serialise(record));
});

test("head and run attempt identities are stable and distinct per attempt", () => {
  const { run } = parse(fixture());
  assert.equal(headId(run), "example/repo@0123456789abcdef0123456789abcdef01234567");
  assert.equal(runAttemptId(run), "github-actions:example/repo:9001:2");
  assert.notEqual(runAttemptId(run), runAttemptId({ ...run, attempt: 3 }));
});

test("malformed ownership is rejected", () => {
  assert.throws(
    () => parseOwner({ kind: "pull-request", id: "x#1", source: "branch-name" }),
    /source/,
  );
  assert.throws(
    () => parseOwner({ kind: "everyone", id: "x#1", source: "trusted-record" }),
    /kind/,
  );
  assert.throws(() => parseOwner({ kind: "pull-request", source: "trusted-record" }), /id/);
  assert.throws(() => parseOwner(null), /owner/);
  const bad = fixture();
  bad.owner.source = "pr-description";
  assert.throws(() => parse(bad), /source/);
});

test("unknown observations are retained, and an unrecognised category degrades to unknown", () => {
  const raw = fixture();
  raw.findings[0].category = "quantum";
  raw.findings[0].observations.push({ kind: "future-kind", value: { nested: true } });
  const record = parse(raw);
  const finding = record.findings[0];
  assert.equal(finding.category, "unknown");
  assert.ok(
    finding.observations.some((o) => o.kind === "unrecognised-category" && o.value === "quantum"),
  );
  assert.ok(finding.observations.some((o) => o.kind === "future-kind" && o.value.nested === true));
  assert.deepEqual(parse(serialise(record)), record);
});

test("a job retry is distinguished from a code repair", () => {
  const retry = parseAction({ kind: "retry-job", head: "a".repeat(40), jobs: ["tests"] });
  const repair = parseAction({
    kind: "repair-code",
    head: "a".repeat(40),
    patchDigest: "sha256:abc",
  });
  assert.equal(retry.changesHead, false);
  assert.equal(repair.changesHead, true);
  assert.throws(
    () => parseAction({ kind: "retry-job", head: "a".repeat(40), patchDigest: "sha256:abc" }),
    /retry-job/,
  );
  assert.throws(() => parseAction({ kind: "repair-code", head: "a".repeat(40) }), /patchDigest/);
  assert.throws(() => parseAction({ kind: "retry-job", head: "a".repeat(40), jobs: [] }), /jobs/);
  assert.throws(() => parseAction({ kind: "delete-branch", head: "a".repeat(40) }), /kind/);
});

test("replaying the same event yields no second decision", () => {
  const record = parse(fixture());
  const event = { id: "evt-1", run: record.run };
  const first = decide(emptyLedger(), event, { kind: "monitor", head: record.run.head.sha });
  assert.equal(first.replay, false);
  assert.equal(first.decision.event, "evt-1");
  const second = decide(first.ledger, event, {
    kind: "retry-job",
    head: record.run.head.sha,
    jobs: ["tests"],
  });
  assert.equal(second.replay, true);
  assert.equal(second.decision, first.decision);
  assert.deepEqual(second.ledger, first.ledger);
  const otherAttempt = decide(
    first.ledger,
    { id: "evt-1", run: { ...record.run, attempt: 3 } },
    {
      kind: "monitor",
      head: record.run.head.sha,
    },
  );
  assert.equal(otherAttempt.replay, false);
});

test("the ledger is not mutated by a decision", () => {
  const ledger = emptyLedger();
  const record = parse(fixture());
  decide(ledger, { id: "e", run: record.run }, { kind: "monitor", head: record.run.head.sha });
  assert.deepEqual(ledger, emptyLedger());
});

test("a record of another version is refused", () => {
  const raw = fixture();
  raw.version = 2;
  assert.throws(() => parse(raw), /version/);
});

test("a decision for another head is refused, and finding ids must be unique", () => {
  const record = parse(fixture());
  assert.throws(
    () =>
      decide(
        emptyLedger(),
        { id: "e", run: record.run },
        { kind: "monitor", head: "b".repeat(40) },
      ),
    /head/,
  );
  const dup = fixture();
  dup.findings[1].id = dup.findings[0].id;
  assert.throws(() => parse(dup), /unique/);
});

test("a finding with no category or origin degrades to unknown and still round-trips", () => {
  const raw = fixture();
  delete raw.findings[1].category;
  delete raw.findings[1].origin;
  const record = parse(raw);
  assert.equal(record.findings[1].category, "unknown");
  assert.equal(record.findings[1].origin, "unknown");
  assert.deepEqual(parse(serialise(record)), record);
});

test("a finding naming a check the run does not have is refused", () => {
  const raw = fixture();
  raw.findings[0].check = "Nonexistent";
  assert.throws(() => parse(raw), /names no check/);
});
