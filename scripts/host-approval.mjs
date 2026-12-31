// What lies in a host's `approval/` folder and how it is judged: a Release
// approval's set, or a Host candidate approval with its Candidate manifest. It
// judges what the files show by themselves; the clone and the history are the
// caller's. The rules are in docs/design/host-package.md.
// See ADR 0076

import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
} from "node:fs";
import { join } from "node:path";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { serialise } from "./candidate-manifest.mjs";
import { Refusal as VerifierRefusal, readExpected } from "./verify-cli-package.mjs";

const SCHEMA = JSON.parse(
  readFileSync(new URL("./host-candidate-approval.schema.json", import.meta.url), "utf8"),
);
const CANDIDATE = "host-candidate.json";
const MANIFEST = "manifest.json";
const APPROVAL = "approval.json";
const EXPECTED = "expected.json";
// A copy of release-approval.mjs's, which does not export it.
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const MAX_APPROVAL = 64 * 1024;
const MAX_FILE = 32 * 1024 * 1024;
const MAX_DAYS = 14;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A regular file's bytes, no link followed, or null. */
function readPlain(path, limit) {
  let file;
  try {
    // Without O_NONBLOCK, opening a named pipe would wait for a writer.
    file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const info = fstatSync(file);
    if (!info.isFile() || info.size > limit) return null;
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    for (;;) {
      const count = readSync(file, bytes, length, bytes.length - length, null);
      length += count;
      if (count === 0) return bytes.subarray(0, length);
      if (length === bytes.length) return null;
    }
  } catch {
    return null;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

// A time that is not real reads back as another text, or not at all.
function moment(text) {
  const at = new Date(text);
  if (Number.isNaN(at.getTime())) return null;
  return at.toISOString().replace(/\.000Z$/, "Z") === text ? at.getTime() : null;
}

function readCandidate(folder, names, { now, after, refuse }) {
  if (names.length !== 2 || names[0] !== CANDIDATE || names[1] !== MANIFEST) refuse("files");
  const bytes = readPlain(join(folder, CANDIDATE), MAX_APPROVAL) ?? refuse(CANDIDATE);
  const invalid = (what) => refuse(`${CANDIDATE}: ${what}`);
  let value;
  try {
    value = JSON.parse(utf8.decode(bytes));
  } catch {
    invalid("JSON");
  }
  const [problem] = problems(SCHEMA, value);
  if (problem !== undefined) invalid(problem.split(":", 1)[0]);
  if (!serialise(value).equals(bytes)) invalid("canonical bytes");
  if (!LOGIN.test(value.approver)) invalid("approver");
  const approved = moment(value.approved) ?? invalid("approved");
  const expires = moment(value.expires) ?? invalid("expires");
  if (expires <= approved || expires - approved > MAX_DAYS * 86_400_000) invalid("expires");
  if (value.state !== "approved") invalid("state");
  if (now < approved) invalid("approved");
  // A check after a use leaves the end date out, and nothing else.
  if (!after && now >= expires) invalid("expires");

  const path = join(folder, MANIFEST);
  const manifest = readPlain(path, MAX_FILE) ?? refuse(MANIFEST);
  if (sha256(manifest) !== value.manifest_sha256) invalid("manifest_sha256");
  let expected;
  try {
    expected = readExpected(path, value.manifest_sha256);
  } catch (e) {
    if (!(e instanceof VerifierRefusal)) throw e;
    // The verifier's own detail can hold what the file held.
    refuse(MANIFEST);
  }
  if (expected.kind !== "candidate") refuse(MANIFEST);
  // The verifier gives back no tree. The digest makes these bytes its own.
  const { repository } = JSON.parse(utf8.decode(manifest)).subject;
  if (value.verifier_commit === repository.commit) invalid("verifier_commit");
  return {
    package: "candidate",
    approvalSha256: sha256(bytes),
    expectedPath: path,
    expectedSha256: value.manifest_sha256,
    product: { name: expected.product.name, version: expected.product.version },
    archiveSha256: expected.archive.sha256,
    repository,
    tag: `v${expected.product.version}`,
    verifierCommit: value.verifier_commit,
    verifierFiles: [],
  };
}

function readRelease(folder, { releaseCheck, refuse }) {
  const approvalBytes = readPlain(join(folder, APPROVAL), MAX_APPROVAL);
  const expectedBytes = readPlain(join(folder, EXPECTED), MAX_FILE);
  const run = releaseCheck(folder);
  if (run.status !== 0) {
    const said = /^refused: ([a-z-]+): ([^\n]*)\n$/.exec(run.stderr);
    refuse(said === null ? "release-approval.mjs" : `${said[1]}: ${said[2]}`);
  }
  if (approvalBytes === null) refuse(APPROVAL);
  if (expectedBytes === null) refuse(EXPECTED);
  let approval;
  let expected;
  let lines;
  try {
    approval = JSON.parse(utf8.decode(approvalBytes));
    expected = JSON.parse(utf8.decode(expectedBytes));
    lines = [
      `version: ${approval.product.version}`,
      `release commit: ${approval.release_commit}`,
      `verifier commit: ${approval.verifier.commit}`,
      `${APPROVAL} sha256: ${sha256(approvalBytes)}`,
      `${EXPECTED} sha256: ${sha256(expectedBytes)}`,
    ];
  } catch {
    refuse(APPROVAL);
  }
  // The process read the files for itself: it has to have judged these bytes.
  const said = run.stdout.split("\n");
  if (run.stderr !== "" || !lines.every((line) => said.includes(line))) {
    refuse("release-approval.mjs");
  }
  return {
    package: "release",
    approvalSha256: sha256(approvalBytes),
    expectedPath: join(folder, EXPECTED),
    expectedSha256: approval.expected_sha256,
    product: { name: approval.product.name, version: approval.product.version },
    archiveSha256: expected.archive.sha256,
    repository: expected.repository,
    tag: expected.tag,
    verifierCommit: approval.verifier.commit,
    verifierFiles: approval.verifier.files,
  };
}

/**
 * Reads and judges the approval in `folder`. `releaseCheck` runs
 * `release-approval.mjs check` on it. With `after` the end date of a
 * candidate's approval is left out. `refuse` gets a key or a file's name.
 * @param {{ folder: string, now: number, after: boolean,
 *   releaseCheck: (folder: string) => { status: number | null, stdout: string, stderr: string },
 *   refuse: (detail: string) => never }} options
 */
export function readApproval({ folder, ...options }) {
  let names;
  try {
    names = readdirSync(folder).sort();
  } catch {
    options.refuse("approval");
  }
  if (names.includes(CANDIDATE)) return readCandidate(folder, names, options);
  if (names.includes(APPROVAL)) return readRelease(folder, options);
  return options.refuse(APPROVAL);
}
