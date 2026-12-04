// `plan-publish`, the plan Stage's trusted step, as a command of the Kit-owned
// bundle: the argument parsing and the tracker around `publishFactoryPlan`, with
// the process boundary (`gh`, the result file) handed in, so a test drives it
// over fakes.
//
//   node .github/agent-factory/sweep.mjs plan-publish --issue <n> --claim <nonce> --attempt <n> [--result <file>]
//
// A missing or unreadable result file is a Stage that left no plan: one failed
// Attempt, recorded, and exit 1. Exit 2 is a usage error. Nothing the agent
// wrote reaches a log.

import { createGithubTracker } from "../tracker/github.mjs";
import { publishFactoryPlan } from "./publish.mjs";

const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * @param {{
 *   gh: (args: string[], input?: string) => { status: number | null, stdout: string, stderr: string },
 *   env: Record<string, string | undefined>,
 *   args: string[],
 *   readResult: (path: string) => Uint8Array | null,
 *   out: (line: string) => void,
 *   err: (line: string) => void,
 * }} io
 * @returns {number} 0 published, 1 not published, 2 usage error
 */
export function runPlanPublish({ gh, env, args, readResult, out, err }) {
  const option = (name) => {
    const at = args.indexOf(`--${name}`);
    return at === -1 ? undefined : args[at + 1];
  };
  const repo = env.GITHUB_REPOSITORY ?? "";
  if (!SLUG.test(repo)) {
    err("plan-publish: GITHUB_REPOSITORY is not set");
    return 2;
  }
  const issue = Number(option("issue"));
  const attempt = Number(option("attempt"));
  const claim = option("claim") ?? "";
  if (
    !Number.isInteger(issue) ||
    issue < 1 ||
    !Number.isInteger(attempt) ||
    attempt < 1 ||
    !claim
  ) {
    err("usage: plan-publish --issue <n> --claim <nonce> --attempt <n> [--result <file>]");
    return 2;
  }
  try {
    const file = option("result");
    const outcome = publishFactoryPlan({
      tracker: createGithubTracker({ gh, repo }),
      issue,
      claim,
      attempt,
      result: file ? readResult(file) : null,
      log: out,
    });
    return outcome.outcome === "published" ? 0 : 1;
  } catch (error) {
    err(`::error title=Factory plan not published::${String(error.message).replace(/\s+/g, " ")}`);
    return 1;
  }
}
