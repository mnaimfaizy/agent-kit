import { test } from "node:test";
import assert from "node:assert/strict";
import { categorise, classify } from "../cli/src/ci-recovery/classify.mjs";
import { parse } from "../cli/src/ci-recovery/contracts.mjs";

const TIP = "b".repeat(40);
const base = (...results) => ({ status: "available", tip: TIP, results });
const at = (check, conclusion, signature) => ({
  sha: TIP,
  check,
  conclusion,
  ...(signature ? { signature } : {}),
});
const one = (failure, b) => classify({ failures: [failure], base: b }).findings[0];

test("the same signature at the current base tip is inherited, with no Attempt spent", () => {
  const { findings, routes } = classify({
    failures: [{ id: "f1", check: "Tests", signature: "s" }],
    base: base(at("Tests", "failure", "s")),
  });
  assert.equal(findings[0].origin, "inherited");
  assert.deepEqual(routes, [
    { finding: "f1", destination: "incident-tracking", spendsAttempt: false, base: TIP },
  ]);
});

test("unknown is never promoted: a name match without a signature stays a lead", () => {
  const f = one({ id: "f1", check: "Tests" }, base(at("Tests", "failure", "s")));
  assert.equal(f.origin, "unknown");
  assert.ok(f.observations.some((o) => o.kind === "origin-suspected" && o.value === "inherited"));
});

test("a base that cannot prove either way leaves every origin unknown", () => {
  for (const b of [
    undefined,
    { status: "unavailable" },
    base(),
    base(at("Tests", "cancelled")),
    base(at("Tests", "skipped")),
  ]) {
    assert.equal(one({ id: "f1", check: "Tests", signature: "s" }, b).origin, "unknown");
  }
});

test("a check the base never ran is not introduced", () => {
  assert.equal(one({ id: "f1", check: "New job" }, base(at("Other", "success"))).origin, "unknown");
});

test("a base that passes, or fails differently, makes the failure introduced", () => {
  assert.equal(one({ id: "f1", check: "Lint" }, base(at("Lint", "success"))).origin, "introduced");
  const f = one({ id: "f1", check: "Tests", signature: "a" }, base(at("Tests", "failure", "b")));
  assert.equal(f.origin, "introduced");
  assert.ok(f.observations.some((o) => o.kind === "coincidental-name"));
});

test("one failing base result with the same signature is enough beside others that differ", () => {
  const f = one(
    { id: "f1", check: "Tests", signature: "a" },
    base(at("Tests", "failure", "b"), at("Tests", "failure", "a")),
  );
  assert.equal(f.origin, "inherited");
});

test("category comes from a trusted hint, then conclusion, then check name", () => {
  assert.equal(categorise({ check: "Lint", category: "security" }), "security");
  assert.equal(categorise({ check: "Lint", category: "nonsense" }), "lint");
  assert.equal(categorise({ check: "Whatever", conclusion: "startup_failure" }), "infrastructure");
  assert.equal(categorise({ check: "Prettier check" }), "format");
  assert.equal(categorise({ check: "Contract tests" }), "contract");
  assert.equal(categorise({ check: "Deploy" }), "unknown");
  assert.equal(categorise({ check: "Tests", conclusion: "timed_out" }), "test");
});

test("an infrastructure failure is external whatever the base says", () => {
  const f = one(
    { id: "f1", check: "Install", category: "infrastructure" },
    base(at("Install", "success")),
  );
  assert.equal(f.origin, "external");
});

test("the findings are a valid contract record", () => {
  const { findings } = classify({
    failures: [
      { id: "f1", check: "Tests", signature: "s" },
      { id: "f2", check: "Lint" },
    ],
    base: base(at("Tests", "failure", "s"), at("Lint", "success")),
  });
  const record = parse({
    version: 1,
    run: {
      provider: "github-actions",
      repository: "example/repo",
      runId: "1",
      attempt: 1,
      workflow: "CI",
      head: { sha: "a".repeat(40) },
      conclusion: "failure",
      checks: [
        { name: "Tests", conclusion: "failure" },
        { name: "Lint", conclusion: "failure" },
      ],
    },
    owner: { kind: "pull-request", id: "example/repo#1", source: "trusted-record" },
    findings,
  });
  assert.deepEqual(
    record.findings.map((f) => f.origin),
    ["inherited", "introduced"],
  );
});
