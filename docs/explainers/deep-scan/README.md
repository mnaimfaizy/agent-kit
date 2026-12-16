# The Deep scan Explainer Page: sources

[`../deep-scan.html`](../deep-scan.html) ("How a Deep scan finds a vulnerability") is generated
from this folder. Edit these files, never the HTML.

| File           | Holds                                                                             |
| -------------- | --------------------------------------------------------------------------------- |
| `data.mjs`     | The stage: zones, edges, chapters, beats, inspector entries, and the manifest     |
| `build.mjs`    | The reference panels and the page shell; writes the page                          |
| `runtime.js`   | The page's script (the stage, the beat log, the inspector)                        |
| `style.css`    | The page's styles                                                                 |
| `anchors.json` | The text each cited `file:line` must have (citation anchors)                      |
| `anchors.mjs`  | Checks, adds or relocates the page's anchors (on `scripts/explainer-anchors.mjs`) |

```sh
node docs/explainers/deep-scan/build.mjs           # write the page
node docs/explainers/deep-scan/build.mjs --check   # exit 1 if the page is not the build
node docs/explainers/deep-scan/anchors.mjs         # list every citation that no longer holds
```

The runtime and the styles started as copies of `../factory-lifecycle/`'s. The stage's layout, the
sandbox's doors and setup's registry stub are this page's own.

## What keeps it current

The gate every Explainer Page passes, `node scripts/check-explainer.mjs docs/explainers/deep-scan.html`,
runs the checks below too ([`docs/agents/explainer.md`](../../agents/explainer.md)).

`scripts/explainer-deep-scan.static.test.mjs` runs in `npm test` and fails when:

1. **The page is not the build of this folder.** Run `build.mjs` and commit the page.
2. **A cited line no longer has its anchored text.** Most often code above it moved. Run
   `anchors.mjs --relocate`: for each such citation it looks for the anchored text (the first and
   last line of a range) in the same file, rewrites the line numbers in `data.mjs` and `build.mjs`,
   and re-keys the anchor. Where the same text appears more than once, it picks the copy nearest
   the old line, using the shift of nearby citations. Read its diff, then rebuild.

   A citation it cannot move is left for you: the cited text itself changed, or it is no longer
   in the file. Read the page's claim against the code. If the claim still holds, fix the line
   numbers in `data.mjs` or `build.mjs`, then update its entry in `anchors.json` by hand. If the
   claim no longer holds, fix the page's text too.

3. **A manifest fact differs from its source** (a limit, a sandbox path, the setup order, a
   Threat pack or Scan recipe default, the recipe's fields, the skill files handed in, the ledger's
   status values, the `Reproduced` values, the evidence classes). Fix the value in `data.mjs`. The
   page's prose reads most of these from the manifest; check every sentence that states it.
4. **A cited GLOSSARY term is gone,** or the page loads something from the network.

A new citation has no anchor yet. `anchors.mjs --add` writes one from the line as it is now and
drops anchors that nothing cites any more. Before committing, read each added anchor against what
the page says: an anchor copied from a wrong line keeps a wrong citation green.

The test checks citations, not prose. A change in behaviour that moves no cited line, such as a new
lifecycle step in `cli/src/deep-scan/lifecycle.mjs` or a new ledger rule in
`skills/security-audit/DEEP.md`, can still leave the page out of date. When you change the Deep
scan's lifecycle, its procedure or the ledger's rules, read the page's chapters as well.
