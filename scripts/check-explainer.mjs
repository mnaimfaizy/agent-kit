// The gate for Explainer Pages (docs/agents/explainer.md, Gate command). It checks what every page
// in docs/explainers/ must hold, whoever built it:
//
//   it is registered: listed in .prettierignore, so no formatter rewrites its hand-tuned markup
//   it is a page: <html lang>, <meta charset>, a viewport, a <title>
//   it is self-contained: no <link>, @import, fetch, remote src or url(); only data: URIs. The
//   citation-anchors block is left out of the remote-URL search: it quotes cited source lines
//   word for word, the page never loads it, and a cited line may hold a link
//   every JSON block on it parses
//   a grounded page (one that cites a `file:line`) carries a `<slug>-manifest` block, a
//   `citation-anchors` block whose every anchor still holds, and a checker for the manifest,
//   scripts/explainer-<slug>.test.mjs, which `npm test` runs
//
// A page that cites nothing is ungrounded: it needs no manifest and no anchors.
//
//   node scripts/check-explainer.mjs                       every page, and each page's checker
//   node scripts/check-explainer.mjs <path> [<path> ...]   those pages, and their checkers
//   node scripts/check-explainer.mjs --static [<path> ...] skip the checkers (npm test runs them)
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { anchorProblems, citationsOf, REPO_ROOT } from "./explainer-anchors.mjs";

export const PAGES_DIR = "docs/explainers";
const SVG_NAMESPACES = new Set(["http://www.w3.org/2000/svg", "http://www.w3.org/1999/xlink"]);

/** Every page in docs/explainers/, repository-relative. */
export function allPages(root = REPO_ROOT) {
  const dir = join(root, PAGES_DIR);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".html"))
    .sort()
    .map((f) => `${PAGES_DIR}/${f}`);
}

/** The repository-relative path of a page's manifest checker. */
export const checkerOf = (slug) => `scripts/explainer-${slug}.static.test.mjs`;

/** Every JSON block on the page, by id. */
function jsonBlocks(html) {
  const blocks = [];
  const re = /<script type="application\/json" id="([^"]+)">([\s\S]*?)<\/script>/g;
  for (const m of html.matchAll(re)) blocks.push({ id: m[1], text: m[2] });
  return blocks;
}

/** One line per rule the page breaks; an empty list when it passes. `page` is repository-relative. */
export function checkPage(page, root = REPO_ROOT) {
  const problems = [];
  const rel = page.replace(/\\/g, "/");
  if (!new RegExp(`^${PAGES_DIR}/[a-z0-9][a-z0-9-]*\\.html$`).test(rel))
    problems.push(`${rel}: a page lives at ${PAGES_DIR}/<slug>.html, slug in lowercase-kebab`);
  const path = join(root, rel);
  if (!existsSync(path)) return [...problems, `${rel}: no such file`];
  const html = readFileSync(path, "utf8");
  const slug = basename(rel, ".html");

  // Registered.
  const ignore = existsSync(join(root, ".prettierignore"))
    ? readFileSync(join(root, ".prettierignore"), "utf8")
        .split(/\r?\n/)
        .map((l) => l.trim())
    : [];
  if (!ignore.includes(rel) && !ignore.includes(`/${rel}`))
    problems.push(`${rel}: not in .prettierignore; a formatter would rewrite its markup`);

  // A page.
  if (!/<html\b[^>]*\blang="[^"]+"/.test(html)) problems.push(`${rel}: <html> has no lang`);
  if (!/<meta charset="utf-8"\s*\/?>/i.test(html))
    problems.push(`${rel}: no <meta charset="utf-8">`);
  if (!/<meta name="viewport"/.test(html)) problems.push(`${rel}: no viewport <meta>`);
  if (!/<title>[^<\s][^<]*<\/title>/.test(html)) problems.push(`${rel}: no <title>`);

  // Self-contained. The citation-anchors block quotes source lines as data and is never loaded,
  // so a link in a cited line is not a URL the page names; every other part of the page is read.
  const outsideAnchors = html.replace(
    /<script type="application\/json" id="citation-anchors">[\s\S]*?<\/script>/g,
    "",
  );
  const remote = [...outsideAnchors.matchAll(/\b(?:https?:)?\/\/[\w.-]+\.[a-z]{2,}[^\s"'<>)]*/g)]
    .map((m) => m[0])
    .filter((u) => !SVG_NAMESPACES.has(u));
  for (const u of new Set(remote)) problems.push(`${rel}: names a remote URL, ${u}`);
  const loads = [
    [/<link\b/, "a <link>"],
    [/@import\b/, "an @import"],
    [/\bfetch\(/, "a fetch()"],
    [/\bXMLHttpRequest\b/, "an XMLHttpRequest"],
    [/\bimport\(/, "a dynamic import()"],
    [
      /\s(?:src|href)=["']?(?!data:|#|["'])(?!javascript:)[^\s"'>]*\.(?:js|css|png|jpe?g|gif|svg|webp|woff2?|ttf)\b/,
      "a file it loads by src or href",
    ],
    [/url\(\s*(?!["']?(?:data:|#))/, "a url() that is not a data: URI"],
  ];
  for (const [re, what] of loads) if (re.test(html)) problems.push(`${rel}: loads ${what}`);

  // JSON blocks.
  const blocks = jsonBlocks(html);
  const parsed = {};
  for (const b of blocks) {
    try {
      parsed[b.id] = JSON.parse(b.text);
    } catch (e) {
      problems.push(`${rel}: JSON block #${b.id} does not parse (${e.message})`);
    }
  }

  // Grounded: manifest, anchors, checker.
  if (citationsOf(html).length > 0) {
    const manifestId = `${slug}-manifest`;
    const manifest = parsed[manifestId];
    if (!blocks.some((b) => b.id === manifestId))
      problems.push(`${rel}: cites source but has no #${manifestId} block (ANCHORS.md, Level 1)`);
    else if (manifest && (typeof manifest !== "object" || !Object.keys(manifest).length))
      problems.push(`${rel}: #${manifestId} is empty; a manifest holds the facts the page asserts`);
    if (!existsSync(join(root, checkerOf(slug))))
      problems.push(
        `${rel}: no ${checkerOf(slug)}; a manifest nothing reads asserts nothing (ANCHORS.md)`,
      );
    if (!blocks.some((b) => b.id === "citation-anchors"))
      problems.push(
        `${rel}: cites source but has no #citation-anchors block (ANCHORS.md, Level 2)`,
      );
    else if (parsed["citation-anchors"]) {
      const anchors = parsed["citation-anchors"];
      if (!anchors.anchors || typeof anchors.anchors !== "object")
        problems.push(`${rel}: #citation-anchors has no "anchors" object`);
      else
        for (const p of anchorProblems(html, anchors, root))
          problems.push(`${rel}: citation ${p.text.replace("anchors.json", "#citation-anchors")}`);
    }
  }
  return problems;
}

function main(argv) {
  const staticOnly = argv.includes("--static");
  const args = argv.filter((a) => !a.startsWith("--"));
  const pages = args.length
    ? args.map((a) => relative(REPO_ROOT, resolve(a)).replace(/\\/g, "/"))
    : allPages();
  if (!pages.length) {
    console.log(`no pages in ${PAGES_DIR}/`);
    return 0;
  }
  let failed = 0;
  for (const page of pages) {
    const problems = checkPage(page);
    for (const p of problems) console.log(`FAIL ${p}`);
    let bad = problems.length > 0;
    const checker = checkerOf(basename(page, ".html"));
    if (!staticOnly && existsSync(join(REPO_ROOT, checker))) {
      const run = spawnSync(process.execPath, ["--test", checker], {
        cwd: REPO_ROOT,
        encoding: "utf8",
      });
      if (run.status !== 0) {
        console.log(`FAIL ${page}: ${checker} failed`);
        console.log(run.stdout + run.stderr);
        bad = true;
      } else console.log(`ok   ${page}: ${checker} passed`);
    }
    if (bad) failed++;
    else console.log(`ok   ${page}`);
  }
  console.log(failed ? `${failed} page(s) failing` : `${pages.length} page(s) pass`);
  return failed ? 1 : 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exitCode = main(process.argv.slice(2));
