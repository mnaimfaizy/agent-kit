// One table of approvals, through the reader's check and through
// `release-approval.mjs check`. Integration: the tool runs over a clone.

import assert from "node:assert/strict";
import { test } from "node:test";

import { createTrustedReads } from "../cli/src/factory/security/trusted-reads.mjs";
import { serialise } from "./candidate-manifest.mjs";
import { makeClone, runTool, setOf, SKIP, writeSet } from "./release-approval-fixtures.mjs";
import { APPROVAL_AT, fileAnswer } from "./trusted-reads-fixtures.mjs";

const clone = SKIP ? null : makeClone();

const countedBy = (bytes) => {
  const gh = (args) => fileAnswer({ main: { [APPROVAL_AT]: bytes } }, args.at(-1));
  return createTrustedReads({ gh, wait: () => {} }, "o/r").approvalAt("main");
};

const INVALID = "approval-invalid";
const files = (change) => (v) => change(v.verifier.files);
/** `change` of the approval, and the tool's refusal; both refuse the case. */
const BOTH = {
  "another version of the form": [(v) => (v.version = 2), INVALID],
  "another kind": [(v) => (v.kind = "approval"), INVALID],
  "a key too many": [(v) => (v.more = null), INVALID],
  "a key missing": [(v) => delete v.approver, INVALID],
  "a key too many in the product": [(v) => (v.product.more = "x"), INVALID],
  "another product": [(v) => (v.product.name = "@made-up/other"), INVALID],
  "a version that is no pin": [(v) => (v.product.version = "7.x"), INVALID],
  "a short release commit": [(v) => (v.release_commit = v.release_commit.slice(1)), INVALID],
  "a release commit in capitals": [
    (v) => (v.release_commit = v.release_commit.toUpperCase()),
    INVALID,
  ],
  "a short expected digest": [(v) => (v.expected_sha256 = "a"), INVALID],
  "a short record digest": [(v) => (v.publication_record_sha256 = "a"), INVALID],
  "a short verifier commit": [(v) => (v.verifier.commit = "a"), INVALID],
  "a verifier file too few": [files((f) => f.pop()), INVALID],
  "a verifier file too many": [files((f) => f.push({ ...f[0] })), INVALID],
  "the verifier files in another order": [files((f) => f.reverse()), INVALID],
  "another verifier path": [files((f) => (f[0].path = "cli/x.mjs")), INVALID],
  "a key too many on a verifier file": [files((f) => (f[0].more = 1)), INVALID],
  "an approver that is no login": [(v) => (v.approver = "-x"), INVALID],
  "an approver over the length": [(v) => (v.approver = "a".repeat(40)), INVALID],
  "another state": [(v) => (v.state = "pending"), INVALID],
  "a withdrawn approval": [(v) => (v.state = "withdrawn"), "withdrawn"],
  "a signature": [(v) => (v.signature = "x"), "later-field"],
  "an expiry": [(v) => (v.expires = "2027-01-01"), "later-field"],
  "a use": [(v) => (v.use = {}), "later-field"],
  "the release's own commit as the verifier's": [
    (v) => (v.verifier.commit = v.release_commit),
    "verifier-commit",
  ],
};
/** Cases the reader takes, and the tool refuses because of another file of the set. */
const TOOL_ALONE = {
  "another expected.json than the digest names": [
    (v) => (v.expected_sha256 = "0".repeat(64)),
    "digest",
  ],
  "another version than expected.json holds": [
    (v) => (v.product.version = "7.1.0"),
    "expected-identity",
  ],
  "another release commit than expected.json holds": [
    (v) => (v.release_commit = "5".repeat(40)),
    "expected-identity",
  ],
  "another verifier file than the digest names": [
    files((f) => (f[0].sha256 = "0".repeat(64))),
    "digest",
  ],
};

const check = (change) => {
  const set = setOf(clone, { approval: change });
  const run = runTool(clone, ["check", writeSet(clone.root, set)]);
  return { bytes: set["approval.json"], run };
};
const refusal = (run) => /^refused: ([a-z-]+):/.exec(run.stderr)?.[1];

test("both take the good approval", { skip: SKIP }, () => {
  const { bytes, run } = check();
  assert.equal(run.status, 0, run.stderr);
  assert.equal(countedBy(bytes), clone.commits.release);
});

test("both refuse each case", { skip: SKIP }, () => {
  for (const [label, [change, reason]] of Object.entries(BOTH)) {
    const { bytes, run } = check(change);
    assert.equal(refusal(run), reason, label);
    assert.equal(countedBy(bytes), null, label);
  }
});

test("the tool alone refuses what another file of the set shows", { skip: SKIP }, () => {
  for (const [label, [change, reason]] of Object.entries(TOOL_ALONE)) {
    const { bytes, run } = check(change);
    assert.equal(refusal(run), reason, label);
    assert.notEqual(countedBy(bytes), null, label);
  }
});

test("both refuse bytes that are not the canonical form", { skip: SKIP }, () => {
  const good = setOf(clone);
  const text = good["approval.json"].toString("utf8");
  const value = JSON.parse(text);
  for (const [label, other] of Object.entries({
    "a last newline": `${text}\n`,
    indented: JSON.stringify(value, null, 2),
    "a byte order mark": `\uFEFF${text}`,
    "a key twice": text.replace('"kind":', '"kind":"release-approval","kind":'),
    "keys in another order": JSON.stringify(Object.fromEntries(Object.entries(value).reverse())),
    "no JSON": text.slice(1),
    "a list": serialise([value]).toString("utf8"),
    "not UTF-8": Buffer.from([0x7b, 0xff, 0x7d]),
  })) {
    const bytes = Buffer.from(other);
    const set = { ...good, "approval.json": bytes };
    const run = runTool(clone, ["check", writeSet(clone.root, set)]);
    assert.equal(refusal(run), INVALID, label);
    assert.equal(countedBy(bytes), null, label);
  }
});
