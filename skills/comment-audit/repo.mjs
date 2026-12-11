// The working tree of a repository, as the audit and ledger commands read it.

import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readConfig, readLedger } from "./config.mjs";

/**
 * @param {string} dir any folder inside the repository
 */
export function openRepo(dir) {
  const git = (...args) =>
    execFileSync("git", ["-C", dir, ...args], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  const root = git("rev-parse", "--show-toplevel").trim();
  /** A file's text, or null when there is no regular file there. A link is not followed. */
  const read = (path) => {
    const full = join(root, path);
    return lstatSync(full, { throwIfNoEntry: false })?.isFile() ? readFileSync(full, "utf8") : null;
  };
  const tracked = () => git("ls-files", "-z", "--full-name", ":/").split("\0").filter(Boolean);
  return { root, git, read, tracked };
}

/** The config and ledger of a repository. Throws, naming every problem, on a bad one. */
export function readSetup(repo) {
  const { path: configPath, config, problems } = readConfig(repo.read);
  const ledger = readLedger(config.ledger, repo.read);
  const broken = [...problems.map((problem) => `${configPath}: ${problem}`), ...ledger.problems];
  if (broken.length) throw new Error(broken.join("\n"));
  return { configPath, config, entries: ledger.entries };
}
