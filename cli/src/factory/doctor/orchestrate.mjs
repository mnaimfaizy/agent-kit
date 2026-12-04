// `doctor`'s checks that are the Orchestrate engine's own (spec #500, #524): the
// engine holds a fine-grained PAT instead of an App, so what `doctor` can say about
// it is the token's reach and what it can read. Both read through the token itself,
// GET only, and only where `doctor` can read the token: a literal in its environment.
// An `op://` reference is not resolved here (`doctor` runs no `op`; `factory run`
// resolves it at start), and a token that is not in this environment is not seen.
// The token is never printed. Docs: docs/factory/doctor.md.
//
//   factory-token        the token is fine-grained and reaches this repository only
//   factory-token-reads  the token can read this repository's Contents, Issues,
//                        Pull requests, Statuses and Variables
//
// A write permission cannot be tested without writing, so a read that works shows the
// permission is there at least to read; Variables read, the one with no public
// fallback, is the one that proves itself.

import { result } from "../../checks/result.mjs";
import { firstLine } from "../../exec.mjs";
import { checkToken } from "../run/token.mjs";
import { TOKEN_VAR } from "../run/secrets.mjs";

export const ORCHESTRATE_LOCAL_CHECKS = Object.freeze([
  ["factory-token", "Orchestrate token reaches this repository only"],
  ["factory-token-reads", "Orchestrate token can read this repository's Factory data"],
]);
const TITLE = Object.fromEntries(ORCHESTRATE_LOCAL_CHECKS);
const make = (id, status, summary, opts) => result(id, TITLE[id], status, summary, opts);

const SEE = "docs/factory/host.md";

/** What `doctor` can do with the token in its environment: use it, or why not. */
export function readToken(env) {
  const raw = env[TOKEN_VAR];
  if (raw === undefined || raw === "") {
    return {
      why: `${TOKEN_VAR} is not set in this environment: the engine reads it from where it runs.`,
      details: [`Run doctor from the engine's environment (the unit's environment file, ${SEE}).`],
    };
  }
  if (String(raw).startsWith("op://")) {
    return {
      why: `${TOKEN_VAR} is an op:// reference: doctor runs no op, and factory run resolves it at start.`,
      details: ["To check the token's reach, run `agent-kit factory run --once` where it runs."],
    };
  }
  if (!/^[\x21-\x7e]+$/.test(raw)) {
    return { bad: `${TOKEN_VAR} is not a token (its value is not shown).` };
  }
  return { token: String(raw) };
}

/** `gh` with the token in the call's environment only, never an argument. */
function ghWith({ runner, cwd, token, host }) {
  const env = { GH_TOKEN: token, GH_PROMPT_DISABLED: "1" };
  if (host && host !== "github.com") env.GH_HOST = host;
  return (args) => runner("gh", args, { cwd, env });
}

function checkReach({ gh, repo, read }) {
  if (read.bad) return make("factory-token", "fail", read.bad);
  if (!read.token) return make("factory-token", "skip", read.why, { details: read.details });
  const reach = checkToken({ gh, repo, token: read.token });
  if (reach.refused) {
    return make("factory-token", "fail", `The engine would refuse this token: ${reach.refused}.`, {
      details: [`Make a fine-grained token for ${repo} alone: agent-kit factory setup prints how.`],
    });
  }
  if (reach.notice) {
    return make("factory-token", "warn", `${reach.login}'s token: ${reach.notice}.`);
  }
  return make(
    "factory-token",
    "pass",
    `${reach.login}'s token is fine-grained and reaches ${repo} only.`,
  );
}

const READS = (repo, branch) => [
  ["Contents", `repos/${repo}/commits/${branch}`],
  ["Issues", `repos/${repo}/issues?per_page=1`],
  ["Pull requests", `repos/${repo}/pulls?per_page=1`],
  ["Commit statuses", `repos/${repo}/commits/${branch}/statuses?per_page=1`],
  ["Variables", `repos/${repo}/actions/variables?per_page=1`],
  ["Repository security advisories", `repos/${repo}/security-advisories?per_page=1`],
];

function checkReads({ gh, repo, defaultBranch, host, read, reach }) {
  if (!read.token || reach.status !== "pass") {
    const why = !read.token
      ? (read.why ?? read.bad)
      : "its reach is not shown to be right, so nothing is read through it.";
    return make("factory-token-reads", "skip", why);
  }
  const hostArgs = host && host !== "github.com" ? ["--hostname", host] : [];
  const lacking = [];
  for (const [name, endpoint] of READS(repo, defaultBranch)) {
    const r = gh(["api", ...hostArgs, "--method", "GET", endpoint]);
    if (r.status === 0) continue;
    const text = `${r.stderr}\n${r.stdout}`;
    if (/HTTP (?:401|403|404)/.test(text)) lacking.push(name);
    else throw new Error(`read ${name}: ${firstLine(r.stderr) || "gh failed"}`);
  }
  if (lacking.length) {
    return make(
      "factory-token-reads",
      "fail",
      `The token cannot read ${lacking.join(", ")} on ${repo}.`,
      {
        details: [
          "It needs Contents, Issues, Pull requests and Statuses write, Variables read, and Repository security advisories Read and write.",
          "Edit the token's repository permissions on GitHub, or make a new one.",
        ],
      },
    );
  }
  return make(
    "factory-token-reads",
    "pass",
    `The token reads ${repo}'s Contents, Issues, Pull requests, Statuses, Variables and security advisories.`,
    {
      details: [
        "A write permission cannot be tested without writing. On a public repository GitHub lets any token read all but Variables.",
      ],
    },
  );
}

/**
 * The Orchestrate engine's own local checks.
 * @param {{ runner: Function, cwd: string, info: { repo: string, host?: string|null, defaultBranch: string }, guard: Function, env: Record<string, string|undefined> }} input
 */
export function orchestrateLocalChecks({ runner, cwd, info, guard, env }) {
  const read = readToken(env);
  const host = info.host ?? null;
  const gh = read.token ? ghWith({ runner, cwd, token: read.token, host }) : null;
  const reach = guard(
    "factory-token",
    () => checkReach({ gh, repo: info.repo, read }),
    TITLE["factory-token"],
  );
  const reads = guard(
    "factory-token-reads",
    () => checkReads({ gh, repo: info.repo, defaultBranch: info.defaultBranch, host, read, reach }),
    TITLE["factory-token-reads"],
  );
  return [reach, reads];
}
