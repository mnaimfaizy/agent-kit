// A Consumer's Portable skills live once, in the canonical .agents/skills/,
// which Codex, Cursor, Gemini CLI, OpenCode and Antigravity read on their
// own. A Harness with its own skill folder (today only Claude Code's
// .claude/skills/) gets one relative link per skill into it, never a copy
// (ADR 0052). Each link is Kit-owned: init and upgrade write it, doctor
// checks it, and the Consumer commits it. The links present on disk are the
// record of which Harnesses the Consumer picked; there is no settings file.

import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { lstatOrNull } from "./local-tree.mjs";

/** The Harnesses `--skills-for` takes, by the agent ids `npx skills` uses. */
export const SKILL_HARNESSES = [
  "claude-code",
  "codex",
  "cursor",
  "gemini-cli",
  "opencode",
  "antigravity",
];
/** `init --harness` names that differ from the `npx skills` id. */
const ALIASES = { gemini: "gemini-cli" };
/** A Harness's own skill folder, when it does not read .agents/skills/. */
export const LINK_FOLDERS = { "claude-code": ".claude/skills" };
/** The folder a Harness keeps in a repository that uses it, for the default pick. */
const HARNESS_MARKERS = {
  "claude-code": ".claude",
  codex: ".codex",
  cursor: ".cursor",
  "gemini-cli": ".gemini",
  opencode: ".opencode",
};
export const CANONICAL = ".agents/skills";

export const ENABLE_SYMLINKS =
  "Turn on symbolic links, then run the command again: on Windows, turn on Developer Mode " +
  "(Settings > System > For developers) and run `git config core.symlinks true` in this " +
  "repository; then check the links out again with `git checkout -- .claude/skills`.";

/** A Harness name, as an `npx skills` id, or undefined when it is not one. */
export function skillHarness(name) {
  const id = ALIASES[name] ?? name;
  return SKILL_HARNESSES.includes(id) ? id : undefined;
}

/** Check `--skills-for`. Returns { value } (ids in SKILL_HARNESSES order) or { error }. */
export function parseSkillsFor(raw) {
  const names = [
    ...new Set(
      String(raw ?? "")
        .split(/[\s,]+/)
        .filter(Boolean),
    ),
  ];
  const ids = names.map(skillHarness);
  const bad = names.filter((_, i) => ids[i] === undefined);
  if (names.length === 0 || bad.length) {
    return {
      error:
        `--skills-for takes ${SKILL_HARNESSES.join(", ")} (comma-separated), ` +
        `got ${JSON.stringify(bad[0] ?? String(raw ?? ""))}`,
    };
  }
  return { value: SKILL_HARNESSES.filter((h) => ids.includes(h)) };
}

/** The default pick: the CI Harness, and every Harness whose folder the repository has. */
export function defaultSkillsFor({ root, harness }) {
  const picked = new Set();
  const ci = skillHarness(harness ?? "");
  if (ci) picked.add(ci);
  for (const [id, marker] of Object.entries(HARNESS_MARKERS)) {
    if (lstatOrNull(join(root, marker))) picked.add(id);
  }
  return SKILL_HARNESSES.filter((h) => picked.has(h));
}

/** The relative target of the link to skill `name` from Harness folder `folder`. */
export function linkTarget(folder, name) {
  const up = folder.split("/").map(() => "..");
  return [...up, CANONICAL, name].join("/");
}

/** Every Kit-owned link path that could exist for `skills`, with its target and Harness. */
export function allLinks(skills) {
  return Object.entries(LINK_FOLDERS).flatMap(([harness, folder]) =>
    skills.map((name) => ({
      harness,
      path: `${folder}/${name}`,
      target: linkTarget(folder, name),
    })),
  );
}

/** The links the picked Harnesses need. */
export function wantedLinks(skills, skillsFor) {
  return allLinks(skills).filter((l) => skillsFor.includes(l.harness));
}

/**
 * What is at a Kit-owned link path:
 * - absent: nothing
 * - ok: a link with exactly the expected target, which exists
 * - dangling: a link with exactly the expected target, which does not exist
 * - wrong-target: a link (or junction) to anything else; `actual` says what
 * - folder: a real folder (a copy where the link should be)
 * - file: a plain file (a link checked out without symlink support, most often)
 *
 * @returns {{ state: "absent" | "ok" | "dangling" | "wrong-target" | "folder" | "file", actual?: string }}
 */
export function inspectLink(root, path, target) {
  const full = join(root, path);
  const st = lstatOrNull(full);
  if (!st) return { state: "absent" };
  if (st.isSymbolicLink()) {
    let actual;
    try {
      actual = readlinkSync(full).replace(/\\/g, "/");
    } catch {
      return { state: "wrong-target", actual: "(unreadable)" };
    }
    if (actual !== target) return { state: "wrong-target", actual };
    try {
      return statSync(full).isDirectory() ? { state: "ok" } : { state: "dangling" };
    } catch {
      return { state: "dangling" };
    }
  }
  return st.isDirectory() ? { state: "folder" } : { state: "file" };
}

/**
 * How a Harness's skill folder itself stands:
 * - plain: absent, or a real folder (the CLI links each skill inside it)
 * - canonical: a link, itself or through a parent, to .agents/skills/, so the
 *   Harness reads the skills already and needs no link of its own
 * - linked: a link, itself or through a parent, to anywhere else; the
 *   Consumer's own, which the CLI neither writes into nor checks
 *
 * @returns {{ state: "plain" | "canonical" | "linked", link?: string }}
 */
export function folderState(root, folder) {
  const parts = folder.split("/");
  const link = parts
    .map((_, i) => parts.slice(0, i + 1).join("/"))
    .find((p) => lstatOrNull(join(root, p))?.isSymbolicLink());
  if (!link) return { state: "plain" };
  try {
    const same = realpathSync(join(root, folder)) === realpathSync(join(root, CANONICAL));
    return { state: same ? "canonical" : "linked", link };
  } catch {
    return { state: "linked", link };
  }
}

/** Harnesses whose own (plain) skill folder holds an entry for any of `names`: the Consumer picked them. */
export function pickedOnDisk(root, names) {
  return Object.entries(LINK_FOLDERS)
    .filter(([, folder]) => folderState(root, folder).state === "plain")
    .filter(([, folder]) => names.some((n) => lstatOrNull(join(root, folder, n))))
    .map(([harness]) => harness);
}

/**
 * Dangling Agent-kit links in a plain Harness skill folder for skills not in
 * `skills`: links with exactly the target the CLI writes, into a canonical
 * folder that is gone, as when a tag dropped the skill. A link to a skill
 * that still exists in .agents/skills/ may be the Consumer's own, so it is
 * never one of these.
 */
export function strayLinks(root, skills) {
  const found = [];
  for (const [harness, folder] of Object.entries(LINK_FOLDERS)) {
    if (folderState(root, folder).state !== "plain") continue;
    let names;
    try {
      names = readdirSync(join(root, folder));
    } catch {
      continue;
    }
    for (const name of names.sort()) {
      if (skills.includes(name)) continue;
      const path = `${folder}/${name}`;
      const target = linkTarget(folder, name);
      const { state } = inspectLink(root, path, target);
      if (state === "dangling") found.push({ harness, path, target });
    }
  }
  return found;
}

/**
 * Why this checkout cannot hold the links, or null when it can: git must not
 * have core.symlinks off (it would check links out as plain files), and this
 * machine must be able to create one.
 *
 * @param {{ runner: import("./exec.mjs").Runner, root: string }} opts
 */
export function symlinkProblem({ runner, root }) {
  const conf = runner("git", ["-C", root, "config", "--bool", "core.symlinks"]);
  if (conf.status === 0 && conf.stdout.trim() === "false") {
    return "git has core.symlinks set to false here, so it would store and check out the links as plain files.";
  }
  const tmp = mkdtempSync(join(tmpdir(), "agent-kit-link-"));
  try {
    symlinkSync(nativeTarget("../x"), join(tmp, "probe"), "dir");
    return null;
  } catch (err) {
    return `this machine cannot create symbolic links (${err?.code ?? err?.message ?? err}).`;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** A relative link target in this platform's separators. */
function nativeTarget(target) {
  return process.platform === "win32" ? target.replace(/\//g, "\\") : target;
}

/** Create the link at `path` (repository-relative) to its relative `target`. */
export function createLink(root, { path, target }) {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  symlinkSync(nativeTarget(target), full, "dir");
}

/** Remove the link at `path`, never what it points to. */
export function removeLink(root, path) {
  const full = join(root, path);
  try {
    unlinkSync(full);
  } catch (err) {
    // A directory link on Windows is removed as a folder.
    if (err?.code === "EPERM" || err?.code === "EISDIR") rmdirSync(full);
    else throw err;
  }
}
