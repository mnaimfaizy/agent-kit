// The security Stage's trusted steps, as commands of the Kit-owned bundle
// (`node .github/agent-factory/sweep.mjs <command>`), run by the
// `factory-security` Caller (examples/factory/factory-security.yml). No agent
// runs in these jobs. The audit itself runs in the Caller's `security` job, the
// security-audit reusable with `factory: true`; its finding text goes to the
// private draft advisory only. All these steps ever learn of it is the job's
// result and one bare word, `clean`, `held`, `fixed` or `suggest`, and the
// status they write is the Stage check (ADR 0035), whose description is exactly
// `passed` (on `clean` alone) or `held for a maintainer`.
//
//   security-target  --issue <n>
//                    finds the open pull request of the task's newest build
//                    Attempt (branch factory/<issue>/attempt-<n>, from this
//                    repository) and prints `pr_number=`, `head_sha=`,
//                    `base_sha=` and `base_ref=` to GITHUB_OUTPUT. None: exit 1.
//   security-start   --sha <head> [--run-url <url>]
//                    writes `factory/security` as `pending` on the head.
//   security-check   --sha <head> [--refused <value>] [--run-url <url>]
//                    with AUDIT_JOB_RESULT (the audit job's result) and
//                    AUDIT_RESULT (the reusable's verdict output) in the
//                    environment, writes `factory/security` on the head:
//                    `success` ("passed") only for a successful audit whose
//                    verdict is `clean`, otherwise `failure`
//                    ("held for a maintainer"); with `--refused` a value of the
//                    closed list (checks/refusal.mjs, #687) writes `error` and
//                    its fixed description instead. Prints `state=`. Exit 0
//                    whatever the state (the status is the result); 1 when the
//                    status cannot be written.
// Exit 2 is a usage error. The write token is the job's GITHUB_TOKEN, with
// `statuses: write`, so the creator is the Workflow engine's identity.

import { securityStageCheck } from "../checks/security.mjs";
import { STAGE_REPO, STAGE_SHA, writeStageCheck } from "../checks/stage-check.mjs";
import { newestBuildPull } from "../review/command.mjs";

const securityOptionReader = (args) => (name) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? undefined : args[at + 1];
};

function securityContext({ env, args, need }) {
  const option = securityOptionReader(args);
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (!STAGE_REPO.test(repo)) return { usage: "GITHUB_REPOSITORY is not set" };
  for (const name of need) {
    if (!option(name)) return { usage: `--${name} is missing` };
  }
  return { option, repo };
}

const securityRunUrl = (option, env, repo) => {
  const given = option("run-url");
  if (given) return given;
  return env.GITHUB_RUN_ID
    ? `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`
    : undefined;
};

const securityFailure = (error, title = "Stage check not written") =>
  `::error title=${title}::${String(error.message).replace(/\s+/g, " ")}`;

export function runSecurityTarget({ gh, env, args, out, err, appendOutput }) {
  const c = securityContext({ env, args, need: ["issue"] });
  if (c.usage) {
    err(`security-target: ${c.usage}`);
    return 2;
  }
  const issue = Number(c.option("issue"));
  if (!Number.isInteger(issue) || issue < 1) {
    err("security-target: --issue is not an issue number");
    return 2;
  }
  try {
    const result = gh([
      "api",
      "--paginate",
      "--slurp",
      `repos/${c.repo}/pulls?state=open&per_page=100`,
    ]);
    if (result.status !== 0) throw new Error(String(result.stderr).trim().slice(0, 300));
    const pull = newestBuildPull(JSON.parse(result.stdout || "[]").flat(), { repo: c.repo, issue });
    if (!pull || !STAGE_SHA.test(pull.head?.sha ?? "") || !STAGE_SHA.test(pull.base?.sha ?? "")) {
      err(
        "::error title=No pull request::The task has no open pull request on a build Attempt's branch to audit.",
      );
      return 1;
    }
    const baseRef = String(pull.base?.ref ?? "");
    if (!/^[A-Za-z0-9._/-]+$/.test(baseRef)) throw new Error("the base branch name is not plain");
    appendOutput(`pr_number=${Number(pull.number)}`);
    appendOutput(`head_sha=${pull.head.sha}`);
    appendOutput(`base_sha=${pull.base.sha}`);
    appendOutput(`base_ref=${baseRef}`);
    out(`Auditing pull request #${pull.number} at ${pull.head.sha.slice(0, 7)}.`);
    return 0;
  } catch (error) {
    err(securityFailure(error, "Pull request not found"));
    return 1;
  }
}

export function runSecurityStart({ gh, env, args, out, err }) {
  const c = securityContext({ env, args, need: ["sha"] });
  if (c.usage) {
    err(`security-start: ${c.usage}`);
    return 2;
  }
  const sha = c.option("sha");
  if (!STAGE_SHA.test(sha)) {
    err("security-start: --sha is not a commit sha");
    return 2;
  }
  try {
    writeStageCheck({
      gh,
      repo: c.repo,
      sha,
      check: securityStageCheck({ started: true }),
      targetUrl: securityRunUrl(c.option, env, c.repo),
    });
    out("factory/security: pending");
    return 0;
  } catch (error) {
    err(securityFailure(error));
    return 1;
  }
}

export function runSecurityCheck({ gh, env, args, out, err, appendOutput }) {
  const c = securityContext({ env, args, need: ["sha"] });
  if (c.usage) {
    err(`security-check: ${c.usage}`);
    return 2;
  }
  const sha = c.option("sha");
  if (!STAGE_SHA.test(sha)) {
    err("security-check: --sha is not a commit sha");
    return 2;
  }
  const check = securityStageCheck({
    jobResult: env.AUDIT_JOB_RESULT,
    auditResult: env.AUDIT_RESULT,
    // The reusable's `refused` output: a value of the closed list is `error`, any other is ignored.
    refused: c.option("refused") ?? "",
  });
  try {
    writeStageCheck({
      gh,
      repo: c.repo,
      sha,
      check,
      targetUrl: securityRunUrl(c.option, env, c.repo),
    });
    appendOutput(`state=${check.state}`);
    out(`factory/security: ${check.state}`);
    return 0;
  } catch (error) {
    err(securityFailure(error));
    return 1;
  }
}
