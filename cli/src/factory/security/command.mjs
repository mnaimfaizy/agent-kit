// The security Stage's trusted steps, as commands of the Kit-owned bundle, run
// by the `factory-security` Caller. No agent runs in these jobs: all they learn
// of the audit is the job's result, one bare word and, for `fixed` or
// `suggest`, the Fix pass's patch, which is no finding text. What each step
// writes is in docs/factory/security.md. Exit 2 is a usage error; statuses are written with the job's token, so their creator is the
// Workflow engine's identity.

import { readFileSync, writeFileSync } from "node:fs";
import { posix, resolve } from "node:path";

import { isAttemptBranch } from "../build/attempt-branch.mjs";
import { securityStageCheck } from "../checks/security.mjs";
import { STAGE_REPO, STAGE_SHA, writeStageCheck } from "../checks/stage-check.mjs";
import { newestBuildPull } from "../review/command.mjs";
import { AUDIT_PROMPT, AUDIT_SKILL } from "./audit-paths.mjs";
import { FINDINGS_LEDGER, THREAT_MODEL } from "./threat-pack-paths.mjs";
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
const FIX_POWER_PATHS = [posix.dirname(AUDIT_SKILL), AUDIT_PROMPT];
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

/** A Claim nonce as the Claim marker allows it; anything else is left out of the link. */
const PLAIN_NONCE = /^[A-Za-z0-9._:+-]+$/;

/** The dispatch's `claim` input, from the event payload, when it is a plain value. */
function dispatchClaim(env, readEvent) {
  if (!env.GITHUB_EVENT_PATH) return undefined;
  try {
    const claim = JSON.parse(readEvent(env.GITHUB_EVENT_PATH))?.inputs?.claim;
    return typeof claim === "string" && PLAIN_NONCE.test(claim) ? claim : undefined;
  } catch {
    return undefined;
  }
}

/** The Claim nonce a status's link names as its fragment, if it names one. */
export function linkedClaim(targetUrl) {
  const at = String(targetUrl ?? "").indexOf("#");
  const nonce = at === -1 ? "" : String(targetUrl).slice(at + 1);
  return PLAIN_NONCE.test(nonce) ? nonce : undefined;
}

// The Workflow engine names the Claim as a fragment on the run's link; the
// Orchestrate engine passes a link that already names it. The nonce binds a
// status to a Claim; it does not prove which run wrote it.
const securityRunUrl = (option, env, repo, readEvent) => {
  const given = option("run-url");
  if (given) return given;
  if (!env.GITHUB_RUN_ID) return undefined;
  const url = `${env.GITHUB_SERVER_URL ?? "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}`;
  const claim = dispatchClaim(env, readEvent);
  return claim ? `${url}#${claim}` : url;
};

/**
 * Whether the engine's newest `factory/security` status on the head names
 * another Claim and is newer, by status id, than this run's own `pending`.
 * Its own `pending` missing, or a read that fails, is no: the run then writes,
 * so it is never left without an answer.
 */
export function securityAnswerSuperseded({ gh, repo, sha, claim }) {
  if (!claim) return false;
  try {
    const result = gh([
      "api",
      `repos/${repo}/commits/${sha}/statuses?per_page=100`,
      "--paginate",
      "--slurp",
    ]);
    if (result.status !== 0) return false;
    const pages = JSON.parse(result.stdout || "[]");
    const statuses = (Array.isArray(pages) ? pages.flat() : []).filter(
      (s) => s?.context === "factory/security" && Number.isInteger(s.id),
    );
    const own = statuses.find((s) => s.state === "pending" && linkedClaim(s.target_url) === claim);
    if (!own) return false;
    const engine = own.creator?.login;
    const newest = statuses
      .filter((s) => s.creator?.login === engine)
      .reduce((a, b) => (b.id > a.id ? b : a), own);
    const named = linkedClaim(newest.target_url);
    return newest.id > own.id && named !== undefined && named !== claim;
  } catch {
    return false;
  }
}

const readEventPayload = (path) => readFileSync(path, "utf8");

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

export function runSecurityStart({ gh, env, args, out, err, readEvent = readEventPayload }) {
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
      targetUrl: securityRunUrl(c.option, env, c.repo, readEvent),
    });
    out("factory/security: pending");
    return 0;
  } catch (error) {
    err(securityFailure(error));
    return 1;
  }
}

export function runSecurityCheck(io) {
  const { gh, env, args, out, err, appendOutput, readEvent = readEventPayload } = io;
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
  const targetUrl = securityRunUrl(c.option, env, c.repo, readEvent);
  if (securityAnswerSuperseded({ gh, repo: c.repo, sha, claim: linkedClaim(targetUrl) })) {
    out("factory/security: not written, a newer run on this head has answered or started");
    return 0;
  }
  try {
    writeStageCheck({ gh, repo: c.repo, sha, check, targetUrl });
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
  node,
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
  // Beside the bundle, in the job's temporary folder.
  const report = `${resolve(c.option("bundle"))}.report.md`;
  writeFileSync(report, PATCH_ONLY_REPORT);
  const run = node(
    [
      resolve(trustedRoot, FIX_VERDICT_SCRIPT),
      "--report",
      report,
      "--bundle",
      resolve(c.option("bundle")),
      "--head",
      c.option("sha"),
      "--ledger",
      FINDINGS_LEDGER,
      "--threat-model",
      THREAT_MODEL,
      ...FIX_POWER_PATHS.flatMap((path) => ["--power", path]),
    ],
    // No GITHUB_OUTPUT: the script then prints its word, which this step judges.
    { cwd, env: { ...env, GITHUB_OUTPUT: "" } },
  );
  const word = /^result=(fixed|suggest)$/m.exec(run.stdout ?? "")?.[1] ?? "held";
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
  if (!isAttemptBranch(branch, issue)) {
    err("security-fix-push: --branch is not a build Attempt's branch of this task");
    return 2;
  }
  try {
    pushFix({
      git,
      repo: c.repo,
      branch,
      head,
      bundle: c.option("bundle"),
      announce: (next) => postNote({ gh, repo: c.repo, issue, body: fixNote({ pr, head, next }) }),
    });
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
