// The comparison of a Consumer's commit with a CLI package's commit: each
// Kit-owned tree and each pin, read from Git objects alone. It starts no
// process; the caller gives the function that runs git. The rules are in
// docs/design/cli-package-binding.md.
// See ADR 0076

import { realpathSync } from "node:fs";

import { findKitPins } from "../cli/src/callers.mjs";
import { checkPins } from "../cli/src/checks/pins.mjs";
import { cliPinsOf } from "../cli/src/factory/doctor/files.mjs";
import { parseKitOwnedManifest } from "../cli/src/kit-owned-paths.mjs";
import { versionForTag } from "../cli/src/tags.mjs";

const WORKFLOW_MODES = ["100644", "100755"];

// A partial clone fetches a missing object from its promisor remote on
// demand, and the git environment cannot carry a switch that stops it.
export function canFetchLazily(git, cwd) {
  const config = git(cwd, ["config", "-z", "--list"]);
  if (config === null) return true;
  return config
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((item) => item.split("\n", 1)[0].toLowerCase())
    .some((key) => key === "extensions.partialclone" || /^remote\..*\.promisor$/s.test(key));
}

/** One tree entry at `commit:path`, as `{ mode, type, oid }`, or null. */
function entryAt(git, cwd, commit, path) {
  const out = git(cwd, ["ls-tree", "-z", "--full-tree", commit, "--", path]);
  if (out === null) return null;
  for (const item of out.toString("utf8").split("\0")) {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(item);
    if (match && match[4] === path) return { mode: match[1], type: match[2], oid: match[3] };
  }
  return null;
}

const treeAt = (git, cwd, commit, path) => {
  const entry = entryAt(git, cwd, commit, path);
  return entry?.type === "tree" ? entry.oid : null;
};

// The Callers as `listWorkflowFiles` picks them, read from the commit.
function workflowFiles(git, cwd, commit, incompatible) {
  const folder = entryAt(git, cwd, commit, ".github/workflows");
  if (folder === null) return [];
  if (folder.type !== "tree") incompatible(".github/workflows");
  const out = git(cwd, ["ls-tree", "-z", folder.oid]);
  if (out === null) incompatible(".github/workflows");
  const files = [];
  for (const item of out.toString("utf8").split("\0").filter(Boolean)) {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(item);
    if (!match) incompatible(".github/workflows");
    const [, mode, type, oid, name] = match;
    if (type !== "blob" || !WORKFLOW_MODES.includes(mode) || !/\.ya?ml$/.test(name)) continue;
    const text = git(cwd, ["cat-file", "blob", oid]);
    if (text === null) incompatible(`.github/workflows/${name}`);
    files.push({ path: `.github/workflows/${name}`, text: text.toString("utf8") });
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/**
 * Refuses unless the Consumer's commit holds each Kit-owned tree of the
 * package's commit and pins, where it pins, this version. `git` runs Git in a
 * folder and gives its output, or null on a failure. `refuse` gets the reason,
 * the detail and the side at fault: the Consumer's clone or our own checkout.
 * @param {(cwd: string, args: string[]) => Buffer | null} git
 * @param {{ checkout: string, refuse: (reason: string, detail: string,
 *   side: "consumer" | "clone") => never,
 *   repository: { object_format: string, commit: string, tree: string },
 *   tag: string | null, version: string, consumer: string, consumerCommit: string }} options
 */
export function checkConsumer(
  git,
  { checkout, refuse, repository, tag, version, consumer, consumerCommit },
) {
  const theirFault = (reason, detail) => refuse(reason, detail, "consumer");
  const ourFault = (reason, detail) => refuse(reason, detail, "clone");
  const incompatible = (detail) => theirFault("consumer-incompatible", detail);
  const manifestFault = () => ourFault("consumer-incompatible", "kit-owned-paths.txt");
  const top = git(consumer, ["rev-parse", "--show-toplevel"]);
  let same = false;
  try {
    same = top !== null && realpathSync(top.toString("utf8").trim()) === realpathSync(consumer);
  } catch {
    same = false;
  }
  if (!same || canFetchLazily(git, consumer)) incompatible("--consumer");
  if (canFetchLazily(git, checkout)) ourFault("release-commit-missing", "checkout");

  const theirs = git(consumer, ["rev-parse", "--show-object-format"]);
  const ours = git(checkout, ["rev-parse", "--show-object-format"]);
  if (theirs === null) incompatible("--consumer");
  if (ours === null) ourFault("release-commit-missing", "checkout");
  const format = repository.object_format;
  if (theirs.toString("utf8").trim() !== format) {
    theirFault("object-format-differs", "--consumer");
  }
  if (ours.toString("utf8").trim() !== format) ourFault("object-format-differs", "checkout");
  if (git(checkout, ["cat-file", "-e", `${repository.commit}^{commit}`]) === null) {
    ourFault("release-commit-missing", repository.commit);
  }
  const tree = git(checkout, ["rev-parse", "--verify", "--quiet", `${repository.commit}^{tree}`]);
  if (tree === null || tree.toString("utf8").trim() !== repository.tree) {
    ourFault("release-commit-missing", "repository.tree");
  }

  if (git(consumer, ["cat-file", "-e", `${consumerCommit}^{commit}`]) === null) {
    incompatible("--consumer-commit");
  }

  const manifest = git(checkout, ["cat-file", "blob", `${repository.commit}:kit-owned-paths.txt`]);
  if (manifest === null) manifestFault();
  let entries;
  try {
    entries = parseKitOwnedManifest(manifest.toString("utf8"));
  } catch {
    manifestFault();
  }
  for (const { source, destination } of entries) {
    const want = treeAt(git, checkout, repository.commit, source.slice(0, -1));
    const have = treeAt(git, consumer, consumerCommit, destination.slice(0, -1));
    if (want === null) ourFault("consumer-incompatible", destination);
    if (have === null || want !== have) incompatible(destination);
  }

  const callers = [];
  for (const { path, text } of workflowFiles(git, consumer, consumerCommit, incompatible)) {
    if (cliPinsOf(text).some((v) => v !== version)) incompatible(path);
    const pins = findKitPins(text);
    if (pins.length > 0) callers.push({ path, pins });
  }
  if (callers.length === 0) return;
  const pinned = checkPins(callers);
  let pinnedVersion = null;
  try {
    pinnedVersion = pinned.tag === null ? null : versionForTag(pinned.tag);
  } catch {
    pinnedVersion = null;
  }
  if (pinned.result.status !== "pass" || pinned.tag !== tag || pinnedVersion !== version) {
    incompatible(".github/workflows");
  }
}
