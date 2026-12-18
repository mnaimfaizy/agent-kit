// Where a record's files go. Nothing leaves the machine unless Manual QA's own
// upload check accepted every file of the record: this module restates none
// of that check's rules, it reads its verdict (`evidenceUpload` in the
// `manual-qa` skill's report.mjs: `{ accepted, refused }`). A refusal, or a
// store the policy left incomplete, keeps the record local-only and says why.
// Contract suite: scripts/evidence-storage.static.test.mjs.

import { LOCAL_STORAGE, evidenceStorageProblem } from "./record.mjs";

const evidenceVisibilityAccess = (visibility) => {
  const seen = String(visibility ?? "").toUpperCase();
  return seen === "PRIVATE" ? "repository" : seen === "INTERNAL" ? "organization" : "public";
};

function decideStorageUnchecked({ policy, files, verdict, ref = null, visibility = null }) {
  const local = (refused) => ({ storage: LOCAL_STORAGE, refused });
  const type = policy.storage;
  if (type === "local-only") return local([]);
  if (!files.length) return local([{ file: null, why: "the record has no file to store" }]);
  if (!verdict)
    return local([{ file: null, why: "no upload check ran, so every file stays local" }]);

  const accepted = new Set(verdict.accepted.map((a) => a.file));
  const refused = files
    .filter((f) => !accepted.has(f))
    .map(
      (f) =>
        verdict.refused.find((r) => r.file === f) ?? {
          file: f,
          why: "the upload check did not accept it",
        },
    );
  if (refused.length) return local(refused);

  let url;
  try {
    url = new URL(ref ?? "");
  } catch {
    return local([{ file: null, why: "the stored set has no https location" }]);
  }
  if (url.protocol !== "https:")
    return local([{ file: null, why: "the stored set has no https location" }]);

  if (type === "github")
    return {
      storage: {
        type,
        ref: url.href,
        access: evidenceVisibilityAccess(visibility),
        retention: { policy: "until-deleted" },
      },
      refused: [],
    };
  if (type === "artifact") {
    if (!policy.artifact)
      return local([{ file: null, why: "an artifact needs a retention period in the policy" }]);
    return {
      storage: {
        type,
        ref: url.href,
        access: "repository",
        retention: { policy: "days", days: policy.artifact.retentionDays },
      },
      refused: [],
    };
  }
  if (!policy.consumer)
    return local([
      { file: null, why: "Consumer storage needs hosts, access and retention in the policy" },
    ]);
  if (!policy.consumer.hosts.includes(url.hostname))
    return local([
      { file: null, why: "the location is not on the policy's Consumer storage hosts" },
    ]);
  return {
    storage: {
      type,
      ref: url.href,
      access: policy.consumer.access,
      retention: policy.consumer.retention,
    },
    refused: [],
  };
}

/**
 * @param {object} input
 * @param {import("./policy.mjs").DEFAULT_EVIDENCE_POLICY} input.policy
 * @param {string[]} input.files the working-folder paths the record would upload
 * @param {{accepted: {file: string}[], refused: {file: string, why: string}[]} | null} input.verdict
 *   the result of Manual QA's `evidenceUpload` for those files; null when no check ran
 * @param {string | null} [input.ref] https location of the stored set
 * @param {string | null} [input.visibility] the repository's: PUBLIC, PRIVATE or INTERNAL
 * @returns {{ storage: object, refused: {file: string | null, why: string}[] }}
 */
export function decideStorage(input) {
  const out = decideStorageUnchecked(input);
  const bad = evidenceStorageProblem(out.storage);
  if (!bad) return out;
  return {
    storage: LOCAL_STORAGE,
    refused: [{ file: null, why: `the stored set's location cannot be recorded: ${bad}` }],
  };
}
