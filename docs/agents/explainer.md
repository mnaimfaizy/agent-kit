# Explainer configuration

The `explainer` skill (`skills/explainer/`) reads this file before it writes a brief and passes it
to the builder. The keys are the ones the skill's `SKILL.md` lists under _Consumer configuration_.

- **Output dir:** `docs/explainers/`
- **Reference page:** `docs/explainers/factory-lifecycle.html`. Read it for house shape: the
  pre-paint theme block, the stage, the reference panels, the manifest and the citation anchors.
  Read its facts as the Factory's, never as the new page's.
- **Gate command:** `node scripts/check-explainer.mjs <path>`. It checks that the page is
  registered, is a page (`<html lang>`, `<meta charset="utf-8">`, a viewport `<meta>` and a
  `<title>`), is self-contained, and has JSON blocks that parse. Self-contained means it names no
  remote URL outside the citation-anchors block, which quotes cited lines as data and is never
  loaded. If the page is grounded, it also checks that the page carries a manifest and a checker
  for it (`scripts/explainer-<slug>.static.test.mjs`), and that every citation anchor still holds.
  A page that cites nothing is ungrounded and needs neither. Then it runs the page's checker;
  `--static` skips that. With no path, it checks every page. `npm test` runs the same checks on
  every page (`scripts/check-explainer.int.test.mjs`).
- **Font source:** unset. Pages use system font stacks.
- **Drift-proofing:** `manifest+anchors`.
- **Builder agent:** unset.
- **Register step:** each of these, in the same change as the page:
  1. Add `docs/explainers/<slug>.html` to `.prettierignore`.
  2. A grounded page: write `scripts/explainer-<slug>.static.test.mjs`. It reads each manifest key from
     the source that key names and asserts that the two are equal. Use
     `scripts/explainer-factory-lifecycle.static.test.mjs` as the model.
  3. Add the page to the `docs/agents/docs-map.md` row of each code area it describes, so a change
     there flags the page.

## House notes

- **A page is generated, not hand-written.** Put its sources in `docs/explainers/<slug>/`:
  `data.mjs` holds the stage data and the manifest, `build.mjs` writes the page, and the folder
  also holds `runtime.js`, `style.css`, `anchors.json`, `anchors.mjs` and a `README.md` that says
  how to fix each failure. Edit the sources, never the HTML. The page's checker asserts that the
  committed page equals the build. `docs/explainers/factory-lifecycle/` is the model.
- **Anchors are shared code.** `scripts/explainer-anchors.mjs` finds citations and checks anchors.
  A page's `anchors.mjs` imports it and adds that page's own `--add` and `--relocate`.
- **Cite GLOSSARY terms as `GLOSSARY.md (<Term>)`.** The page's checker asserts that every term
  cited that way is defined.
- **The checks read text only.** They do not render the page. Report the builder's stage checks
  and visual review as BUILD.md asks.
