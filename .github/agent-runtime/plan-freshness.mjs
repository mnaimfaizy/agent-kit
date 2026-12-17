#!/usr/bin/env node
// The freshness check of the implement run: cli/src/plan/freshness.mjs, carried
// here because this file imports nothing from the CLI (scripts/plan-freshness.static.test.mjs
// holds them equal). As a command it prints `fresh` (exit 0) or `stale: <reasons>`
// (exit 1), and exits 2 on bad arguments. It reads and writes no GitHub state.

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { covers } from "./allowed-paths.mjs";

const isSafeAllowed = (allowed) => {
  const glob = String(allowed).replace(/^\.\//, "").replace(/\/+$/, "");
  return (
    glob !== "" &&
    !glob.startsWith("/") &&
    // eslint-disable-next-line no-control-regex
    !/[\\\u0000-\u001f\u007f]/.test(glob) &&
    glob.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
};

const isStrings = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");

export function checkFreshness({
  allowedPaths,
  requirementsChanged,
  changedFiles = [],
  policyChanged = false,
}) {
  if (!isStrings(allowedPaths)) throw new Error("allowedPaths must be a list of strings");
  if (!isStrings(changedFiles)) throw new Error("changedFiles must be a list of strings");
  if (allowedPaths.length === 0 || !allowedPaths.every(isSafeAllowed)) {
    return { fresh: false, action: "replan", reasons: [{ kind: "no_safe_scope" }] };
  }
  const reasons = [];
  if (requirementsChanged) reasons.push({ kind: "requirements" });
  const relevant = changedFiles.filter((f) => allowedPaths.some((a) => covers(a, f)));
  if (relevant.length) reasons.push({ kind: "relevant_file", paths: relevant });
  if (policyChanged) reasons.push({ kind: "policy" });
  const fresh = reasons.length === 0;
  return { fresh, action: fresh ? "implement" : "replan", reasons };
}

const FENCE = /^```agent-kit-plan[ \t]*\n([\s\S]*?)\n```[ \t]*$/gm;

/**
 * The plan's Allowed paths from its one `agent-kit-plan` block. A plan with no
 * block, more than one, or no readable list names no safe scope: it is empty.
 */
export function headerAllowedPaths(planText) {
  const blocks = [...String(planText).replace(/\r\n?/g, "\n").matchAll(FENCE)];
  if (blocks.length !== 1) return [];
  try {
    const header = JSON.parse(blocks[0][1]);
    const list = header?.allowed_paths;
    if (!Array.isArray(list) || !list.every((p) => typeof p === "string")) return [];
    // A split child's paths are work the plan names too.
    const children = (Array.isArray(header.split) ? header.split : []).flatMap((s) =>
      Array.isArray(s?.allowed_paths) ? s.allowed_paths.filter((p) => typeof p === "string") : [],
    );
    // plan-comment.mjs puts a zero-width space after each `@`; a path never holds one.
    return [...list, ...children].map((p) => p.replace(/@\u200b/g, "@"));
  } catch {
    return [];
  }
}

const lines = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

/** `--plan <file> --changed-files <file> --requirements-changed <true|false> --policy-changed <true|false>` */
export function main(argv) {
  const option = (name) => {
    const at = argv.indexOf(`--${name}`);
    return at === -1 ? undefined : argv[at + 1];
  };
  const flag = (name) => option(name) === "true";
  const plan = option("plan");
  const changed = option("changed-files");
  if (!plan || !changed) {
    console.error("plan-freshness: needs --plan and --changed-files");
    return 2;
  }
  let result;
  try {
    const allowedPaths = headerAllowedPaths(readFileSync(plan, "utf8"));
    // The publish job checks every commit against these, from the trusted step's copy.
    if (option("paths-out"))
      writeFileSync(option("paths-out"), allowedPaths.map((p) => `${p}\n`).join(""));
    result = checkFreshness({
      allowedPaths,
      changedFiles: lines(changed),
      requirementsChanged: flag("requirements-changed"),
      policyChanged: flag("policy-changed"),
    });
  } catch {
    console.error("plan-freshness: the inputs could not be read");
    return 2;
  }
  if (result.fresh) {
    console.log("fresh");
    return 0;
  }
  const said = result.reasons.map((r) =>
    r.kind === "relevant_file" ? `relevant files changed (${r.paths.length})` : r.kind,
  );
  console.log(`stale: ${said.join(", ")}`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
