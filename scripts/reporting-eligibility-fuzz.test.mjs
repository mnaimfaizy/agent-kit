// Feeds many malformed and odd inputs, from a fixed seed, through the
// production export of Reporting eligibility. Whatever comes in, nothing
// throws, nothing is admitted, and nothing that asks for `confidential` in any
// reading is not-in-force. Unit: it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import { guarded, reportingEligibility } from "../cli/src/security/eligibility.mjs";
import {
  ARCHIVE,
  COMMIT,
  DESTINATION,
  INSPECTED,
  PRIVATE_TEXT,
  SOURCE,
  ALL_DEMONSTRATED,
  input,
  policyText,
} from "./reporting-eligibility-fixtures.mjs";

const SEED = 0x5eed1136;
const CASES = 40_000;

const REASONS = new Set([
  "untrusted-override",
  "trusted-settings-unknown",
  "unknown-version",
  "settings-invalid",
  "input-invalid",
  "settings-conflict",
  "source-not-permitted",
  "unsupported-profile",
  "deep-scan",
  "unsupported-combination",
  "fallback-configured",
  "no-active-key",
  "dormant",
]);

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const random = mulberry32(SEED);
const pick = (list) => list[Math.floor(random() * list.length)];
const chance = (p) => random() < p;

const WORDS = [
  "version",
  "delivery",
  "private",
  "confidential",
  "destination",
  "source",
  "profile",
  "workflow",
  "orchestrate",
  "cli",
  "id",
  "qualified",
  "stage",
  "preview",
  "general",
  "state",
  "present",
  "absent",
  "unreadable",
  "text",
  "kind",
  "deep_scan",
  "fix_pass",
  "email",
  "commit",
  "archive",
  "facts",
  "value",
  "unknown",
  "head_policy",
  "__proto__",
  "constructor",
  "",
  ...INSPECTED,
  ...ALL_DEMONSTRATED,
];

function primitive() {
  return pick([
    () => pick(WORDS),
    () => pick([0, 1, -1, 2, SOURCE, DESTINATION, 1.5, 2 ** 53, Number.NaN, Infinity, -0]),
    () => pick([true, false, null, undefined]),
    () => COMMIT,
    () => ARCHIVE,
    () => 10n,
    () => Symbol(pick(WORDS)),
    () => "x".repeat(Math.floor(random() * 50)),
  ])();
}

function odd(depth) {
  if (depth > 3 || chance(0.35)) return primitive();
  return pick([
    () =>
      Object.fromEntries(
        Array.from({ length: Math.floor(random() * 4) }, () => [pick(WORDS), odd(depth + 1)]),
      ),
    () => Array.from({ length: Math.floor(random() * 4) }, () => odd(depth + 1)),
    () => {
      const o = Object.create(null);
      o[pick(WORDS)] = odd(depth + 1);
      return o;
    },
    () => new Proxy({ [pick(WORDS)]: odd(depth + 1) }, {}),
    () => {
      const o = {};
      Object.defineProperty(o, pick(WORDS), { get: () => odd(depth + 1), enumerable: true });
      return o;
    },
    () => {
      const o = { [pick(WORDS)]: odd(depth + 1) };
      o[Symbol("s")] = 1;
      return o;
    },
    () => {
      const o = {};
      Object.defineProperty(o, pick(WORDS), { value: odd(depth + 1), enumerable: false });
      return o;
    },
    () => Object.create({ [pick(WORDS)]: odd(depth + 1) }),
    () => new Date(0),
    () => new Map([[pick(WORDS), 1]]),
    () => () => true,
    () => {
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();
      return proxy;
    },
    () => {
      let nested = {};
      for (let i = 0; i < 2000; i++) nested = { run: nested };
      return nested;
    },
  ])();
}

function policyTextVariant() {
  return pick([
    () => PRIVATE_TEXT,
    () => policyText(pick(["workflow", "orchestrate"])),
    () => policyText("workflow", { [pick(WORDS)]: primitiveJson() }),
    () => `{"version":1,"delivery":"private","delivery":"confidential"}`,
    () => `{"version":1,"delivery":"confidential","delivery":"private"}`,
    () => `{"version":1,"deliv\\u0065ry":"private","delivery":"confidential"}`,
    () => `{"version":1,"delivery":"\\u0063onfidential"}`,
    () => `{"version":1,"delivery":"private","x":"confidential"}`,
    () => `{"version":1.0,"delivery":"private"}`,
    () => `\uFEFF${PRIVATE_TEXT}`,
    () => ` ${PRIVATE_TEXT}\n`,
    () =>
      JSON.stringify(
        Object.fromEntries(
          Array.from({ length: Math.floor(random() * 6) }, () => [pick(WORDS), primitiveJson()]),
        ),
      ),
    () => JSON.stringify([PRIVATE_TEXT]),
    () => "[".repeat(5000) + "]".repeat(5000),
    () => `{"a":`.repeat(3000) + "1" + "}".repeat(3000),
    () => PRIVATE_TEXT.slice(0, Math.floor(random() * PRIVATE_TEXT.length)),
    () => String(primitive()),
  ])();
}

function primitiveJson() {
  return pick([
    "private",
    "confidential",
    1,
    2,
    SOURCE,
    DESTINATION,
    null,
    true,
    { id: DESTINATION },
    [1],
  ]);
}

function nearValid() {
  const value = chance(0.5)
    ? input(pick(["workflow", "orchestrate"]))
    : { policy: { state: "absent" } };
  if (chance(0.6))
    value.policy = {
      state: pick(["present", "present", "absent", "unreadable", "x"]),
      text: policyTextVariant(),
    };
  if (value.policy.state !== "present" && chance(0.8)) delete value.policy.text;
  if (chance(0.3)) value.head_policy = { state: "present", text: policyTextVariant() };
  const mutations = Math.floor(random() * 3);
  for (let i = 0; i < mutations; i++) {
    const part = pick(["run", "kit", "facts", "policy", "top"]);
    const target = part === "top" ? value : value[part];
    if (typeof target !== "object" || target === null) continue;
    // A generated part may be a revoked proxy, which throws on any use here.
    try {
      if (Array.isArray(target)) {
        target.push(
          pick([{ id: pick(WORDS), value: pick([true, false, "unknown", primitive()]) }, odd(1)]),
        );
      } else if (chance(0.5)) {
        target[pick(WORDS)] = odd(1);
      } else {
        delete target[pick(Object.keys(target))];
      }
    } catch {
      continue;
    }
  }
  return value;
}

const stringTokens = (text) =>
  [...text.matchAll(/"(?:[^"\\]|\\.)*"/g)].map((m) => {
    try {
      return JSON.parse(m[0]);
    } catch {
      return m[0];
    }
  });

// Not-in-force is right only when the policy is absent, or when its text is
// private under every reading: exactly `version` and `delivery`, once each,
// and no string anywhere in it spelling another value.
function privateInEveryReading(value) {
  const policy = value.policy;
  if (policy.state === "absent") return Object.keys(policy).length === 1;
  if (policy.state !== "present" || typeof policy.text !== "string") return false;
  let doc;
  try {
    doc = JSON.parse(policy.text);
  } catch {
    return false;
  }
  const tokens = stringTokens(policy.text).sort();
  return (
    typeof doc === "object" &&
    doc !== null &&
    Object.keys(doc).length === 2 &&
    doc.version === 1 &&
    doc.delivery === "private" &&
    JSON.stringify(tokens) === JSON.stringify(["delivery", "private", "version"]) &&
    !/[.eE]/.test(policy.text.replace(/"(?:[^"\\]|\\.)*"/g, ""))
  );
}

test(`${CASES} odd inputs from seed ${SEED}: nothing throws, nothing is admitted, nothing confidential is not-in-force`, () => {
  const began = Date.now();
  const seen = new Map();
  for (let i = 0; i < CASES; i++) {
    const value = chance(0.3) ? odd(0) : nearValid();
    let result;
    let calls = 0;
    try {
      ({ result } = guarded(value, () => calls++));
    } catch (error) {
      assert.fail(`case ${i} threw: ${error}`);
    }
    assert.ok(Object.isFrozen(result));
    assert.equal(result.version, 1);
    assert.notEqual(result.outcome, "admitted", `case ${i}`);
    assert.equal(calls, result.outcome === "not-in-force" ? 1 : 0);
    if (result.outcome === "refused") assert.ok(REASONS.has(result.reason), result.reason);
    else assert.equal(result.reason, null);
    if (result.outcome === "not-in-force") {
      assert.ok(
        privateInEveryReading(value),
        `case ${i}: not-in-force for ${String(value?.policy?.text)}`,
      );
    }
    assert.deepEqual(result.facts, { inspected: {}, demonstrated: {} });
    const again = reportingEligibility(value);
    assert.equal(again.outcome, result.outcome);
    seen.set(result.reason ?? result.outcome, (seen.get(result.reason ?? result.outcome) ?? 0) + 1);
  }
  // The generator must still reach the outcomes worth checking.
  for (const expected of [
    "not-in-force",
    "dormant",
    "untrusted-override",
    "settings-invalid",
    "input-invalid",
  ]) {
    assert.ok(seen.get(expected) > 0, `no case reached ${expected}`);
  }
  assert.ok(Date.now() - began < 20_000, "the fuzz run is meant to take a few seconds");
});
