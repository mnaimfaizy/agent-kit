// The Explainer Page gate (scripts/check-explainer.mjs): every committed page passes it, and each
// rule fails a page that breaks it. Each page's own checker (scripts/explainer-<slug>.static.test.mjs)
// runs in `npm test` beside this.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it, test } from "node:test";

import { allPages, checkPage } from "./check-explainer.mjs";

test("every committed Explainer Page passes the gate", () => {
  const pages = allPages();
  assert.ok(pages.length > 0, "docs/explainers/ holds no page");
  for (const page of pages) assert.deepEqual(checkPage(page), [], page);
});

describe("the gate's rules", () => {
  const root = mkdtempSync(join(tmpdir(), "explainer-gate-"));
  after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  write("src/thing.mjs", "export const LIMIT = 3;\nexport const NAME = 'x';\n");
  write("db/ledger.sql", "CREATE TABLE ledger (id int);\n");
  const PAGE = "docs/explainers/demo.html";
  const page = ({ head = "", body = "<p>Hello.</p>", blocks = "" } = {}) =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>Demo</title>${head}</head><body>${body}${blocks}</body></html>\n`;
  const manifest = `<script type="application/json" id="demo-manifest">{"thingLimit":3}</script>`;
  const anchors = (start = "export const LIMIT = 3;") =>
    `<script type="application/json" id="citation-anchors">` +
    JSON.stringify({ anchors: { "src/thing.mjs:1": { file: "src/thing.mjs", start } } }) +
    `</script>`;
  const grounded = (extra = {}) =>
    page({
      body: "<p>The limit is 3 (src/thing.mjs:1).</p>",
      blocks: manifest + anchors(),
      ...extra,
    });
  const check = (html, { register = true, checker = true } = {}) => {
    write(".prettierignore", register ? `${PAGE}\n` : "\n");
    rmSync(join(root, "scripts"), { recursive: true, force: true });
    if (checker) write("scripts/explainer-demo.static.test.mjs", "// checks the manifest\n");
    write(PAGE, html);
    return checkPage(PAGE, root);
  };
  const fails = (problems, pattern) =>
    assert.ok(
      problems.some((p) => pattern.test(p)),
      `expected ${pattern}, got ${JSON.stringify(problems)}`,
    );

  it("passes an ungrounded page, which needs no manifest", () => {
    assert.deepEqual(check(page(), { checker: false }), []);
  });

  it("passes a grounded page with its manifest, anchors and checker", () => {
    assert.deepEqual(check(grounded()), []);
  });

  it("fails a page left out of .prettierignore", () => {
    fails(check(page(), { register: false }), /not in \.prettierignore/);
  });

  it("fails a page with no title or lang", () => {
    fails(check(page().replace("<title>Demo</title>", "")), /no <title>/);
    fails(check(page().replace(' lang="en"', "")), /no lang/);
  });

  it("takes a charset <meta> written self-closing, as Prettier writes it", () => {
    const selfClosing = page().replace('<meta charset="utf-8">', '<meta charset="utf-8" />');
    assert.deepEqual(check(selfClosing, { checker: false }), []);
    fails(check(page().replace('<meta charset="utf-8">', ""), { checker: false }), /no <meta/);
  });

  it("fails a page that loads anything from the network", () => {
    fails(check(page({ head: `<link rel="stylesheet" href="x.css">` })), /loads a <link>/);
    fails(
      check(page({ head: `<script src="https://cdn.example.com/a.js"></script>` })),
      /remote URL/,
    );
    fails(check(page({ head: `<style>@font-face{src:url(f.woff2)}</style>` })), /url\(\)/);
    fails(check(page({ body: `<script>fetch("/data")</script>` })), /fetch/);
    fails(check(page({ head: `<style>a{background:url("f.png")}</style>` })), /url\(\)/);
    for (const font of [
      "url(data:font/woff2;base64,AA)",
      `url("data:font/woff2;base64,AA")`,
      `url('data:image/png;base64,AA')`,
    ])
      assert.deepEqual(
        check(page({ head: `<style>@font-face{src:${font}}</style>` }), { checker: false }),
        [],
        font,
      );
  });

  it("reads a link inside the citation-anchors block as quoted source, not a URL the page names", () => {
    write("src/link.md", "See https://github.com/example/repo/issues/1 for why.\n");
    const quoted =
      `<script type="application/json" id="citation-anchors">` +
      JSON.stringify({
        anchors: {
          "src/thing.mjs:1": { file: "src/thing.mjs", start: "export const LIMIT = 3;" },
          "src/link.md:1": {
            file: "src/link.md",
            start: "See https://github.com/example/repo/issues/1 for why.",
          },
        },
      }) +
      `</script>`;
    const body = "<p>The limit is 3 (src/thing.mjs:1), and why (src/link.md:1).</p>";
    assert.deepEqual(check(page({ body, blocks: manifest + quoted })), []);
    fails(
      check(
        page({
          body,
          blocks:
            manifest +
            quoted +
            `<script type="application/json" id="x">{"u":"https://example.com/a"}</script>`,
        }),
      ),
      /remote URL, https:\/\/example\.com\/a/,
    );
  });

  it("fails a JSON block that does not parse", () => {
    fails(
      check(page({ blocks: `<script type="application/json" id="x">{,}</script>` })),
      /#x does not parse/,
    );
  });

  it("fails a grounded page with no manifest, no anchors, or no checker", () => {
    fails(check(grounded({ blocks: anchors() })), /no #demo-manifest/);
    fails(check(grounded({ blocks: manifest })), /no #citation-anchors/);
    fails(check(grounded(), { checker: false }), /no scripts\/explainer-demo\.static\.test\.mjs/);
  });

  it("fails a citation whose line no longer has its anchored text", () => {
    fails(
      check(grounded({ blocks: manifest + anchors("export const LIMIT = 4;") })),
      /line 1 is not/,
    );
  });

  it("fails a citation with no anchor, and an anchor nothing cites", () => {
    const body = "<p>The limit is 3 (src/thing.mjs:1) and the name (src/thing.mjs:2).</p>";
    fails(
      check(grounded({ body })),
      /src\/thing\.mjs:2: cited, but #citation-anchors has no entry/,
    );
    fails(
      check(grounded({ body: "<p>No citation of the anchored line, but src/thing.mjs:2.</p>" })),
      /anchored, but the page does not cite it/,
    );
  });

  it("treats a citation of any file type as grounding", () => {
    const body = "<p>The ledger table (db/ledger.sql:1).</p>";
    fails(check(page({ body })), /no #demo-manifest/);
    const anchored =
      `<script type="application/json" id="citation-anchors">` +
      JSON.stringify({
        anchors: {
          "db/ledger.sql:1": { file: "db/ledger.sql", start: "CREATE TABLE ledger (id int);" },
        },
      }) +
      `</script>`;
    assert.deepEqual(check(page({ body, blocks: manifest + anchored })), []);
  });
});
