import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { languageOf } from "./comments.mjs";
import { excluder, readConfig, readLedger } from "./config.mjs";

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
  const stat = (path) => lstatSync(join(root, path), { throwIfNoEntry: false });
  // A link is not followed: it can point outside the repository.
  const read = (path) => (stat(path)?.isFile() ? readFileSync(join(root, path), "utf8") : null);
  const isLink = (path) => stat(path)?.isSymbolicLink() === true;
  // An unmerged file is listed once per side.
  const list = (...which) => [
    ...new Set(
      git("ls-files", "-z", "--full-name", ...which, ":/")
        .split("\0")
        .filter(Boolean),
    ),
  ];
  const tracked = () => list();
  const present = () => list("--cached", "--others", "--exclude-standard");
  return { root, git, read, isLink, tracked, present };
}

/** The config and ledger of a repository. Throws, naming every problem, on a bad one. */
export function readSetup(repo) {
  // Reading a linked config or ledger as absent would quietly drop its rules.
  const read = (path) => {
    if (repo.isLink(path)) throw new Error(`${path} is a link, so it is not read`);
    return repo.read(path);
  };
  const { path: configPath, config, problems } = readConfig(read);
  const ledger = readLedger(config.ledger, read);
  const broken = [...problems.map((problem) => `${configPath}: ${problem}`), ...ledger.problems];
  if (broken.length) throw new Error(broken.join("\n"));
  return { configPath, config, entries: ledger.entries };
}

/** The files among `paths` whose comments the config has checked, with their text. */
export function sources(repo, config, paths) {
  const excluded = excluder(config);
  return paths
    .filter((path) => languageOf(path) && !excluded(path))
    .map((path) => ({ path, text: repo.read(path) }))
    .filter((file) => file.text !== null);
}
