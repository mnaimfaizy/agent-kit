// Reporting eligibility: the reporting policy, what a caller may pass, and the
// refusals before the verifier is asked (rows 1 to 14), through the
// production export and the test factory. Unit: it starts nothing.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  BUILD_STAGE,
  createReportingEligibility,
  guarded,
  readReportingPolicy,
  reportingEligibility,
} from "../cli/src/security/eligibility.mjs";
import { hasRepeatedKey } from "../cli/src/security/repeated-key.mjs";
import {
  ACTIVE_KEY,
  ARCHIVE,
  COMMIT,
  DESTINATION,
  DORMANT,
  KEYS,
  NAME,
  OTHER,
  OWNER,
  PREVIEW,
  PUBLISHER,
  PRIVATE_TEXT,
  SOURCE,
  admitting,
  expect,
  fakeVerifier,
  input,
  keyOf,
  policyText,
  refused,
} from "./reporting-eligibility-fixtures.mjs";

const production = { reportingEligibility, guarded };
const preview = (answers = admitting()) =>
  createReportingEligibility({
    stage: PREVIEW,
    verifier: fakeVerifier(answers),
    now: () => 1_500_000,
  });
const present = (text) => ({ state: "present", text });
const withPolicy = (text, over = {}) => input("workflow", { policy: present(text), ...over });

test("with the policy absent, or delivery private, every run is not-in-force", () => {
  const policies = [{ state: "absent" }, present(PRIVATE_TEXT)];
  let count = 0;
  for (const policy of policies) {
    for (const kind of ["workflow", "orchestrate", "cli"]) {
      for (const deep_scan of [false, true]) {
        for (const fix_pass of [false, true]) {
          for (const email of [false, true]) {
            for (const withKit of [false, true]) {
              for (const withFacts of [false, true]) {
                const value = { policy, run: { kind, source: SOURCE, deep_scan, fix_pass, email } };
                if (withKit) value.kit = { commit: COMMIT, archive: ARCHIVE };
                if (withFacts) value.facts = [{ id: "protection", value: true }];
                for (const check of [production, preview()]) {
                  const result = expect(check, value, "not-in-force");
                  assert.deepEqual(result.facts, { inspected: {}, demonstrated: {} });
                  count++;
                }
              }
            }
          }
        }
      }
    }
  }
  assert.equal(count, 2 * 3 * 2 * 2 * 2 * 2 * 2 * 2);
});

test("not-in-force needs no run, kit or facts at all", () => {
  expect(production, { policy: { state: "absent" } }, "not-in-force");
  expect(production, { policy: present(PRIVATE_TEXT) }, "not-in-force");
});

test("row 1: a key 2 does not define, under any name and at any level", () => {
  const names = [
    "qualified",
    "stage",
    "verifier",
    "answer",
    "publisher-isolation",
    "delivery",
    "reporting_policy",
  ];
  const places = [
    (v, k) => ({ ...v, [k]: true }),
    (v, k) => ({ ...v, policy: { ...v.policy, [k]: "x" } }),
    (v, k) => ({ ...v, head_policy: { ...v.policy, [k]: "x" } }),
    (v, k) => ({ ...v, run: { ...v.run, [k]: true } }),
    (v, k) => ({ ...v, kit: { ...v.kit, [k]: "verified" } }),
    (v, k) => ({ ...v, facts: [...(v.facts ?? []), { id: "protection", value: true, [k]: true }] }),
    (v, k) => ({ ...v, run: { ...v.run, kind: { [k]: "preview" } } }),
    (v, k) => ({ ...v, policy: { state: "present", text: { [k]: { status: "verified" } } } }),
  ];
  for (const base of [input(), { policy: { state: "absent" } }, withPolicy(PRIVATE_TEXT)]) {
    for (const place of places) {
      for (const name of names) {
        for (const check of [production, preview()]) {
          refused(check, place(base, name), "untrusted-override");
        }
      }
    }
  }
});

test("row 1: an extra key holding a stage, a verifier answer or a demonstrated fact", () => {
  const smuggled = [
    { stage: PREVIEW },
    { verifier: admitting() },
    { qualification: admitting().qualification },
    { session: admitting().session },
    { demonstrated: [{ id: "publisher-isolation", value: true }] },
    { now: 1_500_000 },
  ];
  for (const extra of smuggled) {
    refused(preview(), { ...input(), ...extra }, "untrusted-override");
    refused(preview(), { ...input(), run: { ...input().run, ...extra } }, "untrusted-override");
  }
});

test("row 1: data that is not plain", () => {
  const getter = input();
  Object.defineProperty(getter.run, "email", { get: () => false, enumerable: true });
  const symbol = input();
  symbol.run[Symbol("stage")] = "preview";
  const hidden = input();
  Object.defineProperty(hidden.kit, "commit", { value: COMMIT, enumerable: false });
  const inherited = input({ run: Object.assign(Object.create({ email: false }), input().run) });
  const inheritedTop = Object.assign(Object.create({ facts: [] }), input());
  class Run {}
  const instance = input({ run: Object.assign(new Run(), input().run) });
  const arrayRun = input({ run: [input().run] });
  const arrayPolicy = input({ policy: [present(policyText())] });
  const arrayKit = input({ kit: [] });
  const arrayLeaf = input({ run: { ...input().run, source: [SOURCE] } });
  const objectFacts = input({ facts: { protection: true } });
  const emptyObjectFacts = input({ facts: {} });
  const nestedArrayFact = input({ facts: [[{ id: "protection", value: true }]] });
  const sparse = input();
  sparse.facts = new Array(2);
  sparse.facts[1] = { id: "protection", value: true };
  const arrayExtra = input();
  arrayExtra.facts.stage = "preview";
  const proxy = input({ run: new Proxy(input().run, {}) });
  const { proxy: revoked, revoke } = Proxy.revocable({}, {});
  revoke();
  const revokedRun = input({ run: revoked });
  const date = input({ kit: new Date(0) });
  const fn = input({ run: { ...input().run, kind: () => "workflow" } });
  const boxed = input({ run: { ...input().run, kind: Object("workflow") } });
  const map = input({ kit: new Map() });
  for (const value of [
    getter,
    symbol,
    hidden,
    inherited,
    inheritedTop,
    instance,
    arrayRun,
    arrayPolicy,
    arrayKit,
    arrayLeaf,
    objectFacts,
    emptyObjectFacts,
    nestedArrayFact,
    sparse,
    arrayExtra,
    proxy,
    revokedRun,
    new Proxy(input(), {}),
    date,
    fn,
    boxed,
    map,
  ]) {
    refused(preview(), value, "untrusted-override");
    refused(production, value, "untrusted-override");
  }
});

test("row 1: the input is read once, and no trap or getter runs", () => {
  let touched = 0;
  const handler = new Proxy({}, { get: () => (touched++, undefined) });
  refused(production, input({ run: new Proxy(input().run, handler) }), "untrusted-override");
  const value = input();
  Object.defineProperty(value.run, "email", {
    get: () => (touched++, false),
    enumerable: true,
  });
  refused(production, value, "untrusted-override");
  assert.equal(touched, 0);
});

test("row 1: a null prototype is plain data", () => {
  const value = Object.assign(Object.create(null), input());
  value.run = Object.assign(Object.create(null), value.run);
  refused(production, value, "dormant");
});

test("row 1 comes first: an extra key with an invalid or unreadable policy", () => {
  refused(production, { policy: present("not json"), extra: 1 }, "untrusted-override");
  refused(production, { policy: { state: "unreadable" }, extra: 1 }, "untrusted-override");
  refused(
    production,
    { policy: { state: "absent" }, run: { qualified: true } },
    "untrusted-override",
  );
});

test("row 2: the input is not an object, or is an array", () => {
  for (const value of [
    undefined,
    null,
    0,
    1,
    "x",
    true,
    Symbol("x"),
    10n,
    () => {},
    [],
    [input()],
  ]) {
    refused(production, value, "trusted-settings-unknown");
  }
});

test("row 2: the policy is missing, unreadable or not one of its three forms", () => {
  const { policy, ...noPolicy } = input();
  assert.ok(policy);
  for (const p of [
    undefined,
    null,
    "absent",
    5,
    {},
    { state: "unreadable" },
    { state: "present" },
    { state: "present", text: 5 },
    { state: "present", text: null },
    { state: "absent", text: PRIVATE_TEXT },
    { state: "unreadable", text: PRIVATE_TEXT },
    { state: "missing" },
    { text: PRIVATE_TEXT },
  ]) {
    refused(
      production,
      p === undefined ? noPolicy : { ...noPolicy, policy: p },
      "trusted-settings-unknown",
    );
  }
});

test("row 3: the policy's version is missing or not 1", () => {
  for (const text of [
    JSON.stringify({ delivery: "confidential" }),
    JSON.stringify({ version: 2, delivery: "private" }),
    JSON.stringify({ version: "1", delivery: "private" }),
    JSON.stringify({ version: null, delivery: "private" }),
    JSON.stringify({ version: 0 }),
    JSON.stringify({}),
  ]) {
    refused(production, withPolicy(text), "unknown-version");
  }
});

test("row 4: the policy text is not a JSON object", () => {
  for (const text of [
    "",
    "not json",
    "[]",
    '"x"',
    "null",
    "1",
    "true",
    "\uFEFF" + PRIVATE_TEXT,
    "{",
    "{}{}",
  ]) {
    refused(production, withPolicy(text), "settings-invalid");
  }
});

test("row 4: a policy that breaks a rule of 1", () => {
  const c = {
    version: 1,
    delivery: "confidential",
    destination: { id: DESTINATION },
    source: SOURCE,
    owner: OWNER,
    publisher: PUBLISHER,
    operators: [],
    profile: "workflow",
    transfer_keys: KEYS,
  };
  const without = (key) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== key));
  const cases = [
    { version: 1 },
    { version: 1, delivery: "public" },
    { version: 1, delivery: "Private" },
    { version: 1, delivery: "private", profile: "workflow" },
    { version: 1, delivery: "private", qualified: true },
    { version: 1, delivery: "private", source: SOURCE },
    { ...c, qualified: true },
    { ...c, stage: "preview" },
    { ...c, destination: NAME },
    { ...c, destination: { id: NAME } },
    { ...c, destination: { id: DESTINATION, name: NAME } },
    { ...c, destination: DESTINATION },
    { ...c, destination: [DESTINATION] },
    { ...c, source: NAME },
    { ...c, source: String(SOURCE) },
    { ...c, source: { id: SOURCE } },
    { ...c, source: 0 },
    { ...c, source: -1 },
    { ...c, source: 2 ** 53 },
    { ...c, destination: { id: 0 } },
    ...["owner", "publisher"].flatMap((key) => [
      { ...c, [key]: 0 },
      { ...c, [key]: -1 },
      { ...c, [key]: 2 ** 53 },
      { ...c, [key]: String(c[key]) },
      { ...c, [key]: { id: c[key] } },
      { version: 1, delivery: "private", [key]: c[key] },
    ]),
    { version: 1, delivery: "private", owner: OWNER, publisher: PUBLISHER },
    { ...c, profile: "cli" },
    { ...c, profile: "Workflow" },
    without("destination"),
    without("source"),
    without("profile"),
    without("owner"),
    without("publisher"),
    without("transfer_keys"),
    without("delivery"),
    { version: 1, delivery: "private", transfer_keys: KEYS },
    { version: 1, delivery: "private", transfer_keys: { version: 1, keys: [] } },
  ];
  for (const doc of cases) refused(production, withPolicy(JSON.stringify(doc)), "settings-invalid");
});

test("row 4: a number in the policy text not written as digits", () => {
  for (const text of [
    `{"version":1.0,"delivery":"private"}`,
    `{"version":1e0,"delivery":"private"}`,
    policyText().replace(String(SOURCE), `${SOURCE}.0`),
    policyText().replace(String(DESTINATION), `${DESTINATION - 1}.6`),
    policyText().replace(String(DESTINATION), `${DESTINATION}e0`),
    policyText().replace(String(SOURCE), "9007199254740990.6"),
    policyText().replace(String(OWNER), `${OWNER}.0`),
    policyText().replace(String(PUBLISHER), `${PUBLISHER - 1}.5`),
    policyText().replace(String(PUBLISHER), `${PUBLISHER}e0`),
  ]) {
    refused(production, withPolicy(text), "settings-invalid");
  }
});

test("row 4: a repeated key in any object of the policy, in either order", () => {
  const texts = [
    `{"version":1,"delivery":"private","delivery":"confidential","destination":{"id":${DESTINATION}},"source":${SOURCE},"profile":"workflow"}`,
    `{"version":1,"delivery":"confidential","delivery":"private"}`,
    `{"version":1,"delivery":"private","delivery":"private"}`,
    `{"version":1,"delivery":"private","deliv\\u0065ry":"private"}`,
    `{"version":1,"version":1,"delivery":"private"}`,
    policyText().replace(`{"id":${DESTINATION}}`, `{"id":${DESTINATION},"id":${DESTINATION}}`),
    policyText().replace(`"profile":"workflow"`, `"profile":"workflow","profile":"workflow"`),
  ];
  for (const text of texts) {
    assert.ok(hasRepeatedKey(text), text);
    refused(production, withPolicy(text), "settings-invalid");
    refused(preview(), withPolicy(text), "settings-invalid");
  }
});

test("row 4: a key set transferKeySet refuses, one condition each", () => {
  const RETIRING = keyOf("p", "retiring", 1_000);
  const REVOKED = keyOf("z", "revoked");
  const x25519 = `age1${"q".repeat(58)}`;
  const sets = {
    "not an object": "keys",
    "a list": [ACTIVE_KEY],
    "an empty object": {},
    "no version": { keys: [ACTIVE_KEY] },
    "version 2": { version: 2, keys: [ACTIVE_KEY] },
    "no keys": { version: 1 },
    "keys not a list": { version: 1, keys: ACTIVE_KEY },
    "an extra key": { ...KEYS, active: ACTIVE_KEY.id },
    "an X25519 recipient": { version: 1, keys: [{ ...keyOf("q", "active"), recipient: x25519 }] },
    "an id that is not the recipient's": { version: 1, keys: [{ ...ACTIVE_KEY, id: RETIRING.id }] },
    "an id of another form": { version: 1, keys: [{ ...ACTIVE_KEY, id: "sha256:ABC" }] },
    "a repeated id": { version: 1, keys: [ACTIVE_KEY, { ...ACTIVE_KEY, state: "revoked" }] },
    "a repeated recipient": { version: 1, keys: [ACTIVE_KEY, { ...ACTIVE_KEY }] },
    "two active keys": { version: 1, keys: [ACTIVE_KEY, keyOf("p", "active")] },
    "a retiring key without until": { version: 1, keys: [keyOf("p", "retiring")] },
    "until on an active key": { version: 1, keys: [{ ...ACTIVE_KEY, until: 1_000 }] },
    "until on a revoked key": { version: 1, keys: [{ ...REVOKED, until: 1_000 }] },
    "a negative until": { version: 1, keys: [keyOf("p", "retiring", -1)] },
    "an until that is not a number": { version: 1, keys: [keyOf("p", "retiring", "1000")] },
    "an unknown state": { version: 1, keys: [{ ...ACTIVE_KEY, state: "paused" }] },
    "a key with an identity": { version: 1, keys: [{ ...ACTIVE_KEY, identity: "x" }] },
    "a key without its state": {
      version: 1,
      keys: [{ id: ACTIVE_KEY.id, recipient: ACTIVE_KEY.recipient }],
    },
  };
  for (const [name, transfer_keys] of Object.entries(sets)) {
    const text = policyText("workflow", { transfer_keys });
    assert.deepEqual(readReportingPolicy(text), { reason: "settings-invalid" }, name);
    refused(production, withPolicy(text), "settings-invalid");
    refused(preview(), withPolicy(text), "settings-invalid");
  }
});

test("row 4: an until of 0, or one not written as digits, though the key set takes it", () => {
  const until = (value) =>
    policyText("workflow", {
      transfer_keys: { version: 1, keys: [keyOf("p", "retiring", 7)] },
    }).replace('"until":7', `"until":${value}`);
  assert.match(until(7), /"until":7\}/);
  for (const value of ["0", "7.0", "7e0", "0.5"]) {
    refused(production, withPolicy(until(value)), "settings-invalid");
  }
  expect(production, withPolicy(until(7)), "refused", "no-active-key");
});

test("the repeated-key walk reads keys, not values or strings", () => {
  assert.equal(
    hasRepeatedKey(`{"a":"a","b":["a","a"],"c":{"a":1},"d":"{\\"a\\":1,\\"a\\":2}"}`),
    false,
  );
  assert.equal(hasRepeatedKey(`[{"a":1},{"a":2}]`), false);
  assert.equal(hasRepeatedKey(`[{"a":1,"b":{"a":2},"a":3}]`), true);
  assert.equal(hasRepeatedKey(`{"x":[{"y":1,"y":2}]}`), true);
});

test("row 5: run, kit or facts missing or breaking a rule of 2", () => {
  const base = input();
  const { run, kit, facts, ...rest } = base;
  assert.ok(run && kit && facts);
  const changed = (part, value) => ({ ...base, [part]: value });
  const runWith = (over) => changed("run", { ...base.run, ...over });
  const runWithout = (key) =>
    changed("run", Object.fromEntries(Object.entries(base.run).filter(([k]) => k !== key)));
  const cases = [
    { ...rest, kit, facts },
    { ...rest, run, facts },
    { ...rest, run, kit },
    changed("run", null),
    changed("run", "workflow"),
    changed("run", {}),
    changed("kit", null),
    changed("kit", COMMIT),
    changed("facts", null),
    changed("facts", "protection"),
    runWith({ kind: "Workflow" }),
    runWith({ kind: "deep-scan" }),
    runWith({ kind: {} }),
    runWith({ source: NAME }),
    runWith({ source: String(SOURCE) }),
    runWith({ source: 0 }),
    runWith({ source: -SOURCE }),
    runWith({ source: SOURCE + 0.5 }),
    runWith({ source: 2 ** 53 }),
    runWith({ source: Number.NaN }),
    runWith({ deep_scan: "false" }),
    runWith({ fix_pass: 0 }),
    runWith({ email: null }),
    ...["kind", "source", "deep_scan", "fix_pass", "email"].map(runWithout),
    changed("kit", { commit: COMMIT.toUpperCase() }),
    changed("kit", { commit: COMMIT.slice(1) }),
    changed("kit", { commit: 5 }),
    changed("kit", { archive: "d1".repeat(32) }),
    changed("kit", { archive: `sha512:${"d1".repeat(32)}` }),
    changed("kit", { archive: ARCHIVE.toUpperCase() }),
    changed("kit", { archive: null }),
    changed("facts", [5]),
    changed("facts", [null]),
    changed("facts", [{ id: "protection" }]),
    changed("facts", [{ value: true }]),
    changed("facts", [{ id: "protection", value: "yes" }]),
    changed("facts", [{ id: "protection", value: null }]),
    changed("facts", [{ id: "protection", value: 1 }]),
    changed("facts", [{ id: "qualified", value: true }]),
    changed("facts", [{ id: "Protection", value: true }]),
    changed("facts", [
      { id: "protection", value: true },
      { id: "protection", value: true },
    ]),
    changed("facts", [{ id: "publisher-isolation", value: true }]),
    changed("facts", [{ id: "encrypted-transfer", value: true }]),
    changed("facts", [{ id: "teardown-first", value: true }]),
    changed("facts", [{ id: "notification-containment", value: true }]),
  ];
  for (const value of cases) {
    refused(production, value, "input-invalid");
    refused(preview(), value, "input-invalid");
  }
});

test("row 5: kit may give the commit, the archive, both or neither", () => {
  for (const kit of [
    {},
    { commit: COMMIT },
    { archive: ARCHIVE },
    { commit: COMMIT, archive: ARCHIVE },
  ]) {
    refused(production, input("workflow", { kit }), "dormant");
  }
});

test("row 6: the destination is the source", () => {
  const text = JSON.stringify({
    version: 1,
    delivery: "confidential",
    destination: { id: SOURCE },
    source: SOURCE,
    owner: OWNER,
    publisher: PUBLISHER,
    operators: [],
    profile: "workflow",
    transfer_keys: KEYS,
  });
  refused(production, withPolicy(text), "settings-conflict");
  refused(preview(), withPolicy(text), "settings-conflict");
});

test("row 6: the publisher is the owner", () => {
  for (const same of [OWNER, PUBLISHER]) {
    const text = policyText("workflow", { owner: same, publisher: same });
    refused(production, withPolicy(text), "settings-conflict");
    refused(preview(), withPolicy(text), "settings-conflict");
  }
});

test("row 6 comes after row 5 and before row 7, as for the destination", () => {
  const conflict = policyText("workflow", { publisher: OWNER });
  refused(production, { ...input(), policy: present(conflict), run: undefined }, "input-invalid");
  refused(
    production,
    input("workflow", { policy: present(conflict), run: { ...input().run, source: OTHER } }),
    "settings-conflict",
  );
});

test("row 7: the run's source is not the policy's", () => {
  const value = input("workflow", { run: { ...input().run, source: DESTINATION } });
  refused(production, value, "source-not-permitted");
  refused(preview(), value, "source-not-permitted");
});

test("row 8: a cli run, or a profile that is not the run's kind", () => {
  const as = (profile, kind) => input(profile, { run: { ...input().run, kind } });
  for (const value of [
    as("workflow", "cli"),
    as("orchestrate", "cli"),
    as("workflow", "orchestrate"),
    as("orchestrate", "workflow"),
  ]) {
    refused(production, value, "unsupported-profile");
    refused(preview(admitting("workflow")), value, "unsupported-profile");
    refused(preview(admitting("orchestrate")), value, "unsupported-profile");
  }
});

test("rows 9 to 11: a Deep scan, a Fix pass, any email", () => {
  const run = (over) => input("workflow", { run: { ...input().run, ...over } });
  for (const check of [production, preview()]) {
    refused(check, run({ deep_scan: true }), "deep-scan");
    refused(check, run({ fix_pass: true }), "unsupported-combination");
    refused(check, run({ email: true }), "fallback-configured");
  }
});

test("the first failure is the one returned", () => {
  refused(production, { ...withPolicy("not json"), extra: true }, "untrusted-override");
  refused(
    production,
    input("workflow", { run: { ...input().run, deep_scan: true, email: true } }),
    "deep-scan",
  );
  refused(
    production,
    input("workflow", { run: { ...input().run, deep_scan: true, fix_pass: true, email: true } }),
    "deep-scan",
  );
  refused(
    production,
    input("workflow", { run: { ...input().run, fix_pass: true, email: true } }),
    "unsupported-combination",
  );
  refused(
    production,
    input("workflow", { run: { ...input().run, kind: "cli", deep_scan: true } }),
    "unsupported-profile",
  );
  refused(
    production,
    input("workflow", { run: { ...input().run, source: DESTINATION, kind: "cli" } }),
    "source-not-permitted",
  );
  refused(
    production,
    input("workflow", { kit: null, run: { ...input().run, source: DESTINATION } }),
    "input-invalid",
  );
  refused(production, withPolicy(JSON.stringify({ version: 2, delivery: "x" })), "unknown-version");
  const conflict = policyText("workflow", { destination: { id: SOURCE } });
  refused(production, { ...input(), policy: present(conflict), run: undefined }, "input-invalid");
  refused(
    production,
    input("workflow", { policy: present(conflict), run: { ...input().run, source: OTHER } }),
    "settings-conflict",
  );
});

test("row 12: a key set with no active key is a valid policy, refused no-active-key", () => {
  const sets = [
    [],
    [keyOf("p", "retiring", 1_000)],
    [keyOf("z", "revoked")],
    [keyOf("p", "retiring", 1_000), keyOf("z", "revoked")],
    [{ ...ACTIVE_KEY, state: "revoked" }],
  ];
  for (const keys of sets) {
    const text = policyText("workflow", { transfer_keys: { version: 1, keys } });
    assert.ok(readReportingPolicy(text).doc, "a valid policy");
    for (const profile of ["workflow", "orchestrate"]) {
      const value = input(profile, {
        policy: present(policyText(profile, { transfer_keys: { version: 1, keys } })),
      });
      const verifier = fakeVerifier(admitting(profile));
      const check = createReportingEligibility({ stage: PREVIEW, verifier, now: () => 1_500_000 });
      refused(production, value, "no-active-key");
      refused(check, value, "no-active-key");
      assert.deepEqual(verifier.asked, [], "the verifier is never asked");
    }
  }
});

test("row 12 comes after row 11 and before row 13", () => {
  const none = policyText("workflow", { transfer_keys: { version: 1, keys: [] } });
  for (const [over, reason] of [
    [{ email: true }, "fallback-configured"],
    [{ fix_pass: true }, "unsupported-combination"],
    [{ deep_scan: true }, "deep-scan"],
    [{ kind: "cli" }, "unsupported-profile"],
    [{ source: OTHER }, "source-not-permitted"],
  ]) {
    refused(production, withPolicy(none, { run: { ...input().run, ...over } }), reason);
  }
  const check = createReportingEligibility({ stage: { kind: "preview", version: "0.0.0" } });
  refused(check, withPolicy(none), "no-active-key");
  refused(check, input(), "interim-release");
});

test("row 13: the production export is dormant for a fully valid confidential input", () => {
  for (const profile of ["workflow", "orchestrate"]) {
    const result = refused(production, input(profile), "dormant");
    assert.deepEqual(result.facts, { inspected: {}, demonstrated: {} });
  }
});

test("row 13: a dormant stage never asks the verifier", () => {
  const verifier = fakeVerifier(admitting());
  const check = createReportingEligibility({ stage: DORMANT, verifier, now: () => 1_500_000 });
  refused(check, input(), "dormant");
  refused(check, input("orchestrate"), "dormant");
  assert.deepEqual(verifier.asked, []);
});

test("row 14: a preview stage of another version", () => {
  const verifier = fakeVerifier(admitting());
  for (const version of ["0.0.0", `${PREVIEW.version}.1`, `v${PREVIEW.version}`]) {
    const check = createReportingEligibility({
      stage: { kind: "preview", version },
      verifier,
      now: () => 1_500_000,
    });
    refused(check, input(), "interim-release");
  }
  assert.deepEqual(verifier.asked, []);
});

test("switch-only bypass: no switch in the input or the policy qualifies a release", () => {
  refused(production, input(), "dormant");
  refused(createReportingEligibility({ stage: PREVIEW }), input(), "preview-unqualified");
  refused(production, withPolicy(policyText("workflow", { qualified: true })), "settings-invalid");
  refused(preview(), withPolicy(policyText("workflow", { qualified: true })), "settings-invalid");
  const repeated = [
    `{"version":1,"delivery":"private","delivery":"confidential","destination":{"id":${DESTINATION}},"source":${SOURCE},"profile":"workflow"}`,
    `{"version":1,"delivery":"confidential","delivery":"private","destination":{"id":${DESTINATION}},"source":${SOURCE},"profile":"workflow"}`,
  ];
  for (const text of repeated) {
    refused(production, withPolicy(text), "settings-invalid");
    refused(preview(), withPolicy(text), "settings-invalid");
  }
});

test("head_policy: a difference gives proposal true and nothing else changes", () => {
  const cases = [
    [{ policy: { state: "absent" } }, "not-in-force", null],
    [withPolicy(PRIVATE_TEXT), "not-in-force", null],
    [input(), "refused", "dormant"],
    [input("workflow", { run: { ...input().run, deep_scan: true } }), "refused", "deep-scan"],
    [withPolicy("not json"), "refused", "settings-invalid"],
  ];
  const heads = [
    { state: "absent" },
    { state: "unreadable" },
    present(PRIVATE_TEXT + " "),
    present(policyText("orchestrate")),
    present(policyText("workflow", { qualified: true })),
    present("not json"),
  ];
  for (const [value, outcome, reason] of cases) {
    const plain = expect(production, value, outcome, reason);
    assert.equal(plain.proposal, false);
    for (const head of heads) {
      if (head.state === value.policy.state && head.text === value.policy.text) continue;
      const result = expect(production, { ...value, head_policy: head }, outcome, reason);
      assert.equal(result.proposal, true);
      assert.deepEqual({ ...result, proposal: false }, { ...plain });
    }
    const same = expect(
      production,
      { ...value, head_policy: { ...value.policy } },
      outcome,
      reason,
    );
    assert.equal(same.proposal, value.policy.text === "not json");
  }
});

test("head_policy is never read as a setting", () => {
  const value = { policy: { state: "absent" }, head_policy: present(policyText()) };
  const result = expect(production, value, "not-in-force");
  assert.equal(result.proposal, true);
  refused(production, { ...input(), head_policy: present(PRIVATE_TEXT) }, "dormant");
});

test("the test factory refuses a stage outside its two forms", () => {
  for (const stage of [
    undefined,
    null,
    "dormant",
    { kind: "general" },
    { kind: "general", version: PREVIEW.version },
    { kind: "preview" },
    { kind: "preview", version: 1 },
    { kind: "preview", version: "" },
    { kind: "dormant", version: PREVIEW.version },
    { kind: "preview", version: PREVIEW.version, qualified: true },
  ]) {
    assert.throws(() => createReportingEligibility({ stage }), /stage/);
  }
});

test("the production export never admits a fully valid input with every fact", () => {
  for (const profile of ["workflow", "orchestrate"]) {
    for (const kit of [
      {},
      { commit: COMMIT },
      { archive: ARCHIVE },
      { commit: COMMIT, archive: ARCHIVE },
    ]) {
      refused(production, input(profile, { kit }), "dormant");
    }
  }
});

test("BUILD_STAGE is the frozen stage the production export runs at", () => {
  assert.ok(Object.isFrozen(BUILD_STAGE));
  assert.deepEqual({ ...BUILD_STAGE }, { kind: "dormant" });
  const atBuildStage = createReportingEligibility({ stage: BUILD_STAGE });
  for (const value of [input(), input("orchestrate"), withPolicy(PRIVATE_TEXT)]) {
    assert.deepEqual(atBuildStage.reportingEligibility(value), reportingEligibility(value));
  }
});

test("readReportingPolicy reads a policy text as the check's own path does", () => {
  const texts = [
    policyText(),
    policyText("orchestrate"),
    PRIVATE_TEXT,
    "not json",
    "[]",
    JSON.stringify({ version: 2, delivery: "private" }),
    policyText("workflow", { owner: 0 }),
    policyText().replace(String(OWNER), `${OWNER}.0`),
    `{"version":1,"delivery":"private","delivery":"private"}`,
  ];
  for (const text of texts) {
    const read = readReportingPolicy(text);
    const checked = reportingEligibility(withPolicy(text));
    if (read.reason) {
      assert.deepEqual(Object.keys(read), ["reason"], text);
      assert.equal(checked.reason, read.reason, text);
    } else {
      assert.deepEqual(read.doc, JSON.parse(text), text);
      assert.notEqual(checked.reason, "settings-invalid", text);
      assert.notEqual(checked.reason, "unknown-version", text);
    }
  }
});
