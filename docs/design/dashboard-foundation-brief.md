# Design brief: the dashboard UI foundation

**For:** the designer (Claude Design in the Claude desktop app, or a person).
**From:** Agent-kit's maintainer.
**Date:** 2026-12-07.

**Attach with this brief.** It refers to these files, so attach all four:

1. The **design pack**, `dashboard-design-pack.zip`. It holds a screenshot of every current page and state, in light and dark, named as in section 4. It also has the pages as HTML files, which open in any browser. You do not need to run anything.
2. **`palette-options.html`**: four contrast-checked palettes drawn on the same sample. The maintainer picks one (section 6).
3. **`docs/research/dashboard-ui-theme.md`**: the research behind this brief. It holds the full inventory, the sources and the contrast workings.
4. This brief.

## 1. What we want

Agent-kit draws three dashboards today, built by two different code paths. They look unrelated to each other. Their spacing and layout are wrong in many places (section 5). And they are dull: flat walls of same-weight tables and grey pills with no hierarchy, which give no answer at a glance.

We want:

- **One visual foundation:** tokens for colour, type, spacing, shape and status.
- **One component set** built on that foundation.
- **The three pages redesigned** with it, so each answers its main question in the first screen.
- **A guide** for assembling the next dashboard from the same parts, instead of designing it again.

You may change layout, hierarchy, grouping, ordering and visual treatment freely. You must keep what each page shows (section 3) and the constraints (section 7).

## 2. Who reads these pages, and the question each must answer first

| Page                                | Reader                                                                                                                                                               | First-screen question                                                                      |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Factory dashboard**               | A maintainer running the Factory, the automation that plans, builds, reviews and merges issues. They glance at it many times a day, often in a corner of the screen. | Is anything stuck or failing right now, and can new work start under today's token budget? |
| **Orchestrate past-runs dashboard** | A developer or team lead reviewing past Orchestrate runs, where a "Chief of Staff" session hands issues to agent sessions.                                           | How are our runs going, and which human interruptions were avoidable, and why?             |
| **Orchestrate live run board**      | The developer during a run.                                                                                                                                          | What is waiting on me, and where is each piece of work?                                    |

All three are operational pages: dense and honest. An unknown value must look unknown, never like zero, and stale data must look stale. They must also be pleasant to live with all day.

## 3. What each page shows (content to keep)

The design pack's screenshots show all of this. The HTML files can be opened and clicked.

1. **Factory dashboard.** One page per repository. It is either served live, re-reading every 2 minutes, or written once as a file. It has five panels:
   - **What's running now:**
     - Claims (task, Stage, Attempt, engine, claimed and expires times, the Actions run status, overdue);
     - pending Stage checks;
     - the Orchestrate engine's Engine lease;
     - the Workflow engine's Kill switch.
   - **Specs:** each open spec parent with its sub-issues counted by state (queued, running, merged, closed, other).
   - **Today against the Daily cap,** for each engine:
     - tokens spent, reserved and the cap, and the cap's source;
     - whether a new Claim can start, as an answer for each Stage;
     - the reservations held. _(2026-12-14: the run ledger replaced this list, [#898](https://github.com/mnaimfaizy/agent-kit/issues/898).)_
   - **Recent pauses, refusals and escalations:** a feed with when, task, kind, reason and link.
   - **Analytics,** for each engine and over all tasks and each risk tier: merge rate, first pass, lead time (median and p90), escalations, reverts and tokens.

   Page states: a good read; reading for the first time; stale (the last read failed, so the last good one is shown); a failed first read.

2. **Orchestrate past-runs dashboard.** One file with in-page routes:
   - All repositories: KPI tiles, the avoidable trend, repositories over time, People, Recent runs, Namespaces.
   - A repository page.
   - A Spec page: lanes across teammates.
   - A Person page.
   - A run page with tabs: Summary, Timeline, Delegations, Human steps, Reviews & CI, Log, Record.
   - A Delegation page and a step page.
   - A Key page.
   - Variants: a `.local` file with a privacy banner, and an empty dashboard.
3. **Orchestrate live run board.** One file per run, reloaded every 15 seconds:
   - a "Needs you" list;
   - a six-column kanban (Planned, Needs you, Running, Checking, Landed, Merged) of Delegation cards;
   - a drawer per card;
   - Recent Run Events;
   - Rulings.

   Page states: fresh, stale heartbeat, no heartbeat, team run, closed run.

## 4. How to lay out the design file

Lay the file out as you would a Figma file: **one page per topic**, each artboard **named exactly** by the scheme below, with a **title and a short description** on the canvas above it. The description says what state it shows and why.

**Artboard name:** `<page>.<nn> <Subject> · <State> · <Mode> · <Width>`

For example: `30.01 Factory · Busy · Light · 1440`, or `20.03 Status pill · All roles · Dark · —`. Mode is Light or Dark. Width is 1440, 1024 or 390, or "—" for a component.

**Pages and their artboards:**

| Page                                      | Artboards                                                                                                                                                                                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **00 Cover**                              | 00.01 Cover: title, version, date, the chosen palette, links to the pages                                                                                                                                                                                     |
| **01 Before**                             | The current screenshots from the pack, grouped and named as in the pack, with one red-pen note on each problem from section 5. This is the "why" page.                                                                                                        |
| **10 Foundations · Colour**               | 10.01 Surfaces & text · Light; 10.02 Surfaces & text · Dark; 10.03 Status roles (fg, bg, pill) · Light and Dark; 10.04 Chart & cause colours · Light and Dark; 10.05 Contrast table (every pair, ratio, pass or fail)                                         |
| **11 Foundations · Type**                 | 11.01 Type scale (each size with its use); 11.02 Numbers & mono (tabular figures, IDs, SHAs, durations, timestamps)                                                                                                                                           |
| **12 Foundations · Space, shape, layout** | 12.01 Spacing scale; 12.02 Radii, borders & the one shadow; 12.03 Page grid at 1440, 1024 and 390 (columns, gutters, content width, panel rhythm); 12.04 Density: condensed and normal table rows                                                             |
| **13 Foundations · Status & motion**      | 13.01 Status vocabulary: every status word mapped to its role, with its shape or icon; 13.02 Stale, unknown and failed: how each looks at page, panel and value level; 13.03 Motion & refresh (reduced-motion and pause)                                      |
| **20 Components · Feedback**              | banner, inline-note, status-pill, empty-state, loading, refresh-control. One artboard per component, showing every state, in Light and Dark.                                                                                                                  |
| **21 Components · Data display**          | data-table (condensed, normal, numeric, wrap, filterable, empty, long titles, overflow), stat-tile, meter, chart set (line, stacked bar, timeline lanes, sparkline, legend, empty), facts, timestamp, duration and number formats                             |
| **22 Components · Navigation & controls** | page-header (Factory and Orchestrate variants), tabs, breadcrumbs, select, button, link, theme-toggle                                                                                                                                                         |
| **23 Components · Orchestrate**           | cause-chip (all ten causes), badge, kanban column and card (every card kind, plus overflow), needs-you, drawer, event-feed, tree, code and log                                                                                                                |
| **30 Factory dashboard**                  | 30.01 Busy; 30.02 Quiet; 30.03 Cap reached; 30.04 Degraded reads; 30.05 Degraded budget; 30.06 Server stale; 30.07 First read failed; 30.08 Reading. Each in Light and Dark at 1440. Also 30.09 Busy at 1024 and at 390.                                      |
| **31 Past-runs dashboard**                | 31.01 All repositories; 31.02 Repository; 31.03 Spec; 31.04 Person; 31.05 Run · Summary; 31.06 Run · Delegations; 31.07 Delegation; 31.08 Key; 31.09 Empty; 31.10 Local (privacy banner). Each in Light and Dark at 1440. Also 31.11 All repositories at 390. |
| **32 Run board**                          | 32.01 Live · Fresh; 32.02 Drawer open; 32.03 Stale heartbeat; 32.04 No heartbeat; 32.05 Team run; 32.06 Closed. Each in Light and Dark at 1440. Also 32.07 Live at 1024 and at 390.                                                                           |
| **40 Patterns · A new dashboard**         | 40.01 Anatomy of a dashboard page (header, summary strip, panels, feed); 40.02 Do and don't (colour alone, a web font, a write control, zero for unknown); 40.03 A worked example: a minimal "Security audit runs" page built from the components             |
| **90 Hand-off**                           | 90.01 Token list (CSS custom-property names and values, light and dark); 90.02 Component class names and their parts; 90.03 Redlines for the three pages (spacing and sizes)                                                                                  |

**The design pack's screenshots** use the same groups:

- `1-factory/01-busy` … `08-server-reading`, and `90-busy-narrow-390`;
- `2-past-runs/01-all-repositories` … `14-empty`, and `90-…-narrow-390`;
- `3-run-board/01-live-fresh-autonomous` … `08-gitlab-team-run`, and `90-live-narrow-390`.

Each comes in `--light` and `--dark`. Use them for page 01 and as the content of pages 30 to 32. They show real wording from the product's own fixtures, and all names in them are made up.

## 5. What is wrong today (design these away)

### Across all pages

1. **No hierarchy.**
   - Headings barely differ from body text, and everything uses the same weight.
   - Panels are flat tables separated by hairlines (Factory) or identical white boxes (Orchestrate).
   - Nothing says "look here first".
2. **No summary.** No page opens with a summary strip: counts of running and overdue work, the share of the budget used, or the run's health. The reader has to read tables to learn the state.
3. **Monotone status.** Orchestrate draws every state as the same grey pill. Factory draws states as coloured text. Neither uses shape or icon. A failed card and a passed card look alike at a glance.
4. **Spacing is irregular.**
   - Values of 4, 6, 8, 10, 12, 14 and 16px are mixed, and units mix too: px in one family, rem in the other.
   - Table cell padding differs between tables on the same page.
   - Content width is 1,120px in one family and 1,280px in the other. Wide screens leave a large empty margin, and narrow screens scroll sideways.
5. **Raw machine formats.**
   - Timestamps are full ISO with milliseconds (`2026-12-03T10:00:00.000Z`) everywhere, with no relative age.
   - Durations read "64,800s" in one family and "1h 30m" in the other.
   - Large token counts appear unformatted inside sentences (`13050000`).
6. **Two families, two looks.**
   - Warning is amber in one family and orange in the other.
   - A banner is an outlined box in one and a full-width strip in the other.
   - Table styles differ.
   - Only one family has dark-mode and theme-toggle support, and its dark mode is incomplete.

### Factory dashboard (pack `1-factory/*`)

7. **Clipped content.** The page opens into a wide Claims table whose last column ("overdue") is cut off at the right edge. Only a red "o" shows.
8. **A sentence in a table cell.** The Daily cap's answer for a Stage that does not fit is a long sentence inside a table cell, and it stretches the whole table.
9. **The budget has no picture.** Spent, reserved and the cap are a sentence. There is no meter.
10. **Statuses look alike.** Actions run statuses (queued, in progress, failure, unread) are blue links or coloured words of equal weight, and overdue sits in an unlabelled column.
11. **Key facts are buried.** The Engine lease and the Kill switch are plain sentences in the middle of the first panel.
12. **Analytics is all numbers.** It is two dense tables, full of "n/a", with no visual and no comparison.

### Past-runs dashboard (pack `2-past-runs/*`)

13. **Empty bars (a bug).** The avoidable-trend bars and the "Why you were needed" bars draw as empty tracks; the fill never shows. Design the meter properly, and the maintainer will fix the code.
14. **The line chart is broken.** Its legend overlaps the plot area, one data point is drawn beside the legend, most of the panel is empty, and the axes have two labels.
15. **Warnings crowd the top.** Skipped-record warnings stack as full-width orange bars above everything else.
16. **The KPI tiles are weak.** They are small, crowded to the left, and the "top avoidable cause" tile is a different height from the others.
17. **The People table breaks.** Its last column is cut off ("Top a"), and repository links wrap mid-name (`demo-` / `org/demo-repo`).
18. **Repeated labels.** The Recent runs "Top cause" column repeats "By design · by design" on nearly every row.

### Run board (pack `3-run-board/*`)

19. **Cards are too narrow,** about 130px:
    - "for 142h 6m" wraps over two lines;
    - chips overflow the card edge ("avoid…" is clipped, and "awaiting ruling review" runs out of its card).
20. **Three alerts stack at the top.** The privacy banner (yellow), the stale banner (yellow) and the Needs-you box (orange) use three styles for three levels of urgency that are not clear.
21. **The columns are unbalanced.** One column holds seven tall cards while others are empty ("Nothing here.").
22. **The side lists are plain.** Run Events and Rulings are long bullet lists with pills that wrap.

## 6. Palette (the maintainer picks; you apply)

`palette-options.html` shows four palettes on the same sample, in light and dark, with every hex value and its worst contrast ratio:

- **A · Primer Neutral:** GitHub-familiar, cool grey, a blue accent.
- **B · Slate Indigo:** a modern product feel, blue-slate neutrals, an indigo accent.
- **C · Warm Sand:** editorial, warm paper neutrals, a teal accent.
- **D · Ops Midnight:** control-room and dark-first, navy surfaces, a cyan accent.

**Chosen palette: D · Ops Midnight.** It is built dark-first: deep navy surfaces, an electric cyan accent, and saturated status colours that read at a glance from across the room. Light mode is its cool companion. Its values, as generated and checked:

| Token                  | Light     | Dark      |
| ---------------------- | --------- | --------- |
| `color.bg.page`        | `#eef2f7` | `#060a14` |
| `color.bg.surface`     | `#ffffff` | `#0c1324` |
| `color.bg.subtle`      | `#e8edf4` | `#111a2f` |
| `color.fg.default`     | `#0b1220` | `#e6edf8` |
| `color.fg.muted`       | `#4a5568` | `#94a3bd` |
| `color.border.default` | `#d3dbe6` | `#1f2a42` |
| `color.border.strong`  | `#7a8699` | `#596789` |

| Role        | `fg` light / dark     | `bg` (tint) light / dark |
| ----------- | --------------------- | ------------------------ |
| `neutral`   | `#4a5568` / `#94a3bd` | `#ebecee` / `#222a3c`    |
| `accent`    | `#0369a1` / `#22d3ee` | `#e3eef5` / `#103244`    |
| `success`   | `#137839` / `#4ade80` | `#e5f0e9` / `#163333`    |
| `attention` | `#975c07` / `#facc15` | `#f4ede4` / `#323122`    |
| `severe`    | `#bd3f0c` / `#fb923c` | `#f8eae4` / `#322728`    |
| `danger`    | `#be123c` / `#fb7185` | `#f8e5ea` / `#322234`    |
| `done`      | `#6d28d9` / `#c4b5fd` | `#efe7fb` / `#292d47`    |

Chart series 1 to 8:

- Light: `#0284c7 #e11d48 #149a46 #e5560c #9333ea #0d9488 #b17b04 #db2777`.
- Dark: `#0aaafd #e95273 #1dd962 #f57d3e #b06af0 #12ccbc #faaf11 #e45b98`.

The tightest pair is light `severe` on `subtle`, at 4.60:1, so darken it slightly if the subtle background changes. You may tune tints, borders and the chart order for harmony, as long as the floors below hold. Design dark mode first and derive light from it, since that is where this palette is at its best.

Every palette meets these floors in both modes:

- each status colour is at least 4.6:1 on the page, the surface, the subtle background and its own tint;
- muted text is at least 4.6:1;
- the strong border and each chart colour are at least 3:1.

If you adjust a value, re-check its pairs and keep those floors.

**Status roles** are the same in every palette. A status pill is the role's foreground on its tint, always with its word:

| Role        | Means                          | Words that map to it                                                                                                                                                                |
| ----------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `neutral`   | Not started, idle, no signal   | planned, parked, void, dropped, abandoned, queued, no run found, no cap configured, nothing waits on you, reading                                                                   |
| `accent`    | In progress                    | running, sent back, in progress, pending, reported, a fresh Claim                                                                                                                   |
| `success`   | Good or passed                 | passed, verified, ready to merge, landed, fits, Kill switch on, upheld, Engine lease held                                                                                           |
| `done`      | Finished and merged            | merged, analysed, reviewed                                                                                                                                                          |
| `attention` | Needs a person, or out of date | waiting, awaiting ruling review, unreviewed, needs re-review, decision request, paused, budget notice, does not fit, partly merged, Kill switch off, unknown, stale, server stopped |
| `severe`    | Probably stuck: look now       | overdue, stalled, spent, stopped, overturned                                                                                                                                        |
| `danger`    | Failed or blocked              | failed, crashed, refused, gate trip, blocked or unreadable cap, a failed first read, server trouble                                                                                 |

Give each failure one displayed word. Today a failure is worded fail, failure, failed, qa-fail or completed (failure).

**Cause colours.** These are Orchestrate's ten reasons a human had to step in: by design, teammate blocker, human choice, harness limit, permission refusal, missing config, spec gap, skill bug, tool missing, other.

- They are categorical, so they appear **only as a swatch or a chart mark beside the cause's name**, never as a status.
- Choose them inside the chosen palette.
- Ten hues cannot all stay distinguishable from one another for colour-blind readers, so propose one of these:
  - keep ten hues and rely on labels;
  - group the causes (for example, all avoidable causes in one family);
  - use five or six colours plus patterns.

## 7. Constraints (fixed)

- **One self-contained HTML file per page.** No web font, external stylesheet, script, image or CDN. Pages open from `file://` and offline.
- **System fonts only.**
  - Sans: `system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif`.
  - Mono: `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`.
  - Design with SF Pro / Segoe UI metrics.
- **Icons.** Use simple CSS shapes, inline SVG drawn in the page, or Unicode marks the system font has. No icon font and no image files.
- **Read-only.** No forms that write. Buttons act locally only: copy, download, theme, notify, and pause or resume.
- **Untrusted text.** Issue titles and other tracker text are plain text, of any length and in any language. Design for long titles: truncate with a tooltip, or wrap. Never rely on markup inside them.
- **Light and dark.** Both modes follow the system, and a manual toggle sits where the page has one. Every colour has a value in both modes.
- **Accessible to WCAG 2.2 AA:**
  - contrast of 4.5:1 for text and 3:1 for non-text marks and component edges;
  - meaning never by colour alone (a word, plus a shape where a status stands alone);
  - charts carry labels, patterns or values;
  - motion respects reduced-motion and carries no information;
  - live pages can be paused.
- **Small.** Every page inlines the whole shared CSS. A Factory page is 9 to 20 KB today and a board 23 to 62 KB, so keep the CSS lean: no per-page one-offs.
- **Plain CSS.** The result ships as one CSS file of custom properties and component classes, shared by two codebases. No preprocessor, no build step, no framework. Each colour should be defined once for both modes, for example with `light-dark()`, if the maintainer accepts that browser floor (section 9).

## 8. Starting tokens (non-colour)

Use these, or say why you depart from them.

- **Type:**
  - 11px: chart text and counts;
  - 12px: table headers, chips and code;
  - 13px: table cells and cards;
  - 14px/1.5: body;
  - 16px: panel titles;
  - 20px: page title;
  - 22–28px: KPI values.
  - Weights 400 and 600.
  - Tabular figures, right-aligned, for numbers.
- **Spacing:** 0, 2, 4, 6, 8, 12, 16, 24, 32 and 48px.
- **Radii:** 4px for code, tags and swatches; 6px for buttons, cards and banners; 8px for panels and tiles; pill for chips and status pills.
- **Borders and shadow:** borders 1px, 2px for the active tab and focus. One overlay shadow, for the drawer.
- **Breakpoints:** 1100px, where the board's side column drops under the kanban; 900px, where the header wraps. Propose your own if the new layouts need them.

## 9. Decisions to propose

Give an answer and a reason for each. The maintainer confirms.

1. **Do Orchestrate states get colour?** This would replace its documented "states are grey" rule with role-coloured pills, keeping cause colours as swatches.
2. **Overdue and stale.** Is overdue `severe` or `danger`? Is stale always `attention`, or `danger` once the data is very old?
3. **Ten causes.** Which option from section 6?
4. **One content width** for all pages. Do wide tables wrap or scroll?
5. **A theme toggle on the Factory page?**
6. **Browser floor.** Is `light-dark()` acceptable, given that browsers from before May 2024 get no colours?
7. **Size budgets** for the shared CSS and for each page type.
8. **Pausing live updates:** what the control looks like, and whether it also holds the board's 15-second reload.
9. **The log block:** always dark like a terminal, or following the theme?
10. **Dates:** one absolute format, and when to show a relative age ("4m ago").

## 10. Out of scope

- Changing what data the pages show, or adding panels or features.
- Marketing pages, logos and illustration.
- Anything that needs a network, a web font or a JavaScript framework.
