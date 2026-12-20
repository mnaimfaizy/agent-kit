// `agent-kit recovery plan`: what CI recovery would do after the implement workflow's verify
// failed, as one comment on the issue. Reads the default branch's policy file and the repository's
// branch names, runs no agent, writes no store record and pushes nothing. The one write is the
// report comment, edited in place on a re-run.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { buildPlanReport, planMarker } from "../ci-recovery/plan-report.mjs";
import { firstLine } from "../exec.mjs";

// The identity the job's own token writes with: a comment by anyone else never counts as ours.
const REPORT_AUTHOR = "github-actions[bot]";
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
// Before the repository is read, so a run that will post nothing reads nothing.
const NO_REPO = { defaultBranch: "", branches: [] };

/** The ids of this job's own comments for one head, oldest first. */
function ownReports(gh, { repo, issue, marker }) {
  const filter = `.[] | select(.user.login == "${REPORT_AUTHOR}" and .user.type == "Bot" and (.body | startswith("${marker}"))) | .id`;
  const listed = gh([
    "api",
    "--paginate",
    `repos/${repo}/issues/${issue}/comments`,
    "--jq",
    filter,
  ]);
  if (listed.status !== 0)
    throw new Error(`could not list the issue's comments: ${firstLine(listed.stderr)}`);
  return listed.stdout
    .split("\n")
    .filter((line) => /^[0-9]+$/.test(line))
    .map(Number)
    .toSorted((a, b) => a - b);
}

/**
 * @param {{ values: Record<string, string | undefined>, runner: Function, cwd: string, env: Record<string, string | undefined>, out: (text: string) => void, err: (text: string) => void }} io
 * @returns {number} exit code: 0 reported (or nothing to report), 1 refused or a read or write failed, 2 usage
 */
export function runRecoveryPlan({ values, runner, cwd, env, out, err }) {
  const issue = /^[1-9][0-9]*$/.test(values.issue ?? "") ? Number(values.issue) : null;
  const usage = [
    [issue === null, "recovery plan needs --issue <number>"],
    [!COMMIT_SHA.test(values.head ?? ""), "recovery plan needs --head <40-character commit>"],
    [!REPO.test(values.repo ?? ""), "recovery plan needs --repo <owner/name>"],
    [!values.workflow, "recovery plan needs --workflow <name>"],
    [values["run-kind"] === undefined, "recovery plan needs --run-kind implementation"],
  ].find(([bad]) => bad);
  if (usage) {
    err(usage[1]);
    return 2;
  }
  let policyText = null;
  if (values["policy-file"] !== undefined) {
    try {
      policyText = readFileSync(resolve(cwd, values["policy-file"]), "utf8");
    } catch (error) {
      err(`recovery plan could not read the policy file: ${error.code ?? "unreadable"}`);
      return 2;
    }
  }
  const gh = (args) => runner("gh", args, { cwd });
  const input = {
    env,
    policyText,
    workflow: values.workflow,
    runKind: values["run-kind"],
    issue,
    head: values.head,
  };

  const early = buildPlanReport({ ...input, repo: NO_REPO });
  if (!early.post) {
    if (early.plan.code === "recovery-not-enabled") {
      out("recovery plan: recovery-not-enabled, so nothing is reported.");
      return 0;
    }
    err(
      `recovery plan reports implementation runs only (${early.plan.code ?? early.plan.action}): nothing was posted.`,
    );
    return 1;
  }

  try {
    const repo = values.repo;
    const branch = gh(["api", `repos/${repo}`, "--jq", ".default_branch"]);
    if (branch.status !== 0)
      throw new Error(`could not read the repository: ${firstLine(branch.stderr)}`);
    const heads = gh(["api", "--paginate", `repos/${repo}/branches`, "--jq", ".[].name"]);
    if (heads.status !== 0)
      throw new Error(`could not list the branches: ${firstLine(heads.stderr)}`);
    const { body } = buildPlanReport({
      ...input,
      repo: {
        defaultBranch: branch.stdout.trim(),
        branches: heads.stdout.split("\n").filter(Boolean),
      },
    });
    const marker = planMarker({ issue, head: values.head });
    const [first] = ownReports(gh, { repo, issue, marker });
    const write =
      first === undefined
        ? ["api", "-X", "POST", `repos/${repo}/issues/${issue}/comments`, "-f", `body=${body}`]
        : ["api", "-X", "PATCH", `repos/${repo}/issues/comments/${first}`, "-f", `body=${body}`];
    const wrote = gh(write);
    if (wrote.status !== 0)
      throw new Error(`could not write the report: ${firstLine(wrote.stderr)}`);
    out(
      `recovery plan: ${first === undefined ? "posted" : "updated"} the report on issue #${issue}.`,
    );
    return 0;
  } catch (error) {
    err(`recovery plan: ${error.message}`);
    return 1;
  }
}
