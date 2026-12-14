// The shared dashboard theme (docs/design/dashboard-foundation/README.md): one `theme.css`, beside
// the Orchestrate pages, and its copy for the Factory dashboard, which the two trees need because
// neither may import the other. The CLI ships code only (ADR 0001), so that copy is a module,
// `theme.mjs`, whose `THEME` is the file byte for byte. Then the pages that inline it, Factory's and Orchestrate's. These checks need no browser: they read the CSS and the pages' HTML.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test, { after, before, describe, it } from "node:test";
import { gzipSync } from "node:zlib";

import { THEME } from "../cli/src/factory/dashboard/theme.mjs";
import { STATUS_ROLES } from "../skills/orchestrate/pages/shell.mjs";
import { renderFactoryScenario, factoryScenarios } from "./dashboard-demo/factory.mjs";
import { buildOrchestrateDemo } from "./dashboard-demo/orchestrate.mjs";
import { themeModule } from "./sync-dashboard-theme.mjs";

const ORCHESTRATE_COPY = new URL("../skills/orchestrate/pages/theme.css", import.meta.url);
const theme = readFileSync(ORCHESTRATE_COPY, "utf8");

/** The token block: the first rule, `:root{...}`. */
const tokenBlock = theme.slice(
  theme.indexOf(":root{"),
  theme.indexOf("}", theme.indexOf(":root{")) + 1,
);
const tokens = new Map(
  [...tokenBlock.matchAll(/(--[a-z0-9-]+):([^;}]+)/g)].map((m) => [m[1], m[2].trim()]),
);
/** Every custom property the theme defines anywhere (the role classes set `--role-*`). */
const defined = new Set([...theme.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]));

test("the Factory's copy is theme.css byte for byte, as the sync script writes it", () => {
  const fix =
    "change skills/orchestrate/pages/theme.css, then run node scripts/sync-dashboard-theme.mjs";
  assert.equal(THEME, theme, fix);
  assert.equal(
    readFileSync(new URL("../cli/src/factory/dashboard/theme.mjs", import.meta.url), "utf8"),
    themeModule(theme),
    fix,
  );
});

test("theme.css stays within its size budget: 30 KB, and 7 KB gzipped", () => {
  assert.ok(Buffer.byteLength(theme) <= 30 * 1024, `${Buffer.byteLength(theme)} bytes`);
  assert.ok(gzipSync(theme).length <= 7 * 1024, `${gzipSync(theme).length} bytes gzipped`);
});

test("every colour token has a light and a dark value, through light-dark()", () => {
  const colours = [...tokens].filter(([name]) => /^--(color|chart|cause)-/.test(name));
  assert.ok(colours.length >= 30, `${colours.length} colour tokens`);
  for (const [name, value] of colours) {
    assert.match(value, /^light-dark\(#[0-9a-f]{6},#[0-9a-f]{6}\)$/, name);
  }
  assert.match(tokenBlock, /color-scheme:light dark/);
  assert.match(theme, /\[data-theme=light\]\{color-scheme:light\}/);
  assert.match(theme, /\[data-theme=dark\]\{color-scheme:dark\}/);
});

// WCAG 2.2 relative luminance and contrast ratio.
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const modes = (name) => {
  const m = /^light-dark\((#[0-9a-f]{6}),(#[0-9a-f]{6})\)$/.exec(tokens.get(name) ?? "");
  assert.ok(m, `${name} is a light-dark() colour`);
  return { light: m[1], dark: m[2] };
};

test("every pair the components draw meets its contrast floor, in both modes", () => {
  const backgrounds = ["--color-bg-page", "--color-bg-surface", "--color-bg-subtle"];
  const roles = ["neutral", "accent", "success", "attention", "severe", "danger", "done"];
  /** [foreground, background, floor]: 4.5 for text, 3 for marks and edges. */
  const pairs = [
    ...["--color-fg-default", "--color-fg-muted", ...roles.map((r) => `--color-${r}-fg`)].flatMap(
      (fg) => backgrounds.map((bg) => [fg, bg, 4.5]),
    ),
    ...roles.map((r) => [`--color-${r}-fg`, `--color-${r}-bg`, 4.5]),
    ...backgrounds.map((bg) => ["--color-border-strong", bg, 3]),
    ...backgrounds.map((bg) => ["--color-focus", bg, 3]),
    ...[...tokens.keys()]
      .filter((n) => /^--(chart-\d|cause-)/.test(n))
      .flatMap((c) => backgrounds.map((bg) => [c, bg, 3])),
    // The primary button's label is the page colour on the accent.
    ["--color-bg-page", "--color-accent-fg", 4.5],
  ];
  for (const [fg, bg, floor] of pairs) {
    for (const mode of ["light", "dark"]) {
      const r = ratio(modes(fg)[mode], modes(bg)[mode]);
      assert.ok(r >= floor, `${mode}: ${fg} on ${bg} is ${r.toFixed(2)}:1, under ${floor}:1`);
    }
  }
});

/** A page's own CSS and script: the page without the inlined theme and without its data. */
const ownCode = (html) =>
  html
    .replace(theme, "")
    .replace(/<script type="application\/json" id="state">[\s\S]*?<\/script>/, "");

test("the Factory page inlines the theme, and names no colour of its own", () => {
  for (const f of factoryScenarios()) {
    const { html } = renderFactoryScenario(f);
    assert.ok(html.includes(theme), `${f.scenario} inlines theme.css whole`);
    const own = ownCode(html);
    assert.doesNotMatch(own, /#[0-9a-fA-F]{3,8}\b(?![\w-])|\brgba?\(|\bhsla?\(/, f.scenario);
    assert.doesNotMatch(own, /<link\b|<script src|@import|@font-face|url\((?!data:)/, f.scenario);
  }
});

test("every var(--x) the Factory page uses is a theme token, or set on the element", () => {
  const { html } = renderFactoryScenario(factoryScenarios()[0]);
  const own = ownCode(html);
  // Set inline by the page on the element that reads it: a meter's or swatch's fill.
  const setInline = new Set([...own.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]));
  for (const [, name] of own.matchAll(/var\((--[a-z0-9-]+)/g)) {
    assert.ok(defined.has(name) || setInline.has(name), `${name} is not defined`);
  }
});

// Decision 07 set 45 KB before the page existed; the theme alone is 22 KB of it. The page with
// its script and without its data measured about 49.6 KB, then 52.6 KB with the run ledger and the
// Price list, and 54.5 KB with the per-run caps beside typical use. 56 KB leaves about 2.8 KB over
// the largest fixture.
test("the Factory page stays within its size budget, without its data", () => {
  for (const f of factoryScenarios()) {
    const { html } = renderFactoryScenario(f);
    const shell = html.replace(
      /<script type="application\/json" id="state">[\s\S]*?<\/script>/,
      "",
    );
    assert.ok(Buffer.byteLength(shell) <= 56 * 1024, `${f.scenario}: ${Buffer.byteLength(shell)}`);
  }
});

// --- The Orchestrate pages: the past-runs dashboard, the run board and the teammates pages, as the
// demo builds them from its fixtures.

describe("the Orchestrate pages", () => {
  let out;
  /** @type {[string, string][]} */
  let pages;
  before(async () => {
    out = mkdtempSync(join(tmpdir(), "ak-theme-"));
    await buildOrchestrateDemo(out);
    const walk = (d) =>
      readdirSync(d).flatMap((f) => {
        const p = join(d, f);
        if (statSync(p).isDirectory()) return walk(p);
        return p.endsWith(".html") ? [p] : [];
      });
    pages = walk(out).map((p) => [relative(out, p), readFileSync(p, "utf8")]);
  });
  after(() => rmSync(out, { recursive: true, force: true }));

  /** The page's own CSS, and the style, fill and stroke it sets on its elements. */
  const ownStyle = (html) => {
    const css = html.match(/<style>([\s\S]*?)<\/style>/)[1].replace(theme, "");
    const attrs = [...html.matchAll(/\s(?:style|fill|stroke)="([^"]*)"/g)].map((m) => m[1]);
    return [css, ...attrs].join("\n");
  };

  it("inline the theme whole, load nothing, and name no colour of their own", () => {
    assert.ok(pages.length >= 20, `${pages.length} pages`);
    for (const [name, html] of pages) {
      assert.ok(html.includes(theme), `${name} inlines theme.css whole`);
      assert.doesNotMatch(ownStyle(html), /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/, name);
      assert.doesNotMatch(
        html.replace(/<link rel="icon" href="data:[^"]*">/, ""),
        /<link\b|<script src|@import|@font-face|url\((?!data:)/,
        name,
      );
    }
  });

  it("use only theme tokens, or properties set on the element", () => {
    for (const [name, html] of pages) {
      const own = ownStyle(html);
      const setHere = new Set([...own.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]));
      for (const [, v] of own.matchAll(/var\((--[a-z0-9-]+)/g)) {
        assert.ok(defined.has(v) || setHere.has(v), `${name}: ${v} is not defined`);
      }
    }
  });

  it("draw every state as a status pill whose word is in the vocabulary, with that word's role", () => {
    let seen = 0;
    for (const [name, html] of pages) {
      const body = html.replace(/<script[\s\S]*?<\/script>/g, "");
      for (const m of body.matchAll(/<(?:span|a) class="state\b([^"]*)"[^>]*>([^<]*)</g)) {
        const [, cls, text] = m;
        const role = /\bak-role-([a-z]+)/.exec(cls)?.[1];
        assert.ok(/\bak-pill\b/.test(cls) && role, `${name}: "${text}" is not a pill`);
        // A ruling badge reads "R2 upheld"; its word is the verdict.
        const word = /\bruling\b/.test(cls) ? text.replace(/^R\d+ /, "") : text;
        assert.ok(Object.hasOwn(STATUS_ROLES, word), `${name}: "${word}" is not in STATUS_ROLES`);
        assert.equal(role, STATUS_ROLES[word], `${name}: "${word}"`);
        seen++;
      }
    }
    assert.ok(seen > 100, `${seen} states`);
  });

  // Decision 07's 90 KB is for the board's code: the theme, its own CSS and its script. The rest of
  // the page is the run it shows, which grows with the run.
  it("keep the board's code within its 90 KB budget", () => {
    for (const [name, html] of pages.filter(([n]) => n.endsWith("board.html"))) {
      const code = [...html.matchAll(/<style>[\s\S]*?<\/style>|<script>[\s\S]*?<\/script>/g)]
        .map((m) => m[0])
        .join("");
      assert.ok(Buffer.byteLength(code) <= 90 * 1024, `${name}: ${Buffer.byteLength(code)}`);
    }
  });
});
