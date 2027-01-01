// Whether a signature that `ssh-keygen -Y sign` made is by the build's one key,
// for one purpose. It reads OpenSSH's form itself and starts no program.
// See ADR 0075

import { createHash, createPublicKey, verify } from "node:crypto";

export const SESSION_NAMESPACE = "agent-kit-qualification-session-v1";
export const APPROVAL_NAMESPACE = "agent-kit-release-approval-v1";
const NAMESPACES = [SESSION_NAMESPACE, APPROVAL_NAMESPACE];

// The base64 part of the maintainer's public key line. Without one, nothing
// counts as signed.
const PUBLIC_KEY = null;

const MAGIC = Buffer.from("SSHSIG");
const ALGORITHM = Buffer.from("ssh-ed25519");
const HASH = Buffer.from("sha512");

const refused = (reason) => Object.freeze({ ok: false, reason });
const ACCEPTED = Object.freeze({ ok: true });

// A second spelling of the same bytes is not canonical.
function decode(text) {
  if (typeof text !== "string") return null;
  const bytes = Buffer.from(text, "base64");
  return bytes.toString("base64") === text ? bytes : null;
}

// SSH's wire form. A read past the end gives null, as does every read after it.
function reader(bytes) {
  let at = 0;
  const take = (length) => {
    if (at === null || length > bytes.length - at) {
      at = null;
      return null;
    }
    at += length;
    return bytes.subarray(at - length, at);
  };
  const uint32 = () => take(4)?.readUInt32BE() ?? null;
  return {
    take,
    uint32,
    // After a short length every read is null, so this one is too.
    string: () => take(uint32()),
    done: () => at === bytes.length,
  };
}

// A public key or a signature: the algorithm's name, one value of a known
// length, and nothing else.
function ofAlgorithm(blob, length) {
  const read = reader(blob);
  const name = read.string();
  const value = read.string();
  return read.done() && name.equals(ALGORITHM) && value.length === length ? value : null;
}

function parse(bytes) {
  const read = reader(bytes);
  const magic = read.take(MAGIC.length);
  const version = read.uint32();
  const publicKey = read.string();
  const namespace = read.string();
  const reserved = read.string();
  const hash = read.string();
  const signature = read.string();
  if (!read.done() || !magic.equals(MAGIC) || version !== 1) return null;
  if (reserved.length !== 0 || !hash.equals(HASH)) return null;
  const value = ofAlgorithm(signature, 64);
  if (!value || !ofAlgorithm(publicKey, 32)) return null;
  return { publicKey, namespace, signature: value };
}

const wireString = (value) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(value.length);
  return Buffer.concat([length, value]);
};

// What OpenSSH signs in place of the message itself.
const signedData = (namespace, message) =>
  Buffer.concat([
    MAGIC,
    ...[
      Buffer.from(namespace),
      Buffer.alloc(0),
      HASH,
      createHash("sha512").update(message).digest(),
    ].map(wireString),
  ]);

/**
 * The factory for suites. The two exports below are its result for the build's
 * own key.
 * @param {string | null} publicKey the base64 part of an Ed25519 public key line
 */
export function createSignatureCheck(publicKey) {
  const blob = publicKey === null ? null : decode(publicKey);
  const raw = blob && ofAlgorithm(blob, 32);
  if (publicKey !== null && !raw) throw new TypeError("not an Ed25519 public key");
  const key =
    raw &&
    createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: raw.toString("base64url") },
      format: "jwk",
    });

  return Object.freeze({
    /**
     * @param {string} namespace one of the two above
     * @param {Buffer} message the bytes that were signed
     * @param {unknown} text the signature's base64, without its first and last line
     * @returns {{ ok: true } | { ok: false, reason: "no-key" | "namespace" | "form" | "key" | "signature" }}
     */
    checkSignature(namespace, message, text) {
      if (!NAMESPACES.includes(namespace)) return refused("namespace");
      if (!key) return refused("no-key");
      const bytes = decode(text);
      const found = bytes && parse(bytes);
      if (!found) return refused("form");
      if (!found.namespace.equals(Buffer.from(namespace))) return refused("namespace");
      if (!found.publicKey.equals(blob)) return refused("key");
      return verify(null, signedData(namespace, message), key, found.signature)
        ? ACCEPTED
        : refused("signature");
    },
    /** @returns {string | null} the key's fingerprint as `ssh-keygen -l` prints it */
    keyFingerprint() {
      if (!blob) return null;
      return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
    },
  });
}

export const { checkSignature, keyFingerprint } = createSignatureCheck(PUBLIC_KEY);
