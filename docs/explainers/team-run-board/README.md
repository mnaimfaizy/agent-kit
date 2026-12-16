# The Team Run Shared Board Explainer Page: sources

[`../team-run-board.html`](../team-run-board.html) ("The Team Run's Shared Board") is generated
from this folder. Edit these files, never the HTML.

| File           | Holds                                                                                   |
| -------------- | --------------------------------------------------------------------------------------- |
| `data.mjs`     | The stage: zones, edges, chapters, beats, row comments, inspector entries, the manifest |
| `build.mjs`    | The reference panels and the page shell; writes the page                                |
| `runtime.js`   | The page's script (the stage, the beat log, the inspector)                              |
| `style.css`    | The page's styles                                                                       |
| `anchors.json` | The text each cited `file:line` must have (citation anchors)                            |
| `anchors.mjs`  | Checks, adds or relocates the page's anchors (on `scripts/explainer-anchors.mjs`)       |

```sh
node docs/explainers/team-run-board/build.mjs           # write the page
node docs/explainers/team-run-board/build.mjs --check   # exit 1 if the page is not the build
node docs/explainers/team-run-board/anchors.mjs         # list every citation that no longer holds
```

## What keeps it current

The gate every Explainer Page passes, `node scripts/check-explainer.mjs docs/explainers/team-run-board.html`,
runs the checks below too ([`docs/agents/explainer.md`](../../agents/explainer.md)).

`scripts/explainer-team-run-board.static.test.mjs` runs in `npm test` and fails when:

1. **The page is not the build of this folder.** Run `build.mjs` and commit the page.
2. **A cited line no longer has its anchored text.** Most often text above it moved. Run
   `anchors.mjs --relocate`: for each such citation it looks for the anchored text (the first and
   last line of a range) in the same file, rewrites the line numbers in `data.mjs` and `build.mjs`,
   and re-keys the anchor. Where the same text appears more than once, it picks the copy nearest
   the old line, using the shift of nearby citations. Read its diff, then rebuild.

   A citation it cannot move is left for you: the cited text itself changed, or it is no longer
   in the file. Read the page's claim against the source. If the claim still holds, fix the line
   numbers in `data.mjs` or `build.mjs`, then update its entry in `anchors.json` by hand. If the
   claim no longer holds, fix the page's text too.

3. **A manifest fact differs from its source**: the six coarse states or their default labels
   (`config.mjs`), the `recent_activity` default, the tracker values and hosts, the operation
   table in `TRACKERS.md` (its kinds and what each operation gives), the row marker in `TEAM.md`
   (and the tracker files' `row` commands that search for it), the States and labels table in
   `TEAM.md` (coarse states and headlines), the milestone list in `TEAM.md`, or the
   `teammate-blocker` cause's class in `records.mjs`. Fix the value in `data.mjs` and every sentence and row comment on the page
   that states it.
4. **A cited GLOSSARY term is gone,** or the page loads something from the network.

A new citation has no anchor yet. `anchors.mjs --add` writes one from the line as it is now and
drops anchors that nothing cites any more. Before committing, read each added anchor against what
the page says: an anchor copied from the wrong line keeps a wrong citation green.

The test checks citations and the manifest, not the story. A change to the Team Run's rules that
moves no cited line, such as a new write or a new step in the order of writes, can still leave the
page out of date. The example row comments are illustrative: when a milestone is added, check that
the cards' Recent activity lists still show every milestone a run would write.
When you change `TEAM.md`, `TRACKERS.md` or a tracker file, read the page's chapters as well.
