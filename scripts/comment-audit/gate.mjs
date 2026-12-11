#!/usr/bin/env node
// Checks the comments on added or changed lines against the repository's
// config. `--staged` compares the index with HEAD; `--base <ref>` compares HEAD
// with its merge base. Exit 0 clean, 1 on a `fail` hit, 2 on a config or usage
// problem.

import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

import { languageOf } from "./comments.mjs";
import { readConfig, readLedger } from "./config.mjs";
import { detect } from "./detect.mjs";

const USAGE = "usage: gate.mjs (--staged | --base <ref>) [--repo <dir>]";

/** `*` and `?` stay within a folder; `**` crosses folders. */
function globRegex(glob) {
  const source = glob.replace(/\*\*\/|\*\*|\*|\?|[.+^${}()|[\]\\]/g, (token) => {
    if (token === "**/") return "(?:.*/)?";
    if (token === "**") return ".*";
    if (token === "*") return "[^/]*";
    if (token === "?") return "[^/]";
    return `\\${token}`;
  });
  return new RegExp(`^${source}$`);
}

function gate({ repo, staged, base }) {
  const git = (...args) =>
    execFileSync("git", ["-C", repo, "-c", "core.quotepath=false", ...args], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });

  // Config, ledger and file text all come from the snapshot being checked.
  const tracked = new Set(
    git(
      ...(staged
        ? ["ls-files", "-z", "--full-name", ":/"]
        : ["ls-tree", "-rz", "--name-only", "--full-tree", "HEAD"]),
    )
      .split("\0")
      .filter(Boolean),
  );
  const read = (path) =>
    tracked.has(path) ? git("show", `${staged ? "" : "HEAD"}:${path}`) : null;

  const { path: configPath, config, problems } = readConfig(read);
  if (configPath === null) {
    console.log("comment-audit: no comment-audit config, so every rule is off");
    return 0;
  }
  const ledger = readLedger(config.ledger, read);
  const broken = [...problems.map((problem) => `${configPath}: ${problem}`), ...ledger.problems];
  if (broken.length) {
    for (const problem of broken) console.error(`comment-audit: ${problem}`);
    return 2;
  }

  // With no commit yet, everything staged is new: compare with the empty tree.
  const head = () =>
    commit(git, "HEAD") ? "HEAD" : git("hash-object", "-t", "tree", "--stdin").trim();
  const from = staged ? head() : git("merge-base", base, "HEAD").trim();
  const range = (other) => (staged ? ["--cached", other] : [other, "HEAD"]);

  /** Added line numbers by path, for the changes since `other`. */
  function addedSince(other) {
    const fields = git("diff", "--name-status", "-z", "-M", ...range(other)).split("\0");
    const added = new Map();
    for (let i = 0; i < fields.length - 1;) {
      const status = fields[i++];
      const paths = /^[RC]/.test(status) ? [fields[i++], fields[i++]] : [fields[i++]];
      const path = paths.at(-1);
      if (status === "D" || !languageOf(path)) continue;
      const patch = git(
        "--literal-pathspecs",
        "diff",
        "--unified=0",
        "--inter-hunk-context=0",
        "--text",
        "--no-color",
        "--no-ext-diff",
        "--no-textconv",
        "-M",
        ...range(other),
        "--",
        ...paths,
      );
      const lines = new Set();
      for (const [, start, count = "1"] of patch.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm))
        for (let n = 0; n < Number(count); n += 1) lines.add(Number(start) + n);
      added.set(path, lines);
    }
    return added;
  }

  const added = addedSince(from);
  // In a merge, a line the other side already has is not new here.
  const merging = staged ? commit(git, "MERGE_HEAD") : null;
  const theirs = merging && addedSince(merging);

  const excluded = config.exclude.map(globRegex);
  const hits = [];
  for (const [path, lines] of added) {
    if (excluded.some((pattern) => pattern.test(path))) continue;
    const isNew = (line) => lines.has(line) && (!theirs || theirs.get(path)?.has(line) === true);
    for (const flag of detect(path, read(path) ?? "", config.rules, ledger.entries))
      if (flag.lines.some(isNew)) hits.push(flag);
  }

  for (const hit of hits) {
    const kind = hit.candidate ? " (candidate)" : "";
    console.log(
      `${hit.path}:${hit.line}: ${hit.severity} [${hit.rule}] ${hit.message}${kind} {${hit.fingerprint}}`,
    );
  }
  const failed = hits.filter((hit) => hit.severity === "fail").length;
  console.log(`comment-audit: ${failed} failing, ${hits.length - failed} warning`);
  return failed ? 1 : 0;
}

/** The commit a name points at, or null when there is none. */
function commit(git, name) {
  try {
    return git("rev-parse", "--verify", "--quiet", name).trim();
  } catch {
    return null;
  }
}

function main(argv) {
  let options;
  try {
    options = parseArgs({
      args: argv,
      options: {
        staged: { type: "boolean" },
        base: { type: "string" },
        repo: { type: "string", default: "." },
      },
    }).values;
    if (Boolean(options.staged) === Boolean(options.base)) throw new Error(USAGE);
  } catch (error) {
    console.error(`comment-audit: ${error.message}\n${USAGE}`);
    return 2;
  }
  try {
    return gate(options);
  } catch (error) {
    console.error(`comment-audit: ${error.stderr?.trim() || error.message}`);
    return 2;
  }
}

process.exitCode = main(process.argv.slice(2));
