// What `factory setup` reads from GitHub before it writes: read-only `gh`
// calls through the same async `gh` as writes.mjs. A failed read throws, so
// setup never writes on a guess.

import { REPO_PATTERN } from "../../checks/result.mjs";
import { CONTROL_MARKER } from "../init/blueprint.mjs";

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
  return issues.find((i) => String(i.body ?? "").includes(CONTROL_MARKER))?.number ?? null;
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

/** Whether the environment exists (a 404 is "no"; any other failure throws). */
export async function readEnvironmentExists(gh, repo, name) {
  const r = await gh(["api", `repos/${repo}/environments/${name}`, "--jq", ".name"]);
  if (r.status === 0) return true;
  if (/HTTP 404|Not Found/i.test(`${r.stderr}${r.stdout}`)) return false;
  throw new ReadError(`read environment ${name}: ${String(r.stderr).trim().split("\n")[0]}`);
}

export async function readRulesetNames(gh, repo) {
  const rulesets = await json(gh, ["api", `repos/${repo}/rulesets`], "read the rulesets");
  return new Set(rulesets.map((r) => r.name));
}
