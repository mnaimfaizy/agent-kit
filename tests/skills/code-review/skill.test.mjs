/**
 * Contract suite for SKILL.md: the Standards pass carries the Docs-impact
 * check, with the Docs map lookup and the fallback search, and the Comments
 * check. Both stay generic, so a Consumer who copies the folder gets them with
 * no setup. It reads only SKILL.md: Consumers copy this folder verbatim.
 * See ADR 0010.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
/** The skill this suite checks, beside tests/ in the repository or in a copy. */
const SKILL = join(HERE, "..", "..", "..", "skills", "code-review");
const skill = readFileSync(join(SKILL, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");

/** A level-2 section's body, from its heading to the next level-2 heading. */
const section = (heading) => {
  const start = skill.indexOf(`\n## ${heading}\n`);
  if (start === -1) return "";
  const rest = skill.slice(start + heading.length + 5);
  const end = rest.search(/\n## /);
  return end === -1 ? rest : rest.slice(0, end);
};
const flat = (text) => text.replace(/\s+/g, " ");
const standards = () => flat(section("Standards pass"));
const subsection = (heading) => {
  const text = section("Standards pass");
  const start = text.indexOf(`### ${heading}\n`);
  if (start === -1) return "";
  const end = text.indexOf("\n### ", start);
  return flat(end === -1 ? text.slice(start) : text.slice(start, end));
};
const docsImpact = () => subsection("Docs impact");
const comments = () => subsection("Comments");

test("the skill keeps its name, scope and three axis headings", () => {
  const frontmatter = /^---\n([\s\S]*?)\n---/.exec(skill)?.[1] ?? "";
  assert.match(frontmatter, /^name: code-review$/m);
  assert.match(frontmatter, /^ {2}agent-kit-scope: user$/m);
  for (const axis of ["Standards", "Spec", "Correctness"]) {
    assert.ok(skill.includes(`\`## ${axis}\``), `report heading ## ${axis}`);
  }
});

test("the Standards pass has a Docs impact subsection", () => {
  assert.ok(standards().length > 0, "SKILL.md has a ## Standards pass section");
  assert.ok(docsImpact().length > 0, "the Standards pass has a ### Docs impact subsection");
});

test("it applies when the diff adds, renames, changes or removes something a doc describes", () => {
  assert.match(docsImpact(), /adds, renames, changes or removes something a doc describes/);
});

test("it names each doc page and line still saying the old thing, as a Standards finding", () => {
  const text = docsImpact();
  assert.match(text, /\*\*Docs-impact finding\*\*/);
  assert.match(text, /each doc page and line that still says? the old thing/);
  assert.match(text, /`path:line`/);
  assert.match(text, /a Standards finding that names each doc page/);
});

test("the finding does not block the change", () => {
  assert.match(docsImpact(), /does not block/);
});

test("it reads the repository's Docs map if one exists", () => {
  const text = docsImpact();
  assert.match(text, /\*\*Docs map\*\*/);
  assert.match(text, /`AGENTS\.md` or `CLAUDE\.md`/);
  assert.match(text, /`docs-map\.md`/);
  assert.match(text, /Read the pages it lists for each changed path/);
});

test("with no Docs map, it searches the docs for the changed names", () => {
  const text = docsImpact();
  assert.match(text, /no Docs map[^.]*search the docs for each changed name/);
  assert.match(text, /a changed path the map does not cover/);
  assert.match(text, /its old form too, when renamed or removed/);
});

test("history keeps old names, so it is skipped", () => {
  assert.match(docsImpact(), /changelog, release notes, ADRs/i);
});

test("code comments are not docs the check keeps in step", () => {
  const text = docsImpact();
  assert.match(text, /Comments in source code are not docs/);
  assert.match(text, /an example file is a doc, comments included/);
  assert.doesNotMatch(text, /comments meant for readers/);
});

test("an Avoidable comment the diff adds is a Standards finding", () => {
  const text = comments();
  assert.match(text, /each \*\*Avoidable comment\*\*/);
  assert.match(text, /Standards finding/);
  assert.match(text, /`path:line`/);
  assert.match(text, /what the code already says/);
  assert.match(text, /records history/);
  assert.match(text, /repeats a doc page/);
  assert.match(text, /\*\*Reason comment\*\*/);
});

test("the comment check holds a Consumer only to its own documented rules", () => {
  const text = comments();
  assert.match(text, /When the repository's documented rules limit code comments/);
  assert.match(text, /each comment the diff adds that breaks them/);
  assert.match(text, /Where they ask for Reason comments/);
});

test("it flags a hand-written list that copies a code constant without a Generated block", () => {
  const text = docsImpact();
  assert.match(text, /hand-written list or table/);
  assert.match(text, /copies a constant from the code/);
  assert.match(text, /\*\*Generated block\*\*/);
  assert.match(text, /Name the constant it copies/);
});

test("it is generic: no Agent-kit name or path a Consumer would not have", () => {
  const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
  for (const local of [/agent-kit/i, /mnaimfaizy/, /docs\/agents\//, /\.github\/agent-/]) {
    assert.doesNotMatch(body, local);
  }
});
