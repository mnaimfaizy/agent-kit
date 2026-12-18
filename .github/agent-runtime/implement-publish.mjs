// The trusted publish of the implement Stage, run from the trusted commit in
// jobs where no agent ran. The result and the bundle are the agent's: both
// are read as data, and none of their text reaches a shell or the log.
//
// See ADR 0026.

import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { receiveRound } from "../agent-review-response/review-response.mjs";

/** The most the result holds (cli/src/stage/implement.mjs holds the same). */
export const MAX_RESULT_BYTES = 64 * 1024;
const MAX_BUNDLE_BYTES = 100 * 1024 * 1024;
/** The Kit-owned runner, from the same trusted checkout as this script. */
const RUNNER = fileURLToPath(new URL("../agent-factory/sweep.mjs", import.meta.url));
/** Refused along with the protected paths and workflow files. */
export const LOCAL_ACTIONS = ".github/actions";
/**
 * What the other harnesses load from a checkout (each adapter's
 * instructionFiles and checkoutConfig), refused at any depth, on top of the
 * protected paths and workflow files. A contract test holds this list to the
 * adapters.
 */
const HARNESS_NAMES = new Set(
  [
    "AGENTS.override.md",
    "GEMINI.md",
    ".agent",
    ".agents",
    "_agent",
    "_agents",
    ".codex",
    ".cursor",
    ".cursorrules",
    ".env",
    ".gemini",
    ".opencode",
    "opencode.json",
    "opencode.jsonc",
  ].map((name) => name.toLowerCase()),
);

/** Does any segment of `path` name one, as a case-insensitive checkout sees it? */
export const isHarnessPath = (path) =>
  path.split("/").some((segment) => HARNESS_NAMES.has(segment.toLowerCase().replace(/[. ]+$/, "")));

const OUTCOMES = ["complete", "partial", "blocked", "failed"];
const EVIDENCE_STATUSES = ["verified", "partial", "pending", "unavailable", "inapplicable"];
const RESULT_KEYS = [
  "version",
  "outcome",
  "title",
  "why",
  "summary",
  "changes",
  "evidence",
  "decisions",
  "tests",
  "risk",
  "outstanding",
  "diagnostic",
];
const isText = (v) => typeof v === "string" && v.trim() !== "";
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const onlyKeys = (value, allowed) => Object.keys(value).every((k) => allowed.includes(k));

/**
 * Why `value` is no Stage result, or null when it is one: the same two shapes
 * as cli/src/stage/result.mjs, which a workflow cannot import here because
 * this file is staged alone. scripts/stage-result.static.test.mjs holds the
 * two equal over scripts/fixtures/stage-result/.
 */
function resultProblem(value) {
  if (!isObject(value)) return "the result is not one object";
  if (!("version" in value)) {
    const legacy =
      Object.keys(value).sort().join(",") === "body,title" &&
      isText(value.title) &&
      isText(value.body);
    return legacy ? null : "the result is not one object with a title and a body";
  }
  if (!onlyKeys(value, RESULT_KEYS)) return "the result has a key it does not define";
  if (value.version !== 1) return "the result's version is not one this publisher knows";
  if (!OUTCOMES.includes(value.outcome)) return "the result's outcome is not known";
  if (!isText(value.title)) return "the result's title is not text";
  for (const key of ["why", "summary", "changes", "decisions", "tests", "risk", "diagnostic"]) {
    if (key in value && !isText(value[key])) return `the result's ${key} is not text`;
  }
  if ("outstanding" in value) {
    const list = value.outstanding;
    if (!Array.isArray(list) || list.length === 0 || list.length > 20 || !list.every(isText)) {
      return "the result's outstanding list is not one to 20 items of text";
    }
  }
  if ("evidence" in value) {
    const e = value.evidence;
    if (!isObject(e) || !onlyKeys(e, ["status", "before", "after", "reason"])) {
      return "the result's evidence is not a known object";
    }
    if (!EVIDENCE_STATUSES.includes(e.status)) return "the result's evidence status is not known";
    for (const key of ["before", "after", "reason"]) {
      if (key in e && !isText(e[key])) return `the result's evidence ${key} is not text`;
    }
    if (["verified", "partial"].includes(e.status) && !(isText(e.before) && isText(e.after))) {
      return "the result's evidence needs a before and an after";
    }
    if (["pending", "unavailable", "inapplicable"].includes(e.status) && !isText(e.reason)) {
      return "the result's evidence needs a reason";
    }
  }
  if (value.outcome === "complete" && !isText(value.changes)) return "complete work has no changes";
  if (["partial", "blocked"].includes(value.outcome) && !("outstanding" in value)) {
    return "the result does not say what is outstanding";
  }
  if (value.outcome === "failed" && !isText(value.diagnostic))
    return "failed work has no diagnostic";
  return null;
}

/** Why `data` is no implement result, or null when it is one. */
export function invalidResult(data) {
  if (data.length > MAX_RESULT_BYTES) return "the result is over the size cap";
  let value;
  try {
    value = JSON.parse(data.toString("utf8"));
  } catch {
    return "the result is not JSON";
  }
  return resultProblem(value);
}

function readResult(file) {
  let data;
  try {
    if (statSync(file).size > MAX_RESULT_BYTES) throw new Error("the result is over the size cap");
    data = readFileSync(file);
  } catch (e) {
    throw new Error(e.code ? "there is no result file" : e.message);
  }
  const why = invalidResult(data);
  if (why !== null) throw new Error(why);
  return JSON.parse(data.toString("utf8"));
}

/**
 * The agent's text made inert on GitHub: no mention notifies, no issue
 * reference or closing keyword links or closes anything, no image or HTML tag
 * renders, and no HTML comment can pass for one of the kit's markers.
 */
export function neutralise(text) {
  const gap = "​";
  return (
    String(text)
      .replace(/\r\n?/g, "\n")
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
      // An entity would spell any of the characters below.
      .replace(/&(?=#|commat;|num;)/gi, "&amp;")
      .replace(/@(?=[A-Za-z0-9])/g, `@${gap}`)
      .replace(/#(?=[0-9])/g, `#${gap}`)
      .replace(/\b(GH-)(?=[0-9])/gi, `$1${gap}`)
      .replace(/\/(issues|pull|discussions)\/(?=[0-9])/gi, `/$1/${gap}`)
      .replace(/<!--/g, "&lt;!--")
      // GitHub fetches an image's URL for whoever views the page.
      .replace(/!(?=\[)/g, `!${gap}`)
      // A tag would close the quote the body sits in, or fold away what follows.
      .replace(/<(?=[A-Za-z/!?])/g, `<${gap}`)
  );
}

function git(args, env) {
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, ...env },
  }).trim();
}

/**
 * `token` (GH_TOKEN by default: the job token, or the App's) as git's authentication for
 * one command's environment alone, never in the URL or `.git/config`. Every runtime publish
 * script takes it from here; scripts/runtime-token-env.static.test.mjs holds the CLI's two copies equal.
 */
export function tokenEnv(token = process.env.GH_TOKEN, env = process.env) {
  if (!token) return {};
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${env.GITHUB_SERVER_URL}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
  };
}

function checkBranch(branch, base) {
  let valid = /^[a-zA-Z0-9@_][a-zA-Z0-9/_.#+,@()-]*$/.test(branch ?? "");
  try {
    git(["check-ref-format", "--branch", branch]);
  } catch {
    valid = false;
  }
  if (!valid) throw new Error("the branch name is not valid");
  if (branch === base) throw new Error("the branch name is the base branch's");
}

function output(values) {
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join(""));
}

async function push({ bundle, result, baseSha, branch, baseBranch, allowedPaths }) {
  readResult(result);
  checkBranch(branch, baseBranch);
  const stat = statSync(bundle, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > MAX_BUNDLE_BYTES) {
    throw new Error("there is no bundle file within the size cap");
  }
  let round;
  try {
    round = receiveRound({
      cwd: process.cwd(),
      bundle,
      start: baseSha,
      extraProtected: [LOCAL_ACTIONS],
    });
    if (round.commits.some((c) => c.paths.some(isHarnessPath))) {
      throw new Error("the round touches a protected path");
    }
    // Every commit's paths, so a path an earlier commit changed and a later one
    // put back is still checked. A forbidden file fails whatever a wildcard covers.
    if (allowedPaths !== undefined) {
      // Loaded here: a job that stages this file without the check never needs it.
      const { checkAllowedPaths } = await import("./allowed-paths.mjs");
      const allowed = readFileSync(allowedPaths, "utf8")
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      if (allowed.length === 0) throw new Error("the plan names no Allowed paths");
      const verdict = checkAllowedPaths({
        allowedPaths: allowed,
        changedPaths: round.commits.flatMap((c) => c.paths),
      });
      if (!verdict.ok) {
        throw new Error(
          `the round changes ${verdict.outside.length} path(s) outside the plan's Allowed paths`,
        );
      }
    }
  } catch (e) {
    // git's own error output can quote the bundle; the script's reasons do not.
    const why = e.stderr === undefined ? e.message : "git refused the bundle";
    throw new Error(`the bundle failed validation: ${why}`);
  }
  // An empty expected value: the push creates the branch or does nothing.
  git(
    [
      "push",
      "--quiet",
      `--force-with-lease=refs/heads/${branch}:`,
      "origin",
      `${round.tip}:refs/heads/${branch}`,
    ],
    tokenEnv(),
  );
  console.log(`Pushed ${round.commits.length} commit(s), tip ${round.tip}.`);
  output({ branch, sha: round.tip });
}

/** `gh api`, with a JSON request body on stdin, on the job token. */
function api(path, { method, input } = {}) {
  const args = ["api", ...(method ? ["-X", method] : []), path];
  const options = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 };
  if (input) {
    args.push("--input", "-");
    options.input = JSON.stringify(input);
  }
  return JSON.parse(execFileSync("gh", args, options) || "null");
}

/**
 * Opens the pull request through the runner. Throws with what it said. It
 * writes `number` and `url` to GITHUB_OUTPUT itself.
 */
function openThroughRunner({ slug, baseBranch, branch, sha, issue, result, verified }) {
  if (!existsSync(RUNNER)) {
    throw new Error(
      "Missing kit files: .github/agent-factory/ is not on the default branch; copy it from the same tag as the workflow.",
    );
  }
  let mergeBase;
  try {
    mergeBase = git(["merge-base", `refs/remotes/origin/${baseBranch}`, sha]);
  } catch (e) {
    throw new Error(`git merge-base failed (the checkout needs full history). ${e.stderr}`);
  }
  const run = spawnSync(
    process.execPath,
    [
      RUNNER,
      "open-pr",
      "--draft",
      `--repo=${slug}`,
      `--base=${baseBranch}`,
      `--head=${branch}`,
      `--merge-base=${mergeBase}`,
      // The runner renders the title and body from the result: the agent's text is only ever quoted there.
      `--result-file=${result}`,
      `--issue=${issue}`,
      "--source=normal",
      `--verified=${verified}`,
    ],
    {
      encoding: "utf8",
      // The Consumer's own GitHub App, when it has one: this process alone.
      env: { ...process.env, GH_TOKEN: process.env.APP_TOKEN || process.env.GH_TOKEN },
    },
  );
  if (run.status !== 0) {
    // Its first line is the runner's own reason; what gh said follows, and
    // goes to the issue comment alone.
    const said = run.stderr || String(run.error ?? "the runner failed");
    console.error(said.split("\n")[0]);
    throw new Error(said);
  }
  process.stdout.write(run.stdout);
}

function openPr({ issue, baseBranch, branch, sha, result, verified }) {
  if (!/^[1-9][0-9]*$/.test(issue ?? "")) throw new Error("the issue number is not valid");
  if (!/^[0-9a-f]{40}$/.test(sha ?? "")) throw new Error("--sha must be a full sha");
  if (!["passed", "none"].includes(verified)) throw new Error("--verified is passed or none");
  checkBranch(branch, baseBranch);
  readResult(result);
  const slug = process.env.GITHUB_REPOSITORY;
  const encoded = branch.split("/").map(encodeURIComponent).join("/");
  if (api(`repos/${slug}/git/ref/heads/${encoded}`).object.sha !== sha) {
    throw new Error("the branch moved after it was verified");
  }
  // The runner would write its text over an open one, and a re-run of this job
  // must not undo what a person changed since.
  const head = encodeURIComponent(`${slug.split("/")[0]}:${branch}`);
  const [existing] = api(`repos/${slug}/pulls?state=open&head=${head}`);
  if (existing) {
    console.log(`A pull request is already open for the branch: ${existing.html_url}`);
    output({ number: existing.number, url: existing.html_url });
    return;
  }
  try {
    openThroughRunner({ slug, baseBranch, branch, sha, issue, result, verified });
  } catch (e) {
    const compare = `${process.env.GITHUB_SERVER_URL}/${slug}/compare/${encodeURIComponent(baseBranch)}...${encoded}?expand=1`;
    const error = neutralise(String(e.stderr || e.message))
      .replace(/```/g, "'''")
      .slice(0, 2000);
    api(`repos/${slug}/issues/${issue}/comments`, {
      method: "POST",
      input: {
        body: `Agent-kit could not open the draft pull request.\n\nExact error:\n\n\`\`\`\n${error}\n\`\`\`\n\nCompare link: ${compare}\n`,
      },
    });
    throw new Error("the draft pull request could not be opened");
  }
}

/** `--name value` pairs, as camelCase keys. */
function options(args) {
  const found = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i].startsWith("--") || args[i + 1] === undefined) {
      throw new Error("options come as --name value pairs");
    }
    found[args[i].slice(2).replace(/-(.)/g, (_, c) => c.toUpperCase())] = args[i + 1];
  }
  return found;
}

async function main([command, ...args]) {
  const commands = { push, "open-pr": openPr };
  if (!Object.hasOwn(commands, command)) throw new Error("expected push or open-pr");
  await commands[command](options(args));
}

// By the real path: Node names this module by it, and a temp copy may be
// reached through a link.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    await main(process.argv.slice(2));
  } catch (e) {
    const done = process.argv[2] === "push" ? "Nothing was pushed" : "No pull request was opened";
    console.error(
      `::error title=Implement publish refused::${done}: ${String(e.message).split("\n")[0]}.`,
    );
    process.exitCode = 1;
  }
}
