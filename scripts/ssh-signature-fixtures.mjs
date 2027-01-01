// Signatures for suites: keys made while the test runs, signed by the real
// ssh-keygen with no agent and a home of its own, and a way to change one field
// of what it wrote.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Why the suites that sign cannot run here, or false. On Linux they run, or fail. */
export const SKIP =
  process.platform === "linux" ? false : "the suites that sign run on Linux alone";

/** A folder of keys and signed files; `close` removes it. */
export function signer() {
  const home = mkdtempSync(join(tmpdir(), "ssh-signature-"));
  let next = 0;
  const run = (args) => {
    const done = spawnSync("ssh-keygen", args, {
      cwd: home,
      env: { PATH: process.env.PATH, HOME: home },
      encoding: "utf8",
    });
    if (done.error) throw done.error;
    if (done.status !== 0) throw new Error(`ssh-keygen ${args[0]}: ${done.stderr}`);
    return done.stdout;
  };

  return {
    close: () => rmSync(home, { recursive: true, force: true }),
    key(type = "ed25519") {
      const path = join(home, `key-${(next += 1)}`);
      run(["-q", "-t", type, "-N", "", "-C", "suite", "-f", path]);
      const publicKey = readFileSync(`${path}.pub`, "utf8").split(" ")[1];
      return { path, publicKey, fingerprint: () => run(["-l", "-f", `${path}.pub`]).split(" ")[1] };
    },
    /** The signature as the signed files carry it: one line of base64. */
    sign(key, namespace, message, options = []) {
      const file = join(home, `message-${(next += 1)}`);
      writeFileSync(file, message);
      run(["-q", "-Y", "sign", "-f", key.path, "-n", namespace, ...options, file]);
      const lines = readFileSync(`${file}.sig`, "utf8").trim().split("\n");
      return lines.slice(1, -1).join("");
    },
  };
}

export const uint32 = (value) => {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
};
export const wire = (value) => Buffer.concat([uint32(value.length), Buffer.from(value)]);

const FIELDS = ["publicKey", "namespace", "reserved", "hash", "signature"];

/** A signature's parts, each string field without its length. */
export function parts(text) {
  const bytes = Buffer.from(text, "base64");
  const found = { magic: bytes.subarray(0, 6), version: bytes.readUInt32BE(6) };
  let at = 10;
  for (const field of FIELDS) {
    const length = bytes.readUInt32BE(at);
    found[field] = bytes.subarray(at + 4, at + 4 + length);
    at += 4 + length;
  }
  return found;
}

export const compose = (found) =>
  Buffer.concat([
    Buffer.from(found.magic),
    uint32(found.version),
    ...FIELDS.map((field) => wire(found[field])),
  ]).toString("base64");
