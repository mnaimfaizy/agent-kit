// What `factory setup` reads from GitHub before it writes: read-only `gh`
// calls through the same async `gh` as writes.mjs. A failed read throws, so
// setup never writes on a guess.

import { REPO_PATTERN } from "../../checks/result.mjs";
import { fnmatchToRegExp } from "../../checks/rulesets.mjs";
import { ciRepairEnabled } from "../ci-repair/enabled.mjs";
import { CONFIG_PATH, isControlBody } from "../init/blueprint.mjs";
import { isSinkRepo } from "./sink.mjs";

export class ReadError extends Error {}

async function json(gh, args, what) {
  const r = await gh(args);
  if (r.status !== 0) {
    throw new ReadError(
      `${what}: ${
        String(r.stderr || r.stdout)
          .trim()
          .split("\n")[0] || "gh failed"
      }`,
    );
  }
  try {
    return JSON.parse(r.stdout || "null");
  } catch {
    throw new ReadError(`${what}: not JSON`);
  }
}

/** The repository, and whether this login is an admin on it. */
export async function readRepo(gh, repo) {
  const data = await json(
    gh,
    [
      "repo",
      "view",
      ...(repo ? [repo] : []),
      "--json",
      "nameWithOwner,viewerPermission,isPrivate,isInOrganization,defaultBranchRef,url",
    ],
    "gh repo view",
  );
  if (!REPO_PATTERN.test(data?.nameWithOwner ?? ""))
    throw new ReadError("gh repo view: no repository name");
  let host = "github.com";
  try {
    host = new URL(data.url).host.toLowerCase();
  } catch {
    // github.com
  }
  return {
    repo: data.nameWithOwner,
    owner: data.nameWithOwner.split("/")[0],
    host,
    url: data.url,
    admin: data.viewerPermission === "ADMIN",
    private: Boolean(data.isPrivate),
    inOrganization: Boolean(data.isInOrganization),
    defaultBranch: data.defaultBranchRef?.name ?? "main",
  };
}

/**
 * Whether the factory config on the default branch switches CI repair on. A config that is
 * missing, unreadable or not literally `true` is off: setup then does what it did before.
 */
export async function readCiRepairEnabled(gh, repo, branch) {
  const r = await gh([
    "api",
    `repos/${repo}/contents/${CONFIG_PATH}?ref=${encodeURIComponent(branch)}`,
    "--jq",
    ".content",
  ]);
  if (r.status !== 0) return false;
  return ciRepairEnabled(Buffer.from(String(r.stdout ?? "").trim(), "base64").toString("utf8"));
}

export async function readLabels(gh, repo) {
  const labels = await json(
    gh,
    ["label", "list", "--repo", repo, "--limit", "500", "--json", "name"],
    "gh label list",
  );
  return new Set(labels.map((l) => l.name));
}

/** The open issue that carries the control marker, or null. */
export async function readControlIssue(gh, repo) {
  const issues = await json(
    gh,
    ["issue", "list", "--repo", repo, "--state", "open", "--limit", "500", "--json", "number,body"],
    "gh issue list",
  );
  return issues.find((i) => isControlBody(i.body))?.number ?? null;
}

/**
 * Whether an issue is locked to collaborators (`locked` on the issue object). Anything but a plain
 * `true` or `false` throws, so setup never locks on a guess.
 */
export async function readIssueLocked(gh, repo, number) {
  const r = await gh(["api", `repos/${repo}/issues/${number}`, "--jq", ".locked"]);
  const text = String(r.stdout ?? "").trim();
  if (r.status !== 0 || !["true", "false"].includes(text)) {
    throw new ReadError(
      `read issue #${number}: ${
        String(r.stderr || text)
          .trim()
          .split("\n")[0] || "gh gave no locked state"
      }`,
    );
  }
  return text === "true";
}

export async function readPinned(gh, repo) {
  const [owner, name] = repo.split("/");
  const data = await json(
    gh,
    [
      "api",
      "graphql",
      "-f",
      "query=query($o:String!,$n:String!){repository(owner:$o,name:$n){pinnedIssues(first:3){nodes{issue{number}}}}}",
      "-f",
      `o=${owner}`,
      "-f",
      `n=${name}`,
    ],
    "read pinned issues",
  );
  return (data?.data?.repository?.pinnedIssues?.nodes ?? []).map((n) => n.issue.number);
}

export async function readVariableNames(gh, repo) {
  const vars = await json(
    gh,
    ["variable", "list", "--repo", repo, "--json", "name"],
    "gh variable list",
  );
  return new Set(vars.map((v) => v.name));
}

/** Secret names: the environment's, or (no `env`) the repository's. */
export async function readSecretNames(gh, repo, env = null) {
  const secrets = await json(
    gh,
    ["secret", "list", "--repo", repo, ...(env ? ["--env", env] : []), "--json", "name"],
    "gh secret list",
  );
  return new Set(secrets.map((s) => s.name));
}

/**
 * The names an organization shares with this repository (`organization-variables` or
 * `organization-secrets`), as doctor counts them. Only an organization has any; a read that fails
 * is reported as `unreadable`, never as "none".
 * @returns {Promise<{ names: Set<string>, unreadable: boolean }>}
 */
export async function readOrgNames(gh, repo, kind) {
  const key = kind === "secret" ? "secrets" : "variables";
  const r = await gh([
    "api",
    "--paginate",
    `repos/${repo}/actions/organization-${key}`,
    "--jq",
    `.${key}[].name`,
  ]);
  if (r.status !== 0) return { names: new Set(), unreadable: true };
  return {
    names: new Set(String(r.stdout).split(/\r?\n/).filter(Boolean)),
    unreadable: false,
  };
}

/** Whether the environment exists (a 404 is "no"; any other failure throws). */
export async function readEnvironmentExists(gh, repo, name) {
  const r = await gh(["api", `repos/${repo}/environments/${name}`, "--jq", ".name"]);
  if (r.status === 0) return true;
  if (/HTTP 404|Not Found/i.test(`${r.stderr}${r.stdout}`)) return false;
  throw new ReadError(`read environment ${name}: ${String(r.stderr).trim().split("\n")[0]}`);
}

/** The `jq` that gives an environment's deployment branch patterns (not its tag patterns). */
export const BRANCH_POLICIES_JQ = '.branch_policies[] | select(.type != "tag") | .name';

/**
 * Whether one of an environment's `patterns` lets `branch` deploy. A pattern that cannot be
 * interpreted counts as one that does, so nothing is reported on a guess.
 */
export function listsBranch(patterns, branch) {
  return patterns.some((pattern) => {
    try {
      return fnmatchToRegExp(pattern).test(branch);
    } catch {
      return true;
    }
  });
}

/**
 * Whether the environment has custom branch policies and none of them lets `branch` deploy, so
 * GitHub refuses its jobs. False where either read fails: an unreadable list is not a fault.
 */
export async function readEnvironmentBlocksBranch(gh, repo, name, branch) {
  const path = `repos/${repo}/environments/${name}`;
  const custom = await gh([
    "api",
    path,
    "--jq",
    ".deployment_branch_policy.custom_branch_policies",
  ]);
  if (custom.status !== 0 || String(custom.stdout).trim() !== "true") return false;
  const r = await gh([
    "api",
    "--paginate",
    `${path}/deployment-branch-policies`,
    "--jq",
    BRANCH_POLICIES_JQ,
  ]);
  return r.status === 0 && !listsBranch(String(r.stdout).split(/\r?\n/).filter(Boolean), branch);
}

export async function readRulesetNames(gh, repo) {
  const rulesets = await json(gh, ["api", `repos/${repo}/rulesets`], "read the rulesets");
  return new Set(rulesets.map((r) => r.name));
}

/**
 * The numeric user ID of an App's bot, from the public `GET /users/<slug>[bot]` (the brackets
 * URL-encoded). The Dispatcher recognises the Factory's own App by it (#640). Returns null when
 * GitHub does not answer with a whole number: setup never guesses.
 */
export async function readBotId(gh, slug) {
  const r = await gh(["api", `users/${encodeURIComponent(`${slug}[bot]`)}`, "--jq", ".id"]);
  const id = String(r.stdout ?? "").trim();
  return r.status === 0 && /^[1-9]\d*$/.test(id) ? id : null;
}

/**
 * The Run Record sink repository: private, public, or one setup cannot use. GitHub answers a
 * repository that does not exist and one this login cannot see the same way, so "missing" means
 * either. Any other failure is "error" with gh's own first line, never a guess at its cause.
 * @returns {Promise<{ status: "private" | "public", repo: string } | { status: "missing" } | { status: "error", reason: string }>}
 */
export async function readSink(gh, sink) {
  const r = await gh(["repo", "view", sink, "--json", "nameWithOwner,isPrivate"]);
  if (r.status !== 0) {
    const line =
      String(r.stderr || r.stdout)
        .trim()
        .split("\n")[0] || "gh failed";
    return /Could not resolve to a Repository|HTTP 404|Not Found/i.test(line)
      ? { status: "missing" }
      : { status: "error", reason: line };
  }
  let data;
  try {
    data = JSON.parse(r.stdout || "null");
  } catch {
    return { status: "error", reason: "gh gave no JSON" };
  }
  if (typeof data?.isPrivate !== "boolean" || !isSinkRepo(data?.nameWithOwner ?? "")) {
    return { status: "error", reason: "gh gave no repository name or visibility" };
  }
  return { status: data.isPrivate ? "private" : "public", repo: data.nameWithOwner };
}
