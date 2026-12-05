// The token's reach (ADR 0039): the engine refuses a token it can tell reaches more than
// this one repository. A classic token (`ghp_...`, or any answer carrying an
// `X-OAuth-Scopes` header) reaches every repository its owner can. A fine-grained token
// is asked which repositories it lists (`GET /user/repos`): more than the one named, or
// a different one, is refused. A token whose reach cannot be read is let through with a
// notice; a fine-grained token's own settings still bound it.

import { PAT_PERMISSIONS, patPermissionsSummary } from "../setup/command.mjs";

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
  let names;
  try {
    names = JSON.parse(listed.stdout || "[]")
      .flat()
      .map((r) => String(r.full_name).toLowerCase());
  } catch {
    return {
      login,
      notice: "the token's reach could not be read: make sure it names this repository alone",
    };
  }
  const here = names.includes(repo.toLowerCase());
  const others = names.filter((n) => n !== repo.toLowerCase());
  if (others.length > 0) {
    return {
      refused: `the token reaches ${names.length} repositories (also ${others.slice(0, 3).join(", ")}${others.length > 3 ? ", ..." : ""}), not only ${repo}: make a fine-grained token for this one repository`,
    };
  }
  if (!here)
    return {
      refused: `the token does not reach ${repo}: it needs ${patPermissionsSummary(permissions)} there`,
    };
  return { login };
}
