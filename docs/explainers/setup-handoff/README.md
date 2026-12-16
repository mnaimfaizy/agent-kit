# The setup handoff Explainer Page: sources

[`../setup-handoff.html`](../setup-handoff.html) ("The setup handoff: what passes from the
setup container to the agent's") is generated from this folder. Edit these files, never the HTML.

| File           | Holds                                                                                  |
| -------------- | -------------------------------------------------------------------------------------- |
| `data.mjs`     | The stage: zones, edges, chapters, beats, inspector entries, sandbox, manifest         |
| `page.html`    | The page shell and the reference panels, with placeholders the build fills             |
| `build.mjs`    | The beat log, the static diagram, the state records and tables; writes the page        |
| `layout.js`    | The stage's layout, shared by the live stage and the static diagram                    |
| `runtime.js`   | The page's script (the stage, the beat log, the inspector, the sandbox)                |
| `style.css`    | The page's styles                                                                      |
| `anchors.json` | The text each cited `file:line` must have (citation anchors)                           |
| `anchors.mjs`  | `--add` and `--relocate` for this page; the checks are `scripts/explainer-anchors.mjs` |

```sh
node docs/explainers/setup-handoff/build.mjs           # write the page
node docs/explainers/setup-handoff/build.mjs --check   # exit 1 if the page is not the build
node docs/explainers/setup-handoff/anchors.mjs         # list every citation that no longer holds
SWEEP=1 node docs/explainers/setup-handoff/build.mjs   # a test copy with window.__explainer
```

Do not commit a `SWEEP=1` build: the test refuses a page with the hook.

## What keeps it current

The gate every page passes, `node scripts/check-explainer.mjs`, checks the page's shape, that it
loads nothing, and its anchors, then runs this page's checker ([`docs/agents/explainer.md`](../../agents/explainer.md)).

`scripts/explainer-setup-handoff.static.test.mjs` runs in `npm test` and fails when:

1. **The page is not the build of this folder.** Run `build.mjs` and commit the page.
2. **A cited line no longer has its anchored text.** Most often code above it moved. Run
   `anchors.mjs --relocate`: for each such citation it looks for the anchored text (the first and
   last line of a range) in the same file, rewrites the line numbers in `data.mjs`, `build.mjs`
   and `page.html`, and re-keys the anchor. Read its diff, then rebuild.

   A citation it cannot move is left for you: the cited text itself changed, or it is no longer
   in the file. Read the page's claim against the code. If the claim still holds, fix the line
   numbers by hand, then update its entry in `anchors.json`. If the claim no longer holds, fix the
   page's text too.

3. **A manifest fact differs from its source.** Every key of `MANIFEST` in `data.mjs` except
   `sources` is read from the constant the test names for it. Fix the value in `data.mjs` and
   every sentence on the page that states it. The implement Stage's and Claude Code's keys (`implement*`,
   `claudeCodeWebTools`, `claudeCodeTools`, `claudeCodeInstructionFiles`,
   `claudeCodeCheckoutConfig`) come from `IMPL` at the top of `data.mjs`, which the worked run's
   captions and inspector entries read too: fix it there.
4. **A manifest source cites a line that does not hold its constant.** Each entry of
   `MANIFEST.sources` is `path:line[-line] [CONSTANT]`, and the cited lines must contain that
   constant, or, where none is named, the manifest's string value itself. An anchor only records what a line says, so an anchor written from the wrong line
   passes check 2 and fails here. Fix the line number in `MANIFEST.sources` and wherever else the
   page cites that line (`data.mjs`, `page.html`), delete the old entry from `anchors.json`, run
   `anchors.mjs --add`, read the new anchor, then rebuild.
5. **The manifest's path pattern disagrees with `setupPathsOf`.** The sandbox builds its check
   from `setupPathPattern`, so the test runs a few paths through both.
6. **A GLOSSARY term the page cites as `GLOSSARY.md (<Term>)` is not defined.**
7. **The page loads something from the network,** or ships the test hook (a `SWEEP=1` build).

A new citation has no anchor yet. `anchors.mjs --add` writes one from the line as it is now and
drops anchors that nothing cites any more. Before committing, read each added anchor against what
the page says: an anchor copied from the wrong line keeps a wrong citation green. Cite with a
repository path (`cli/src/stage.mjs:772`, or `${S}:772` in `data.mjs`), never a bare file name.

Several range anchors end on a bare `}`, which also matches a neighbouring closing brace. Such an
anchor is weaker than it looks: it catches a moved start line, not a range that grew or shrank.

The test checks citations, not prose. A change in behaviour that moves no cited line, such as a
new way for files to cross, a new runtime or a change to the restore, can still leave the page out
of date. When you change the setup handoff (ADR 0047), read the page's chapters as well.

The sandbox's path rules in `runtime.js` mirror `refusedBy` and `setupPathsOf` in
`cli/src/stage/implement/carry.mjs`, and `restoreCheckout`'s clearing in
`cli/src/stage/implement/sandbox.mjs` (`listedIn`), reading their lists and pattern from the manifest. If those
functions change shape, change the model too.
