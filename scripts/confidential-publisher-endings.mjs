// The endings the publisher suites share: the transfer refusals that are
// final, each a setup over a workspace, and the helpers that build them.

import { writeFileSync } from "node:fs";

import { executionOf, SUBJECT } from "./audit-delivery-fakes.mjs";
import { fakeIdentity, fakeKey, keySet, recordFor } from "./audit-transfer-fakes.mjs";
import { IDENTITY, KEY, START, policyOf } from "./confidential-publisher-fakes.mjs";

export const SUBJ = SUBJECT["full-medium"];
export const OTHER = fakeKey(2, "active");
export const OTHER_IDENTITY = fakeIdentity(2);
// A second key that opens: the set may hold one active key only.
export const RETIRING = { ...OTHER, state: "retiring", until: START + 10 ** 9 };
export const BOTH = JSON.stringify({ [KEY.id]: IDENTITY, [OTHER.id]: OTHER_IDENTITY });
export const ANOTHER_KIT = "0.0.1";
export const LIMIT = 1_048_576 + 4096;

export const policyWith = (ws, ...keys) =>
  writeFileSync(ws.policy, JSON.stringify(policyOf({ transfer_keys: keySet(...keys) })));
export const revoked = { ...KEY, state: "revoked" };
export const sealAs = (ws, record, subject = SUBJ, identity = IDENTITY) =>
  ws.age.seal(
    ws.transfer,
    { ...recordFor(subject, { key: KEY.id, execution: ws.identity }), ...record },
    subject,
    identity,
  );
export const sealedToOther = (ws) => {
  ws.age.pair(OTHER, OTHER_IDENTITY);
  sealAs(ws, { key: OTHER.id }, SUBJ, OTHER_IDENTITY);
};

// Each final row: its setup, and the calls it needs. `kit` is the publisher's own unless named.
export const FINAL = {
  "key-revoked, and no other held key opens it": { prepare: (ws) => policyWith(ws, revoked) },
  "key-revoked, the transfer's own time passed too": {
    prepare: (ws) => {
      policyWith(ws, revoked);
      sealAs(ws, { expires_at: START + 1 });
    },
    now: () => START + 2,
  },
  "oversized, kit is the publisher's": {
    prepare: (ws) => {
      writeFileSync(ws.transfer, Buffer.alloc(LIMIT + 1, 0x61));
      ws.facts();
    },
  },
  "oversized, also past --not-after with a revoked key": {
    prepare: (ws) => {
      policyWith(ws, revoked);
      writeFileSync(ws.transfer, Buffer.alloc(LIMIT + 1, 0x61));
      ws.facts();
    },
    over: { "not-after": String(START) },
  },
  "malformed, kit is the publisher's": { prepare: (ws) => ws.age.seal(ws.transfer, {}, {}) },
  "digest-mismatch, kit is the publisher's": {
    prepare: (ws) =>
      ws.age.seal(
        ws.transfer,
        recordFor(SUBJECT["full-clean"], { key: KEY.id, execution: ws.identity }),
        SUBJ,
      ),
  },
  "binding-mismatch on execution": {
    prepare: (ws) => sealAs(ws, { execution: executionOf(SUBJ, "run-2") }),
  },
  "binding-mismatch on destination": { prepare: (ws) => sealAs(ws, { destination: 1 }) },
  "binding-mismatch on key": { prepare: (ws) => sealAs(ws, { key: OTHER.id }) },
  // The other-key check opens with every held identity, so a third open fails too.
  "unopenable: the held identity checks, and three opens fail": {
    prepare: (ws) => ws.age.failOpens(3),
  },
  "unopenable: sealed to an identity no one holds": {
    prepare: (ws) => sealAs(ws, {}, SUBJ, fakeIdentity(9)),
  },
  "a subject whose envelope is not the Execution identity's": {
    prepare: (ws) => {
      const pr = SUBJECT["pr-introduced"];
      ws.age.seal(ws.transfer, recordFor(pr, { key: KEY.id, execution: ws.identity }), pr);
    },
  },
};
