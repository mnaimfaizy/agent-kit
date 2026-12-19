// `doctor`'s checks of the versioned contracts a Consumer owns: the plan header's version, the
// implementation policy and scope mode, the risk rules, the pull request config and the evidence
// policy. Each reads the working tree through an injected `read(path)` and names its recovery.
// The platform reads the same files from the default branch, never a pull request's branch, so a
// fix takes effect once merged.
// See ADR 0074.

import { result } from "../../checks/result.mjs";
import { DEFAULT_EVIDENCE_POLICY, DEFAULT_REQUIREMENTS } from "../../evidence/policy.mjs";
import { PLAN_VERSION } from "../checks/plan-header.mjs";
import { parseRiskRules } from "../plan/risk.mjs";
import { PR_CONFIG_PATH, parsePullRequestConfig } from "../../pull-request/config.mjs";
import { POLICY_PATH, resolvePolicy } from "../../plan/scope-mode.mjs";
import { RISK_RULES_PATH } from "../init/blueprint.mjs";

/** What `read` returns for a path that exists but is a link, a folder or unreadable: git hands the platform something that is no file's text. */
export const NOT_A_FILE = Symbol("not a regular file");

export const CONTRACT_FILE_CHECKS = Object.freeze([
  ["contract-plan-version", "Plan header version is one this tag reads"],
  ["contract-implementation-policy", "Implementation policy is valid"],
  ["contract-risk-rules", "Risk rules assess pull requests"],
  ["contract-pull-request-config", "Pull request config is valid"],
  ["contract-evidence-policy", "Evidence policy is the built-in default"],
]);
const TITLE = Object.fromEntries(CONTRACT_FILE_CHECKS);
const make = (id, status, summary, opts) => result(id, TITLE[id], status, summary, opts);

function notAFile(id, path) {
  return make(id, "fail", `${path} is not a regular file.`, {
    details: [
      "The platform reads it from the default branch with git, and a link or a folder there is not the file's text, so it refuses it.",
      "Replace it with a regular file, or delete it.",
    ],
  });
}

function checkPlanVersion() {
  return make(
    "contract-plan-version",
    "pass",
    `This tag reads plan_version ${PLAN_VERSION}; a plan with no plan_version is read as legacy version ${PLAN_VERSION}.`,
    {
      details: [
        "A legacy plan that declared no scope, or names a sensitive path it never declared, is ineligible and is replanned, never run.",
        "Plans already written need no change: a legacy plan is replanned when it is next evaluated, and a plan_version this tag does not read is refused, never guessed at.",
      ],
    },
  );
}

function checkPolicy(text) {
  if (text === NOT_A_FILE) return notAFile("contract-implementation-policy", POLICY_PATH);
  const read = resolvePolicy(text);
  if (!read.ok) {
    return make("contract-implementation-policy", "fail", `${POLICY_PATH} is not a valid policy.`, {
      details: [
        ...read.errors.map((e) => `${e}.`),
        "Until it is valid, every automated change is refused: the platform does not guess what it means.",
        `Fix it on the default branch, or delete it to return to the restricted mode.`,
      ],
    });
  }
  if (read.source === "default") {
    return make(
      "contract-implementation-policy",
      "pass",
      `No ${POLICY_PATH}: implementation is restricted (ordinary source only).`,
      {
        details: [
          `To let the agent change workflows or instruction files under a person's approval, commit ${POLICY_PATH} to the default branch with "mode": "supervised".`,
        ],
      },
    );
  }
  const { mode, scopePaths, canPushWorkflows } = read.policy;
  const parts = [`mode ${mode}`];
  if (scopePaths) parts.push(`scope ${scopePaths.join(", ")}`);
  if (canPushWorkflows) parts.push("can push workflows");
  const details = [];
  if (canPushWorkflows) {
    details.push(
      "The publish job asks your GitHub App for the Workflows permission and fails before any push if the App lacks it.",
    );
  }
  if (mode === "restricted") {
    details.push(
      "A restricted policy refuses every sensitive path; a policy file only matters here for approval_required_paths.",
    );
  }
  return make(
    "contract-implementation-policy",
    "pass",
    `${POLICY_PATH} is valid: ${parts.join("; ")}.`,
    {
      details,
    },
  );
}

function checkRisk(text, { factory }) {
  if (factory) {
    // A Factory's risk rules are already checked, against the Guarded paths, by factory-risk-rules.
    return make(
      "contract-risk-rules",
      "skip",
      "A Factory checkout: factory-risk-rules checks this file.",
    );
  }
  if (text === NOT_A_FILE) return notAFile("contract-risk-rules", RISK_RULES_PATH);
  const parsed = parseRiskRules(text);
  if (parsed.status === "missing") {
    return make(
      "contract-risk-rules",
      "pass",
      `No ${RISK_RULES_PATH}: pull requests are left unassessed.`,
      {
        details: [
          "To assess each pull request's risk from its diff, copy examples/factory/risk-rules.json to that path on the default branch.",
        ],
      },
    );
  }
  if (parsed.status === "unreadable") {
    return make("contract-risk-rules", "fail", `${RISK_RULES_PATH} does not parse as risk rules.`, {
      details: [
        "Every pull request is assessed `high` until it does.",
        "Each rule is { id, tier, when: paths | size | label }. Fix it, or restore the file from the pinned tag's examples/factory/risk-rules.json.",
      ],
    });
  }
  const n = parsed.rules.length;
  return make(
    "contract-risk-rules",
    "pass",
    `${RISK_RULES_PATH} has ${n} rule${n === 1 ? "" : "s"}: pull requests are assessed from their diff.`,
  );
}

function checkPullRequestConfig(text) {
  if (text === NOT_A_FILE) return notAFile("contract-pull-request-config", PR_CONFIG_PATH);
  try {
    const config = parsePullRequestConfig(text);
    return make(
      "contract-pull-request-config",
      "pass",
      text === null
        ? `No ${PR_CONFIG_PATH}: no label is allowed and no case is marked irreversible.`
        : `${PR_CONFIG_PATH} is valid: ${config.labels.length} label(s), ${config.irreversible.length} irreversible case(s).`,
    );
  } catch (err) {
    return make("contract-pull-request-config", "fail", `${PR_CONFIG_PATH} is not valid.`, {
      details: [
        String(err?.message ?? err).split("\n")[0],
        "A pull request that asks for a label fails to open until it is valid. The keys are labels and irreversible, each a list of strings.",
      ],
    });
  }
}

function checkEvidence() {
  const required = Object.entries(DEFAULT_REQUIREMENTS)
    .filter(([, kinds]) => kinds.length)
    .map(([type, kinds]) => `${type}: ${kinds.join(", ")}`);
  return make(
    "contract-evidence-policy",
    "pass",
    `Evidence is stored ${DEFAULT_EVIDENCE_POLICY.storage}; owed by change type: ${required.join("; ")}.`,
    {
      details: [
        "No Consumer file sets the evidence policy yet, so nothing needs fixing and nothing leaves the machine.",
        "Evidence never decides a merge: the merge gate holds a pull request whose required evidence is unmet.",
      ],
    },
  );
}

/**
 * The contract checks of a checkout.
 * @param {{ read: (path: string) => string | null, factory?: boolean }} input
 */
export function contractFileChecks({ read, factory = false }) {
  return [
    checkPlanVersion(),
    checkPolicy(read(POLICY_PATH)),
    checkRisk(read(RISK_RULES_PATH), { factory }),
    checkPullRequestConfig(read(PR_CONFIG_PATH)),
    checkEvidence(),
  ];
}
