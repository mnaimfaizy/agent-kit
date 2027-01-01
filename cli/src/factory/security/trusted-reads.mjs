// The reporting policy and the Release approval at a commit, or at the default branch,
// over GitHub's API. It reads with GET only, lists the folder and then reads
// the one file by its id: GitHub follows a link that is read by its path.
// See ADR 0075

import { canonicalBytes } from "../../security/delivery-identity.mjs";
import { readReportingPolicy } from "../../security/reporting-policy.mjs";

const TRUSTED_API = "2022-11-28";
const TRUSTED_TRIES = 3;
/** The most entries GitHub gives for one folder. */
const FOLDER_MAX = 1000;
const TRUSTED_FOLDER = ".github/agent-kit";
const TRUSTED_POLICY_ENTRY = "reporting-policy.json";
const TRUSTED_APPROVAL_DIRECTORY = `${TRUSTED_FOLDER}/approved-release`;
const TRUSTED_APPROVAL_ENTRY = "approval.json";

// The form and the checks of version 1 of a Release approval, as
// scripts/release-approval.mjs makes them on the approval alone. Nothing under
// cli/ imports from scripts/; one table of cases holds the two equal.
const TRUSTED_RELEASE_BYTES_MAX = 64 * 1024;
const TRUSTED_RELEASE_PRODUCT = "@mnaimfaizy/agent-kit";
const TRUSTED_RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+\.\d+)?$/;
const TRUSTED_RELEASE_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const TRUSTED_RELEASE_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TRUSTED_RELEASE_DIGEST = /^[0-9a-f]{64}$/;
// A copy of TIME_PATTERN in the signed files' module, held equal by a test.
const TRUSTED_RELEASE_TIME = new RegExp(
  "^(?:20[0-9]{2}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)|02-(?:0[1-9]|1[0-9]|2[0-8]))|20(?:0[048]|[2468][048]|[13579][26])-02-29)T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z(?![^!]|!)",
  "u",
);
const TRUSTED_RELEASE_SIGNATURE = /^[A-Za-z0-9+/]{265}[AQgw]==$/;
const TRUSTED_RELEASE_VERIFIER = [
  "cli/src/harness/custom/schema.mjs",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "scripts/cli-package-expected.schema.json",
  "scripts/verify-cli-package.mjs",
];

const inForm = (pattern) => (v) => typeof v === "string" && pattern.test(v);
const only = (value) => (v) => v === value;
/** An object with exactly `form`'s keys, each in its form. */
const closed = (form) => (v) =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  Object.keys(v).length === Object.keys(form).length &&
  Object.entries(form).every(([k, check]) => Object.hasOwn(v, k) && check(v[k]));

const TRUSTED_RELEASE_FORM = closed({
  version: only(1),
  kind: only("release-approval"),
  product: closed({
    name: only(TRUSTED_RELEASE_PRODUCT),
    version: inForm(TRUSTED_RELEASE_VERSION),
  }),
  release_commit: inForm(TRUSTED_RELEASE_COMMIT),
  expected_sha256: inForm(TRUSTED_RELEASE_DIGEST),
  publication_record_sha256: inForm(TRUSTED_RELEASE_DIGEST),
  verifier: closed({
    commit: inForm(TRUSTED_RELEASE_COMMIT),
    files: (v) =>
      Array.isArray(v) &&
      v.length === TRUSTED_RELEASE_VERIFIER.length &&
      v.every((file, i) =>
        closed({ path: only(TRUSTED_RELEASE_VERIFIER[i]), sha256: inForm(TRUSTED_RELEASE_DIGEST) })(
          file,
        ),
      ),
  }),
  approver: inForm(TRUSTED_RELEASE_LOGIN),
  state: only("approved"),
  signature: (v) => v === null || inForm(TRUSTED_RELEASE_SIGNATURE)(v),
  expires: (v) => v === null || inForm(TRUSTED_RELEASE_TIME)(v),
  use: (v) => v === null || v === "test" || v === "general",
});

/** All three null or all three set. Neither the signature nor the date is judged. */
const signedTogether = ({ signature, expires, use }) =>
  new Set([signature === null, expires === null, use === null]).size === 1;

const utfText = (bytes) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

function approvedCommit(bytes) {
  if (bytes.length > TRUSTED_RELEASE_BYTES_MAX) return null;
  try {
    const approval = JSON.parse(utfText(bytes));
    if (!TRUSTED_RELEASE_FORM(approval) || !signedTogether(approval)) return null;
    if (!canonicalBytes(approval).equals(bytes)) return null;
    const { release_commit: release, verifier } = approval;
    return verifier.commit === release ? null : release;
  } catch {
    return null;
  }
}

function policyIn(bytes) {
  try {
    const { doc } = readReportingPolicy(utfText(bytes));
    if (doc?.delivery === "private") return { state: "private" };
    if (doc?.delivery !== "confidential") return { state: "unreadable" };
    return { state: "confidential", destination: doc.destination.id };
  } catch {
    return { state: "unreadable" };
  }
}

const NOT_THERE = Symbol("not there");
const UNANSWERED = Symbol("unanswered");
const NOT_A_FILE = Symbol("not a file");

const isBlob = (v) =>
  v?.encoding === "base64" &&
  typeof v.content === "string" &&
  /^[A-Za-z0-9+/\s]*(?:=\s*){0,2}$/.test(v.content);

/**
 * The two reads for one repository, each at a commit or, without one, at the default
 * branch. Each is read once, an answer that did not come is not kept, and neither
 * function throws on what GitHub answers.
 * @param {{ gh: (args: string[]) => { status: number | null, stdout: string, stderr: string }, wait: (tried: number) => void }} deps
 * @param {string} repository `owner/name`
 */
export function createTrustedReads({ gh, wait }, repository) {
  const ask = (path, form) => {
    let answer;
    try {
      answer = gh([
        "api",
        "--method",
        "GET",
        "-H",
        `X-GitHub-Api-Version: ${TRUSTED_API}`,
        `repos/${repository}/${path}`,
      ]);
      if (answer.status === 0) {
        const value = JSON.parse(answer.stdout);
        return form(value) ? value : UNANSWERED;
      }
    } catch {
      return UNANSWERED;
    }
    return /\bHTTP 404\b/.test(String(answer.stderr)) ? NOT_THERE : UNANSWERED;
  };
  const asked = (path, form) => {
    for (let tried = 1; ; tried += 1) {
      const value = ask(path, form);
      if (value !== UNANSWERED || tried === TRUSTED_TRIES) return value;
      wait(tried);
    }
  };

  /** The file's bytes, or why there are none. */
  const fileAt = (folder, name, ref) => {
    // Without a ref GitHub reads the default branch; its name could be a tag's too.
    const at = ref === undefined ? "" : `?ref=${encodeURIComponent(ref)}`;
    const listed = asked(`contents/${folder}${at}`, () => true);
    if (listed === NOT_THERE || listed === UNANSWERED) return listed;
    if (!Array.isArray(listed)) return NOT_A_FILE;
    const entry = listed.find((one) => one?.name === name);
    if (entry === undefined) return listed.length >= FOLDER_MAX ? NOT_A_FILE : NOT_THERE;
    if (entry.type !== "file" || !inForm(TRUSTED_RELEASE_COMMIT)(entry.sha)) return NOT_A_FILE;
    const blob = asked(`git/blobs/${entry.sha}`, isBlob);
    // The folder named it, so a blob that is not there is an answer that did not come.
    if (blob === NOT_THERE || blob === UNANSWERED) return UNANSWERED;
    return Buffer.from(blob.content, "base64");
  };

  const once = (read) => {
    const known = new Map();
    return (ref) => {
      if (known.has(ref)) return known.get(ref);
      const { answer, keep } = read(ref);
      if (keep) known.set(ref, answer);
      return answer;
    };
  };

  return Object.freeze({
    policyAt: once((ref) => {
      const file = fileAt(TRUSTED_FOLDER, TRUSTED_POLICY_ENTRY, ref);
      let answer;
      if (file === UNANSWERED) answer = { state: "unread" };
      else if (file === NOT_THERE) answer = { state: "absent" };
      else if (file === NOT_A_FILE) answer = { state: "unreadable" };
      else answer = policyIn(file);
      return { answer: Object.freeze(answer), keep: file !== UNANSWERED };
    }),
    approvalAt: once((ref) => {
      const file = fileAt(TRUSTED_APPROVAL_DIRECTORY, TRUSTED_APPROVAL_ENTRY, ref);
      if (file === UNANSWERED) return { answer: "unread", keep: false };
      return { answer: Buffer.isBuffer(file) ? approvedCommit(file) : null, keep: true };
    }),
  });
}
