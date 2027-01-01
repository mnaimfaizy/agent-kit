// Tables of approvals through their readers: the reader over GitHub's API and
// `release-approval.mjs check`, and for the three signed keys also the
// workflow's install step, the host's tool and the signed files' module.
// Integration: each runs over a clone, with keys made while the suite runs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, describe, it, test } from "node:test";

import { createTrustedReads } from "../cli/src/factory/security/trusted-reads.mjs";
import { createSignedFiles, TIME_PATTERN } from "../cli/src/security/signed-files.mjs";
import { APPROVAL_NAMESPACE } from "../cli/src/security/ssh-signature.mjs";
import { serialise } from "./candidate-manifest.mjs";
import { readApproval as readOnHost } from "./host-approval.mjs";
import { makeClone, runTool, setOf, SKIP, writeSet } from "./release-approval-fixtures.mjs";
import { WORKFLOW, readFile } from "./security-confidential-fixtures.mjs";
import {
  SKIP as INSTALL_SKIP,
  madeUpRelease,
  place,
  refusalOf,
  runChecked,
} from "./security-confidential-package-fixtures.mjs";
import { SET } from "./signed-files-fixtures.mjs";
import { signer } from "./ssh-signature-fixtures.mjs";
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
  "a signature alone": [(v) => (v.signature = SET.signature), INVALID],
  "an expiry alone": [(v) => (v.expires = SET.expires), INVALID],
  "a use alone": [(v) => (v.use = SET.use), INVALID],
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

const made = INSTALL_SKIP ? null : madeUpRelease();
let keys;
let key;
before(() => {
  if (INSTALL_SKIP) return;
  keys = signer();
  key = keys.key();
});
after(() => keys?.close());

/** Sets the three keys, the signature one that the suite's key makes over the rest. */
const signedFor =
  (use, expires, more = {}) =>
  (v) => {
    Object.assign(v, { use, expires, signature: null }, more);
    v.signature = keys.sign(key, APPROVAL_NAMESPACE, serialise(v));
  };
const set = (over) => (v) => Object.assign(v, over);
const inSignature = (signature) => set({ ...SET, signature });
const BODY = "A".repeat(265);

// Each answer stands in the readers' order: the workflow's install step, the
// release tool, the host's tool, the reader over the API, the signed files' module.
const TAKE = (signed) => [null, "ok", "ok", true, signed];
const REFUSE = ["approval", INVALID, INVALID, false, "form"];
const WITHDRAWN = ["withdrawn", "withdrawn", "withdrawn", false, "withdrawn"];
const SAME_COMMIT = ["verifier-commit", "verifier-commit", "verifier-commit", false, "form"];

const CASES = {
  "three null": [set({}), TAKE("unsigned")],
  "signed for tests": [(v) => signedFor("test", "2099-01-01T00:00:00Z")(v), TAKE("signed")],
  "signed for general use": [
    (v) => signedFor("general", "2099-01-01T00:00:00Z")(v),
    TAKE("signed"),
  ],
  "ended long ago": [(v) => signedFor("test", "2000-01-02T00:00:00Z")(v), TAKE("signed")],
  "a signature that no key made": [set(SET), TAKE("signature")],
  "a signature alone": [set({ signature: SET.signature }), REFUSE],
  "an expiry alone": [set({ expires: SET.expires }), REFUSE],
  "a use alone": [set({ use: SET.use }), REFUSE],
  "no signature": [set({ ...SET, signature: null }), REFUSE],
  "no expiry": [set({ ...SET, expires: null }), REFUSE],
  "no use": [set({ ...SET, use: null }), REFUSE],
  "another use": [set({ ...SET, use: "production" }), REFUSE],
  "a 30th of February": [set({ ...SET, expires: "2027-02-30T00:00:00Z" }), REFUSE],
  "a time with an offset": [set({ ...SET, expires: "2027-06-01T00:00:00+00:00" }), REFUSE],
  "parts of a second": [set({ ...SET, expires: "2027-06-01T00:00:00.5Z" }), REFUSE],
  "a time with a last line break": [set({ ...SET, expires: `${SET.expires}\n` }), REFUSE],
  "a signature with a line break": [inSignature(`${"A".repeat(70)}\n${"A".repeat(196)}==`), REFUSE],
  "a signature with a last line break": [inSignature(`${SET.signature}\n`), REFUSE],
  "one character less": [inSignature(`${"A".repeat(265)}==`), REFUSE],
  "one character more": [inSignature(`${"A".repeat(267)}==`), REFUSE],
  "another last character": [inSignature(`${BODY}B==`), REFUSE],
  "a signature that is a number": [inSignature(5), REFUSE],
  "a signature that is an object": [inSignature({}), REFUSE],
  "an expiry that is a number": [set({ ...SET, expires: 2027 }), REFUSE],
  "an expiry that is a list": [set({ ...SET, expires: [SET.expires] }), REFUSE],
  "a use that is false": [set({ ...SET, use: false }), REFUSE],
  "a use that is a list": [set({ ...SET, use: ["test"] }), REFUSE],
  "three false": [set({ signature: false, expires: false, use: false }), REFUSE],
  "withdrawn without a signature": [set({ state: "withdrawn" }), WITHDRAWN],
  "withdrawn with a signature": [
    (v) => signedFor("general", "2099-01-01T00:00:00Z", { state: "withdrawn" })(v),
    WITHDRAWN,
  ],
  "withdrawn with a mixture": [set({ state: "withdrawn", use: "test" }), REFUSE],
  // The signed files' module has a form of its own, so each other key is wrong once.
  "a version that is no pin": [(v) => (v.product.version = "7.x"), REFUSE],
  "an approver that is no login": [set({ approver: "-x" }), REFUSE],
  "another verifier path": [(v) => (v.verifier.files[0].path = "cli/x.mjs"), REFUSE],
  "the release's own commit as the verifier's": [
    (v) => (v.verifier.commit = v.release_commit),
    SAME_COMMIT,
  ],
};

const onHost = (folder) => {
  class Refused extends Error {}
  try {
    readOnHost({
      folder,
      now: Date.now(),
      after: false,
      releaseCheck: (at) => runTool(made.clone, ["check", at]),
      refuse: (detail) => {
        throw new Refused(detail);
      },
    });
    return "ok";
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    return e.message.split(":", 1)[0];
  }
};

describe("an approval's three signed keys", { skip: INSTALL_SKIP }, () => {
  for (const [name, [change, expected]] of Object.entries(CASES)) {
    it(`${name}: each reader answers as the table says`, () => {
      const files = made.setWith({ approval: change });
      const bytes = files["approval.json"];
      const folder = writeSet(made.clone.root, files);
      const installed = runChecked(place(files, { archive: made.archive }), "audit");
      const tool = runTool(made.clone, ["check", folder]);
      if (!expected[0]) assert.equal(installed.result, "success", installed.cli.log);
      assert.deepEqual(
        [
          refusalOf(installed.cli),
          tool.status === 0 ? "ok" : refusal(tool),
          onHost(folder),
          countedBy(bytes) !== null,
          createSignedFiles(key.publicKey).readApproval(bytes).status,
        ],
        expected,
      );
    });
  }

  it("is refused by the release tool without naming a value", () => {
    for (const over of [{ use: "planted-marker" }, { ...SET, signature: "planted-marker" }]) {
      const files = made.setWith({ approval: set(over) });
      const run = runTool(made.clone, ["check", writeSet(made.clone.root, files)]);
      assert.equal(
        run.stderr,
        "refused: approval-invalid: approval.json: signature, expires, use\n",
      );
      assert.equal(run.stdout, "");
    }
  });

  it("never ends the install step's jq in an error", () => {
    const program = /jq -ejcsS '\n([^']*)' approval\.json/.exec(readFile(WORKFLOW))[1];
    for (const [name, [change, expected]] of Object.entries(CASES)) {
      if (expected !== REFUSE) continue;
      const bytes = made.setWith({ approval: change })["approval.json"];
      const run = spawnSync("jq", ["-ejcsS", program], {
        input: bytes,
        env: { PATH: process.env.PATH },
        encoding: "utf8",
      });
      // It wrote nothing, or a text that the comparison then finds unlike the file.
      assert.ok(run.status === 0 || run.status === 4, `${name}: ${run.stderr}`);
      assert.equal(run.stderr, "", name);
      assert.ok(run.stdout !== bytes.toString("utf8"), name);
    }
  });

  it("uses one time pattern in the schema, the install step and the reader", () => {
    const schema = JSON.parse(readFile("scripts/release-approval.schema.json"));
    assert.equal(schema.properties.expires.anyOf[1].pattern, TIME_PATTERN);
    const texts = [
      ...readFile(WORKFLOW).matchAll(/def time: type == "string" and test\("(.*)"\);/g),
    ];
    assert.ok(texts.length > 1);
    for (const [, text] of texts) assert.equal(text, TIME_PATTERN);
    const reader = readFile("cli/src/factory/security/trusted-reads.mjs");
    assert.equal(
      /const TRUSTED_RELEASE_TIME = new RegExp\(\s*"(.*)",\s*"u",\s*\);/.exec(reader)[1],
      TIME_PATTERN,
    );
  });
});
