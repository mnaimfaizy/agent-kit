// Shared synthetic inputs for the Reporting eligibility suites. Every id,
// commit and digest is made up, and chosen so a test can search the result
// for it.

import assert from "node:assert/strict";

import { keyId } from "../cli/src/security/transfer-key-set.mjs";
import { CLI_VERSION } from "../cli/src/tags.mjs";

export const SOURCE = 7340001;
export const DESTINATION = 7340002;
export const OTHER = 7340003;
export const OWNER = 7340004;
export const PUBLISHER = 7340005;
export const COMMIT = "c0ffee".padEnd(40, "1");
export const ARCHIVE = `sha256:${"d1".repeat(32)}`;
export const NAME = "synthetic-owner/synthetic-name";
/** A key entry of the Transfer key set, for a made-up recipient of `letter`. */
export function keyOf(letter, state, until) {
  const recipient = `age1pq1${letter.repeat(60)}`;
  return { id: keyId(recipient), recipient, state, ...(until === undefined ? {} : { until }) };
}
export const ACTIVE_KEY = keyOf("q", "active");
export const KEYS = { version: 1, keys: [ACTIVE_KEY] };
export const PLANTED = [
  String(SOURCE),
  String(DESTINATION),
  String(OTHER),
  String(OWNER),
  String(PUBLISHER),
  COMMIT,
  ARCHIVE,
  NAME,
  ACTIVE_KEY.id,
  ACTIVE_KEY.recipient,
];

export const INSPECTED = [
  "destination-identity",
  "destination-private",
  "destination-readers",
  "destination-integrations",
  "protection",
];
export const DEMONSTRATED = {
  workflow: ["publisher-isolation", "encrypted-transfer", "notification-containment"],
  orchestrate: ["publisher-isolation", "teardown-first", "notification-containment"],
};
export const ALL_DEMONSTRATED = [
  "publisher-isolation",
  "encrypted-transfer",
  "teardown-first",
  "notification-containment",
];

export const START = 1_000_000;
export const END = 2_000_000;
export const NOW = 1_500_000;

export const PREVIEW = { kind: "preview", version: CLI_VERSION };
export const DORMANT = { kind: "dormant" };

export const policyText = (profile = "workflow", extra = {}) =>
  JSON.stringify({
    version: 1,
    delivery: "confidential",
    destination: { id: DESTINATION },
    source: SOURCE,
    owner: OWNER,
    publisher: PUBLISHER,
    operators: [],
    profile,
    transfer_keys: KEYS,
    ...extra,
  });

export const PRIVATE_TEXT = JSON.stringify({ version: 1, delivery: "private" });

/** A complete, valid input for a `confidential` policy of `profile`. */
export function input(profile = "workflow", over = {}) {
  if (typeof profile !== "string") return input("workflow", profile);
  return {
    policy: { state: "present", text: policyText(profile) },
    run: {
      kind: profile,
      source: SOURCE,
      deep_scan: false,
      fix_pass: false,
      email: false,
    },
    kit: { commit: COMMIT, archive: ARCHIVE },
    facts: INSPECTED.map((id) => ({ id, value: true })),
    ...over,
  };
}

export const verified = (record) => ({ status: "verified", record });

export function records(profile = "workflow") {
  return {
    qualification: { tag: `v${CLI_VERSION}`, commit: COMMIT },
    publication: { digest: ARCHIVE, unexplained_difference: false },
    session: {
      source: SOURCE,
      destination: DESTINATION,
      profile,
      window: { start: START, end: END },
      facts: DEMONSTRATED[profile].map((id) => ({ id, value: true })),
    },
  };
}

/** A verifier that answers from `answers` and records each question asked. */
export function fakeVerifier(answers) {
  const asked = [];
  const answer = (question) => (release) => {
    asked.push(question);
    const a = answers[question];
    return typeof a === "function" ? a(release) : a;
  };
  return {
    asked,
    qualification: answer("qualification"),
    publication: answer("publication"),
    session: answer("session"),
  };
}

/** Answers that admit a fully valid input of `profile`. */
export function admitting(profile = "workflow", change = {}) {
  const r = records(profile);
  return {
    qualification: verified(r.qualification),
    publication: verified(r.publication),
    session: verified(r.session),
    ...change,
  };
}

/** The result holds none of the planted values, and only its five keys. */
export function assertClean(result) {
  assert.deepEqual(Object.keys(result).sort(), [
    "facts",
    "outcome",
    "proposal",
    "reason",
    "version",
  ]);
  assert.equal(result.version, 1);
  assert.equal(typeof result.proposal, "boolean");
  assert.deepEqual(Object.keys(result.facts).sort(), ["demonstrated", "inspected"]);
  for (const level of Object.values(result.facts)) {
    for (const v of Object.values(level)) assert.ok([true, false, "unknown"].includes(v));
  }
  assert.ok(Object.isFrozen(result));
  const text = JSON.stringify(result);
  for (const planted of PLANTED) assert.ok(!text.includes(planted), `result holds ${planted}`);
}

/**
 * Runs `input` through `guarded` with a spy start and checks the result.
 * A refusal must leave start uncalled; any other outcome calls it once.
 */
export function expect(check, value, outcome, reason = null) {
  const calls = [];
  const { result, started } = check.guarded(value, (r) => calls.push(r));
  assertClean(result);
  assert.equal(result.outcome, outcome, `outcome (reason ${result.reason})`);
  assert.equal(result.reason, reason);
  if (outcome === "refused") {
    assert.equal(calls.length, 0, "start was called for a refusal");
    assert.equal(started, false);
  } else {
    assert.equal(calls.length, 1, "start was not called once");
    assert.equal(calls[0], result);
    assert.equal(started, true);
  }
  return result;
}

export const refused = (check, value, reason) => expect(check, value, "refused", reason);
