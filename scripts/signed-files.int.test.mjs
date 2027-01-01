// The two signed files read with signatures the real ssh-keygen made, with keys
// made while the suite runs, and the time pattern under jq. Without either
// program the suite fails.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { after, before, describe as nodeDescribe, it } from "node:test";

import {
  TIME_PATTERN,
  createSignedFiles,
  readApproval,
  readSession,
} from "../cli/src/security/signed-files.mjs";
import { APPROVAL_NAMESPACE, SESSION_NAMESPACE } from "../cli/src/security/ssh-signature.mjs";
import { SET, approval, bytes, session } from "./signed-files-fixtures.mjs";
import { SKIP, signer } from "./ssh-signature-fixtures.mjs";

const describe = (name, fn) => nodeDescribe(name, { skip: SKIP }, fn);

let keys;
let key;
let files;
before(() => {
  if (SKIP) return;
  keys = signer();
  key = keys.key();
  files = createSignedFiles(key.publicKey);
});
after(() => keys?.close());

const signed = (values, namespace) => ({
  ...values,
  signature: keys.sign(key, namespace, bytes({ ...values, signature: null })),
});
const { use, expires } = SET;
const KINDS = [
  ["session", "readSession", SESSION_NAMESPACE, () => session()],
  ["approval", "readApproval", APPROVAL_NAMESPACE, () => approval({ use, expires })],
];

for (const [kind, read, namespace, values] of KINDS) {
  describe(`a signed ${kind}`, () => {
    it("is signed, with its values and the digest of the whole file", () => {
      const file = signed(values(), namespace);
      assert.deepEqual(files[read](bytes(file)), {
        status: "signed",
        values: file,
        sha256: createHash("sha256").update(bytes(file)).digest("hex"),
      });
    });

    it("is not signed after any of its values changes", () => {
      const file = signed(values(), namespace);
      for (const [name, change] of [
        ["approver", { approver: "someone-else" }],
        ...(kind === "session"
          ? [
              ["runs", { runs: 4 }],
              ["end", { end: "2027-03-09T00:00:00Z" }],
              ["source", { source: 7340003 }],
            ]
          : [
              ["use", { use: "general" }],
              ["expires", { expires: "2027-07-01T00:00:00Z" }],
            ]),
      ]) {
        const got = files[read](bytes({ ...file, ...change }));
        assert.equal(got.status, "signature", name);
        assert.equal(got.check, "signature", name);
      }
    });

    it("counts only for its own namespace", () => {
      for (const other of [SESSION_NAMESPACE, APPROVAL_NAMESPACE, "file", "git", "made-up"]) {
        const got = files[read](bytes(signed(values(), other)));
        assert.equal(got.status === "signed", other === namespace, other);
      }
      // Of the same length as the right one, so that the form's length lets it through.
      const near = files[read](bytes(signed(values(), namespace.replace(/v1$/, "v2"))));
      assert.deepEqual([near.status, near.check], ["signature", "namespace"]);
    });

    it("never passes as the other kind", () => {
      const file = bytes(signed(values(), namespace));
      const other = kind === "session" ? "readApproval" : "readSession";
      assert.deepEqual(files[other](file), { status: "form", place: "the file" });
    });

    it("is refused for another key, by a build with none, and by this build", () => {
      const file = signed(values(), namespace);
      const theirs = createSignedFiles(keys.key().publicKey)[read](bytes(file));
      assert.deepEqual([theirs.status, theirs.check], ["signature", "key"]);
      const build = { readSession, readApproval }[read](bytes(file));
      assert.equal(build.status, "signature");
      // The build holds no key yet, or one that is not the suite's.
      assert.ok(["no-key", "key"].includes(build.check), build.check);
      const none = createSignedFiles(null)[read](bytes(file));
      assert.deepEqual([none.status, none.check], ["signature", "no-key"]);
    });
  });
}

describe("an approval's reading", () => {
  it("gives signed whether or not its end has passed", () => {
    for (const end of ["2000-01-01T00:00:00Z", "2099-12-31T23:59:59Z"]) {
      const file = signed(approval({ use, expires: end }), APPROVAL_NAMESPACE);
      assert.equal(files.readApproval(bytes(file)).status, "signed", end);
    }
  });

  it("gives withdrawn for a signed one, also when the signature still fits", () => {
    const file = signed(approval({ use, expires, state: "withdrawn" }), APPROVAL_NAMESPACE);
    assert.equal(files.readApproval(bytes(file)).status, "withdrawn");
    const before = signed(approval({ use, expires }), APPROVAL_NAMESPACE);
    const after = { ...before, state: "withdrawn" };
    assert.equal(files.readApproval(bytes(after)).status, "withdrawn");
  });

  it("refuses a signature in the right form that no key made", () => {
    const got = files.readApproval(bytes(approval(SET)));
    assert.deepEqual([got.status, got.check], ["signature", "form"]);
  });
});

describe("the time pattern under jq", () => {
  it("takes what it takes in JavaScript", () => {
    const pattern = new RegExp(TIME_PATTERN, "u");
    const two = (n) => String(n).padStart(2, "0");
    const texts = [
      "2027-01-01T00:00:00Z\n",
      "\n2027-01-01T00:00:00Z",
      "2027-01-01T00:00:00Z ",
      "202\u0667-01-01T00:00:00Z",
      "2027-01-01T23:59:59Z",
      "2027-01-01T24:00:00Z",
      "2027-01-01T00:60:00Z",
      "2027-01-01T00:00:60Z",
    ];
    for (let year = 1999; year <= 2100; year += 1) {
      for (let month = 1; month <= 13; month += 1) {
        for (const day of [0, 1, 28, 29, 30, 31, 32]) {
          texts.push(`${year}-${two(month)}-${two(day)}T00:00:00Z`);
        }
      }
    }
    const run = spawnSync("jq", ["-c", "--arg", "p", TIME_PATTERN, "map(test($p))"], {
      input: JSON.stringify(texts),
      env: { PATH: process.env.PATH },
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    const taken = JSON.parse(run.stdout);
    assert.equal(taken.length, texts.length);
    assert.deepEqual(
      texts.filter((text, i) => taken[i] !== pattern.test(text)),
      [],
    );
  });
});
