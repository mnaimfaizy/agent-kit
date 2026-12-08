// Citation anchors for Explainer Pages (the explainer skill's ANCHORS.md, Level 2): every
// `file:line` a page cites, and the text that line must still have. Shared by the gate
// (scripts/check-explainer.mjs) and each generated page's own anchors tool, such as
// docs/explainers/factory-lifecycle/anchors.mjs.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Any `name.ext` (the extension starts with a letter): a page may cite .ts, .sql, .toml and more.
const PATH = String.raw`(?<![\w./-])((?:[\w.-]+/)*[\w-][\w.-]*\.[A-Za-z][A-Za-z0-9]*)`;
const LINES = String.raw`:(\d+)(?:-(\d+))?`;
const CITATION = new RegExp(PATH + LINES + String.raw`((?:, :\d+(?:-\d+)?)*)`, "g");

/** The page's text that cites: its markup and its data blocks, not its code or its anchors. */
function citingText(html) {
  return html
    .replace(/<script>[\s\S]*?<\/script>/g, "")
    .replace(/<script type="application\/json" id="citation-anchors">[\s\S]*?<\/script>/, "");
}

/** Every distinct citation the page makes, keyed `file:a` or `file:a-b`, continuations resolved. */
export function citationsOf(html) {
  const keys = new Set();
  for (const m of citingText(html).matchAll(CITATION)) {
    const file = m[1];
    keys.add(`${file}:${m[2]}${m[3] ? "-" + m[3] : ""}`);
    for (const k of m[4].matchAll(/:(\d+(?:-\d+)?)/g)) keys.add(`${file}:${k[1]}`);
  }
  return [...keys].sort();
}

export const parseKey = (key) => {
  const m = /^(.+):(\d+)(?:-(\d+))?$/.exec(key);
  return { file: m[1], start: +m[2], end: m[3] ? +m[3] : +m[2] };
};
export const norm = (s) => s.replace(/\s+/g, " ").trim();
export const linesOf = (file, root = REPO_ROOT) =>
  readFileSync(join(root, file), "utf8").split(/\r?\n/);

/** The anchor the tree would give a citation now. */
export function anchorFromTree(key, root = REPO_ROOT) {
  const { file, start, end } = parseKey(key);
  const lines = linesOf(file, root);
  return end > start
    ? { file, start: norm(lines[start - 1]), end: norm(lines[end - 1]) }
    : { file, start: norm(lines[start - 1]) };
}

/** One problem per citation or anchor that does not hold; an empty list when the page is true to the tree. */
export function anchorProblems(html, anchors, root = REPO_ROOT) {
  const problems = [];
  const cited = citationsOf(html);
  const entries = anchors.anchors;
  for (const key of cited) {
    const a = entries[key];
    if (!a) {
      problems.push({
        key,
        kind: "no-anchor",
        text: `${key}: cited, but anchors.json has no entry`,
      });
      continue;
    }
    const { file, start, end } = parseKey(key);
    if (a.file !== file) {
      problems.push({ key, kind: "file", text: `${key}: the anchor names ${a.file}` });
      continue;
    }
    let lines;
    try {
      lines = linesOf(file, root);
    } catch {
      problems.push({ key, kind: "missing", text: `${key}: ${file} cannot be read` });
      continue;
    }
    if (end > lines.length) {
      problems.push({
        key,
        kind: "moved",
        text: `${key}: past the end of ${file} (${lines.length} lines)`,
      });
      continue;
    }
    if (norm(lines[start - 1]) !== a.start)
      problems.push({
        key,
        kind: "moved",
        text: `${key}: line ${start} is not ${JSON.stringify(a.start)}`,
      });
    else if (end > start && norm(lines[end - 1]) !== a.end)
      problems.push({
        key,
        kind: "moved",
        text: `${key}: line ${end} is not ${JSON.stringify(a.end)}`,
      });
    else if (end > start && a.end === undefined)
      problems.push({ key, kind: "file", text: `${key}: a range anchor needs an end` });
  }
  const citedSet = new Set(cited);
  for (const key of Object.keys(entries))
    if (!citedSet.has(key))
      problems.push({
        key,
        kind: "orphan",
        text: `${key}: anchored, but the page does not cite it`,
      });
  return problems;
}
