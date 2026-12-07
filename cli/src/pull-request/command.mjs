// The runner's arguments, shared by its two entry points (ADR 0050):
// `node .github/agent-factory/sweep.mjs open-pr` for workflows, with the
// step's GH_TOKEN, and `agent-kit pr open` for a local session, with the
// user's `gh` login.
//
//   open-pr --title <text> --body-file <path> --merge-base <sha> [--base <branch>]
//           [--label <name>]... [--reviewer <login>]... [--draft]
//           [--head <branch>] [--force-with-lease] [--repo <owner/name>]
//
// `--head` names a branch that is already pushed, and nothing is pushed.
// Without it the checked-out branch is pushed, never with `--force`. Exit 0
// the pull request is open, 1 the runner refused, 2 a usage error.

import { join } from "node:path";
import { parseArgs } from "node:util";

import { PR_CONFIG_PATH } from "./config.mjs";
import { openPullRequest } from "./runner.mjs";

export const PR_OPEN_OPTIONS = Object.freeze({
  title: { type: "string" },
  "body-file": { type: "string" },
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

/** Opens or updates the pull request from parsed options. `name` leads each error. */
export function openPrFromValues(values, io) {
  const { name, gh, git, env, readFile, appendOutput, out, err, refresh = false } = io;
  for (const option of ["title", "body-file", "merge-base"]) {
    if (!values[option]) {
      err(`${name}: --${option} is missing`);
      return 2;
    }
  }
  try {
    const raw = readFile(values["body-file"]);
    if (raw === null) {
      err(`${name}: --body-file cannot be read`);
      return 2;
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
      title: values.title,
      body: Buffer.from(raw).toString("utf8"),
      mergeBase: values["merge-base"],
      base,
      head: values.head,
      labels: values.label,
      reviewers: values.reviewer,
      draft: Boolean(values.draft),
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
