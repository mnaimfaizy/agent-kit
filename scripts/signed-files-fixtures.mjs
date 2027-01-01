// Made-up Qualification sessions and Release approvals for the suites, in
// canonical bytes. Every id, commit and digest is synthetic.

import { canonicalBytes } from "../cli/src/security/delivery-identity.mjs";

export const COMMIT = "a1".repeat(20);
export const OTHER_COMMIT = "b2".repeat(20);
export const DIGEST = "c3".repeat(32);
export const FACTS = {
  workflow: ["encrypted-transfer", "notification-containment", "publisher-isolation"],
  standalone: ["encrypted-transfer", "notification-containment", "publisher-isolation"],
  local: ["notification-containment", "publisher-isolation", "teardown-first"],
};

export const session = (over = {}) => ({
  version: 1,
  kind: "qualification-session",
  package: { kind: "candidate", version: "9.8.7-beta.1", sha256: DIGEST },
  commit: COMMIT,
  candidate: { sha256: DIGEST, copy_commit: OTHER_COMMIT },
  path: "workflow",
  source: 7340001,
  destination: 7340002,
  subject: { kind: "model" },
  shown: [...FACTS.workflow],
  under_test: [],
  start: "2027-03-01T00:00:00Z",
  end: "2027-03-08T00:00:00Z",
  runs: 3,
  approver: "synthetic-approver",
  signature: null,
  ...over,
});

export const approval = (over = {}) => ({
  version: 1,
  kind: "release-approval",
  product: { name: "@mnaimfaizy/agent-kit", version: "9.8.7" },
  release_commit: COMMIT,
  expected_sha256: DIGEST,
  publication_record_sha256: DIGEST,
  verifier: {
    commit: OTHER_COMMIT,
    files: [
      "cli/src/harness/custom/schema.mjs",
      "scripts/candidate-manifest.mjs",
      "scripts/candidate-manifest.schema.json",
      "scripts/cli-package-expected.schema.json",
      "scripts/verify-cli-package.mjs",
    ].map((path) => ({ path, sha256: DIGEST })),
  },
  approver: "synthetic-approver",
  state: "approved",
  signature: null,
  expires: null,
  use: null,
  ...over,
});

/** The three keys of an approval that is signed, with a signature no key made. */
export const SET = {
  signature: `${"A".repeat(266)}==`,
  expires: "2027-06-01T00:00:00Z",
  use: "test",
};

export const bytes = (values) => canonicalBytes(values);
