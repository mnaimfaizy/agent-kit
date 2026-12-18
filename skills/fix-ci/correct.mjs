#!/usr/bin/env node
// Reproduces, corrects and verifies in a scratch checkout of HEAD, so the working tree is touched
// only by the one explicit last step, and only by a patch that is verified and in scope.
//
// Usage: node correct.mjs <suggest|correct> --dir <dir> --check <command> [--check <command>]
//          (--fix-command <command> | --patch <file>) [--allow <glob>]... [--approve <digest>]
//          [--timeout <seconds>]
// Prints JSON and exits 0 for every outcome; a refusal is on stderr with exit 1, a usage error exit 2.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectPatch } from "./rules.mjs";

export const PROPOSAL_VERSION = 1;
export const MODES = ["suggest", "correct"];

class Refusal extends Error {}
class Usage extends Error {}

const MAX_BUFFER = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_SECONDS = 600;
const TAIL = 2000;

// A command gets no token from the person's shell, so a repository script cannot read or send one.
const commandEnv = () => ({
  PATH: process.env.PATH ?? "",
  HOME: process.env.HOME ?? "",
  CI: "1",
});

export const digestOf = (patch) => createHash("sha256").update(patch).digest("hex");

function git(cwd, ...args) {
  const run = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: MAX_BUFFER });
  return { ok: run.status === 0, out: run.stdout ?? "", err: run.stderr ?? "" };
}

function mustGit(cwd, ...args) {
  const run = git(cwd, ...args);
  if (!run.ok) throw new Refusal(`git ${args.join(" ")} failed: ${run.err.trim()}`);
  return run.out;
}

function runCommand(cwd, command, timeoutSeconds) {
  const run = spawnSync(command, {
    cwd,
    shell: true,
    env: commandEnv(),
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
    timeout: timeoutSeconds * 1000,
  });
  const timedOut = run.error?.code === "ETIMEDOUT";
  const tail = `${run.stdout ?? ""}${run.stderr ?? ""}`.slice(-TAIL);
  return { command, exit: timedOut || run.status === null ? null : run.status, timedOut, tail };
}

const summary = (r) => ({ command: r.command, exit: r.exit, timedOut: r.timedOut });

/** Every path the working tree has changed and not committed, with untracked files and both sides of a rename. */
export function uncommittedPaths(repo) {
  const out = mustGit(repo, "status", "--porcelain", "-z", "--untracked-files=all");
  const paths = [];
  const entries = out.split("\0").filter(Boolean);
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    paths.push(entry.slice(3));
    if (entry[0] === "R" || entry[0] === "C") {
      i += 1;
      paths.push(entries[i]);
    }
  }
  return paths;
}

// A command's words that name a file in the checkout are the files the check runs.
function runnerFilesOf(root, checks) {
  const names = checks.flatMap((c) => c.split(/\s+/).map((w) => w.replace(/^["']|["']$/g, "")));
  return names
    .filter((n) => {
      const path = join(root, n);
      return n !== "" && !n.startsWith("-") && existsSync(path) && statSync(path).isFile();
    })
    .map((n) => relative(root, join(root, n)).split(sep).join("/"));
}

function resetScratch(scratch) {
  mustGit(scratch, "reset", "-q", "--hard", "HEAD");
  mustGit(scratch, "clean", "-fdxq");
}

function applyPatch(cwd, file, ...extra) {
  const run = git(cwd, "apply", "--binary", ...extra, file);
  return { ok: run.ok, reason: run.err.trim() };
}

/**
 * @param {{ repo: string, dir: string, mode: "suggest" | "correct", checks: string[],
 *   fixCommand?: string, patchFile?: string, allow?: string[], approve?: string, timeout?: number }} options
 */
export function correct(options) {
  const { repo, dir, mode, checks, fixCommand, patchFile, allow = [], approve } = options;
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_SECONDS;
  if (!MODES.includes(mode)) throw new Usage(`mode must be one of ${MODES.join(", ")}`);
  if (checks.length === 0) throw new Usage("at least one --check is required");
  if ((fixCommand === undefined) === (patchFile === undefined))
    throw new Usage("give exactly one of --fix-command and --patch");

  const top = mustGit(repo, "rev-parse", "--show-toplevel").trim();
  const head = mustGit(repo, "rev-parse", "HEAD").trim();
  mkdirSync(dir, { recursive: true });
  const out = realpathSync(dir);
  const inside = relative(realpathSync(top), out);
  if (!inside.startsWith("..") && !isAbsolute(inside) && !git(top, "check-ignore", "-q", out).ok)
    throw new Refusal(
      "--dir is inside the repository and not ignored by git; use a folder outside",
    );

  const uncommitted = uncommittedPaths(top);
  const result = {
    version: PROPOSAL_VERSION,
    mode,
    head,
    outcome: null,
    applied: false,
    uncommitted,
    verifiedOn: uncommitted.length
      ? "HEAD in a scratch checkout, without the uncommitted edits"
      : "HEAD in a scratch checkout",
    reproduction: [],
    verification: [],
  };
  const finish = (outcome, extra = {}) => {
    Object.assign(result, extra, { outcome });
    writeFileSync(join(out, "proposal.json"), `${JSON.stringify(result, null, 2)}\n`);
    return result;
  };

  // The patch is read before the folder is cleared, because it may be a proposal.patch from this folder.
  const given = patchFile === undefined ? undefined : readFileSync(resolve(patchFile), "utf8");
  // A result from an earlier run in this folder would read as this run's.
  for (const name of ["proposal.json", "proposal.patch"]) rmSync(join(out, name), { force: true });
  // A folder this run creates is the only one it ever removes, whatever --dir already holds.
  const scratch = mkdtempSync(join(out, ".fix-ci-scratch-"));
  mustGit(top, "worktree", "prune");
  mustGit(top, "worktree", "add", "--detach", "-q", scratch, head);
  try {
    result.reproduction = checks.map((c) => runCommand(scratch, c, timeout));
    if (result.reproduction.some((r) => r.timedOut))
      return finish("inconclusive", { reason: "a check timed out before it could fail or pass" });
    if (result.reproduction.every((r) => r.exit === 0))
      return finish("unreproducible", {
        reason: "every check passes on HEAD, so there is nothing to correct",
      });

    resetScratch(scratch);
    let patch;
    if (given !== undefined) {
      patch = given;
    } else {
      const fix = runCommand(scratch, fixCommand, timeout);
      if (fix.exit !== 0)
        return finish("fix-failed", {
          reason: "the fix command did not succeed",
          fix: summary(fix),
        });
      mustGit(scratch, "add", "-A");
      patch = mustGit(scratch, "diff", "--cached", "--binary", "HEAD");
      resetScratch(scratch);
    }
    const patchPath = join(out, "proposal.patch");
    writeFileSync(patchPath, patch);
    const digest = digestOf(patch);
    const scoped = allow.length > 0;
    const inspection = inspectPatch({
      patch,
      allowedPaths: scoped ? allow : ["**"],
      runnerFiles: runnerFilesOf(scratch, checks),
    });
    result.digest = digest;
    result.findings = inspection.findings;
    result.verdict = inspection.verdict;
    result.files = inspection.files;
    result.additiveTest = inspection.additiveTest;
    if (inspection.verdict === "rejected") return finish("rejected");

    const applies = applyPatch(scratch, patchPath);
    if (!applies.ok) return finish("patch-does-not-apply", { reason: applies.reason });
    result.verification = checks.map((c) => runCommand(scratch, c, timeout));
    if (!result.verification.every((r) => r.exit === 0)) return finish("unverified");

    if (inspection.verdict === "needs-approval" && mode === "suggest")
      return finish("needs-approval", { reason: "a person must approve this exact patch first" });
    if (mode === "suggest") return finish("proposed");
    if (!scoped)
      return finish("no-scope", {
        reason:
          "name the paths a correction may touch with --allow; without them it stays a suggestion",
      });
    if (inspection.verdict === "needs-approval" && approve !== digest)
      return finish("needs-approval", {
        reason: "give --approve with this patch's digest to apply it",
      });
    const overlap = inspection.files.filter((p) => uncommitted.includes(p));
    if (overlap.length)
      return finish("overlaps-uncommitted-work", {
        overlap,
        reason: "the patch touches files with uncommitted edits, so nothing was applied",
      });
    const fits = applyPatch(top, patchPath, "--check");
    if (!fits.ok) return finish("patch-does-not-apply", { reason: fits.reason });
    applyPatch(top, patchPath);
    return finish("applied", { applied: true });
  } finally {
    git(top, "worktree", "remove", "--force", scratch);
    rmSync(scratch, { recursive: true, force: true });
    git(top, "worktree", "prune");
  }
}

const FLAGS = new Set([
  "--dir",
  "--check",
  "--fix-command",
  "--patch",
  "--allow",
  "--approve",
  "--timeout",
]);

function main(argv) {
  const [mode, ...rest] = argv;
  const flags = new Map();
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i];
    if (!FLAGS.has(name) || rest[i + 1] === undefined)
      throw new Usage(`unexpected argument ${name}`);
    flags.set(name, [...(flags.get(name) ?? []), rest[i + 1]]);
  }
  const one = (name) => {
    const values = flags.get(name) ?? [];
    if (values.length > 1) throw new Usage(`${name} is given once`);
    return values[0];
  };
  if (!MODES.includes(mode) || !one("--dir"))
    throw new Usage(
      "usage: correct.mjs <suggest|correct> --dir <dir> --check <command> (--fix-command <command> | --patch <file>) [--allow <glob>] [--approve <digest>]",
    );
  const timeout = one("--timeout");
  if (timeout !== undefined && !/^[1-9][0-9]*$/.test(timeout))
    throw new Usage("--timeout is a whole number of seconds");
  const result = correct({
    repo: process.cwd(),
    dir: one("--dir"),
    mode,
    checks: flags.get("--check") ?? [],
    fixCommand: one("--fix-command"),
    patchFile: one("--patch"),
    allow: flags.get("--allow") ?? [],
    approve: one("--approve"),
    timeout: timeout === undefined ? undefined : Number(timeout),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

const entry = process.argv[1];
if (entry && realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    if (!(error instanceof Refusal || error instanceof Usage)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exit(error instanceof Usage ? 2 : 1);
  }
}
