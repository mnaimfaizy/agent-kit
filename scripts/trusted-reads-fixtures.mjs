// A made-up Release approval, and GitHub's answers for the files of a commit.

import { createHash } from "node:crypto";

import { canonicalBytes } from "../cli/src/security/delivery-identity.mjs";
import { NAME, VERIFIER_PATHS, VERSION } from "./release-approval-fixtures.mjs";

export const POLICY_AT = ".github/agent-kit/reporting-policy.json";
export const APPROVAL_AT = ".github/agent-kit/approved-release/approval.json";

export const approvalOf = (release, change) => {
  const value = {
    version: 1,
    kind: "release-approval",
    product: { name: NAME, version: VERSION },
    release_commit: release,
    expected_sha256: "a1".repeat(32),
    publication_record_sha256: "b2".repeat(32),
    verifier: {
      commit: "c3".repeat(20),
      files: VERIFIER_PATHS.map((path) => ({ path, sha256: "d4".repeat(32) })),
    },
    approver: "made-up-login",
    state: "approved",
    signature: null,
    expires: null,
    use: null,
  };
  change?.(value);
  return value;
};
export const approvalBytes = (release, change) => canonicalBytes(approvalOf(release, change));

const ok = (value) => ({ status: 0, stdout: JSON.stringify(value), stderr: "" });
export const NOT_FOUND = { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
export const BROKEN = { status: 1, stdout: "", stderr: "gh: Server Error (HTTP 502)" };
const idOf = (bytes) => createHash("sha1").update(bytes).digest("hex");

/**
 * The answer for one `repos/<repo>/...` target, or undefined for a path that is no folder or blob.
 * `refs` gives the files of each ref: `{ <ref>: { <path>: bytes or text } }`. A request
 * without a ref reads the default branch's, given as `main`.
 */
export function fileAnswer(refs, target) {
  const blob = /^repos\/[^/]+\/[^/]+\/git\/blobs\/([0-9a-f]+)$/.exec(target);
  if (blob) {
    for (const files of Object.values(refs)) {
      for (const content of Object.values(files)) {
        const bytes = Buffer.from(content);
        if (idOf(bytes) !== blob[1]) continue;
        // GitHub breaks the Base64 into lines.
        const text = bytes.toString("base64").replace(/.{60}/g, "$&\n");
        return ok({ encoding: "base64", content: text });
      }
    }
    return NOT_FOUND;
  }
  const listed = /^repos\/[^/]+\/[^/]+\/contents\/([^?]+)(?:\?ref=(.+))?$/.exec(target);
  if (!listed) return undefined;
  const [, folder, ref = "main"] = listed;
  const files = refs[decodeURIComponent(ref)] ?? {};
  const entries = Object.entries(files)
    .filter(([path]) => path.startsWith(`${folder}/`))
    .map(([path, content]) => {
      const [name, ...rest] = path.slice(folder.length + 1).split("/");
      return rest.length
        ? { name, type: "dir", sha: idOf(name) }
        : { name, type: "file", sha: idOf(Buffer.from(content)) };
    });
  return entries.length ? ok(entries) : NOT_FOUND;
}
