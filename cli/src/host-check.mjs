// The package check that a host's administrator tool makes before and after a
// use. This is the one module of the CLI that names the tool's path, calls it and
// judges its answer. The tool is described in docs/design/host-package.md.
// See ADR 0076

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { startHostCheck } from "./exec.mjs";
import { problems } from "./harness/custom/schema.mjs";
import { startedByTool } from "./host-starter.mjs";

// The tool's place, held equal to the tool's own by a test.
const PLACE = "/opt/agent-kit-confidential";
export const HOST_TOOL = `${PLACE}/agent-kit/scripts/host-package.mjs`;

/** The tool's own reasons of refusal, held equal to its page by a test. */
export const TOOL_REASONS = Object.freeze([
  "usage",
  "environment",
  "account",
  "place",
  "tools",
  "approval",
  "approval-changed",
  "clone",
  "package",
  "consumer",
  "secrets-file",
  "not-started",
  "internal",
]);

const LIMIT_MS = 2 * 60 * 1000;
const MAX_ANSWER = 64 * 1024;
const REFUSED = "host-package: refused";
const NO_ANSWER = Object.freeze({ failed: "no-answer" });
const SCHEMA = JSON.parse(
  readFileSync(new URL("../host-package-result.schema.json", import.meta.url), "utf8"),
);

/** @typedef {{ result: Record<string, any> } | { failed: string }} Checked */

/** Whether a value has the form of the line of a passed check. */
export const resultFits = (value) => problems(SCHEMA, value).length === 0;

function parsed(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// Nothing of a refusal but its reason is read: the rest can hold a path.
function judged(status, out, err) {
  const said = Buffer.concat(out).toString("utf8");
  if (status === 0 && said.length > 1 && said.indexOf("\n") === said.length - 1) {
    const result = parsed(said);
    if (result !== undefined && resultFits(result)) return { result };
  }
  const lines = Buffer.concat(err).toString("utf8").split("\n");
  const line = lines.find((one) => one.startsWith(REFUSED)) ?? "";
  const reason = /^host-package: refused ([a-z-]+):/.exec(line)?.[1];
  return TOOL_REASONS.includes(reason) ? { failed: reason } : NO_ANSWER;
}

/** @returns {Promise<Checked>} one run of the tool; it never rejects */
function ask(hostTool, options) {
  return new Promise((resolve) => {
    let child;
    try {
      child = startHostCheck(hostTool, options);
    } catch {
      resolve(NO_ANSWER);
      return;
    }
    const out = [];
    const err = [];
    let outSize = 0;
    let errSize = 0;
    let cut = false;
    const end = () => {
      cut = true;
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        // The group is gone already.
      }
      // A process that left the group could hold them open.
      child.stdout?.destroy();
      child.stderr?.destroy();
    };
    const timer = setTimeout(end, LIMIT_MS);
    const finish = (status) => {
      clearTimeout(timer);
      resolve(cut ? NO_ANSWER : judged(status, out, err));
    };
    child.stdout?.on("data", (bytes) => {
      outSize += bytes.length;
      if (outSize > MAX_ANSWER) end();
      else out.push(bytes);
    });
    child.stderr?.on("data", (bytes) => {
      if (errSize >= MAX_ANSWER) return;
      errSize += bytes.length;
      err.push(bytes);
    });
    child.on("error", () => finish(null));
    child.on("close", finish);
  });
}

const consumerOptions = (consumer) =>
  consumer === undefined ? [] : ["--consumer", consumer.path, "--consumer-commit", consumer.commit];

/** The root of the package that this module lies in, or null when it is gone. */
function ownRoot() {
  try {
    return realpathSync(fileURLToPath(new URL("..", import.meta.url)));
  } catch {
    return null;
  }
}

/**
 * The check before a use. It passes only for the package that this module lies
 * in, in a process that the tool started.
 * @param {{ env: Record<string, string | undefined>,
 *   consumer?: { path: string, commit: string }, hostTool?: string }} use
 *   `consumer` for an audit alone. Only tests pass a `hostTool`.
 * @returns {Promise<Checked>}
 */
export async function checkBeforeUse({ env, consumer, hostTool = HOST_TOOL }) {
  if (!startedByTool(env)) return { failed: "starter" };
  const got = await ask(hostTool, consumerOptions(consumer));
  if (got.result === undefined) return got;
  if (got.result.consumer_commit !== (consumer?.commit ?? null)) return NO_ANSWER;
  if (got.result.package_root !== ownRoot()) return { failed: "other-root" };
  return got;
}

/**
 * The check after a use: the approval of the check before it, and the same
 * answer in every key. The starter is not asked again, since a tool that was
 * killed meanwhile says nothing about the files.
 * @param {{ result: Record<string, any>,
 *   consumer?: { path: string, commit: string }, hostTool?: string }} use
 *   `result` is what the check before gave. Only tests pass a `hostTool`.
 * @returns {Promise<Checked>}
 */
export async function checkAfterUse({ result, consumer, hostTool = HOST_TOOL }) {
  const options = [...consumerOptions(consumer), "--after", result.approval_sha256];
  const got = await ask(hostTool, options);
  if (got.result === undefined) return got;
  return isDeepStrictEqual(got.result, result) ? got : NO_ANSWER;
}
