// Shared inputs for the Execution authority suites: one fully valid input per
// profile, built fresh on each call, with made-up ids, revisions, keys and
// times that are checked never to reach a result.

import { deliveryIdentity } from "../cli/src/security/audit-delivery.mjs";

export const SOURCE = 731942605;
export const DESTINATION = 864213097;
export const OTHER_ID = 593817264;
export const ISSUE = 482719;
export const HEAD = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";
export const BASE = "0f1e2d3c4b5a69788796a5b4c3d2e1f0abcdef01";
export const NEW_HEAD = "9d8c7b6a5f4e3d2c1b0a99887766554433221100";
export const OTHER_HEAD = "5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e";
export const NONCE = "c7f3e9a2-41d8-4b6e";
export const OTHER_NONCE = "b2a9d7c1-3e5f-4a80";
export const KEY = "exec-5d1f9a7c";
export const OTHER_KEY = "exec-77e01b3d";
export const IMPLEMENTATION = "impl-3e8b2c61";
export const OTHER_IMPLEMENTATION = "impl-60a4f2d9";
export const CREATED = 1766000000000;
export const EXPIRES = CREATED + 3600000;
export const AT = CREATED + 1200000;
export const CONFIRMED = AT + 60000;

/** Every value a result must never hold, as it would be written there. */
export const PLANTED = [
  SOURCE,
  DESTINATION,
  OTHER_ID,
  ISSUE,
  HEAD,
  BASE,
  NEW_HEAD,
  OTHER_HEAD,
  HEAD.slice(0, 7),
  NEW_HEAD.slice(0, 7),
  NONCE,
  OTHER_NONCE,
  KEY,
  OTHER_KEY,
  IMPLEMENTATION,
  OTHER_IMPLEMENTATION,
  CREATED,
  EXPIRES,
  AT,
  CONFIRMED,
].map(String);

export const KIND = { workflow: "platform", orchestrate: "host" };

export const identity = ({
  source = SOURCE,
  mode = "pr",
  head = HEAD,
  base = BASE,
  key = KEY,
} = {}) => ({
  version: 1,
  source,
  mode,
  head,
  ...(mode === "pr" ? { base } : {}),
  execution: key,
});

/** A receipt for `execution` at `destination`, its delivery identity computed unless given. */
export function receipt({
  execution = identity(),
  destination = DESTINATION,
  delivery,
  confirmed = CONFIRMED,
} = {}) {
  return {
    version: 1,
    delivery: delivery ?? deliveryIdentity(execution, destination),
    execution,
    destination,
    confirmed,
  };
}

export const item = (profile, overrides = {}) => ({
  kind: KIND[profile],
  claim: NONCE,
  source: SOURCE,
  mode: "pr",
  head: HEAD,
  base: BASE,
  key: KEY,
  implementation: IMPLEMENTATION,
  attempt: 1,
  completed: true,
  at: AT,
  ...overrides,
});

export const status = (claim = NONCE) => ({ kind: "status", claim });

/** The one fully valid input for a profile: it reaches `progress` with that profile shown. */
export function valid(profile = "workflow") {
  return {
    applicability: {
      delivery: "confidential",
      profile,
      destination: DESTINATION,
      head: HEAD,
      claim: NONCE,
    },
    task: { issue: ISSUE, source: SOURCE },
    revision: { mode: "pr", head: HEAD, base: BASE },
    implementation: IMPLEMENTATION,
    claim: {
      issue: ISSUE,
      engine: profile,
      claim: NONCE,
      stage: "security",
      created: CREATED,
      expires: EXPIRES,
      voided: false,
    },
    execution: [status(), item(profile)],
    attempt: { newest: 1 },
    delivery: receipt(),
    carry: null,
  };
}

export const CARRY = Object.freeze({
  to: NEW_HEAD,
  recorded: HEAD,
  carried: null,
  delivered: NONCE,
  descends: true,
  overlap: false,
  resolved: false,
});

/** A valid input whose head moved by one gate update the carry-over supports. */
export function carried(profile = "workflow") {
  const input = valid(profile);
  input.applicability.head = NEW_HEAD;
  input.carry = { ...CARRY };
  return input;
}

export const RESULT_KEYS = ["version", "decision", "reason", "authority", "delivery"];
