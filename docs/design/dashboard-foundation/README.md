# Dashboard foundation, v0.3

This folder holds the approved design foundation for Agent-kit's dashboards: the Factory dashboard, the past-runs dashboard and the run board. It comes from the brief in [`../dashboard-foundation-brief.md`](../dashboard-foundation-brief.md) and the research in [`../../research/dashboard-ui-theme.md`](../../research/dashboard-ui-theme.md).

- `theme.css` is the shared stylesheet. It has the tokens, with each colour defined once using `light-dark()`, and the `ak-` component classes. It is 22,510 bytes, or about 5.4 KB gzipped, kept byte for byte as the design canvas exported it, so Prettier skips it. It lives at [`skills/orchestrate/pages/theme.css`](../../../skills/orchestrate/pages/theme.css). The Factory dashboard cannot import from the skill, and the CLI ships code only (ADR 0001), so its copy is a module, [`cli/src/factory/dashboard/theme.mjs`](../../../cli/src/factory/dashboard/theme.mjs), whose `THEME` is the file byte for byte. Change `theme.css`, then run `node scripts/sync-dashboard-theme.mjs`; [`scripts/dashboard-theme.int.test.mjs`](../../../scripts/dashboard-theme.int.test.mjs) fails if the two differ, and also checks the size budget, that every colour has both modes, every contrast floor, and that a page names no colour of its own.
- The design canvas holds all 133 artboards, as pages 00 to 90: [Agent-kit dashboard foundation](https://claude.ai/artifact/FZSZ4NuUdA1ZAGdKUHsdpr). The export (HTML and PNG of every artboard, about 23 MB) is not kept in the repository.

The Factory dashboard uses it (`cli/src/factory/dashboard/page.mjs`), and so do the Orchestrate pages: their shell inlines `theme.css` and then `skills/orchestrate/pages/shared.css`, which names only tokens. Their states take their roles from `STATUS_ROLES` in `skills/orchestrate/pages/shell.mjs`; the theme test checks every state the demo pages draw is in it.

## Palette

D · Ops Midnight, designed dark-first. The values are in the brief's section 6 and in `theme.css`. The contrast table (artboard 10.05) was computed and recomputed: every text pair reaches 4.6:1 and every mark 3:1 in both modes. The tightest is light severe on the subtle background, at 4.60.

## Decisions

The ten decisions from the brief's section 9, as confirmed:

1. **Orchestrate states get colour.** A state is a role pill with a word and a shape. Cause colours stay swatches beside a cause name.
2. **Overdue is severe. Stale is attention, and turns severe at three times the page's refresh interval.** _Confirmed with a change:_ the rule is "3 × the interval", not fixed minutes. Factory's interval can be set with `--interval`, and the board turns stale after 2 heartbeat intervals (`STALE_INTERVALS`).
3. **The ten causes are split by avoidability.** The two by-design causes (`by-design`, and `teammate-blocker` hatched) share a quiet slate grey. The eight avoidable causes take the eight chart colours. This matches `CAUSES` in `skills/orchestrate/records.mjs`.
4. **One content width:** at most 1,360px, fluid below. Wide tables scroll inside their panel with a sticky first column. The page never scrolls sideways.
5. **The theme toggle (System / Light / Dark) is on every page, Factory included.**
6. **`light-dark()` is accepted as the browser floor.**
7. **Size budgets:** `theme.css` at most 30 KB unminified and 7 KB gzipped. Pages: Factory 45 KB, board 90 KB. A test should fail above these. _Built:_ the Factory page without its data measures about 49.6 KB (the theme is 22.5 KB of it), so its test is set at 52 KB.
8. **Live updates can be paused** from a refresh control in the header (Live, Updating, Paused, Stale), to meet WCAG 2.2.2. _Confirmed with a change:_ pause is kept in `sessionStorage`, not the URL hash, because the board's drawer (`#open=<id>`) and the past-runs routes use the hash. _Built:_ the Factory page shows Live, Stale, Retrying, Paused, Snapshot (a `--once` file) and "Reading the tracker…" before its first read; there is no Updating state. While paused it draws nothing pushed, the theme toggle included, until Resume.
9. **The log block follows the theme.**
10. **Dates:** a relative age within 24 hours ("4m ago"), then the short absolute form ("3 Dec 10:00 UTC"). Always UTC, never milliseconds. `<time datetime>` carries the exact value.

## Choices beyond the brief, approved

- **Run board, private file:** the warning is a marker in the header, with its full text on hover and keyboard focus, instead of a banner. The `.local` past-runs file keeps its banner.
- **Kanban columns:** each column shows 4 cards, oldest first, then "+n more · show all". The "Needs you" panel above the board still lists every waiting item.
- **Additions:** All repositories and Repository each get an "Avoidable" tile. It is computed from the Run Records' summaries and drawn in neutral colours, because no limit defines it. The board gets "This run" and "Your team" panels, which move information the board already showed.
- **Factory claims:** overdue claims sort first, oldest first.
- **Cause chips beside a status pill** (on the board and in outcome tables) use a hollow square and no colour. Colour stays in charts and cause lists. The "avoidable" tag is neutral.

## Open points for the build

- **Tooltips:** `.ak-tip` shows on hover and focus in CSS. The build adds a small script so Esc closes it (WCAG 1.4.13).
- **Redlines (90.03):** "trend meters 10px, gap 10" and "row 31" are not on the spacing scale. Use the nearest token.
- **Worked example (40.03):** its feed shows "2d" where decision 10 calls for the short absolute form.
- **Fixed in the build:** in `skills/orchestrate/pages/shared.css`, `.fill` was an inline `<span>`, so the avoidable-trend and "Why you were needed" bars drew empty. It is now a block.
- **Board size (decision 07):** the 90 KB is for the board's code (the theme, its own CSS and its script). The rest of the page is the run it shows and grows with it; the demo's largest board is about 94 KB in all.
