// Every write `agent-kit factory setup` makes to GitHub, and no other file
// does (the shell-free guard in scripts/cli-doctor-contract.int.test.mjs exempts
// this file alone, dr17). Each takes `gh`, an async function that runs `gh`
// with an argument array and no shell and resolves `{ status, stdout, stderr }`,
// and returns `{ ok, reason? }`; the caller decides what a refusal means. A
// secret's value goes to `gh` on its standard input, never into an argument.

const ok = () => ({ ok: true });
const done = (r, what) =>
  r.status === 0
    ? ok()
    : {
        ok: false,
        reason: `${what}: ${
          String(r.stderr || r.stdout)
            .trim()
            .split("\n")[0]
        }`,
        text: String(r.stderr),
      };

export async function createLabel(gh, repo, { name, color, description }) {
  return done(
    await gh([
      "label",
      "create",
      name,
      "--repo",
      repo,
      "--color",
      color,
      "--description",
      description,
    ]),
    `gh label create ${name}`,
  );
}

export async function createControlIssue(gh, repo, { title, body }) {
  const r = await gh(["issue", "create", "--repo", repo, "--title", title, "--body", body]);
  if (r.status !== 0) return done(r, "gh issue create");
  const number = /\/issues\/(\d+)\s*$/.exec(String(r.stdout).trim())?.[1];
  return number
    ? { ok: true, number: Number(number) }
    : { ok: false, reason: "gh issue create gave no issue URL" };
}

export async function pinIssue(gh, repo, number) {
  const r = await gh(["issue", "pin", String(number), "--repo", repo]);
  // Pinning an issue that is already pinned is the state we want.
  if (r.status !== 0 && /already pinned/i.test(`${r.stderr}${r.stdout}`)) return ok();
  return done(r, `gh issue pin ${number}`);
}

/**
 * Lock an issue to collaborators: `PUT /repos/{repo}/issues/{n}/lock`, no reason given. On a
 * public repository only people with write access can then comment. Locking a locked issue
 * is the state we want, and GitHub answers it the same way.
 */
export async function lockIssue(gh, repo, number) {
  return done(
    await gh(["api", "--method", "PUT", `repos/${repo}/issues/${number}/lock`]),
    `lock issue ${number}`,
  );
}

/**
 * The `factory-publish` environment, its deployment branches limited to the
 * default branch. Refused on a private repository of a Free plan (environment
 * secrets there need a paid plan): the caller then falls back to a repository
 * secret. A failure marked `unlimited` is different: the environment was made
 * but its branch limit was not, and the caller does not fall back.
 */
export async function createEnvironment(gh, repo, { name, branch }) {
  const put = await gh([
    "api",
    "--method",
    "PUT",
    `repos/${repo}/environments/${name}`,
    "-F",
    "deployment_branch_policy[protected_branches]=false",
    "-F",
    "deployment_branch_policy[custom_branch_policies]=true",
  ]);
  if (put.status !== 0) return done(put, `create environment ${name}`);
  const post = await gh([
    "api",
    "--method",
    "POST",
    `repos/${repo}/environments/${name}/deployment-branch-policies`,
    "-f",
    `name=${branch}`,
    "-f",
    "type=branch",
  ]);
  // A policy that already exists is the state we want.
  if (post.status !== 0 && /already exists/i.test(`${post.stderr}${post.stdout}`)) return ok();
  // `unlimited` tells this from a refused PUT: the environment now exists.
  const limited = done(post, `limit environment ${name} to ${branch}`);
  return limited.ok ? limited : { ...limited, unlimited: true };
}

/** A secret, from stdin: in an environment, or (no `env`) the repository's. */
export async function setSecret(gh, repo, { name, value, env = null }) {
  return done(
    await gh(["secret", "set", name, "--repo", repo, ...(env ? ["--env", env] : [])], value),
    `gh secret set ${name}`,
  );
}

export async function setVariable(gh, repo, { name, value }) {
  return done(
    await gh(["variable", "set", name, "--repo", repo, "--body", value]),
    `gh variable set ${name}`,
  );
}

/** The default-branch ruleset, imported from the JSON file `init --factory` wrote. */
export async function createRuleset(gh, repo, { file }) {
  return done(
    await gh(["api", "--method", "POST", `repos/${repo}/rulesets`, "--input", file]),
    "import the ruleset",
  );
}

/** The manifest flow's last call: trade the one-time code for the App's id, client ID and key. */
export async function convertManifest(gh, code) {
  const r = await gh(["api", "--method", "POST", `app-manifests/${code}/conversions`]);
  if (r.status !== 0) return done(r, "convert the App manifest");
  try {
    const app = JSON.parse(r.stdout);
    if (!app.client_id || !app.pem || !app.slug) throw new Error("incomplete");
    return { ok: true, app: { id: app.id, slug: app.slug, clientId: app.client_id, pem: app.pem } };
  } catch {
    return {
      ok: false,
      reason: "convert the App manifest: GitHub's answer has no client ID and key",
    };
  }
}
