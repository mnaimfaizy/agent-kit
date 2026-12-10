// The security Stage's trusted steps, as commands of the Kit-owned bundle
// (`node .github/agent-factory/sweep.mjs <command>`), run by the
// `factory-security` Caller (examples/factory/factory-security.yml). No agent
// runs in these jobs. The audit itself runs in the Caller's `security` job, the
// security-audit reusable with `factory: true`; its finding text goes to the
// private draft advisory only. All these steps ever learn of it is the job's
// result, one bare word (`clean`, `held`, `fixed` or `suggest`) and, for the
// last two, the Fix pass's patch, which is no finding text (ADR 0055). The
// status they write is the Stage check (ADR 0035), whose description is exactly
// `passed` (on `clean` alone), `fixed on next head` or `held for a maintainer`.
//
//   security-target  --issue <n>
//                    finds the open pull request of the task's newest build
//                    Attempt (branch factory/<issue>/attempt-<n>, from this
//                    repository) and prints `pr_number=`, `head_sha=`,
//                    `base_sha=`, `base_ref=` and `branch=` to GITHUB_OUTPUT.
//                    None: exit 1.
//   security-start   --sha <head> [--run-url <url>]
//                    writes `factory/security` as `pending` on the head.
//   security-fix-check  --sha <head> --audit-result <fixed|suggest> --bundle <file>
//                    runs the audit's own verdict (.github/agent-runtime/security-fix.mjs)
//                    on the patch again, before any token exists, and prints
//                    `verdict=`: `fixed` (push it), `suggest` (post it) or `held`.
//   security-fix-push  --issue <n> --pr <n> --sha <head> --branch <name> --bundle <file>
//                    with APP_TOKEN, pushes the patch to factory/<issue>/attempt-<n>,
//                    prints `pushed=true`, then notes the new head on the issue
//                    with GH_TOKEN.
//   security-fix-mark  --sha <head>
//                    with GH_TOKEN the advisories token, marks the findings fixed in
//                    the head's draft advisory. A failure is a warning: the push stands.
//   security-suggest  --issue <n> --pr <n> --sha <head> --base-sha <sha> --bundle <file>
//                    notes the head on the issue, then posts the patch as review
//                    suggestions with a constant body.
//   security-check   --sha <head> [--refused <value>] [--run-url <url>]
//                    with AUDIT_JOB_RESULT (the audit job's result),
//                    AUDIT_RESULT (the reusable's verdict output) and FIX_PUSHED
//                    (`true` once the patch is on the branch) in the environment,
//                    writes `factory/security` on the head: `success` ("passed")
//                    only for a successful audit whose verdict is `clean`,
//                    `failure` ("fixed on next head") for a `fixed` one that was
//                    pushed, otherwise `failure` ("held for a maintainer"); with
//                    `--refused` a value of the closed list (checks/refusal.mjs,
//                    #687) writes `error` and its fixed description instead.
//                    Prints `state=`. Exit 0 whatever the state (the status is
//                    the result); 1 when the status cannot be written.
// Exit 2 is a usage error. The status is written with the job's GITHUB_TOKEN,
// with `statuses: write`, so the creator is the Workflow engine's identity.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { securityStageCheck } from "../checks/security.mjs";
import { STAGE_REPO, STAGE_SHA, writeStageCheck } from "../checks/stage-check.mjs";
import { newestBuildPull } from "../review/command.mjs";
import {
  fixNote,
  markAdvisoriesFixed,
  postNote,
  postSuggestions,
  pushFix,
  suggestNote,
} from "./publish.mjs";

/** The audit's verdict script, and what the audit adds to its power paths. */
const FIX_VERDICT_SCRIPT = ".github/agent-runtime/security-fix.mjs";
/** The Threat pack as the Factory's Caller names it (threat-pack.mjs holds the same). */
const FIX_THREAT_MODEL = "security/threat-model.md";
const FIX_LEDGER = "security/findings-ledger.md";
const FIX_POWER_PATHS = [".agents/skills/security-audit", ".github/security-audit/prompt.md"];
/** One Introduced finding and nothing else, so the verdict turns on the patch alone. */
const PATCH_ONLY_REPORT =
  "- **Finding count:** 1\n\n### F1 — patch check\n\n- **Introduced:** yes\n";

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
    appendOutput(`branch=${pull.head.ref}`);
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
    fixPushed: env.FIX_PUSHED === "true",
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

const securityNumber = (value) => {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
};

export function runSecurityFixCheck({
  env,
  args,
  out,
  err,
  appendOutput,
  cwd = ".",
  trustedRoot = cwd,
}) {
  const c = securityContext({ env, args, need: ["sha", "audit-result", "bundle"] });
  if (c.usage || !STAGE_SHA.test(c.option("sha"))) {
    err(`security-fix-check: ${c.usage ?? "--sha is not a commit sha"}`);
    return 2;
  }
  const dir = mkdtempSync(join(tmpdir(), "security-fix-"));
  let word = "held";
  try {
    const report = join(dir, "report.md");
    writeFileSync(report, PATCH_ONLY_REPORT);
    const run = spawnSync(
      process.execPath,
      [
        resolve(trustedRoot, FIX_VERDICT_SCRIPT),
        "--report",
        report,
        "--bundle",
        resolve(c.option("bundle")),
        "--head",
        c.option("sha"),
        "--ledger",
        FIX_LEDGER,
        "--threat-model",
        FIX_THREAT_MODEL,
        ...FIX_POWER_PATHS.flatMap((path) => ["--power", path]),
      ],
      // No GITHUB_OUTPUT: the script then prints its word, which this step judges.
      { cwd, encoding: "utf8", env: { ...env, GITHUB_OUTPUT: "" } },
    );
    word = /^result=(fixed|suggest)$/m.exec(run.stdout ?? "")?.[1] ?? "held";
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Never more than the audit said: its `suggest` is not pushed whatever this run reads.
  const verdict = word === "fixed" && c.option("audit-result") !== "fixed" ? "suggest" : word;
  if (verdict === "held") {
    err(
      "::warning title=Patch not usable::The Fix pass patch did not pass the check, so nothing is pushed or posted.",
    );
  }
  appendOutput(`verdict=${verdict}`);
  out(`Fix pass patch: ${verdict}`);
  return 0;
}

export function runSecurityFixPush({ gh, git, env, args, out, err, appendOutput }) {
  const c = securityContext({ env, args, need: ["issue", "pr", "sha", "branch", "bundle"] });
  if (c.usage) {
    err(`security-fix-push: ${c.usage}`);
    return 2;
  }
  const issue = securityNumber(c.option("issue"));
  const pr = securityNumber(c.option("pr"));
  const head = c.option("sha");
  const branch = c.option("branch");
  if (!issue || !pr || !STAGE_SHA.test(head)) {
    err("security-fix-push: --issue, --pr or --sha is not what it should be");
    return 2;
  }
  if (!new RegExp(`^factory/${issue}/attempt-[0-9]+$`).test(branch)) {
    err("security-fix-push: --branch is not a build Attempt's branch of this task");
    return 2;
  }
  let next;
  try {
    next = pushFix({ git, repo: c.repo, branch, head, bundle: c.option("bundle") });
  } catch (error) {
    // git's own words can quote the patch.
    const own = /^(the patch|GitHub refused)/.test(error.message);
    err(
      `::error title=Fix not pushed::${own ? error.message : "the patch could not be read as git objects"}`,
    );
    return 1;
  }
  appendOutput("pushed=true");
  out(`Pushed the fix to ${branch}.`);
  if (!postNote({ gh, repo: c.repo, issue, body: fixNote({ pr, head, next }) })) {
    err(
      "::warning title=Note not posted::The fix is pushed, but its note on the issue could not be written.",
    );
  }
  return 0;
}

export function runSecurityFixMark({ gh, env, args, out, err }) {
  const c = securityContext({ env, args, need: ["sha"] });
  if (c.usage || !STAGE_SHA.test(c.option("sha"))) {
    err(`security-fix-mark: ${c.usage ?? "--sha is not a commit sha"}`);
    return 2;
  }
  try {
    const { found, marked } = markAdvisoriesFixed({ gh, repo: c.repo, head: c.option("sha") });
    if (found === 0 || marked < found) {
      err(
        "::warning title=Advisory not marked::The fix is pushed, but its draft advisory could not be marked fixed.",
      );
    } else {
      out("Marked the findings fixed in the draft advisory.");
    }
  } catch {
    err(
      "::warning title=Advisory not marked::The fix is pushed, but its draft advisory could not be marked fixed.",
    );
  }
  return 0;
}

export function runSecuritySuggest({ gh, git, env, args, out, err }) {
  const c = securityContext({ env, args, need: ["issue", "pr", "sha", "base-sha", "bundle"] });
  if (c.usage) {
    err(`security-suggest: ${c.usage}`);
    return 2;
  }
  const issue = securityNumber(c.option("issue"));
  const pr = securityNumber(c.option("pr"));
  const head = c.option("sha");
  const base = c.option("base-sha");
  if (!issue || !pr || !STAGE_SHA.test(head) || !STAGE_SHA.test(base)) {
    err("security-suggest: --issue, --pr, --sha or --base-sha is not what it should be");
    return 2;
  }
  // The note first: with it the sweep asks a person, even when GitHub takes no suggestion.
  if (!postNote({ gh, repo: c.repo, issue, body: suggestNote({ pr, head }) })) {
    err("::error title=Note not posted::The note on the issue could not be written.");
    return 1;
  }
  let posted = false;
  try {
    posted = postSuggestions({ gh, git, repo: c.repo, pr, head, base, bundle: c.option("bundle") });
  } catch {
    // The patch's own text is never printed.
  }
  if (!posted) {
    err(
      "::error title=Suggestions not posted::The review could not be posted; the patch is in the security-fix-patch artifact for one day.",
    );
    return 1;
  }
  out("Posted the patch as review suggestions.");
  return 0;
}
