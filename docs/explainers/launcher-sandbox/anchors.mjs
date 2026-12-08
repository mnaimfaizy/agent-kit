// Citation anchors for the Launcher sandbox page (the explainer skill's ANCHORS.md, Level 2).
// anchors.json holds, for every `file:line` the page cites, the text that line must have, so a
// check compares content, not just that the line exists.
//
//   node docs/explainers/launcher-sandbox/anchors.mjs              report every problem
//   node docs/explainers/launcher-sandbox/anchors.mjs --relocate   move citations whose text moved
//   node docs/explainers/launcher-sandbox/anchors.mjs --add        anchor new citations from the tree
//
// --relocate is for a citation whose text is unchanged but sits on other lines now: it finds the
// anchored text once in the file, rewrites the line numbers in data.mjs, build.mjs and page.html, and re-keys
// the anchor. Text that changed is never relocated: the claim has to be read again.
// --add writes an anchor from the line as it is now. Read the line against what the page says
// before you commit it: an anchor copied from a wrong line keeps a wrong citation green.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "..", "..", "..");
export const ANCHORS_FILE = join(here, "anchors.json");

const PATH = String.raw`(?<![\w./-])((?:[\w.-]+/)*[\w.-]+\.(?:mjs|js|json|ya?ml|md|py|sh))`;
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
const norm = (s) => s.replace(/\s+/g, " ").trim();
const linesOf = (file) => readFileSync(join(ROOT, file), "utf8").split(/\r?\n/);

/** The anchor the tree would give a citation now. */
export function anchorFromTree(key) {
  const { file, start, end } = parseKey(key);
  const lines = linesOf(file);
  return end > start
    ? { file, start: norm(lines[start - 1]), end: norm(lines[end - 1]) }
    : { file, start: norm(lines[start - 1]) };
}

/** One problem per citation or anchor that does not hold; an empty list when the page is true to the tree. */
export function anchorProblems(html, anchors) {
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
      lines = linesOf(file);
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

/**
 * Where an anchor's text is now, or null. The start line must have the anchored text and, for a
 * range, the end line its end text with the range's length unchanged (else the first end after
 * the start). Of several places that fit, the one nearest the cited line wins; a tie is null.
 */
export function relocation(key, a, shift = 0) {
  const { start: cited, end: citedEnd } = parseKey(key);
  // `shift` is how far a neighbouring citation moved: the place it predicts is preferred.
  const start = cited + shift;
  const end = citedEnd + shift;
  const lines = linesOf(a.file).map(norm);
  const fits = [];
  lines.forEach((l, i) => {
    if (l !== a.start) return;
    const s = i + 1;
    if (end === start) return fits.push([s, s]);
    if (lines[s + (end - start) - 1] === a.end) return fits.push([s, s + (end - start)]);
  });
  if (!fits.length && end > start) {
    const starts = lines.flatMap((l, i) => (l === a.start ? [i + 1] : []));
    if (starts.length === 1) {
      const e = lines.findIndex((l, i) => i >= starts[0] && l === a.end);
      if (e >= 0) fits.push([starts[0], e + 1]);
    }
  }
  if (!fits.length) return null;
  fits.sort((x, y) => Math.abs(x[0] - start) - Math.abs(y[0] - start));
  if (fits.length > 1 && Math.abs(fits[0][0] - start) === Math.abs(fits[1][0] - start)) return null;
  const [s, e] = fits[0];
  return e > s ? `${a.file}:${s}-${e}` : `${a.file}:${s}`;
}

/**
 * Rewrite citations in data.mjs, build.mjs and page.html in one pass, so a citation that moved is never
 * moved twice: `${CONST}:a-b, :c` and `path:a-b, :c`. `moves` maps old keys to new ones.
 * Returns the old keys that were rewritten.
 */
function rewriteSources(moves, consts) {
  const done = new Set();
  if (!moves.size) return done;
  const files = [...new Set([...moves.keys()].map((k) => parseKey(k).file))];
  const byName = Object.fromEntries(Object.entries(consts).filter(([, f]) => files.includes(f)));
  const names = Object.keys(byName);
  const literal = files.map((f) => f.replace(/[.]/g, "\\.")).join("|");
  const tail = String.raw`(?<spec>\d+(?:-\d+)?)(?<rest>(?:, :\d+(?:-\d+)?)*)`;
  const head = names.length
    ? String.raw`(?:\$\{(?<name>${names.join("|")})\}:|(?<![\w./-])(?<file>${literal}):)`
    : String.raw`(?<![\w./-])(?<file>${literal}):`;
  const re = new RegExp(head + tail, "g");
  const move = (file, spec) => {
    const to = moves.get(`${file}:${spec}`);
    if (!to) return spec;
    done.add(`${file}:${spec}`);
    return to.slice(file.length + 1);
  };
  for (const src of ["data.mjs", "build.mjs", "page.html"]) {
    const path = join(here, src);
    const text = readFileSync(path, "utf8").replace(re, (...args) => {
      const g = args.at(-1);
      const file = g.name ? byName[g.name] : g.file;
      const lead = g.name ? "${" + g.name + "}:" : `${file}:`;
      return (
        lead +
        move(file, g.spec) +
        g.rest.replace(/:(\d+(?:-\d+)?)/g, (_, s) => ":" + move(file, s))
      );
    });
    writeFileSync(path, text);
  }
  return done;
}

async function main() {
  const { html } = await import(pathToFileURL(join(here, "build.mjs")).href + `?t=${Date.now()}`);
  const anchors = JSON.parse(readFileSync(ANCHORS_FILE, "utf8"));
  const problems = anchorProblems(html, anchors);
  if (process.argv.includes("--add")) {
    const added = problems.filter((p) => p.kind === "no-anchor").map((p) => p.key);
    for (const key of added) anchors.anchors[key] = anchorFromTree(key);
    for (const p of problems.filter((p) => p.kind === "orphan")) delete anchors.anchors[p.key];
    anchors.anchors = Object.fromEntries(
      Object.entries(anchors.anchors).sort(([a], [b]) => a.localeCompare(b)),
    );
    writeFileSync(ANCHORS_FILE, JSON.stringify(anchors, null, 2) + "\n");
    for (const key of added) console.log(`added ${key}: ${JSON.stringify(anchors.anchors[key])}`);
    console.log(`${added.length} added. Read each against the page's claim before committing.`);
    return;
  }
  if (process.argv.includes("--relocate")) {
    const { P } = await import(pathToFileURL(join(here, "data.mjs")).href);
    let left = 0;
    const moves = new Map();
    const moved = problems.filter((p) => p.kind === "moved");
    for (const p of moved) {
      const to = relocation(p.key, anchors.anchors[p.key]);
      if (to) moves.set(p.key, to);
    }
    // A tie is broken by the shift of the nearest citation in the same file that did move.
    for (const p of moved.filter((p) => !moves.has(p.key))) {
      const { file, start } = parseKey(p.key);
      const near = [...moves]
        .map(([f, t]) => [parseKey(f), parseKey(t)])
        .filter(([f]) => f.file === file)
        .sort(([x], [y]) => Math.abs(x.start - start) - Math.abs(y.start - start))[0];
      const to = near && relocation(p.key, anchors.anchors[p.key], near[1].start - near[0].start);
      if (to) moves.set(p.key, to);
      else {
        console.log(`by hand: ${p.text}`);
        left++;
      }
    }
    // A target another citation already holds, and that does not move away, would merge two claims.
    const staying = new Set(Object.keys(anchors.anchors).filter((k) => !moves.has(k)));
    for (const [from, to] of moves)
      if (staying.has(to)) {
        console.log(`by hand (${to} is cited already): ${from}`);
        moves.delete(from);
        left++;
      }
    const done = rewriteSources(moves, P);
    const next = {};
    for (const [key, a] of Object.entries(anchors.anchors)) {
      if (moves.has(key) && done.has(key)) {
        next[moves.get(key)] = a;
        console.log(`moved ${key} -> ${moves.get(key)}`);
      } else {
        if (moves.has(key)) {
          console.log(`by hand (not found in the sources): ${key}`);
          left++;
        }
        next[key] = a;
      }
    }
    anchors.anchors = Object.fromEntries(
      Object.entries(next).sort(([a], [b]) => a.localeCompare(b)),
    );
    writeFileSync(ANCHORS_FILE, JSON.stringify(anchors, null, 2) + "\n");
    console.log(
      left
        ? `${left} left to fix by hand; then rebuild.`
        : "Now rebuild: node docs/explainers/launcher-sandbox/build.mjs",
    );
    return;
  }
  for (const p of problems) console.log(p.text);
  console.log(problems.length ? `${problems.length} problems` : "every citation holds");
  process.exitCode = problems.length ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
