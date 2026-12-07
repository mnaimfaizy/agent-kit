// Each Kit-owned path in the working copy must have the same git tree hash as
// the same path at the pinned tag. Kit-owned paths are copied verbatim and
// never edited, so any difference means a stale, partial or edited copy.

import { DEFAULT_KIT_REPO } from "../callers.mjs";
import { localTreeHashes } from "../local-tree.mjs";
import {
  allLinks,
  ENABLE_SYMLINKS,
  folderState,
  inspectLink,
  LINK_FOLDERS,
  strayLinks,
} from "../skill-links.mjs";
import { upgradeCommand } from "../tags.mjs";
import { result } from "./result.mjs";

const ID = "kit-owned-trees";
const TITLE = "Kit-owned paths match the pinned tag";
/** A Kit-owned skill folder, capturing the skill's name. */
const SKILL_DIR = /^\.(?:claude|agents)\/skills\/([^/]+)\/$/;

/**
 * The Kit-owned skill links (ADR 0052): a Harness whose own skill folder
 * holds any Agent-kit entry was picked, so each of its links must be there
 * with exactly the relative target into .agents/skills/. Returns what is
 * wrong, and whether fixing it needs --force (something real is in the way)
 * or symbolic links turned on.
 *
 * @returns {{ bad: string[], force: boolean, symlinks: boolean }}
 */
export function linkProblems(cwd, skills) {
  const bad = [];
  let force = false;
  let symlinks = false;
  // A Harness folder that is itself a link is the Consumer's own: into
  // .agents/skills/ it serves the Harness with no links; elsewhere the CLI
  // neither writes into it nor checks it.
  const links = allLinks(skills)
    .filter((l) => folderState(cwd, LINK_FOLDERS[l.harness]).state === "plain")
    .map((l) => ({ ...l, ...inspectLink(cwd, l.path, l.target) }));
  for (const l of strayLinks(cwd, skills)) {
    bad.push(`${l.path}: links to ${l.target}, a skill this tag does not ship; remove the link`);
  }
  const picked = new Set(links.filter((l) => l.state !== "absent").map((l) => l.harness));
  for (const l of links) {
    if (!picked.has(l.harness) || l.state === "ok") continue;
    if (l.state === "absent") bad.push(`${l.path}: missing (expected a link to ${l.target})`);
    else if (l.state === "dangling") {
      bad.push(`${l.path}: links to ${l.target}, which does not exist`);
    } else if (l.state === "wrong-target") {
      bad.push(
        `${l.path}: links to ${l.actual}, where the tag expects ${l.target}` +
          (/^(?:[A-Za-z]:)?\//.test(l.actual ?? "")
            ? " (an absolute link, as npx skills makes)"
            : ""),
      );
    } else if (l.state === "folder") {
      bad.push(
        `${l.path}: a copy, where a link to ${l.target} belongs (skills live once, in .agents/skills/)`,
      );
      force = true;
    } else {
      bad.push(
        `${l.path}: a plain file, where a link to ${l.target} belongs (git checked it out without symbolic links)`,
      );
      force = true;
      symlinks = true;
    }
  }
  return { bad, force, symlinks };
}

/**
 * @param {{ runner: import("../exec.mjs").Runner, cwd: string, snapshot: { tag: string, kitOwnedPaths: string[], treeHash: (p: string) => string | null } }} opts
 */
export function checkKitOwnedTrees({ runner, cwd, snapshot }) {
  const { tag, kitOwnedPaths } = snapshot;
  const repo = snapshot.repo ?? DEFAULT_KIT_REPO;
  const { hashes, skipped, notes, links } = localTreeHashes({ runner, cwd, paths: kitOwnedPaths });
  const serverUrl = snapshot.serverUrl ?? "https://github.com";
  const bad = [];
  const notChecked = [];
  const linkedSkills = [];
  for (const path of kitOwnedPaths) {
    if (links.has(path)) {
      const link = links.get(path);
      // npx skills links the skill folder itself. A link inside it, or above it
      // (a shared .claude/skills, say), is the Consumer's own, so no hint to remove it.
      const skill = link === path.replace(/\/$/, "") ? SKILL_DIR.exec(path)?.[1] : undefined;
      bad.push(
        `${path}: ${link} is a symbolic link or junction, where the tag ships plain files` +
          (skill ? ` (installing the skill with \`npx skills\` does this)` : ""),
      );
      if (skill) linkedSkills.push({ skill, link });
      continue;
    }
    if (skipped.has(path)) {
      notChecked.push(`${path}: not checked, ${skipped.get(path)}`);
      continue;
    }
    const expected = snapshot.treeHash(path);
    const actual = hashes.get(path);
    if (expected === null) {
      bad.push(`${path}: listed in ${tag}'s kit-owned-paths.txt but not in the tag`);
    } else if (actual === null) {
      bad.push(`${path}: missing (expected tree ${expected.slice(0, 12)})`);
    } else if (actual !== expected) {
      bad.push(`${path}: differs (local ${actual.slice(0, 12)}, ${tag} ${expected.slice(0, 12)})`);
    }
  }
  const linkCheck = linkProblems(cwd, snapshot.skills ?? []);
  bad.push(...linkCheck.bad);
  const howCompared = [...notes].map(([path, note]) => `${path}: ${note}`);
  // A link at or inside a Kit-owned path goes when upgrade replaces the path whole
  // (with --force, since its files then show as deleted). One above every Kit-owned
  // path (a linked .claude/skills, say) is the Consumer's to sort out.
  const linked = [...links].map(([path, link]) => ({ folder: path.replace(/\/$/, ""), link }));
  const unique = (list) => [...new Set(list.map(({ link }) => link))];
  const linksAtOrInside = unique(
    linked.filter(({ folder, link }) => link === folder || link.startsWith(`${folder}/`)),
  );
  const linksAbove = unique(linked.filter(({ folder, link }) => folder.startsWith(`${link}/`)));
  const named = (list) => (list.length === 1 ? `${list[0]} is` : `${list.join(", ")} are`);
  const checked = kitOwnedPaths.length - notChecked.length;
  if (bad.length === 0 && notChecked.length === 0) {
    const linked = allLinks(snapshot.skills ?? []).filter(
      (l) => inspectLink(cwd, l.path, l.target).state === "ok",
    ).length;
    return result(
      ID,
      TITLE,
      "pass",
      `All ${kitOwnedPaths.length} Kit-owned paths match ${tag}` +
        (linked ? `, and ${linked} skill link(s) point into .agents/skills/.` : "."),
      {
        details: howCompared,
      },
    );
  }
  if (bad.length === 0) {
    // A path that could not be compared is never reported as matching.
    return result(
      ID,
      TITLE,
      "skip",
      `${checked} Kit-owned path(s) match ${tag}; ${notChecked.length} could not be checked.`,
      { details: [...notChecked, ...howCompared, "Run doctor in a full checkout to check them."] },
    );
  }
  return result(
    ID,
    TITLE,
    "fail",
    linkCheck.bad.length === bad.length
      ? `${bad.length} Kit-owned skill link(s) are not as ${tag} expects.`
      : `${bad.length - linkCheck.bad.length} of ${kitOwnedPaths.length} Kit-owned paths do not match ${tag}` +
          (linkCheck.bad.length ? `, and ${linkCheck.bad.length} skill link(s) are wrong.` : "."),
    {
      details: [
        ...bad,
        ...notChecked,
        ...howCompared,
        ...linkedSkills.map(
          ({ skill, link }) =>
            `To restore ${skill}, remove the link ${link}` +
            // Before format 3 the skill's folder is in .claude/skills/, and npx
            // skills left its own copy in .agents/skills/ too.
            (link.startsWith(".claude/")
              ? ` (and the copy npx skills made at .agents/skills/${skill}/)`
              : "") +
            `, then run the command below: a Consumer gets Kit-owned skills from the tag, ` +
            `not from npx skills.`,
        ),
        ...(linkCheck.symlinks ? [ENABLE_SYMLINKS] : []),
        ...(linksAtOrInside.length
          ? [
              `--force: once ${named(linksAtOrInside)} gone, the files show as deleted, which upgrade ` +
                `otherwise refuses as uncommitted changes. It discards changes in Kit-owned paths only.`,
            ]
          : []),
        ...linksAbove.map(
          (link) =>
            `${link} is a link: Kit-owned paths must be real folders in the repository, not reached ` +
            `through a link to somewhere else. Whether to replace it (and keep what it points to) ` +
            `is your call; upgrade refuses to write through it, with or without --force.`,
        ),
        `Kit-owned paths are replaced whole from the tag your pins name, never edited.`,
        `If a pin bump (for example from Dependabot) moved the pins to ${tag}, re-copy them on the same branch.`,
        `Run the command below, or delete and re-copy each path by hand as ` +
          `${manualCopyUrl(repo, tag, serverUrl)} describes.`,
      ],
      fix: [
        linksAtOrInside.length || linkCheck.force
          ? `${upgradeCommand(tag)} --force`
          : upgradeCommand(tag),
      ],
    },
  );
}

/** adopt.md's copy section at the tag, which links the manual delete-then-copy loop. */
export function manualCopyUrl(repo, tag, serverUrl = "https://github.com") {
  return `${serverUrl}/${repo}/blob/${tag}/docs/adopt.md#copy-kit-owned-paths-from-the-same-tag`;
}
