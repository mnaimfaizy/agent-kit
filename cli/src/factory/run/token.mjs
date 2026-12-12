// The token's reach (ADR 0039): the engine refuses a token it can tell reaches more than
// this one repository. A classic token (`ghp_...`, or any answer carrying an
// `X-OAuth-Scopes` header) reaches every repository its owner can. A fine-grained token's
// `GET /user/repos` lists candidates (`permissions` is the account's role, not the
// token's), so each push-capable candidate is probed with `actions/variables?per_page=1`.
// A token whose reach cannot be read is let through with a notice.

import { PAT_PERMISSIONS, patPermissionsSummary } from "../setup/command.mjs";

const MAX_REACHED_NAMED = 3;
const MAX_CANDIDATE_PROBES = 50;

function probeRepo(gh, repo, endpointTemplate) {
  const res = gh(["api", endpointTemplate.replace("{repo}", repo)]);
  if (res.status === 0) return { outcome: "ok" };
  const text = `${res.stderr ?? ""}\n${res.stdout ?? ""}`;
  const httpStatus = /HTTP (\d{3})/.exec(text)?.[1];
  // Rate limits can answer 403 too; treat any rate limit as unreadable rather than denied.
  if ((httpStatus === "403" || httpStatus === "404") && !/rate limit/i.test(text)) {
    return { outcome: "denied", httpStatus };
  }
  const detail =
    String(res.stderr ?? "")
      .trim()
      .slice(0, 120) || (httpStatus ? `HTTP ${httpStatus}` : "probe failed");
  return { outcome: "error", detail };
}

/**
 * @param {{ gh: (args: string[]) => { status: number | null, stdout: string, stderr: string }, repo: string, token: string, permissions?: typeof PAT_PERMISSIONS }} deps
 * @returns {{ login: string, notice?: string } | { refused: string }}
 */
export function checkToken({ gh, repo, token, permissions = PAT_PERMISSIONS }) {
  if (token.startsWith("ghp_")) {
    return {
      refused: `the token is a classic token, which reaches every repository its owner can, not only ${repo}: make a fine-grained token for this one repository`,
    };
  }
  const who = gh(["api", "-i", "user"]);
  if (who.status !== 0) {
    return {
      refused: `GitHub did not accept the token (gh api user): ${String(who.stderr).trim().slice(0, 200)}`,
    };
  }
  const split = String(who.stdout).split(/\r?\n\r?\n/);
  const headers = split[0] ?? "";
  let login;
  try {
    login = JSON.parse(split.slice(1).join("\n\n")).login;
  } catch {
    login = undefined;
  }
  if (!login) return { refused: "GitHub did not say whose token this is (gh api user)" };
  if (/^x-oauth-scopes:/im.test(headers)) {
    return {
      refused: `the token is a classic token (it carries OAuth scopes), which reaches every repository ${login} can, not only ${repo}: make a fine-grained token for this one repository`,
    };
  }
  const listed = gh(["api", "user/repos?per_page=100", "--paginate", "--slurp"]);
  if (listed.status !== 0) {
    return {
      login,
      notice: `the token's reach could not be read (${String(listed.stderr).trim().slice(0, 120)}): make sure it names ${repo} alone`,
    };
  }
  let repos;
  try {
    const parsed = JSON.parse(listed.stdout || "[]");
    if (!Array.isArray(parsed)) throw new Error("unexpected user/repos payload");
    repos = parsed.flat();
  } catch {
    return {
      login,
      notice: "the token's reach could not be read: make sure it names this repository alone",
    };
  }
  const target = repo.toLowerCase();
  const here = repos.some((r) => r && r.full_name && String(r.full_name).toLowerCase() === target);
  if (!here) {
    return {
      refused: `the token does not reach ${repo}: it needs ${patPermissionsSummary(permissions)} there`,
    };
  }
  const seen = new Set([target]);
  const candidates = [];
  for (const r of repos) {
    if (!r || !r.full_name) continue;
    const fullName = String(r.full_name);
    const lower = fullName.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    if (r.permissions?.push === true) candidates.push(fullName);
  }
  const [varName, varAccess, varPath] =
    permissions.find(([, , path]) => path.includes("/actions/variables")) ??
    PAT_PERMISSIONS.find(([, , path]) => path.includes("/actions/variables"));
  const targetProbe = probeRepo(gh, repo, varPath);
  if (targetProbe.outcome === "denied") {
    if (candidates.length > 0) {
      const noun = candidates.length === 1 ? "repository" : "repositories";
      const listedOthers = `${candidates.slice(0, MAX_REACHED_NAMED).join(", ")}${candidates.length > MAX_REACHED_NAMED ? ", ..." : ""}`;
      return {
        refused: `the token cannot read ${varName} on ${repo} (${varAccess}, HTTP ${targetProbe.httpStatus}), so its reach over ${candidates.length} other listed push-capable ${noun} (${listedOthers}) could not be checked: give it ${varName}: ${varAccess} on ${repo}, and make sure it names ${repo} alone`,
      };
    }
    return {
      login,
      notice: `the token cannot read ${varName} on ${repo} (${varAccess}, HTTP ${targetProbe.httpStatus}), so its reach could not be read: make sure it names ${repo} alone`,
    };
  }
  if (targetProbe.outcome === "error") {
    return {
      login,
      notice: `the token's reach on ${repo} could not be read (${targetProbe.detail}): make sure it names ${repo} alone`,
    };
  }
  const reached = [];
  let stoppedEarly = false;
  let capped = false;
  let unreadable = null;
  for (let i = 0; i < candidates.length; i++) {
    if (i >= MAX_CANDIDATE_PROBES) {
      capped = true;
      break;
    }
    const fullName = candidates[i];
    const probe = probeRepo(gh, fullName, varPath);
    if (probe.outcome === "ok") {
      reached.push(fullName);
      if (reached.length >= MAX_REACHED_NAMED) {
        stoppedEarly = i + 1 < candidates.length;
        break;
      }
    } else if (probe.outcome === "error" && !unreadable) {
      unreadable = { repo: fullName, detail: probe.detail };
    }
  }
  if (reached.length > 0) {
    const count = stoppedEarly ? `at least ${1 + reached.length}` : String(1 + reached.length);
    const tail = stoppedEarly ? ", ..." : "";
    return {
      refused: `the token reaches ${count} repositories (also ${reached.join(", ")}${tail}), not only ${repo}: make a fine-grained token for this one repository`,
    };
  }
  if (unreadable) {
    return {
      login,
      notice: `the token's reach on ${unreadable.repo} could not be read (${unreadable.detail}): make sure it names ${repo} alone`,
    };
  }
  if (capped) {
    return {
      login,
      notice: `the token's reach could not be read (probed ${MAX_CANDIDATE_PROBES} of ${candidates.length} push-capable repositories): make sure it names ${repo} alone`,
    };
  }
  return { login };
}
