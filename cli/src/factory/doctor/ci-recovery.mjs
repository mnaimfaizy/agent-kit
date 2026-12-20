import { checkCiRecoveryPolicy } from "../../checks/ci-recovery-policy.mjs";
import { firstLine } from "../../exec.mjs";
import { result } from "../../checks/result.mjs";
import {
  MONITORING_VARIABLE,
  parsePolicy,
  CI_RECOVERY_POLICY_PATH,
  RECOVERY_VARIABLE,
  resolveRecoveryPolicy,
} from "../../ci-recovery/policy.mjs";
import { ciRepairEnabled } from "../ci-repair/enabled.mjs";
import { CONFIG_PATH } from "../init/blueprint.mjs";
import { engineOf, factoryPresent } from "./files.mjs";

export const CI_RECOVERY_CHECKS = [
  ["ci-recovery-policy", "CI recovery policy"],
  ["ci-recovery-monitoring", "CI monitoring switch"],
  ["ci-recovery-automation", "CI recovery switch"],
  ["ci-recovery-capability", "CI recovery can run what the policy asks"],
  ["ci-recovery-change", "This branch's CI recovery policy"],
];
const title = (id) => CI_RECOVERY_CHECKS.find(([k]) => k === id)[1];

const BRANCH = /^[A-Za-z0-9._/-]+$/;
const REGULAR_FILE = new Set(["100644", "100755"]);
const REPAIR_CALLER = "factory-ci-repair.yml";
const NO_NAME = "origin/HEAD is not set in this checkout, so its default branch is not known";

// A checkout from actions/checkout holds one fetched ref and no origin/HEAD, so with no name to fetch
// the default branch is read from the remote itself.
const FETCH_UNNAMED = `git fetch origin "$(git ls-remote --symref origin HEAD | awk '/^ref:/{sub("refs/heads/","",$2);print $2}')"`;
const fetchSteps = (name) => [
  name ? `git fetch origin ${name}` : FETCH_UNNAMED,
  "git remote set-head origin --auto",
];

const plain = (text) =>
  text === null ? null : text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

/**
 * The policy file at the tip of `origin/<default branch>`, read as a git object. A checkout's own
 * working tree and branch never speak for the trusted base, and an unreadable base is never "absent".
 * @returns {{ state: "present", text: string, branches: string[] } | { state: "absent", branches: string[] } | { state: "unreadable", why: string }}
 */
export function readTrustedBase({ runner, cwd, defaultBranch }) {
  const git = (...args) => runner("git", args, { cwd });
  if (
    typeof defaultBranch !== "string" ||
    !BRANCH.test(defaultBranch) ||
    defaultBranch[0] === "-"
  ) {
    return { state: "unreadable", why: NO_NAME };
  }
  const tip = git(
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${defaultBranch}^{commit}`,
  );
  const sha = String(tip.stdout ?? "").trim();
  if (tip.status !== 0 || !/^[0-9a-f]{40,64}$/.test(sha)) {
    return {
      state: "unreadable",
      why: `origin/${defaultBranch} is not fetched in this checkout`,
    };
  }
  const heads = git("for-each-ref", "--format=%(refname:strip=3)", "refs/remotes/origin");
  if (heads.status !== 0)
    return { state: "unreadable", why: "the branches of origin could not be listed" };
  const branches = String(heads.stdout)
    .split(/\r?\n/)
    .filter((b) => b && b !== "HEAD");
  const entry = git("ls-tree", sha, "--", CI_RECOVERY_POLICY_PATH);
  if (entry.status !== 0)
    return { state: "unreadable", why: `${CI_RECOVERY_POLICY_PATH} could not be listed` };
  const line = String(entry.stdout).trim();
  if (line === "") return { state: "absent", branches };
  const m = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t/.exec(line);
  if (!m || m[2] !== "blob" || !REGULAR_FILE.has(m[1])) {
    return {
      state: "unreadable",
      why: `${CI_RECOVERY_POLICY_PATH} on origin/${defaultBranch} is not a regular file`,
    };
  }
  const blob = git("cat-file", "blob", m[3]);
  if (blob.status !== 0)
    return { state: "unreadable", why: `${CI_RECOVERY_POLICY_PATH} could not be read` };
  return { state: "present", text: String(blob.stdout), branches };
}

/**
 * Every branch of the repository, from GitHub: a checkout holds only the refs it fetched, and keeps
 * ones that were deleted since.
 * @returns {{ state: "read", names: string[] } | { state: "unreadable", why: string }}
 */
export function readRepoBranches({ github, repo }) {
  try {
    const names = github.getLines(`repos/${repo}/branches?per_page=100`, ".[].name");
    if (names.length === 0) return { state: "unreadable", why: "GitHub listed no branches" };
    return { state: "read", names };
  } catch (err) {
    return { state: "unreadable", why: firstLine(err?.message ?? err) };
  }
}

/**
 * The two switches, each read on its own: one that cannot be read says so for itself and leaves the
 * other as it is.
 * @returns {{ monitoring: object, recovery: object }}
 */
export function readRecoveryVariables({ github, repo }) {
  const one = (name) => {
    try {
      const data = github.getJson(`repos/${repo}/actions/variables/${name}`);
      return { state: "set", value: String(data?.value ?? "") };
    } catch (err) {
      if (err?.httpStatus === 404) return { state: "unset" };
      return { state: "unreadable", why: firstLine(err?.message ?? err) };
    }
  };
  return { monitoring: one(MONITORING_VARIABLE), recovery: one(RECOVERY_VARIABLE) };
}

/** The plain branch names a policy relies on existing. */
function namedBranches(text) {
  const policy = parsePolicy(text).policy;
  if (!policy) return [];
  const names = [policy.branches.default, ...policy.branches.additional.map((e) => e.pattern)];
  return names.filter((n) => typeof n === "string" && !/[*?]/.test(n));
}

/** The default branch from the checkout's own record of origin, for a run that cannot ask GitHub. */
export function localDefaultBranch({ runner, cwd }) {
  const r = runner("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd });
  const m = /^origin\/(.+)$/.exec(String(r.stdout ?? "").trim());
  return r.status === 0 && m ? m[1] : null;
}

/** What the installed engine and Callers can run, read from the checkout alone. */
export function recoveryFacts(reads) {
  const factory = factoryPresent(reads);
  const engine = factory ? engineOf(reads) : null;
  return {
    factory,
    engine,
    ciRepair: factory && ciRepairEnabled(reads.read(CONFIG_PATH)),
    repairCaller: reads.list(".github/workflows").includes(REPAIR_CALLER),
  };
}

const state = (v) => (v?.state === "set" ? v.value.trim() : null);
const isTrue = (v) => /^true$/i.test(state(v) ?? "");

function switchResult(id, name, variable, { on, off }) {
  if (variable?.state === "skipped") {
    return result(id, title(id), "skip", `${name} not read: ${variable.why}`);
  }
  if (variable?.state === "unreadable") {
    return result(id, title(id), "warn", `${name} could not be read: ${variable.why}`, {
      details: ["It is judged off until it can be read."],
    });
  }
  if (isTrue(variable)) return result(id, title(id), "pass", on);
  const value = state(variable);
  if (value !== null && !/^false$/i.test(value)) {
    return result(
      id,
      title(id),
      "warn",
      `${name} is ${JSON.stringify(value)}, which is not true: ${off}`,
      {
        details: ["Only the value true turns it on."],
      },
    );
  }
  return result(id, title(id), "skip", `${name} is ${value === null ? "unset" : "false"}: ${off}`);
}

function unsupported({ policy, facts, monitoringOn, recoveryOn }) {
  const out = [];
  if (monitoringOn) {
    out.push("monitoring: no workflow in this installation runs it yet");
  }
  if (!recoveryOn) return out;
  if (policy.pull_requests.mode !== "notify") {
    const factoryRepair =
      policy.pull_requests.mode === "repair" &&
      facts.factory &&
      facts.ciRepair &&
      (facts.engine === "orchestrate" || facts.repairCaller);
    if (!factoryRepair) {
      out.push(
        `pull_requests.mode ${policy.pull_requests.mode}: ${repairGap(policy.pull_requests.mode, facts)}`,
      );
    }
  }
  if (policy.default_branch.mode !== "issue") {
    out.push(
      `default_branch.mode ${policy.default_branch.mode}: no workflow in this installation runs it yet`,
    );
  }
  return out;
}

function repairGap(mode, facts) {
  if (mode !== "repair") return "no workflow in this installation runs it yet";
  if (!facts.factory)
    return "a repair needs a Factory (the ci-repair Stage); without one no workflow runs it yet";
  if (!facts.ciRepair)
    return "only the Factory's ci-repair Stage repairs, and ci_repair.enabled is not true";
  if (facts.engine === "workflow" && !facts.repairCaller) {
    return `the Workflow engine's ci-repair Stage needs .github/workflows/${REPAIR_CALLER}`;
  }
  return "no workflow in this installation runs it yet";
}

/**
 * Doctor's CI recovery results. An installation with no policy file on the base or the branch gets
 * none, so its report is the one it always had.
 * @param {{
 *   base: ReturnType<typeof readTrustedBase>,
 *   head: string | null,
 *   defaultBranch: string | null,
 *   remoteBranches?: ReturnType<typeof readRepoBranches> | null,
 *   variables: ReturnType<typeof readRecoveryVariables>,
 *   facts: ReturnType<typeof recoveryFacts>,
 * }} input
 */
export function ciRecoveryResults({
  base,
  head,
  defaultBranch,
  remoteBranches = null,
  variables,
  facts,
}) {
  if (base.state === "absent" && head === null) return [];
  if (base.state === "unreadable" && head === null) return [];

  const out = [];
  const env = {};
  if (variables.monitoring?.state === "set") env[MONITORING_VARIABLE] = variables.monitoring.value;
  if (variables.recovery?.state === "set") env[RECOVERY_VARIABLE] = variables.recovery.value;

  const monitoring = switchResult(
    "ci-recovery-monitoring",
    MONITORING_VARIABLE,
    variables.monitoring,
    {
      on: `${MONITORING_VARIABLE} is true: monitoring is on, whatever the recovery switch says`,
      off: "monitoring is off, whatever the recovery switch says",
    },
  );

  if (base.state === "unreadable") {
    out.push(
      result(
        "ci-recovery-policy",
        title("ci-recovery-policy"),
        "warn",
        `the trusted base could not be read, so no policy is trusted: automation is refused (${base.why})`,
        { fix: fetchSteps(defaultBranch) },
      ),
      monitoring,
      isTrue(variables.recovery)
        ? result(
            "ci-recovery-automation",
            title("ci-recovery-automation"),
            "fail",
            `${RECOVERY_VARIABLE} is true but automation is refused`,
            { details: [`the trusted base could not be read: ${base.why}`] },
          )
        : switchResult("ci-recovery-automation", RECOVERY_VARIABLE, variables.recovery, {
            on: `${RECOVERY_VARIABLE} is true`,
            off: "nothing is automated, whatever the policy says",
          }),
    );
    return out;
  }

  const baseText = base.state === "present" ? base.text : null;
  // A branch only the repository can vouch for is judged by GitHub's list; with no such list it is
  // unconfirmed, and never counted as missing.
  const unconfirmed =
    remoteBranches?.state === "read"
      ? []
      : namedBranches(baseText).filter((n) => !base.branches.includes(n));
  const branches =
    remoteBranches?.state === "read" ? remoteBranches.names : [...base.branches, ...unconfirmed];
  const sameAsBase = head !== null && plain(head) === plain(baseText);
  const resolved = resolveRecoveryPolicy({
    base: baseText,
    head: head === null || sameAsBase ? undefined : head,
    repo: { defaultBranch, branches },
    env,
  });

  if (base.state === "absent") {
    out.push(
      result(
        "ci-recovery-policy",
        title("ci-recovery-policy"),
        "skip",
        `no ${CI_RECOVERY_POLICY_PATH} on origin/${defaultBranch}; CI recovery is not set up`,
      ),
    );
  } else if (resolved.status === "valid" && unconfirmed.length) {
    const why =
      remoteBranches?.state === "unreadable"
        ? `GitHub could not list the branches (${remoteBranches.why})`
        : "this checkout holds only the branches it fetched, and GitHub was not asked";
    out.push(
      result(
        "ci-recovery-policy",
        title("ci-recovery-policy"),
        "warn",
        `the policy on origin/${defaultBranch} is valid, but ${unconfirmed.length === 1 ? "a branch it names" : "branches it names"} could not be confirmed`,
        { details: unconfirmed.map((n) => `${n}: not confirmed to exist; ${why}`) },
      ),
    );
  } else if (resolved.status === "valid") {
    out.push(
      result(
        "ci-recovery-policy",
        title("ci-recovery-policy"),
        "pass",
        `the policy on origin/${defaultBranch} is valid`,
      ),
    );
  } else {
    const failed = checkCiRecoveryPolicy(resolved);
    out.push({
      ...failed,
      summary: `${failed.summary} (read from origin/${defaultBranch}, not from this branch)`,
      fix: [
        `correct ${CI_RECOVERY_POLICY_PATH} on ${defaultBranch}; until it validates, nothing is automated`,
      ],
    });
  }

  out.push(monitoring);
  const automation = switchResult("ci-recovery-automation", RECOVERY_VARIABLE, variables.recovery, {
    on: `${RECOVERY_VARIABLE} is true`,
    off: "no agent-driven work is permitted",
  });
  if (isTrue(variables.recovery) && !resolved.automation.allowed) {
    out.push(
      result(
        "ci-recovery-automation",
        title("ci-recovery-automation"),
        "fail",
        `${RECOVERY_VARIABLE} is true but automation is refused`,
        { details: resolved.automation.reasons },
      ),
    );
  } else {
    out.push(automation);
  }

  if (resolved.policy) {
    const gaps = unsupported({
      policy: resolved.policy,
      facts,
      monitoringOn: isTrue(variables.monitoring),
      recoveryOn: isTrue(variables.recovery),
    });
    const unread = [
      [MONITORING_VARIABLE, variables.monitoring],
      [RECOVERY_VARIABLE, variables.recovery],
    ].filter(([, v]) => v?.state === "skipped" || v?.state === "unreadable");
    const names = unread.map(([name]) => name).join(" and ");
    const id = "ci-recovery-capability";
    if (gaps.length) {
      out.push(
        result(
          id,
          title(id),
          "warn",
          `the policy asks for automation this installation cannot run; it is unsupported, not enabled${unread.length ? ` (${names} not read, judged off)` : ""}`,
          { details: gaps },
        ),
      );
    } else if (unread.length) {
      const unreadable = unread.some(([, v]) => v.state === "unreadable");
      out.push(
        result(
          id,
          title(id),
          unreadable ? "warn" : "skip",
          `not judged: ${names} not read, so what the switches ask for is unknown`,
          { details: unread.map(([name, v]) => `${name}: ${v.why}`) },
        ),
      );
    } else {
      out.push(
        result(
          id,
          title(id),
          "pass",
          "nothing the policy and the switches ask for is beyond this installation",
        ),
      );
    }
  }

  if (head !== null && !sameAsBase) {
    const next = parsePolicy(head);
    const relaxations = resolved.proposal?.relaxations ?? [];
    const changeId = "ci-recovery-change";
    if (next.status !== "valid") {
      out.push(
        result(
          changeId,
          title(changeId),
          "warn",
          `this branch's ${CI_RECOVERY_POLICY_PATH} is ${next.status}: merged as it is, automation would be refused`,
          {
            details: next.problems,
          },
        ),
      );
    } else if (relaxations.length) {
      out.push(
        result(
          changeId,
          title(changeId),
          "warn",
          `this branch's ${CI_RECOVERY_POLICY_PATH} widens what recovery may do; it takes effect only after a person merges it`,
          { details: relaxations },
        ),
      );
    } else {
      out.push(
        result(
          changeId,
          title(changeId),
          "pass",
          `this branch changes ${CI_RECOVERY_POLICY_PATH} without widening it; it takes effect only after a person merges it`,
        ),
      );
    }
  }
  return out;
}
