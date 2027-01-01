// The signature check against what the real ssh-keygen writes, with keys made
// while the suite runs. Without ssh-keygen the suite fails.

import assert from "node:assert/strict";
import { after, before, describe as nodeDescribe, it } from "node:test";

import {
  APPROVAL_NAMESPACE,
  SESSION_NAMESPACE,
  checkSignature,
  createSignatureCheck,
  keyFingerprint,
} from "../cli/src/security/ssh-signature.mjs";
import { SKIP, compose, parts, signer, uint32, wire } from "./ssh-signature-fixtures.mjs";

const describe = (name, fn) => nodeDescribe(name, { skip: SKIP }, fn);

const OK = { ok: true };
const no = (reason) => ({ ok: false, reason });
const MESSAGE = Buffer.from('{"kind":"suite","signature":null}');
const NAMESPACES = [SESSION_NAMESPACE, APPROVAL_NAMESPACE];

let keys;
let key;
let check;
const signed = {};

before(() => {
  if (SKIP) return;
  keys = signer();
  key = keys.key();
  check = createSignatureCheck(key.publicKey).checkSignature;
  for (const namespace of [...NAMESPACES, "file", "git", "agent-kit-made-up-v1"]) {
    signed[namespace] = keys.sign(key, namespace, MESSAGE);
  }
});
after(() => keys?.close());

const verdict = (text, namespace = SESSION_NAMESPACE) => check(namespace, MESSAGE, text);
/** The session signature with one or more of its parts replaced. */
const changed = (change) => {
  const found = parts(signed[SESSION_NAMESPACE]);
  return compose({ ...found, ...change(found) });
};

describe("a signature that ssh-keygen made", () => {
  it("is accepted for the namespace it was made for, and for no other", () => {
    for (const [made, text] of Object.entries(signed)) {
      for (const expected of NAMESPACES) {
        const want = made === expected ? OK : no("namespace");
        assert.deepEqual(verdict(text, expected), want, `${made} as ${expected}`);
      }
    }
  });

  it("has the length the format gives, for each of the two namespaces", () => {
    for (const [namespace, bytes, characters] of [
      [APPROVAL_NAMESPACE, 199, 268],
      [SESSION_NAMESPACE, 204, 272],
    ]) {
      assert.equal(signed[namespace].length, characters, namespace);
      assert.equal(Buffer.from(signed[namespace], "base64").length, bytes, namespace);
    }
  });

  it("is rebuilt from its parts byte for byte, so a changed part is the only change", () => {
    assert.equal(
      changed(() => ({})),
      signed[SESSION_NAMESPACE],
    );
  });

  it("is refused for another message", () => {
    const other = Buffer.from(MESSAGE);
    other[0] ^= 1;
    assert.deepEqual(check(SESSION_NAMESPACE, other, signed[SESSION_NAMESPACE]), no("signature"));
  });

  it("is refused for another Ed25519 key", () => {
    const text = keys.sign(keys.key(), SESSION_NAMESPACE, MESSAGE);
    assert.deepEqual(verdict(text), no("key"));
  });

  it("is refused for an RSA and an ECDSA key", () => {
    for (const type of ["rsa", "ecdsa"]) {
      const text = keys.sign(keys.key(type), SESSION_NAMESPACE, MESSAGE);
      assert.deepEqual(verdict(text), no("form"), type);
    }
  });

  it("is refused when it was made with SHA-256", () => {
    const text = keys.sign(key, SESSION_NAMESPACE, MESSAGE, ["-O", "hashalg=sha256"]);
    assert.deepEqual(verdict(text), no("form"));
  });

  it("is refused with any one byte changed", () => {
    for (const namespace of NAMESPACES) {
      const bytes = Buffer.from(signed[namespace], "base64");
      for (let at = 0; at < bytes.length; at += 1) {
        const flipped = Buffer.from(bytes);
        flipped[at] ^= 1;
        assert.equal(verdict(flipped.toString("base64"), namespace).ok, false, `byte ${at}`);
      }
    }
  });
});

describe("a signature whose form is changed", () => {
  const flip = (value) => {
    const bytes = Buffer.from(value);
    bytes[bytes.length - 1] ^= 1;
    return bytes;
  };
  const longer = (value) => Buffer.concat([value, Buffer.from([0])]);
  const blob = (algorithm, value, ...more) =>
    Buffer.concat([wire(algorithm), wire(value), ...more]);
  const inner = (value) => ({ algorithm: "ssh-ed25519", value: value.subarray(-64) });

  for (const [name, reason, change] of [
    ["another magic", "form", (p) => ({ magic: flip(p.magic) })],
    ["version 2", "form", () => ({ version: 2 })],
    ["another public key", "key", (p) => ({ publicKey: flip(p.publicKey) })],
    [
      "a public key of another algorithm",
      "form",
      (p) => ({ publicKey: blob("ssh-ed25518", p.publicKey.subarray(-32)) }),
    ],
    [
      "a public key that is too long",
      "form",
      (p) => ({ publicKey: blob("ssh-ed25519", longer(p.publicKey.subarray(-32))) }),
    ],
    ["bytes left over in the public key", "form", (p) => ({ publicKey: longer(p.publicKey) })],
    ["another namespace", "namespace", () => ({ namespace: Buffer.from("file") })],
    ["a namespace that is too long", "namespace", (p) => ({ namespace: longer(p.namespace) })],
    ["a reserved field", "form", () => ({ reserved: Buffer.from([0]) })],
    ["another hash name", "form", () => ({ hash: Buffer.from("sha256") })],
    ["a hash name that is too long", "form", (p) => ({ hash: longer(p.hash) })],
    ["another value", "signature", (p) => ({ signature: flip(p.signature) })],
    [
      "a signature of another algorithm",
      "form",
      (p) => ({ signature: blob("ssh-ed25518", inner(p.signature).value) }),
    ],
    [
      "a value that is too long",
      "form",
      (p) => ({ signature: blob("ssh-ed25519", longer(inner(p.signature).value)) }),
    ],
    ["bytes left over in the signature field", "form", (p) => ({ signature: longer(p.signature) })],
  ]) {
    it(`is refused with ${name}`, () => {
      assert.deepEqual(verdict(changed(change)), no(reason));
    });
  }

  it("is refused with bytes left over", () => {
    const bytes = Buffer.from(signed[SESSION_NAMESPACE], "base64");
    assert.deepEqual(verdict(longer(bytes).toString("base64")), no("form"));
  });

  it("is refused when cut short at any length, and nothing is thrown", () => {
    const bytes = Buffer.from(signed[SESSION_NAMESPACE], "base64");
    for (let length = 0; length < bytes.length; length += 1) {
      const text = bytes.subarray(0, length).toString("base64");
      assert.deepEqual(verdict(text), no("form"), `${length} bytes`);
    }
  });

  it("is refused with a field length past the end", () => {
    const bytes = Buffer.from(signed[SESSION_NAMESPACE], "base64");
    uint32(0xffffffff).copy(bytes, 10);
    assert.deepEqual(verdict(bytes.toString("base64")), no("form"));
  });

  it("is refused in any spelling but the canonical one", () => {
    const text = signed[APPROVAL_NAMESPACE];
    assert.ok(text.endsWith("=="));
    const last = text.at(-3);
    // The last character's four low bits are not part of any byte.
    const spare = String.fromCharCode(last.charCodeAt(0) + 1);
    const second = `${text.slice(0, -3)}${spare}==`;
    assert.equal(
      Buffer.from(second, "base64").toString("base64"),
      text,
      "the same bytes, spelled twice",
    );
    for (const spelling of [
      second,
      text.slice(0, -2),
      `${text}\n`,
      `${text.slice(0, 70)}\n${text.slice(70)}`,
      ` ${text}`,
    ]) {
      assert.deepEqual(verdict(spelling, APPROVAL_NAMESPACE), no("form"), JSON.stringify(spelling));
    }
  });

  it("is refused when it is no text", () => {
    for (const text of [null, undefined, 5, {}, [signed[SESSION_NAMESPACE]], ""]) {
      assert.deepEqual(verdict(text), no("form"), JSON.stringify(text));
    }
  });
});

describe("the namespace the caller expects", () => {
  it("is one of the two, and any other refuses before anything else is looked at", () => {
    for (const namespace of ["file", "git", "", undefined, `${SESSION_NAMESPACE} `]) {
      assert.deepEqual(verdict(signed.file, namespace ?? null), no("namespace"), String(namespace));
      assert.deepEqual(check(namespace, undefined, 5), no("namespace"), String(namespace));
      const keyless = createSignatureCheck(null).checkSignature;
      assert.deepEqual(keyless(namespace, MESSAGE, signed.file), no("namespace"));
    }
  });
});

describe("the key", () => {
  it("refuses every signature where there is none", () => {
    const none = createSignatureCheck(null);
    for (const namespace of NAMESPACES) {
      assert.deepEqual(none.checkSignature(namespace, MESSAGE, signed[namespace]), no("no-key"));
    }
    assert.equal(none.keyFingerprint(), null);
  });

  // The build holds no key yet, or one that is not the suite's.
  it("of the build accepts nothing the suite signed", () => {
    const reason = keyFingerprint() === null ? "no-key" : "key";
    for (const namespace of NAMESPACES) {
      assert.deepEqual(checkSignature(namespace, MESSAGE, signed[namespace]), no(reason));
    }
  });

  it("has the fingerprint OpenSSH prints", () => {
    assert.equal(createSignatureCheck(key.publicKey).keyFingerprint(), key.fingerprint());
  });

  it("can only be an Ed25519 public key's base64 part", () => {
    for (const wrong of [
      undefined,
      "",
      `ssh-ed25519 ${key.publicKey}`,
      `${key.publicKey}\n`,
      keys.key("rsa").publicKey,
    ]) {
      assert.throws(() => createSignatureCheck(wrong), TypeError);
    }
  });
});
