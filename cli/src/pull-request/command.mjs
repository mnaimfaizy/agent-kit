// The runner's arguments, shared by `sweep.mjs open-pr` (a workflow, with the
// step's GH_TOKEN) and `agent-kit pr open` (a local session, with the user's
// `gh` login). Give --title, --body-file and --merge-base, or --result-file,
// --issue and --merge-base to render a Stage result. With --head the branch is
// already pushed and nothing is pushed; otherwise the checked-out branch is,
// never with --force. Exit 0 open, 1 refused, 2 usage.
// See ADR 0050.

import { join } from "node:path";
import { parseArgs } from "node:util";

import { PR_CONFIG_PATH } from "./config.mjs";
import { openPullRequest, PullRequestRefusal } from "./runner.mjs";
import { PR_SOURCES, renderStageResult } from "./structured.mjs";
import { parseStageResult } from "../stage/result.mjs";

export const PR_OPEN_OPTIONS = Object.freeze({
  title: { type: "string" },
  "body-file": { type: "string" },
  "result-file": { type: "string" },
  issue: { type: "string" },
  source: { type: "string" },
  verified: { type: "string" },
  "merge-base": { type: "string" },
  base: { type: "string" },
  head: { type: "string" },
  label: { type: "string", multiple: true },
  reviewer: { type: "string", multiple: true },
  draft: { type: "boolean" },
  "force-with-lease": { type: "boolean" },
  repo: { type: "string" },
});

const PR_REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** The checkout's top folder, where the config is read from. */
export function pullRequestConfigText({ git, readFile }) {
  const top = git(["rev-parse", "--show-toplevel"]);
  if (top.status !== 0) return null;
  const raw = readFile(join(top.stdout.trim(), PR_CONFIG_PATH));
  return raw === null ? null : Buffer.from(raw).toString("utf8");
}

/** The bundle's `open-pr`: its argument array, then the same steps as `agent-kit pr open`. */
export function runOpenPr({ args, ...io }) {
  let values;
  try {
    ({ values } = parseArgs({ args, options: PR_OPEN_OPTIONS, strict: true }));
  } catch (error) {
    io.err(`open-pr: ${error.message}`);
    return 2;
  }
  return openPrFromValues(values, { name: "open-pr", ...io });
}

/** The title, body and outcome of a Stage result file, or a usage problem as text. A file the schema refuses throws, like a refused body. */
function renderFromResult(values, readFile) {
  const source = values.source ?? "local";
  // The Factory's build-pr renders its own, with the Rulings it holds.
  if (!Object.hasOwn(PR_SOURCES, source) || source === "factory") {
    return "--source is normal, local or orchestrate";
  }
  if (!/^[1-9][0-9]*$/.test(values.issue ?? "")) return "--issue is missing or not an issue number";
  const verified = values.verified ?? "unknown";
  if (!["passed", "none", "unknown"].includes(verified))
    return "--verified is passed, none or unknown";
  const raw = readFile(values["result-file"]);
  if (raw === null) return "--result-file cannot be read";
  const parsed = parseStageResult(Buffer.from(raw));
  if (!parsed.ok) throw new PullRequestRefusal(`--result-file is refused: ${parsed.reason}`);
  return renderStageResult({
    source,
    issue: Number(values.issue),
    result: parsed.result,
    verified,
  });
}

/** Opens or updates the pull request from parsed options. `name` leads each error. */
export function openPrFromValues(values, io) {
  const { name, gh, git, env, readFile, appendOutput, out, err, refresh = false } = io;
  const structured = values["result-file"] !== undefined;
  for (const option of structured ? ["merge-base"] : ["title", "body-file", "merge-base"]) {
    if (!values[option]) {
      err(`${name}: --${option} is missing`);
      return 2;
    }
  }
  if (structured && values["body-file"]) {
    err(`${name}: --body-file and --result-file are two ways to give the body: pass one`);
    return 2;
  }
  try {
    let title = values.title;
    let text;
    let outcome = "complete";
    if (structured) {
      const rendered = renderFromResult(values, readFile);
      if (typeof rendered === "string") {
        err(`${name}: ${rendered}`);
        return 2;
      }
      title ||= rendered.title;
      text = rendered.body;
      outcome = rendered.outcome;
    } else {
      const raw = readFile(values["body-file"]);
      if (raw === null) {
        err(`${name}: --body-file cannot be read`);
        return 2;
      }
      text = Buffer.from(raw).toString("utf8");
    }
    let repo = values.repo ?? env.GITHUB_REPOSITORY;
    if (!repo) {
      const view = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
      repo = view.status === 0 ? view.stdout.trim() : "";
    }
    if (!PR_REPO_SLUG.test(repo)) {
      err(`${name}: the repository is unknown: pass --repo <owner/name>, or log in with gh`);
      return 2;
    }
    let base = values.base;
    if (!base) {
      const remoteHead = git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
      base =
        (remoteHead.status === 0 && remoteHead.stdout.trim().replace(/^origin\//, "")) || "main";
    }
    const pull = openPullRequest({
      gh,
      git,
      config: pullRequestConfigText({ git, readFile }),
      repo,
      title,
      body: text,
      mergeBase: values["merge-base"],
      base,
      head: values.head,
      labels: values.label,
      reviewers: values.reviewer,
      draft: Boolean(values.draft) || outcome !== "complete",
      requireDraft: outcome !== "complete",
      forceWithLease: Boolean(values["force-with-lease"]),
      refresh,
    });
    out(`${pull.created ? "Opened" : "Updated"} ${pull.url}`);
    appendOutput?.(`number=${pull.number}`);
    appendOutput?.(`url=${pull.url}`);
    return 0;
  } catch (error) {
    err(`${name}: ${error.message}${error.detail ? `\n${error.detail}` : ""}`);
    return 1;
  }
}
