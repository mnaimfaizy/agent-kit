# The Snapshot and Outbox Explainer Page: sources

[`../snapshot-outbox.html`](../snapshot-outbox.html) ("Snapshot and Outbox") is generated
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
node docs/explainers/snapshot-outbox/build.mjs           # write the page
node docs/explainers/snapshot-outbox/build.mjs --check   # exit 1 if the page is not the build
node docs/explainers/snapshot-outbox/anchors.mjs         # list every citation that no longer holds
```

## What keeps it current

The gate every Explainer Page passes, `node scripts/check-explainer.mjs docs/explainers/snapshot-outbox.html`, runs
the checks below too ([`docs/agents/explainer.md`](../../agents/explainer.md)).

`scripts/explainer-snapshot-outbox.static.test.mjs` runs in `npm test` and fails when:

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

3. **A manifest fact differs from its source** (an Outbox kind, a cap, a pump interval, a
   sandbox path). Fix the value in `data.mjs` and every sentence on the page that states it.
4. **A cited GLOSSARY term is gone,** or the page loads something from the network.

A new citation has no anchor yet. `anchors.mjs --add` writes one from the line as it is now and
drops anchors that nothing cites any more. Before committing, read each added anchor against what
the page says: an anchor copied from the wrong line keeps a wrong citation green.

The test checks citations, not prose. A change in behaviour that moves no cited line, such as a
new Outbox kind's acceptance or a new Snapshot file, can still leave the page out of date. When
you change the build Stage on the Orchestrate engine, the Outbox checker, the Snapshot writer or
the live link, read the page's chapters as well.

`build.mjs` also refuses to write the page when the stage data breaks a rule of the shape: a
caption over 15 words, a beat with no refs or no drawn edge, an edge between the Chief of Staff
and GitHub or a Delegation, or a chapter whose end state is not the one its beats reach.
