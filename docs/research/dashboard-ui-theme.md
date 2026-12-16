# A theme and UI standard for Agent-kit's dashboards

Research for **one visual standard** that the Factory dashboard and the Orchestrate pages (the past-runs dashboard and the live run board) both follow. It records what the pages draw today, where the two families disagree, what well-documented design systems and the W3C texts say, and a proposed token set, status vocabulary, component list and way to ship it. It is written for the designer who builds the design foundation and its components next, and for the maintainer who settles the open questions. Nothing here is decided yet.

- **Read on:** 2026-12-07, at commit `8ede1308` (branch `feat/dashboard-demos`).
- **Sources:** primary only.
  - This repository: `cli/src/factory/dashboard/*.mjs`, `skills/orchestrate/pages/*`, `docs/factory/dashboard.md`, `docs/orchestrate.md`, `skills/orchestrate/DESIGN.md`, the demo (`npm run demo:dashboards`, output in `tmp/dashboard-demo/`) and its fixtures in `scripts/fixtures/dashboard-demo/`. Cited as `path:line`.
  - Design systems, each from its own documentation: [GitHub Primer](https://primer.style/foundations/color/overview) and the files `@primer/primitives` 11.10.0 ships (read from [jsDelivr](https://cdn.jsdelivr.net/npm/@primer/primitives/dist/css/functional/themes/light.css)); [IBM Carbon](https://carbondesignsystem.com/elements/color/tokens/); [Atlassian](https://atlassian.design/foundations/color).
  - Standards: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) and its Understanding documents, the [Design Tokens Format Module 2025.10](https://www.designtokens.org/tr/2025.10/format/), MDN, and [MDN's browser-compat-data](https://raw.githubusercontent.com/mdn/browser-compat-data/main/css/properties/font-family.json).
  - **Calculated:** every contrast ratio in this note was computed with the WCAG 2.2 relative-luminance formula (sRGB channel `c ≤ 0.04045 ? c/12.92 : ((c+0.055)/1.055)^2.4`, `L = 0.2126R + 0.7152G + 0.0722B`, ratio `(L1+0.05)/(L2+0.05)`) by a short script. Ratios are rounded to two decimals; no pair called a pass is within 0.01 of its threshold, so the rounding changes no verdict. Translucent colours were first composited over the surface they sit on.
  - **Looked at in a browser:** the board `2026-12-01-spec-600/board.html`, in the Browser pane, to confirm computed styles after the theme toggle. The pane renders local files in light mode only, so the `prefers-color-scheme: dark` path was read from the CSS, not seen.
- **UNCONFIRMED** marks anything no fetched primary source or file states. Each is listed again at the end.

## 1. The constraints every dashboard works under

Each was checked against the code and the docs.

| Constraint                                   | Holds?     | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One self-contained HTML file                 | Yes        | The Factory page inlines `STYLE` and `SCRIPT` (`cli/src/factory/dashboard/page.mjs:1,162-168`). The Orchestrate shell inlines `shared.css` read at import (`skills/orchestrate/pages/shell.mjs:15,142`). In every demo page the only `<link>` is the board's favicon, a `data:` URL (`board.mjs:603-606`). No `@import`, `url(http…)`, `@font-face`, `<img>` or `<script src>` appears in any of the 30 demo pages. Links to `github.com` and `gitlab.com` are navigation, not resources.                                                                                                                  |
| Works from `file://` and offline             | Partly     | The past-runs dashboard and `board.html` are files by design (`skills/orchestrate/DESIGN.md:239`; `docs/orchestrate.md:336,365`). The Factory dashboard is served on `127.0.0.1` and pushes over Server-Sent Events (`docs/factory/dashboard.md:3`); only its `--once` file works from `file://` (`page.mjs:139-142` subscribes in live mode only). The board's optional server (`board.mjs:670-708`) is the same split.                                                                                                                                                                                   |
| Light and dark mode                          | Partly     | Both families follow `prefers-color-scheme` (`page.mjs:14`; `shared.css:23-38`). Only the Orchestrate pages have a manual toggle (`shell.mjs:77-82,150`). Only the Factory page sets `color-scheme` (`page.mjs:13`); see section 3.                                                                                                                                                                                                                                                                                                                                                                        |
| Read-only: no form that writes               | Yes        | No `<form>`, `<input>` or `<textarea>` in any demo page. The Factory page has no control at all (`page.mjs:2`). The Orchestrate pages have only local controls: the theme button, Copy and Download (`dashboard.mjs:288`), `<select>` filters, the Repository switcher and the date range (`dashboard.mjs:513-516,1104`; `teammates.mjs:58`), and on the served board a "Notify me" button that asks for browser notification permission (`board.mjs:715`). None sends anything to the tracker. The board says so in its own words (`board.mjs:577,758`).                                                  |
| Tracker text reaches the DOM only as text    | Yes        | The Factory script builds every node with `document.createTextNode` (`page.mjs:25-30`), and the demo's busy scenario holds an issue title with `<b>markup</b>`, drawn as text. The Orchestrate pages are built on the server with `esc()` on every value (`shell.mjs:18-24`), and the client scripts write only `textContent` (`board.mjs:637,644`). Embedded JSON escapes `<` (`page.mjs:146-149`; `board.mjs:718,775`).                                                                                                                                                                                  |
| Pages stay small                             | Not stated | No doc or test sets a size budget. Measured on the demo: a Factory page is 9-20 KB, of which 1,140 bytes are CSS; a board is 23-62 KB; the past-runs dashboard is about 558 KB because every route is pre-rendered into one file; `shared.css` is 12,102 bytes and is inlined whole into each page. **UNCONFIRMED** as a written rule.                                                                                                                                                                                                                                                                     |
| The published CLI cannot import the skill    | Yes        | `cli/package.json` ships only `bin/agent-kit.mjs`, `src/` and two JSON files. The Orchestrate skill is a Portable skill copied whole into `.claude/skills/orchestrate/` (`kit-owned-paths.txt`), and `scripts/skill-portability-contract.int.test.mjs:5-13` fails if its scripts import anything outside its folder. So the two families **cannot share one file at runtime**. The repository already solves this for two QA skills with byte-identical copies checked by `scripts/qa-shared-files-contract.static.test.mjs` ([ADR 0003](../adr/0003-qa-is-two-skills-joined-by-a-copied-plan-format.md)). |
| Live pages refresh without the reader acting | Yes        | The Factory page redraws on each SSE `state` event (`page.mjs:139-142`). The board file reloads every 15 seconds (`board.mjs:70,662`), ticks its relative ages every 30 seconds (`board.mjs:636-649`) and, when served, reloads on each pushed Run Event (`board.mjs:691-707`). None offers a pause.                                                                                                                                                                                                                                                                                                       |
| Colour means cause (Orchestrate only)        | Yes        | A documented rule: "Colour means cause, and nothing else", and states are grey (`shared.css:1-6`; `dashboard.mjs:661`; `docs/orchestrate.md:349`). The Factory page has no such rule.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| No motion                                    | Yes        | Neither stylesheet has a `transition`, `animation` or `@keyframes`, and neither has a `prefers-reduced-motion` query.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## 2. Inventory of today's UI

### 2a. Colour

**Factory** (`cli/src/factory/dashboard/page.mjs:13-14`). Seven custom properties, light then dark:

| Token     | Light     | Dark      | Meaning on the page                                                                      |
| --------- | --------- | --------- | ---------------------------------------------------------------------------------------- |
| `--bg`    | `#fff`    | `#0d1117` | Page background                                                                          |
| `--fg`    | `#1b1f24` | `#e6edf3` | Text                                                                                     |
| `--muted` | `#59636e` | `#8b949e` | Secondary text, empty states, table headers, "n/a", "no run found"                       |
| `--line`  | `#d1d9e0` | `#30363d` | Table rules, section rules                                                               |
| `--warn`  | `#9a6700` | `#d29922` | Warnings, the stale banner, Kill switch off or unknown, "unread", a Daily cap that waits |
| `--bad`   | `#cf222e` | `#ff7b72` | "overdue" only (`.overdue`, bold)                                                        |
| `--ok`    | `#1a7f37` | `#3fb950` | Kill switch on, "A new Claim can start"                                                  |

Links have no rule, so they take the browser's default link colours. These values are close to, but not the same as, Primer's (section 4b): `--fg` `#1b1f24` against Primer's `#1f2328`, `--bad` `#cf222e` against `#d1242f`.

**Orchestrate** (`skills/orchestrate/pages/shared.css`):

| Token          | Light     | Dark      | Meaning                                                                          | Line       |
| -------------- | --------- | --------- | -------------------------------------------------------------------------------- | ---------- |
| `--bg`         | `#f6f6f3` | `#131416` | Page background                                                                  | 8, 25, 40  |
| `--panel`      | `#fff`    | `#1c1d20` | Panels, cards, KPI tiles, header, drawer                                         | 9, 26, 41  |
| `--ink`        | `#1b1c1e` | `#e8e8e5` | Text                                                                             | 10, 27, 42 |
| `--muted`      | `#646770` | `#9b9da4` | Secondary text, `h3`, table headers                                              | 11, 28, 43 |
| `--line`       | `#e1e1dc` | `#2d2f33` | Borders and rules                                                                | 12, 29, 44 |
| `--soft`       | `#f0f0ec` | `#25272b` | Inset fills: code, kanban columns, tags, state chips, bar tracks, timeline lanes | 13, 30, 45 |
| `--hover`      | `#eceef7` | `#262a38` | Defined, never used                                                              | 14, 31, 46 |
| `--accent`     | `#3b5bdb` | `#7b93ff` | Links, the active tab, the callout's edge                                        | 15, 32, 47 |
| `--grey`       | `#8a9099` | (none)    | State chips' text, grey chart marks; **no dark value**                           | 16         |
| `--warn-bg`    | `#fff0e6` | `#3a2414` | Warning boxes, the "avoidable" tag, the Needs-you banner                         | 17, 33, 48 |
| `--warn-ink`   | `#b4410a` | `#ffa66b` | Same                                                                             | 18, 34, 49 |
| `--banner-bg`  | `#fff3bf` | `#3a3110` | The top banner and the stale warning                                             | 19, 35, 50 |
| `--banner-ink` | `#5c4400` | `#ffd84d` | Same                                                                             | 20, 36, 51 |
| `--mono`       | stack     | -         | Monospace font, not a colour                                                     | 21         |

Hard-coded colours outside the tokens:

- `pre.log` is always `#0f1115` on `#d6d9df`, in both modes (`shared.css:410-420`).
- The drawer's shadow is `rgba(0,0,0,.18)` (`shared.css:677`).
- The board's favicon uses the light `--warn-ink` `#b4410a` when something waits, else the light `--accent` `#3b5bdb`, with white text, in both modes (`board.mjs:603-606`).
- The theme toggle decides the current mode by comparing `--bg` with the literal `#131416` (`shell.mjs:79`). **Changing the dark page background breaks the toggle.**

**Causes** (`shared.css:55-84`): ten categorical colours, one per cause, set as `--cause` by a `.c-<cause>` class. They have no dark values.

| Cause                | Colour    |
| -------------------- | --------- |
| `by-design`          | `#5c7cfa` |
| `teammate-blocker`   | `#7048e8` |
| `human-choice`       | `#1c7ed6` |
| `harness-limit`      | `#f76707` |
| `permission-refusal` | `#e03131` |
| `missing-config`     | `#e8b100` |
| `spec-gap`           | `#0ca678` |
| `skill-bug`          | `#ae3ec9` |
| `tool-missing`       | `#15aabf` |
| `other`              | `#d6336c` |

The demo index (`scripts/dashboard-demo.mjs`) is a third, minimal style: `color-scheme: light dark`, a `#8884` rule and `opacity: .75` for muted text. It is a developer page, not a dashboard, and is left out of the standard.

### 2b. Contrast of today's colours (calculated)

Text needs 4.5:1, and non-text parts a component or a chart needs need 3:1 (section 4d). Failures are in bold.

| Pair                                                               | Light       | Dark        |
| ------------------------------------------------------------------ | ----------- | ----------- |
| Factory `--fg` on `--bg`                                           | 16.56       | 16.02       |
| Factory `--muted` on `--bg`                                        | 6.11        | 6.15        |
| Factory `--warn` on `--bg`                                         | 4.87        | 7.50        |
| Factory `--bad` on `--bg`                                          | 5.36        | 7.51        |
| Factory `--ok` on `--bg`                                           | 5.08        | 7.45        |
| Orchestrate `--ink` on `--panel`                                   | 17.05       | 13.73       |
| Orchestrate `--muted` on `--soft` (tab counts, tags)               | 4.95        | 5.52        |
| Orchestrate `--accent` on `--panel` (links)                        | 5.67        | 5.99        |
| Orchestrate `--grey` on `--soft`: **the text of every state chip** | **2.81**    | 4.65        |
| Orchestrate `--grey` on `--soft`: grey timeline marks (non-text)   | **2.81**    | 4.65        |
| Orchestrate `--warn-ink` on `--warn-bg`                            | 5.10        | 7.57        |
| Orchestrate `--banner-ink` on `--banner-bg`                        | 8.25        | 9.33        |
| `pre.log` text                                                     | 13.36       | 13.36       |
| Borders `--line`/`--line` on their surface (non-text)              | 1.43 / 1.31 | 1.55 / 1.26 |

Borders under 3:1 are not a failure where the border is decorative, and they are decorative on both families' tables and panels. They are a failure only where a border alone marks a control or its state: the theme button, the Copy and Download buttons and the `<select>`s have only a `--line` border (`shared.css:167-175,300-308,424-434`).

Cause colours as swatches and chart marks, against the light panel `#fff`, the light lane `--soft` `#f0f0ec`, the dark panel `#1c1d20` and the dark lane `#25272b`:

| Cause                | Light panel | Light lane | Dark panel | Dark lane |
| -------------------- | ----------- | ---------- | ---------- | --------- |
| `by-design`          | 3.67        | 3.21       | 4.59       | 4.07      |
| `teammate-blocker`   | 5.55        | 4.86       | 3.03       | **2.69**  |
| `human-choice`       | 4.20        | 3.67       | 4.02       | 3.57      |
| `harness-limit`      | 3.04        | **2.66**   | 5.54       | 4.91      |
| `permission-refusal` | 4.51        | 3.95       | 3.73       | 3.31      |
| `missing-config`     | **1.96**    | **1.71**   | 8.60       | 7.64      |
| `spec-gap`           | 3.12        | **2.73**   | 5.41       | 4.80      |
| `skill-bug`          | 4.85        | 4.24       | 3.48       | 3.09      |
| `tool-missing`       | **2.79**    | **2.44**   | 6.05       | 5.37      |
| `other`              | 4.62        | 4.04       | 3.65       | 3.24      |

A swatch inside a chip that also names the cause is arguably exempt, since the information is in text (section 4d). The stacked-bar segments (`dashboard.mjs:845`) and the timeline dots (`dashboard.mjs:412`) carry the cause only in a `<title>` tooltip and a legend, so they need 3:1. The `wait` band is drawn at `opacity: .3` (`shared.css:461-464`), well under 3:1 by design.

### 2c. Type

| Element         | Factory (`page.mjs`)         | Orchestrate (`shared.css`)                                                                                |
| --------------- | ---------------------------- | --------------------------------------------------------------------------------------------------------- |
| Sans stack      | `system-ui, sans-serif` (15) | `system-ui, -apple-system, "Segoe UI", sans-serif` (93-97); charts `11px system-ui, sans-serif` (515-517) |
| Mono stack      | none (SHAs are body text)    | `ui-monospace, SFMono-Regular, Menlo, monospace` (21)                                                     |
| Body            | 14px / 1.45 (15)             | 14px / 1.5 (94)                                                                                           |
| `h1`            | 1.25rem = 20px (16)          | 22px (106-109)                                                                                            |
| `h2`            | 1.05rem = 16.8px (16)        | 16px (110-113); 13px in a kanban column (598-601)                                                         |
| `h3`            | .95rem = 15.2px (16)         | 12px, uppercase, 0.05em tracking, muted (114-120); 13px in the drawer (692-695)                           |
| Table cells     | 14px, inherited              | 13px (276)                                                                                                |
| Table headers   | 14px, weight 600, muted (19) | 12px, weight 500, muted (279-284)                                                                         |
| Small text      | none                         | 12px `.small` (207-209), 11px tags, tab counts, chart text                                                |
| Big numbers     | none                         | 22px tabular figures, KPI tiles (232-237)                                                                 |
| Lead sentence   | none                         | 15px `.sentence` (242-245)                                                                                |
| Numeric columns | left-aligned, proportional   | `.num`: right-aligned, `tabular-nums` (285-289)                                                           |

The Orchestrate stack has no Windows monospace face (no `Consolas`), so on Windows `ui-monospace` and the named Apple faces are skipped and the generic `monospace` decides. `ui-monospace` is supported by Safari only (section 4g).

### 2d. Spacing, borders, radii and elevation

- **Factory.** `rem`-based: cells `.3rem .6rem`, banner `.5rem .75rem`, page `1rem 16px 3rem`, section rule `border-top: 1px` (`page.mjs:15,18-20`). One radius, `6px` (`page.mjs:18`). No elevation.
- **Orchestrate.** Pixel-based, with no scale. Paddings in use: 1/5, 1/6, 1/8, 3/9, 3/10, 6/8, 6/10, 7/12, 8, 8/12, 8/16, 10/12, 10/16, 14, 14/16, 16/20, 18/22. Gaps: 2, 4/16, 5, 6, 8, 10, 12, 16. Radii: 3 (swatch, bar track), 4 (code, tag), 6 (buttons, cards, `select`, `.warn`, `.log`), 8 (kanban column, Needs-you, stale warning, `pre.log`, the callout's outer corners), 10 (panels, KPI tiles), 99 (chips, tab counts). Borders: 1px everywhere, 2px for the active tab (`shared.css:320`), 4px for the callout's edge (`shared.css:247`), dashed for a run-wait card (`shared.css:625-627`). One elevation, the drawer's shadow `-6px 0 24px rgba(0,0,0,.18)` (`shared.css:677`).

### 2e. Layout widths and breakpoints

- **Factory:** one column, `max-width: 70rem` (1,120px) (`page.mjs:15`). No breakpoint. Wide tables scroll inside `.table-wrap` (`page.mjs:19`), and every cell is `nowrap`.
- **Orchestrate:**
  - `.main` is `max-width: 1280px` (`shared.css:176-180`).
  - `@media (min-width: 900px)`: the header's build line wraps in its own box (`shared.css:161-166`).
  - `@media (max-width: 1100px)`: the board's side column (300px) drops under the kanban (`shared.css:575-585`).
  - The kanban is six columns of at least 150px and scrolls sideways below that (`shared.css:586-591`). In the browser at 476px wide the computed columns were six of 150px.
  - The drawer is `min(560px, 100vw)`, fixed to the right (`shared.css:667-680`).
  - KPI tiles: `repeat(auto-fill, minmax(130px, 1fr))` (`shared.css:220-225`).
  - Cells wrap and align to the top (`shared.css:271-278`); `.nowrap` opts out.

### 2f. Components and the states they draw

The fixtures (`scripts/fixtures/dashboard-demo/`) render every one of these; the demo index lists each scenario and what it shows.

| Component                 | Factory                                                                                                                                                      | Orchestrate                                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page header               | `h1` repository and a muted "Read at" line (`page.mjs:131`)                                                                                                  | `.top` bar: brand, nav links, Repository switcher, "Built … Rebuild: …", theme button (`shell.mjs:145-151`; `shared.css:140-175`)                                                                                                   |
| Page banner               | `.banner`: amber outline and text, rounded, inside the column (`page.mjs:18,128`)                                                                            | `.banner`: full-width yellow fill, bold, `role="note"` (`shell.mjs:145`; `shared.css:133-139`), e.g. "contains private prose"                                                                                                       |
| Stale state               | The banner "Stale: the last read failed (…). Showing the read of …" (`page.mjs:128`); the Analytics panel's own stale line in `--warn` text (`page.mjs:105`) | `.banner.stale-warning`, `role="alert"`, drawn at build and by the script (`board.mjs:638-646,765-766`; `shared.css:649-653`)                                                                                                       |
| Server stopped or failing | none (a failed read becomes the stale banner)                                                                                                                | `.banner.server-stopped` and `.server-trouble`, `role="alert"`, hidden until needed (`board.mjs:716-717`)                                                                                                                           |
| Loading or reading        | "Reading the tracker..." muted line (`page.mjs:129`)                                                                                                         | none: pages are built whole                                                                                                                                                                                                         |
| Warning line              | `.warn`: amber text, no box (`page.mjs:17,132`)                                                                                                              | `.warn`: orange filled box (`shared.css:213-219`; `dashboard.mjs:914`)                                                                                                                                                              |
| Section                   | `section` with a top rule and `h2` (`page.mjs:20,134`)                                                                                                       | `.panel`: filled, bordered, radius 10 (`shared.css:197-203`)                                                                                                                                                                        |
| Table                     | `h()` table in `.table-wrap` (`page.mjs:31-33`)                                                                                                              | `table()` in `.scroll` (`dashboard.mjs:174-176`); filterable with `data-filterable` and `.filters` (`dashboard.mjs:513-516`; `shell.mjs:104-110`)                                                                                   |
| Empty state               | A muted sentence in place of the table, e.g. "No live Claim." (`page.mjs:33,47`)                                                                             | A muted sentence, e.g. "No review rounds in this run." (`dashboard.mjs:533`); a kanban column's muted small "Nothing here." (`board.mjs:749`); `.needs.none` "Nothing waits on you." (`board.mjs:488`; `shared.css:639-643`)        |
| Status word               | Coloured text: `.ok`, `.warn`, `.overdue` (`page.mjs:17`)                                                                                                    | `.state` grey pill (`dashboard.mjs:170`; `board.mjs:446`; `shared.css:372-381`)                                                                                                                                                     |
| Cause chip                | none                                                                                                                                                         | `.chip` pill with `.sw` swatch, label and `.tag` "avoidable"/"by design" (`dashboard.mjs:163-167`; `shared.css:341-370`)                                                                                                            |
| Ruling badge              | none                                                                                                                                                         | `.state.ruling`, a link (`board.mjs:452-453`; `shared.css:664-666`)                                                                                                                                                                 |
| KPI tile                  | none                                                                                                                                                         | `.kpis` / `.kpi` (`dashboard.mjs:338-345,719-726`; `shared.css:220-241`)                                                                                                                                                            |
| Bar chart                 | none                                                                                                                                                         | `.bar` with `.track` and `.fill`, cause-coloured or `.neutral` grey (`dashboard.mjs:355,765`; `shared.css:383-408,502-504`)                                                                                                         |
| SVG charts                | none                                                                                                                                                         | Line chart with a dash pattern per repository, stacked bars by cause (`dashboard.mjs:773-852`); timeline lanes (`dashboard.mjs:382-466`; `teammates.mjs:409-427`); sparkline (`teammates.mjs:121-130`); styles `shared.css:440-569` |
| Legend                    | none                                                                                                                                                         | `.legend` of cause chips (`dashboard.mjs:465`; `shared.css:491-496`)                                                                                                                                                                |
| Callout                   | none                                                                                                                                                         | `.callout`, accent edge (`dashboard.mjs:332`; `teammates.mjs:232`; `shared.css:246-252`)                                                                                                                                            |
| Definition list           | none (facts are sentences)                                                                                                                                   | `.dl` grid (`shared.css:253-265`)                                                                                                                                                                                                   |
| Tabs                      | none                                                                                                                                                         | `.tabs` / `.tab.on` with a count `.n` (`dashboard.mjs:292-304`; `shared.css:310-338`)                                                                                                                                               |
| Breadcrumbs               | none                                                                                                                                                         | `.crumbs` (`dashboard.mjs:312`; `shared.css:191-195`)                                                                                                                                                                               |
| Switcher, filters, range  | none                                                                                                                                                         | `<select>`s (`dashboard.mjs:1104`; `teammates.mjs:58`; `shared.css:300-308,499-501,548-554`)                                                                                                                                        |
| Theme toggle              | none                                                                                                                                                         | `#theme` button "◐" (`shell.mjs:150`)                                                                                                                                                                                               |
| Buttons                   | none                                                                                                                                                         | `.top button`, `.btn` Copy and Download (`dashboard.mjs:288`; `shared.css:167-175,424-434`); unstyled "Notify me" and drawer Copy (`board.mjs:715-716`)                                                                             |
| Log and code              | none                                                                                                                                                         | `pre.log` dark block, `.log`, `code` (`shared.css:121-131,410-423,696-705`)                                                                                                                                                         |
| Tree                      | none                                                                                                                                                         | `ul.tree` namespaces (`dashboard.mjs:856-890`; `shared.css:537-545`)                                                                                                                                                                |
| Kanban column and card    | none                                                                                                                                                         | `.kanban`, `.col` with count, `.card`, dashed `.card.run-wait` (`board.mjs:456-484,741-750`; `shared.css:586-627`)                                                                                                                  |
| Needs-you banner          | none                                                                                                                                                         | `.needs` list with chips and ages (`board.mjs:486-495`; `shared.css:631-648`)                                                                                                                                                       |
| Drawer                    | none                                                                                                                                                         | `.drawer` per card, opened by `#open=…`, closed by × or Escape (`board.mjs:498-500,624-633`; `shared.css:667-695`)                                                                                                                  |
| Event feed                | The pauses, refusals and escalations table (`page.mjs:95-98`)                                                                                                | `.events` list (`board.mjs:506-508`; `shared.css:654-663`)                                                                                                                                                                          |
| Timestamp                 | Raw ISO strings as text, e.g. "Claimed at" (`page.mjs:46`)                                                                                                   | Board: `<time>` `HH:MM:SSZ` (`board.mjs:442-443`) and a ticking relative age (`board.mjs:444-445,637`). Dashboard: raw ISO in `.nowrap` cells                                                                                       |
| Duration                  | `Intl` narrow seconds, e.g. "5,400s" (`page.mjs:100`)                                                                                                        | `1h 53m`, `5m 20s` (`dashboard.mjs:153-160`)                                                                                                                                                                                        |
| Numbers                   | `toLocaleString("en-US")`, percent with `Intl` (`page.mjs:99-101`)                                                                                           | Raw integers, `%` appended (`dashboard.mjs:723`)                                                                                                                                                                                    |
| External link             | Actions run link `target="_blank"`, feed "open" only for `github.com` (`page.mjs:40,97`)                                                                     | Shared Board and issue links (`board.mjs:590-600`)                                                                                                                                                                                  |
| Favicon and title count   | none                                                                                                                                                         | Favicon with the count of waits, title "(n) Run …" (`board.mjs:603-606,763`)                                                                                                                                                        |

### 2g. Every status the pages show, as they word it

- **Factory** (from `busy`, `cap-reached`, `degraded-*`, `quiet` and `server-*` fixtures):
  - Claims: fresh, `overdue`.
  - Actions run: `queued`, `in_progress`, `completed (success)`, `completed (failure)`, `no run found`, `unread`, `n/a`.
  - Stage check: pending, `pending since unknown`, overdue.
  - Engine lease: held, none, login unknown.
  - Kill switch: on, off, unknown.
  - Daily cap answer: `fits`, `does-not-fit`, `spent`, `unreadable`, `blocked` (`cli/src/factory/sweep/sweep-core.mjs:428-467`), no cap configured.
  - Feed kinds: `paused`, `released-paused`, `refused`, `stopped`, `decision-request`, `budget-notice`, `gate-trip` (`docs/factory/dashboard.md`).
  - Page: reading, stale with a last read, stale with no read; Analytics stale or not read.
- **Past-runs dashboard** (`.state` pills in `dashboard.html`): `merged`, `partly-merged`, `abandoned`, `landed`, `sent-back`, `qa-pass`, `qa-fail`, `analysis-delivered`, `review-delivered`, `pass`, `fail`, `success`, `failure`, `error`, `pending`, `open`, `waiting`, plus "not uploaded".
- **Board** (`.state` pills across the boards): `planned`, `parked`, `running`, `sent back`, `waiting`, `stalled`, `crashed`, `reported`, `verified`, `passed`, `failed`, `void`, `awaiting ruling review`, `ready to merge`, `landed`, `analysed`, `reviewed`, `dropped`, `merged`; Rulings `unreviewed`, `upheld`, `overturned`, `needs re-review`; the run: stale, server stopped, server trouble.

## 3. Where the two families differ or contradict each other

This is the main input for the designer. Each line names both sides.

1. **What colour means.** Factory colours _states_: green for good, amber for a warning, red for overdue (`page.mjs:17`). Orchestrate says colour means _cause_ and nothing else, and draws every state grey (`shared.css:1-6`). Yet Orchestrate itself colours "needs attention" orange (`.warn`, `.needs`, `.tag.avoid`, the favicon) and stale yellow (`.banner`), so its own rule already has exceptions.
2. **Same meaning, different hue.** "Warning" is amber `#9a6700` in Factory and orange `#b4410a` in Orchestrate. "Stale" is an amber outline in Factory and a yellow fill in Orchestrate.
3. **Same name, different look.** `.warn` is coloured text in Factory and a filled box in Orchestrate. `.banner` is an outlined, rounded box inside the column in Factory and a full-width filled strip in Orchestrate. `--muted` is `#59636e` against `#646770`; `--fg` against `--ink` for text; `--bg` is the only background in Factory but the page backdrop behind `--panel` in Orchestrate.
4. **Cause colours collide with status hues.** `permission-refusal` is red, `harness-limit` orange, `missing-config` yellow, `spec-gap` green. If states gain colour (item 1), a red cause chip and a red "failed" pill would mean different things.
5. **Dark-mode handling.**
   - Factory sets `color-scheme: light dark` (`page.mjs:13`), so form controls and scrollbars follow. Orchestrate sets no `color-scheme`; the browser reported `colorScheme: normal` both before and after the toggle. So in dark mode its scrollbars and the unstyled board buttons keep light system styling (MDN, section 4c).
   - Only Orchestrate has a manual toggle. Its dark values are written twice (`shared.css:23-38` and `39-52`), so they can drift.
   - The toggle finds the mode by comparing `--bg` to the literal `#131416` (`shell.mjs:79`).
   - `--grey` and all ten cause colours have no dark value.
   - `pre.log` is dark in both modes, and the favicon uses light colours in both modes.
6. **Units and scale.** Factory sizes in `rem` and `em`; Orchestrate in `px`. Heading sizes differ (`h1` 20 vs 22, `h3` 15.2 vs 12 uppercase). Table text is 14 vs 13; header weight 600 vs 500; cell padding about 4×8 vs 6×8.
7. **Tables.** Factory: every cell `nowrap`, numbers left-aligned with proportional figures, `section` rules only. Orchestrate: cells wrap, top-aligned, `.num` right-aligned with tabular figures, filterable rows.
8. **Width.** 1,120px against 1,280px; Factory has no breakpoint.
9. **Fonts.** Factory has no monospace face, so a 7-character SHA is set in the body face. Orchestrate's stack differs from Factory's (`-apple-system`, `"Segoe UI"`), and its chart text names its own stack.
10. **Formats.** Durations: "5,400s" against "1h 30m". Timestamps: raw ISO everywhere, except the board's `HH:MM:SSZ` and ticking ages. Numbers: grouped in Factory, raw in Orchestrate.
11. **One state, many words.** A failure is `fail`, `failure`, `failed`, `qa-fail` or `completed (failure)`. Hyphenated record words on the dashboard (`sent-back`, `analysis-delivered`) become spaced or renamed on the board (`sent back`, `analysed`).
12. **Accessibility roles.** The Orchestrate stale and server banners are `role="alert"`, and its top banner `role="note"`. The Factory stale banner has no role.
13. **Refresh.** Factory redraws the whole root on each pushed state (`page.mjs:124-125`), so scroll position within the DOM may hold but focus and text selection are lost. The board file reloads the page and restores the scroll itself (`board.mjs:650-657`). Neither offers a pause.
14. **Dead or shadowed CSS.** `--hover` is never used. `.log` (`shared.css:696-705`) is overridden by the more specific `pre.log` for every `<pre class="log">`, so its background and height never apply. `.wait` is a margin on a card and a fill on the timeline. `.wait-how`, `.links`, `.side`, `.rulings`, `.waits`, `.parked-on` and `.age` are classes with no rule.

## 4. External patterns (findings)

### 4a. Design tokens

- **Primer primitives.** Tokens ship as CSS custom properties named `category-variant`, such as `--fgColor-default` ([Primer primitives](https://primer.style/product/primitives)). Sizes and type are split into `base/` and `functional/` folders, while colours exist only as functional, themed tokens in `functional/themes/` ([primer/primitives](https://github.com/primer/primitives)). Nine themes ship: `light`, `light_high_contrast`, `light_colorblind`, `light_tritanopia`, `dark`, `dark_dimmed`, `dark_high_contrast`, `dark_colorblind`, `dark_tritanopia`. The page does not define "base" and "functional" in words.
- **The W3C Design Tokens Community Group format.** [Design Tokens Format Module 2025.10](https://www.designtokens.org/tr/2025.10/format/) is a Final Community Group Report of 28 October 2025, announced as its "first stable version" ([W3C announcement](https://www.w3.org/community/design-tokens/2025/10/28/design-tokens-specification-reaches-first-stable-version/)). It is not a W3C Standard.
  - A token is an object with a `$value`. `$type` (for example `color`, `dimension`, `fontFamily`, `duration`, `shadow`) may be inherited from the group, and tools must not guess it from the value. `$description` is optional.
  - An alias is written `"{group.token}"` and must not be circular. Groups are objects without `$value`. Names must not start with `$` or contain `{`, `}` or `.`.
  - The status of its companion Resolver and Color modules is **UNCONFIRMED**.

### 4b. Semantic colour roles and status colours

- **Primer** ([colour overview](https://primer.style/foundations/color/overview)):
  - accent is links, selection, focus and neutral information;
  - success is positive states;
  - attention is warnings _and_ active processes such as queued pull requests or running tests;
  - danger is errors;
  - open, closed and done are task and pull-request states, so done (purple) is "merged";
  - `severe` and `neutral` exist as tokens without a row in that table.

  Values from `@primer/primitives` 11.10.0, light then dark:

  | Token                 | Light                                | Dark                                  |
  | --------------------- | ------------------------------------ | ------------------------------------- |
  | `fgColor-default`     | `#1f2328`                            | `#f0f6fc`                             |
  | `fgColor-muted`       | `#59636e`                            | `#9198a1`                             |
  | `fgColor-accent`      | `#0969da`                            | `#4493f8`                             |
  | `fgColor-success`     | `#1a7f37`                            | `#3fb950`                             |
  | `fgColor-attention`   | `#9a6700`                            | `#d29922`                             |
  | `fgColor-severe`      | `#bc4c00`                            | `#db6d28`                             |
  | `fgColor-danger`      | `#d1242f`                            | `#f85149`                             |
  | `fgColor-done`        | `#8250df`                            | `#ab7df8`                             |
  | `bgColor-default`     | `#ffffff`                            | `#0d1117`                             |
  | `bgColor-muted`       | `#f6f8fa`                            | `#151b23`                             |
  | `bgColor-*-muted`     | opaque tints, e.g. success `#dafbe1` | translucent, e.g. success `#2ea04326` |
  | `borderColor-default` | `#d1d9e0`                            | `#3d444d`                             |

  `fgColor-open` is an alias of success and `fgColor-closed` of danger.

- **Carbon.**
  - Status tokens ([colour tokens](https://carbondesignsystem.com/elements/color/tokens/)): `$support-error` `#da1e28`, `$support-success` `#24a148`, `$support-warning` `#f1c21b`, `$support-info` `#0043ce`, and caution major `#ff832b`, minor `#f1c21b` and undefined `#8a3ffc`. Their values in each theme are **UNCONFIRMED**.
  - The [status indicator pattern](https://carbondesignsystem.com/patterns/status-indicator-pattern/) combines symbol, shape, colour and text, asks for at least three of them, and requires the status to survive greyscale. Status colours need 3:1 against each other and the background.
  - Its colour meanings: red error, orange serious warning, yellow warning, green success, blue information or _in progress_, purple outlier or undefined, grey draft or _not started_.
- **Atlassian.**
  - [Colour roles](https://atlassian.design/foundations/color): neutral, brand, information (also "in progress"), success, warning, danger, discovery (something new) and accent (no meaning). Tokens are named `color.<property>.<role>.<emphasis>.<state>` and resolve per theme. Its contrast advice is 4.5:1 for text and 3:1 for essential UI and large text. Its hex values are **UNCONFIRMED**.
  - The [Lozenge](https://atlassian.design/components/lozenge/code) keeps legacy appearances (`default`, `inprogress`, `moved`, `new`, `removed`, `success`) and the newer semantic ones. Its [examples](https://atlassian.design/components/lozenge/examples) map neutral to draft, success to completed, warning to at risk, danger to blocked or failed, information to in progress, and discovery to new.
- **Statuspage** ([components](https://support.atlassian.com/statuspage/docs/what-is-a-component/), [top-level status](https://support.atlassian.com/statuspage/docs/top-level-status-and-incident-impact-calculations/)): five component statuses (Operational, Under maintenance, Degraded performance, Partial outage, Major outage) roll up into one headline such as "All Systems Operational". The pages give no colours. The API's snake-case enum names are **UNCONFIRMED**.

What the three agree on: **blue is "in progress" or information, amber or yellow is warning, red is error, green is success, grey is neutral or not started**, and Primer alone has purple for done or merged. None of them has a "stale" or "overdue" role; Primer's attention covers active and warning states together.

### 4c. Dark mode

- [`prefers-color-scheme`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-color-scheme) takes `light` or `dark`. "No preference" reads as `light`. Baseline since January 2020.
- [`color-scheme`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/color-scheme) tells the browser which schemes an element can be drawn in. It changes the canvas, scrollbars, form controls and spellcheck UI, not the page's own colours. Baseline since January 2022.
- MDN also recommends [`<meta name="color-scheme" content="light dark">`](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/meta/name/color-scheme), so the browser knows before the CSS loads.
- [`light-dark()`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/color_value/light-dark) returns its first colour in light and its second in dark. It works only where `color-scheme` allows both. Setting `color-scheme: dark` on an element forces dark for its subtree. Baseline widely available since May 2024.
- **A manual toggle.** Primer's shipped CSS combines both routes: `data-color-mode="light|dark|auto"` with `data-light-theme` and `data-dark-theme`, where `auto` defers to `prefers-color-scheme` ([Primer primitives](https://primer.style/product/primitives); [light.css](https://cdn.jsdelivr.net/npm/@primer/primitives/dist/css/functional/themes/light.css)). A toggle example on the MDN pages themselves is **UNCONFIRMED** (only the first part of each page was read). The building block MDN documents is overriding `color-scheme` on `:root`.

### 4d. Accessible contrast and colour

All from [WCAG 2.2](https://www.w3.org/TR/WCAG22/), a W3C Recommendation of 12 December 2024.

- [**1.4.3 Contrast (Minimum)**, AA](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html): 4.5:1 for text, 3:1 for large text (18pt, or 14pt bold, about 24px or 18.5px). Ratios are not rounded, so 4.499:1 fails. Disabled controls and decoration are exempt.
- [**1.4.11 Non-text Contrast**, AA](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html): 3:1 against adjacent colours for what identifies a component and its states, author-styled focus indicators included, and for graphical objects needed to understand the content (chart lines, bar segments, a status icon with no text). Not needed when the same information is in text.
- [**1.4.1 Use of Color**, A](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html): colour must not be the only visual means. Charts need patterns, labels or values. An error shown only by colour fails.
- [**2.2.2 Pause, Stop, Hide**, A](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide.html): auto-updating information that starts by itself and sits beside other content needs a way to pause, stop or hide it, or to set its frequency, unless the updating is essential. There is no five-second exemption for auto-updating content. **This applies to the board and the live Factory page.** Whether a live status board's updating counts as "essential" is a judgment the text leaves open.
- [**2.3.3 Animation from Interactions**, AAA](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions.html): motion an interaction triggers must be possible to turn off. Changes of colour or opacity alone are not motion. Technique C39 is `prefers-reduced-motion`.

### 4e. Data-viz palettes

- **Okabe and Ito (Colour Universal Design).** [The authors' page](https://jfly.uni-koeln.de/color/) names eight colours safe for common colour-vision deficiencies: black, orange, sky blue, bluish green, yellow, blue, vermilion and reddish purple. The palette is shown there as an image. **The widely quoted hex set `#E69F00 #56B4E9 #009E73 #F0E442 #0072B2 #D55E00 #CC79A7 #000000` is UNCONFIRMED** on a primary page. If those values are right, five of the seven colours fall under 3:1 on white by calculation: orange 2.25, sky blue 2.31, yellow 1.32, reddish purple 3.06 (just over), bluish green 3.42, vermilion 3.87, blue 5.19. So they need a darker light-mode variant or a mark outline to meet 1.4.11.
- **Carbon** ([colour palettes](https://carbondesignsystem.com/data-visualization/color-palettes/)):
  - Its categorical colours are used in a fixed order, chosen to maximise contrast between neighbours. The light sequence starts `#6929c4`, `#1192e8`, `#005d5d`, `#9f1853`, `#fa4d56`, `#570408`, `#198038`. The dark sequence is **UNCONFIRMED**.
  - Sequential palettes are single-hue, darkest for the largest value in light themes and lightest in dark themes.
  - Diverging palettes are red–cyan and purple–teal.
  - The alert palette (red, orange, yellow, green) is kept apart for status.
- **Primer** ships `--data-<hue>-color-emphasis` and `-muted` for 17 hues in each theme file. No data-viz guidance page was found. Its [colour considerations](https://primer.style/accessibility/design-guidance/color-considerations/) ask for direct labels or patterns on charts, and text or an icon with every status.
- **Atlassian** ([data-visualisation colour](https://atlassian.design/foundations/color/data-visualization-color)): `color.chart.categorical.1`–`.8` used in order (keep to five or six), plus `color.chart.success`, `warning`, `danger`, `information` and `discovery`. Chart colours meet 3:1 against surfaces but not against each other, so marks are separated by a gap or border and labelled beside the mark. Sequential and diverging palettes are not supported.

### 4f. Dense tables and operational dashboards

- **Carbon data table** ([style](https://carbondesignsystem.com/components/data-table/style/), [usage](https://carbondesignsystem.com/components/data-table/usage/), [accessibility](https://carbondesignsystem.com/components/data-table/accessibility/)):
  - row heights of 24, 32, 40 (default), 48 and 64px, with the header matching;
  - zebra rows on a layer-accent background;
  - skeleton rows rather than a spinner while loading;
  - `aria-sort` for the sort state.
  - Sticky headers, empty states and numeric alignment were not on the pages read: **UNCONFIRMED**.
- **Primer DataTable** ([DataTable](https://primer.style/product/components/data-table/)):
  - cell padding `condensed`, `normal` or `spacious`;
  - columns left-aligned by default, numbers right-aligned with `align: 'end'`;
  - a sortable table has a default sort;
  - a title, subtitle and actions above the table, linked by `aria-labelledby` and `aria-describedby`.
  - Its loading, empty and error states are **UNCONFIRMED** (that part of the page was cut off).
- **Status pages.** Statuspage's one headline over per-component rows (section 4b) is the same shape as the Factory banner over its panels, and the board's Needs-you banner over its columns.

### 4g. Type stacks without a web font

- [MDN `font-family`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/font-family) lists the generic families `system-ui`, `ui-sans-serif`, `ui-serif`, `ui-monospace` and `ui-rounded`. It says `system-ui` is for interface text, can render some scripts poorly (Latin in a Windows CJK system font, for example), and every list should end in a generic family.
- [browser-compat-data](https://raw.githubusercontent.com/mdn/browser-compat-data/main/css/properties/font-family.json): `ui-monospace` and the other `ui-*` names are supported in Safari 13.1 only, not in Chrome, Edge or Firefox. `system-ui` is in Chrome 56, Firefox 92 and Safari 11. So **`ui-monospace` must be followed by named fallbacks**.
- Primer's stacks (`@primer/primitives` 11.10.0, `functional/typography/typography.css`):
  - Monospace, "for code and tabular data": `ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, Liberation Mono, monospace`.
  - System: begins with the web font `"Mona Sans VF"`, then `-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif` and the emoji faces.
- [`font-variant-numeric: tabular-nums`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Properties/font-variant-numeric) gives digits of equal width; Baseline since January 2020. It only works if the font has the feature.

### 4h. Motion

- [`prefers-reduced-motion`](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-motion) takes `no-preference` or `reduce`; Baseline since January 2020. MDN advises reducing motion rather than removing it, with `matchMedia` for scripts.
- Primer ([motion and animation](https://primer.style/accessibility/design-guidance/motion-and-animation/)):
  - wrap animation in `@media (prefers-reduced-motion: no-preference)`;
  - minor animations end within five seconds;
  - longer motion needs a pause;
  - never convey information by animation alone.
- [Carbon's motion page](https://carbondesignsystem.com/elements/motion/overview/) gives duration tokens from 70ms (`fast-01`) to 700ms (`slow-02`) and asks for static alternatives to every transition.

## 5. Recommendation: a standard for Agent-kit's dashboards

### 5a. Principles

1. **One token set, two families.** Both families read the same custom properties and share one component vocabulary. Their layouts may differ, but their components may not.
2. **Meaning is never colour alone.** Every status has a word, and a shape or icon where it stands alone; every chart mark has a label, a pattern or a value in text (1.4.1; Carbon's status pattern).
3. **Status roles and categories are separate palettes.** Status roles colour text, pills and banners. Cause colours appear only as a swatch or mark next to the cause's name. This keeps Orchestrate's rule ("the swatch is the cause") while letting states carry meaning (see open question 1).
4. **Every pair is checked.** Each text and non-text pairing in the token file has a calculated ratio, and a test keeps it (section 5f).

### 5b. Proposed tokens

Names follow the DTCG grouping (`color.fg.default`) and become CSS custom properties by joining with `-` (`--color-fg-default`). Status and neutral colours start from Primer's verified values. The page and subtle backgrounds, the strong border, the severe and done tints, and the adjusted cause colours are this note's own, chosen by calculation.

**Surfaces and neutrals**

| Token                  | Light               | Dark                | Use                                                            |
| ---------------------- | ------------------- | ------------------- | -------------------------------------------------------------- |
| `color.bg.page`        | `#f6f8fa`           | `#0d1117`           | The page behind panels                                         |
| `color.bg.surface`     | `#ffffff`           | `#151b23`           | Panels, cards, tiles, header, drawer                           |
| `color.bg.subtle`      | `#f6f8fa`           | `#1a2029`           | Inset areas: kanban columns, tracks, lanes, code, logs         |
| `color.fg.default`     | `#1f2328`           | `#f0f6fc`           | Text                                                           |
| `color.fg.muted`       | `#59636e`           | `#9198a1`           | Secondary text, headers, empty states, neutral status          |
| `color.border.default` | `#d1d9e0`           | `#3d444d`           | Decorative rules and outlines                                  |
| `color.border.strong`  | `#818b98`           | `#656c76`           | Control outlines, neutral chart marks: 3:1 on every background |
| `color.focus`          | = `color.fg.accent` | = `color.fg.accent` | Focus outline                                                  |

**Status roles.** Each has a foreground (text, icons, outlines) and a muted background (pill and banner fills). Dark muted backgrounds are Primer's translucent tints (or the same alpha for severe and done) composited over `color.bg.surface`, so they are opaque and checkable.

| Role        | `fg` light | `fg` dark | `bg` light | `bg` dark |
| ----------- | ---------- | --------- | ---------- | --------- |
| `neutral`   | `#59636e`  | `#9198a1` | `#eff2f5`  | `#212830` |
| `accent`    | `#0969da`  | `#4493f8` | `#ddf4ff`  | `#192639` |
| `success`   | `#1a7f37`  | `#3fb950` | `#dafbe1`  | `#192f28` |
| `attention` | `#9a6700`  | `#d29922` | `#fff8c5`  | `#2e2a1f` |
| `severe`    | `#bc4c00`  | `#db6d28` | `#fff1e5`  | `#292324` |
| `danger`    | `#d1242f`  | `#f85149` | `#ffebe9`  | `#2c2127` |
| `done`      | `#8250df`  | `#ab7df8` | `#fbefff`  | `#242539` |

Calculated contrast of each role's `fg`, light then dark:

| Role        | On page     | On surface  | On subtle   | On its own `bg` |
| ----------- | ----------- | ----------- | ----------- | --------------- |
| `neutral`   | 5.74 / 6.50 | 6.11 / 5.94 | 5.74 / 5.62 | 5.44 / 5.11     |
| `accent`    | 4.88 / 6.11 | 5.19 / 5.59 | 4.88 / 5.28 | 4.56 / 4.92     |
| `success`   | 4.77 / 7.45 | 5.08 / 6.82 | 4.77 / 6.45 | 4.56 / 5.59     |
| `attention` | 4.57 / 7.50 | 4.87 / 6.86 | 4.57 / 6.49 | 4.52 / 5.67     |
| `severe`    | 4.73 / 5.61 | 5.03 / 5.14 | 4.73 / 4.86 | 4.55 / 4.58     |
| `danger`    | 4.93 / 5.65 | 5.24 / 5.16 | 4.93 / 4.88 | 4.57 / 4.63     |
| `done`      | 4.74 / 6.33 | 5.05 / 5.79 | 4.74 / 5.47 | 4.54 / 5.02     |

`color.fg.default` is 13.05:1 or more on every one of these backgrounds. White text on the light severe, accent and danger foregrounds (for a solid badge or the favicon) is 5.03, 5.19 and 5.24.

Several light ratios sit only just above 4.5:1 (attention 4.52 on its own tint). They pass, with no margin. Two candidate values were rejected by the same check: a dark subtle of `#212830` gives severe 4.42 and danger 4.44, and a light subtle of `#eff2f5` gives attention 4.33. `color.bg.subtle` must therefore stay where it is unless the status colours change with it.

`color.border.strong` is 3.45 / 3.24 / 3.24:1 on the light surface, page and subtle, and 3.26 / 3.57 / 3.09:1 on the dark ones.

**Cause colours** (categorical). Today's hue, moved in lightness only where needed so that each mark has at least 3.1:1 on both `surface` and `subtle` in its mode:

| Token                            | Today     | Light     | Light: surface / subtle | Dark      | Dark: surface / subtle |
| -------------------------------- | --------- | --------- | ----------------------- | --------- | ---------------------- |
| `color.cause.by-design`          | `#5c7cfa` | `#5c7cfa` | 3.67 / 3.45             | `#5c7cfa` | 4.71 / 4.46            |
| `color.cause.teammate-blocker`   | `#7048e8` | `#7048e8` | 5.55 / 5.22             | `#744de9` | 3.28 / 3.10            |
| `color.cause.human-choice`       | `#1c7ed6` | `#1c7ed6` | 4.20 / 3.94             | `#1c7ed6` | 4.13 / 3.90            |
| `color.cause.harness-limit`      | `#f76707` | `#eb6207` | 3.34 / 3.14             | `#f76707` | 5.69 / 5.38            |
| `color.cause.permission-refusal` | `#e03131` | `#e03131` | 4.51 / 4.24             | `#e03131` | 3.84 / 3.63            |
| `color.cause.missing-config`     | `#e8b100` | `#b08600` | 3.36 / 3.15             | `#e8b100` | 8.84 / 8.36            |
| `color.cause.spec-gap`           | `#0ca678` | `#0b9f73` | 3.38 / 3.17             | `#0ca678` | 5.56 / 5.26            |
| `color.cause.skill-bug`          | `#ae3ec9` | `#ae3ec9` | 4.85 / 4.55             | `#ae3ec9` | 3.57 / 3.38            |
| `color.cause.tool-missing`       | `#15aabf` | `#139aad` | 3.36 / 3.15             | `#15aabf` | 6.21 / 5.87            |
| `color.cause.other`              | `#d6336c` | `#d6336c` | 4.62 / 4.34             | `#d6336c` | 3.75 / 3.55            |

These meet 1.4.11 against the background. They do **not** guarantee that ten hues stay distinguishable from one another under colour-vision deficiency; no source read here offers ten such colours (Okabe and Ito name eight, including black; Atlassian advises five or six). The chip's label carries the meaning, and the charts already pair the colour with a legend and a `<title>`. Stacked segments should also get a 1px `color.bg.surface` gap between them, as Atlassian advises and the timeline already does (`shared.css:454-457`).

**Type**

| Token          | Value                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| `font.sans`    | `system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif` |
| `font.mono`    | `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace` (Primer's)   |
| `text.xs`      | 11px: chart text, counts                                                                              |
| `text.sm`      | 12px: table headers, chips, small notes, code                                                         |
| `text.md`      | 13px: table cells, dense lists, cards                                                                 |
| `text.base`    | 14px / 1.5: body                                                                                      |
| `text.lg`      | 16px: `h2`, panel titles                                                                              |
| `text.xl`      | 20px: `h1`                                                                                            |
| `text.display` | 22px, tabular figures: KPI values                                                                     |
| `weight.*`     | 400 regular, 600 strong; no 500 or 700                                                                |

Numbers in tables and tiles use `tabular-nums` and are right-aligned.

**Spacing, radii, borders and elevation**

| Token               | Value                                                                           |
| ------------------- | ------------------------------------------------------------------------------- |
| `space.0`–`space.8` | 0, 2, 4, 6, 8, 12, 16, 24, 32 px                                                |
| `radius.sm`         | 4px: code, tags, swatches, bar tracks                                           |
| `radius.md`         | 6px: buttons, selects, cards, banners, warning boxes                            |
| `radius.lg`         | 8px: panels, kanban columns, tiles                                              |
| `radius.pill`       | 999px: chips and status pills                                                   |
| `border.width`      | 1px; `border.width.emphasis` 2px (active tab, focus); 4px callout edge          |
| `shadow.overlay`    | the drawer only; the only elevation                                             |
| `layout.max`        | one value for both families (1,280px today in Orchestrate; open question 4)     |
| `layout.bp.wide`    | 1100px (side column beside the board)                                           |
| `layout.bp.medium`  | 900px (header wraps)                                                            |
| `table.row`         | Primer's `condensed` and `normal` densities map to 6×8 and 8×12 px cell padding |

CSS custom properties cannot be used inside a media query's condition, so breakpoints are documented constants that the test checks, not variables (**UNCONFIRMED** against MDN: not read in this session).

**Motion.** No motion tokens are needed today. If a transition is added, it sits inside `@media (prefers-reduced-motion: no-preference)`, lasts under 200ms (Carbon's `moderate-02` is 240ms), and carries no information of its own.

### 5c. One status vocabulary

Every status shown today, mapped to a role. A status pill is the role's `fg` on its `bg`, with the word. Where a status stands alone, without a word beside it (a favicon or a column count), it also gets a shape. Words are normalised for display only; the records keep their own spelling.

| Role        | Meaning                                    | Today's statuses                                                                                                                                                                                                                                                                                                                     |
| ----------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `neutral`   | Not started, no signal, intentionally idle | planned, parked (its cause chip carries the reason), void, dropped, abandoned, queued, no run found, n/a, no Engine lease, no Daily cap configured, nothing waits on you, not uploaded, reading                                                                                                                                      |
| `accent`    | In progress                                | running, sent back, in progress (`in_progress`), pending (Stage check, CI), reported, a fresh Claim                                                                                                                                                                                                                                  |
| `success`   | Good or passed                             | passed, `pass`, `success`, `qa-pass`, verified, ready to merge, landed, fits, Kill switch on, upheld, Engine lease held                                                                                                                                                                                                              |
| `done`      | Finished and merged                        | merged, analysed (`analysis-delivered`), reviewed (`review-delivered`)                                                                                                                                                                                                                                                               |
| `attention` | Needs a person, or is out of date          | waiting, awaiting ruling review, unreviewed, needs re-review, decision-request, paused, released-paused, budget-notice, does not fit, partly merged, Kill switch off, unknown or unread values, Engine login unknown, report warnings, **stale** (a page, a panel or a heartbeat), server stopped, Needs-you count over 0, open wait |
| `severe`    | Probably stuck: look now                   | **overdue** (Claim or Stage check), stalled, spent (the Daily cap), stopped, overturned                                                                                                                                                                                                                                              |
| `danger`    | Failed or blocked                          | failed, `fail`, `failure`, `qa-fail`, `error`, crashed, refused, gate-trip, blocked or unreadable Daily cap, a read that failed with no data yet, server trouble                                                                                                                                                                     |

Choices the designer or maintainer may revisit: overdue as `severe` rather than today's red (it says "probably dead", not "failed"); Kill switch off as `attention` (nothing moves, by a person's choice); stale as `attention` everywhere, including Factory's.

### 5d. Components the foundation must provide

Each component is named once and used by both families. Its states are the ones listed; "stale" and "error" are drawn by the page banner plus a per-panel note, not by each component.

| Component               | Variants and states                                                                                                                     | Replaces today                                         |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `page-header`           | title, read-at or built-at time, rebuild hint, nav, switcher, theme toggle (where the page has one)                                     | Factory `h1` + "Read at"; Orchestrate `.top`           |
| `banner`                | `attention` (stale, private prose), `danger` (failed, server trouble), `neutral` (note); with `role="alert"` or `role="status"` as fits | both `.banner`s, `.stale-warning`, `.server-*`         |
| `inline-note`           | `attention`, `danger`, `neutral`; one line inside a panel                                                                               | Factory `.warn` text; Orchestrate `.warn` box          |
| `panel`                 | default; with title, subtitle and count; empty; stale (a note at the top); not read yet                                                 | Factory `section`; Orchestrate `.panel`                |
| `data-table`            | condensed or normal; numeric columns right-aligned; wrap or nowrap per column; filterable; empty (one sentence); sticky header (open)   | both tables                                            |
| `empty-state`           | one muted sentence that says why it is empty and, where useful, what would fill it                                                      | the muted `p`s, "Nothing here.", `.needs.none`         |
| `loading`               | a muted line ("Reading the tracker…"); no spinner, no animation                                                                         | Factory reading line                                   |
| `status-pill`           | one per role (section 5c), with the word                                                                                                | Factory `.ok`/`.warn`/`.overdue`; Orchestrate `.state` |
| `cause-chip`            | one per cause; swatch, name and "avoidable"/"by design" tag                                                                             | `.chip`, `.sw`, `.tag`                                 |
| `badge`                 | count (tabs, columns, rulings); link badge (Ruling)                                                                                     | `.tab .n`, `.col h2 .n`, `.state.ruling`               |
| `stat-tile`             | value and label; "n/a"; a chip in place of a value                                                                                      | `.kpi`                                                 |
| `meter`                 | cause-coloured or neutral bar with label and value                                                                                      | `.bar`                                                 |
| `chart`                 | line (dash per series), stacked bar (gap between segments), timeline lanes, sparkline; legend; empty                                    | the SVG charts                                         |
| `tabs`                  | current, with count                                                                                                                     | `.tabs`                                                |
| `breadcrumbs`           | -                                                                                                                                       | `.crumbs`                                              |
| `select`                | switcher, filter, range                                                                                                                 | the `<select>`s                                        |
| `button`                | default; for local actions only (copy, download, theme, notify)                                                                         | `.btn`, `.top button`, unstyled board buttons          |
| `callout`               | accent edge                                                                                                                             | `.callout`                                             |
| `facts`                 | definition list                                                                                                                         | `.dl`                                                  |
| `code` and `log`        | inline code; log block (scrolls, follows the theme)                                                                                     | `code`, `pre.log`, `.log`                              |
| `timestamp`             | absolute (`<time datetime>`, one format) and relative age (ticks)                                                                       | raw ISO strings, `stamp()`, `since()`                  |
| `duration` and `number` | one formatter each, shared                                                                                                              | `secs()` and `duration()`; `num()` and raw integers    |
| `kanban`                | column with count; card (default, run-wait dashed); empty column                                                                        | `.kanban`, `.col`, `.card`                             |
| `needs-you`             | list with count; none                                                                                                                   | `.needs`                                               |
| `drawer`                | open, closed; close by × and Escape                                                                                                     | `.drawer`                                              |
| `event-feed`            | list of timestamped lines; empty                                                                                                        | `.events`, the Factory feed table                      |
| `tree`                  | nested list                                                                                                                             | `ul.tree`                                              |
| `link`                  | internal, external (`rel="noreferrer noopener"`)                                                                                        | both                                                   |
| `theme-toggle`          | follows the system, light, dark                                                                                                         | `#theme`                                               |
| `refresh-control`       | **new**: pause and resume live updates, with the time of the last update (2.2.2)                                                        | none                                                   |

### 5e. Delivery: how the standard ships

The constraint that decides this is that the published CLI cannot read the skill, and the Portable skill cannot read the CLI (section 1). Three options:

**Option A: one owned CSS file, copied byte for byte.** `skills/orchestrate/pages/theme.css` holds the tokens (both modes) and the shared components. `cli/src/factory/dashboard/theme.css` is a byte-identical copy. Each page reads its copy at import and inlines it, as `shell.mjs:15` already does. A contract test fails if the copies differ, as `scripts/qa-shared-files-contract.static.test.mjs` does for the QA skills.

- For: no build step and no generator; the repository already has the pattern and its ADR; both trees stay self-contained; the published CLI ships the copy under `src/`.
- Against: a change is made in one place and copied by hand (the test says so). Every page inlines every component's CSS, used or not, which adds about 10-15 KB to a Factory page that carries 1 KB of CSS today (an estimate from `shared.css`'s 12 KB, not a measurement).

**Option B: a DTCG token file and a generator.** `tokens.json` in the 2025.10 format is the source. A script writes the `:root` blocks into both CSS copies (and could write the token tables in the docs), and a test checks that regenerating changes nothing, as the generated-blocks contract does for docs.

- For: one machine-readable source that a designer's tools can read; contrast can be checked from it directly.
- Against: a generator, a format and a test to keep; the components' CSS still needs Option A's copy; the format is a Community Group report, not a Standard.

**Option C: the CLI renders the Orchestrate pages, or the reverse.** One renderer for both families.

- Rejected: it crosses the import boundary in section 1, which the live-dashboard research and the portability contract both rule out.

**Recommended: Option A now, written so that Option B can follow.**

- Keep the token block at the top of `theme.css` in one flat, commented list. A later generator can then own just that block.
- Define each colour once with `light-dark()`, with `:root { color-scheme: light dark }` and `:root[data-theme="light"|"dark"] { color-scheme: light|dark }`. This removes today's duplicated dark block, gives form controls and scrollbars the right scheme, and lets the toggle set one attribute without reading a colour. The cost is that browsers from before May 2024 get no colours from those declarations (MDN Baseline date). Agent-kit's readers run current desktop browsers, but that is an assumption, and open question 6 asks it.
- The Factory page keeps its own `PANELS` layout and adopts the shared components. The board and dashboard rename their classes to the shared names.

### 5f. Tests that keep the pages on the tokens

All run over the demo output, which already renders every state (`scripts/dashboard-demo-*.test.mjs`), so they need no browser:

1. **Copies match.** `cli/src/factory/dashboard/theme.css` equals `skills/orchestrate/pages/theme.css`, byte for byte.
2. **No stray colours.** Outside the token block, no page's `<style>` or `style=""` holds a hex, `rgb()`, `hsl()` or named colour. Allowed exceptions are listed: the favicon's `data:` SVG, which should then read its colours from the same token list in JavaScript.
3. **No undefined tokens.** Every `var(--x)` in a page is defined in the token block, and every token is used somewhere (this would have caught `--hover`).
4. **Contrast.** For a listed set of pairs (each role's `fg` on page, surface, subtle and its own `bg`; `fg.muted` on each background; each cause colour on surface and subtle; `border.strong` on each background), in both modes, the WCAG ratio is at least 4.5 for text and 3 for non-text. Computed in the test with the formula in this note.
5. **Self-contained.** No `<link rel="stylesheet">`, `<script src>`, `@import`, `@font-face` or `url(` other than `data:` in any page.
6. **Size budget.** Each page's inlined CSS stays under a set number of bytes, and each Factory and board page under a total (numbers to set: open question 7).
7. **Both modes have every token.** With `light-dark()`, this is "every colour token has two arguments". Without it, the light and dark blocks have the same set of names.
8. **The status vocabulary is closed.** Each status word a page renders is in the vocabulary map. This extends the drift check `checkVocabulary` already does for causes (`dashboard.mjs:137-145`).

## 6. Open questions

1. **Do states get colour on the Orchestrate pages?** The docs say states are grey (`docs/orchestrate.md:349`). This note recommends role-coloured status pills with words in both families, with cause colours kept to swatches. That changes a documented rule, and the docs, the Key page (`dashboard.mjs:661,683`) and `shared.css:1-6` would change with it.
2. **Overdue: `severe` or `danger`?** And stale: always `attention`, or `danger` once the data is very old?
3. **Ten causes in one palette.** Keep ten hues (labels carry the meaning), merge the causes into fewer colour groups (for example the six avoidable causes in one family), or adopt a colour-blind-safe set for the first five or six and patterns for the rest?
4. **One content width.** 1,120px or 1,280px for both families, and do Factory's wide tables wrap or scroll?
5. **Should the Factory page get the theme toggle?** Its live page is served from `127.0.0.1`, so its `localStorage` is a different origin from a `file://` page's. One saved choice cannot cover both (**UNCONFIRMED** how each browser scopes `localStorage` for `file://` pages).
6. **Browser floor.** Is `light-dark()` (Baseline May 2024) acceptable, or must the pages work in older browsers?
7. **Size budgets.** What limits: per page CSS, Factory page, board, past-runs dashboard? The dashboard's 558 KB comes from its pre-rendered routes, not from CSS.
8. **Pausing live updates.** Is a pause control required (2.2.2), or is the updating "essential" to a live board? Should a pause also hold the board's 15-second reload?
9. **The log block.** Keep it dark in both modes (a terminal look), or follow the theme?
10. **Dates.** One absolute format (ISO with `Z`, or local time with the zone) and when to show a relative age.
11. **Where the owned copy lives.** In the Orchestrate skill (as recommended), or in the CLI with the skill holding the copy?

## UNCONFIRMED

1. That pages must stay small is not a written rule or test in this repository; the sizes here are measured.
2. Carbon's status token values per theme (only one value per token was read), its dark categorical sequence, and whether its data table documents sticky headers, empty states and numeric alignment.
3. Atlassian's token hex values (the all-tokens page was truncated).
4. Statuspage's API enum names (`operational`, `under_maintenance`, `degraded_performance`, `partial_outage`, `major_outage`), seen only in a search snippet.
5. The Okabe–Ito hex values: the authors' page shows the palette as an image. The contrast ratios given for them assume the commonly quoted values.
6. Primer DataTable's loading, empty and error states (that part of the page did not load).
7. A manual-toggle example on MDN's `prefers-color-scheme` or `light-dark()` pages (only the first part of each page was read).
8. The status of the DTCG Resolver and Color modules at 2025.10.
9. That CSS custom properties cannot be used in a media query condition (not read from MDN in this session).
10. How browsers scope `localStorage` for `file://` pages, which decides whether one saved theme choice can be shared.
11. The dark-mode look of every page: the Browser pane renders local files in light mode only, so dark mode was read from the CSS and checked only through the manual toggle on one board.
12. The bytes Option A would add to a Factory page (an estimate from `shared.css`'s size).

## Sources not reached

- `https://jfly.iam.u-tokyo.ac.jp/color/`: DNS failure. The mirror at `jfly.uni-koeln.de` loaded, but without the values in text.
- `https://atlassian.design/foundations/color-new/color-roles`: HTTP 404.
- `https://atlassian.design/foundations/color-new/data-visualization-color` and `https://atlassian.design/components/lozenge`: no content returned.
- `https://atlassian.design/components/tokens/all-tokens`: truncated before any hex value.
- `https://primer.style/product/getting-started/theming`: a landing page with no theming content.
- `https://primer.style/product/components/data-table/`: the states section was cut off.
