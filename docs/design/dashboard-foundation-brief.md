# Design brief: the dashboard UI foundation

**For:** the designer (Claude Design, or a person).
**From:** Agent-kit's maintainer.
**Date:** 2026-12-07.
**Research behind it:** [`docs/research/dashboard-ui-theme.md`](../research/dashboard-ui-theme.md). Attach it with this brief: it has the full inventory, sources and contrast workings. This brief stands on its own without it.

## 1. What we want

One visual foundation, and one component set built on it, for every dashboard Agent-kit draws. Deliver it in three parts:

1. **The foundation:** colour tokens for light and dark, type, spacing, radii, borders and the status vocabulary.
2. **The components:** each component with every state listed in section 6.
3. **The three existing pages** redrawn with the components (section 3), plus a short guide for drawing a new dashboard later.

Today there are two families of pages, built by different code, and they disagree with each other (section 4). The foundation is what makes them one product. It must also cover dashboards we have not built yet: the next one should be assembled from these parts, not designed again.

## 2. Who reads these pages, and what they need

- **A maintainer running the Factory.** The Factory is the automation that plans, builds, reviews and merges issues. They glance at the page to answer three questions: what is running now, is anything stuck, and can a new task start under today's token budget. They check it many times a day, often in a corner of the screen.
- **A developer running Orchestrate.** Orchestrate is a "Chief of Staff" session that hands issues to agent sessions. They watch a live board of their run, and later read a past-runs dashboard: what happened, which human steps were avoidable, and why.
- **Both** need dense, scannable, honest pages. An unknown value must look unknown, never like zero, and stale data must look stale. These pages are for operating, not for marketing.

## 3. The pages today

Run `npm run demo:dashboards` in the repository and open `tmp/dashboard-demo/index.html`. It renders every state of every page from fixtures, and its index says what each scenario shows. If you cannot run it, ask the maintainer for the demo folder or screenshots of each scenario.

1. **Factory dashboard** (`agent-kit factory dashboard`). This is one page per repository, served live on `127.0.0.1` or written once as a file. It has four panels:
   - **What's running now:** Claims, Stage checks, the Engine lease and the Kill switch.
   - **Today against the Daily cap:** spent, reserved and the cap, plus whether a new Claim can start.
   - **Recent pauses, refusals and escalations:** a feed.
   - **Analytics:** merge rate, lead time and similar figures, by risk tier.

   Its scenarios: `busy`, `quiet`, `cap-reached`, `degraded-reads`, `degraded-budget`, `server-stale`, `server-first-read-failed` and `server-reading`.

2. **Orchestrate past-runs dashboard.** This is one file with hash routes:
   - all repositories, with KPI tiles, a trend chart and a per-repository chart;
   - a repository page;
   - People and Person pages;
   - a Spec page with a timeline across teammates;
   - run pages with tabs, and Delegation and step pages;
   - a Key page.

   It also comes as a `.local` variant with a privacy banner, and as an empty dashboard.

3. **Orchestrate live run board.** This is one file per run, reloaded every 15 seconds. It has:
   - a "Needs you" list;
   - a six-column kanban of cards;
   - a drawer per card;
   - an event list;
   - a Ruling Ledger;
   - a stale-heartbeat warning, and server-stopped and server-trouble banners.

## 4. What is wrong today (fix these)

1. **Colour means different things.** Factory colours states: green ok, amber warning, red overdue. Orchestrate's documented rule is "colour means cause, states are grey". Yet Orchestrate colours warnings orange and stale yellow anyway.
2. **The same meaning looks different.** Warning is amber (`#9a6700`) in one family and orange (`#b4410a`) in the other. `.warn` is plain text in one and a filled box in the other. A banner is an outlined box in one and a full-width strip in the other.
3. **Cause colours collide with status hues.** The ten cause colours include a red, an orange, a yellow and a green. A red cause chip and a red "failed" pill would mean different things.
4. **Dark mode is broken in Orchestrate.**
   - It never sets `color-scheme`, so scrollbars and buttons stay light.
   - The dark values are written twice.
   - The theme toggle detects dark mode by reading one hex value.
   - The grey and all ten cause colours have no dark value.
   - The log block is always dark, and the favicon uses light colours in both modes.
5. **Contrast fails.**
   - Grey state-pill text is 2.81:1 in light mode; it needs 4.5:1.
   - Two cause colours are under 3:1 on light panels: missing-config 1.96, tool-missing 2.79.
6. **Scale and formats drift.**
   - The families use different units, heading sizes, table styles and content widths (1,120px against 1,280px).
   - Factory has no monospace face.
   - Durations read "5,400s" in one family and "1h 30m" in the other.
   - A failure is worded five ways: fail, failure, failed, qa-fail, completed (failure).
7. **Live pages cannot be paused**, which WCAG 2.2.2 asks of auto-updating content.

## 5. Constraints (fixed; design within them)

- **One self-contained HTML file per page.** No web font, external stylesheet, script, image or CDN. Pages open from `file://` and offline. The only fonts are system stacks: `system-ui` with named fallbacks, and `ui-monospace` with named fallbacks, because `ui-monospace` works only in Safari.
- **Read-only.** There are no forms that write anything. Buttons only act locally: copy, download, theme, notify, and pause or resume.
- **Untrusted text.** Issue titles and other tracker text are shown as plain text. Never design something that needs them as markup.
- **Light and dark.** Both modes follow the system, and a manual toggle exists where the page has one. Every colour has a value in both modes.
- **Accessible.**
  - WCAG 2.2 AA contrast: 4.5:1 for text, 3:1 for non-text marks and component edges.
  - Meaning never rests on colour alone. Every status has a word, and a shape where it stands alone.
  - Charts need labels, patterns or values in text.
  - Motion respects `prefers-reduced-motion` and carries no information of its own.
- **Small.** A Factory page is 9–20 KB today and a board 23–62 KB. The past-runs dashboard is about 558 KB, but that comes from its pre-rendered routes, not its CSS. Keep the shared CSS lean: every page inlines all of it.
- **Two codebases, one CSS file.** The shared CSS will be owned by the Orchestrate skill and copied byte for byte into the CLI, and a test will keep the two copies the same. So the foundation must be expressible as **plain CSS custom properties plus component classes**, with no preprocessor and no build step. Prefer defining each colour once with `light-dark()`, together with `color-scheme`. The maintainer must confirm that browser floor (Baseline May 2024); see section 8.

## 6. The starting point: proposed tokens, status roles and components

Use these unless you have a better answer, and say why where you depart. Every pair below was contrast-checked by calculation in the research note. If you change a value, re-check its pairs.

### Surfaces and text

| Token                  | Light     | Dark      |
| ---------------------- | --------- | --------- |
| `color.bg.page`        | `#f6f8fa` | `#0d1117` |
| `color.bg.surface`     | `#ffffff` | `#151b23` |
| `color.bg.subtle`      | `#f6f8fa` | `#1a2029` |
| `color.fg.default`     | `#1f2328` | `#f0f6fc` |
| `color.fg.muted`       | `#59636e` | `#9198a1` |
| `color.border.default` | `#d1d9e0` | `#3d444d` |
| `color.border.strong`  | `#818b98` | `#656c76` |

### Status roles

Each role has a foreground (`fg`), used for text, icons and outlines, and a muted background (`bg`), used for pill and banner fills. Every `fg` reaches 4.5:1 or more on the page, the surface, the subtle background and its own `bg`. Most of them pass with no margin, so re-check any change.

| Role        | `fg` light / dark     | `bg` light / dark     | Means                                  |
| ----------- | --------------------- | --------------------- | -------------------------------------- |
| `neutral`   | `#59636e` / `#9198a1` | `#eff2f5` / `#212830` | Not started, idle, no signal           |
| `accent`    | `#0969da` / `#4493f8` | `#ddf4ff` / `#192639` | In progress                            |
| `success`   | `#1a7f37` / `#3fb950` | `#dafbe1` / `#192f28` | Good or passed                         |
| `done`      | `#8250df` / `#ab7df8` | `#fbefff` / `#242539` | Finished and merged                    |
| `attention` | `#9a6700` / `#d29922` | `#fff8c5` / `#2e2a1f` | Needs a person, or out of date (stale) |
| `severe`    | `#bc4c00` / `#db6d28` | `#fff1e5` / `#292324` | Probably stuck: look now (overdue)     |
| `danger`    | `#d1242f` / `#f85149` | `#ffebe9` / `#2c2127` | Failed or blocked                      |

Every status word the pages show maps to one role:

- **neutral:** planned, parked, void, dropped, abandoned, queued, no run found, no cap configured, nothing waits on you, reading.
- **accent:** running, sent back, in progress, pending, reported, a fresh Claim.
- **success:** passed, verified, ready to merge, landed, fits, Kill switch on, upheld, Engine lease held.
- **done:** merged, analysed, reviewed.
- **attention:** waiting, awaiting ruling review, unreviewed, needs re-review, decision request, paused, budget notice, does not fit, partly merged, Kill switch off, unknown or unread values, stale, server stopped.
- **severe:** overdue, stalled, spent, stopped, overturned.
- **danger:** failed, crashed, refused, gate trip, blocked or unreadable cap, a failed first read, server trouble.

The full table is in research section 5c. Give each failure one displayed word; the records keep their own spelling.

### Cause colours

There are ten categorical cause colours. Orchestrate uses them for why a human had to step in:

| Cause                | Hue               |
| -------------------- | ----------------- |
| `by-design`          | `#5c7cfa`         |
| `teammate-blocker`   | `#7048e8`         |
| `human-choice`       | `#1c7ed6`         |
| `harness-limit`      | `#eb6207` (light) |
| `permission-refusal` | `#e03131`         |
| `missing-config`     | `#b08600` (light) |
| `spec-gap`           | `#0b9f73` (light) |
| `skill-bug`          | `#ae3ec9`         |
| `tool-missing`       | `#139aad` (light) |
| `other`              | `#d6336c`         |

Dark values are in research section 5b. Each meets 3:1 against its background, but ten hues cannot all stay distinguishable from each other under colour-vision deficiency. Cause colours appear **only as a swatch or a chart mark beside the cause's name**, never as a status.

### Type

- **Sans:** `system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif`.
- **Mono:** `ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace`.
- **Sizes:**
  - 11px: chart text and counts;
  - 12px: table headers, chips and code;
  - 13px: table cells and cards;
  - 14px/1.5: body;
  - 16px: `h2`;
  - 20px: `h1`;
  - 22px: KPI values.
- **Weights:** 400 and 600 only.
- **Numbers:** tabular figures, right-aligned.

### Space and shape

- **Spacing:** 0, 2, 4, 6, 8, 12, 16, 24 and 32px.
- **Radii:**
  - 4px for code, tags and swatches;
  - 6px for buttons, cards and banners;
  - 8px for panels, columns and tiles;
  - pill for chips and status pills.
- **Borders:** 1px; 2px for the active tab and focus; a 4px callout edge.
- **Shadow:** one, used by the drawer only.
- **Breakpoints:** 900px, where the header wraps; 1100px, where the board's side column drops under the kanban.

### Components

Each component is named once and shared by both families. Draw every state listed.

| Component                   | States to draw                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------- |
| `page-header`               | title, read-at or built-at time, rebuild hint, nav, switcher, theme toggle                              |
| `banner`                    | attention (stale, private prose), danger (failed, server trouble), neutral (note)                       |
| `inline-note`               | attention, danger, neutral                                                                              |
| `panel`                     | default, with title and count, empty, stale, not read yet                                               |
| `data-table`                | condensed, normal, numeric columns, wrap or nowrap, filterable, empty, long titles                      |
| `empty-state`               | a muted sentence saying why it is empty                                                                 |
| `loading`                   | a muted line with no spinner or animation ("Reading the tracker…")                                      |
| `status-pill`               | one per role, with its word                                                                             |
| `cause-chip`                | swatch, name, and an "avoidable" or "by design" tag; all ten causes                                     |
| `badge`                     | count (tabs, columns), link badge (a Ruling id)                                                         |
| `stat-tile`                 | value and label, "n/a", a chip in place of a value                                                      |
| `meter`                     | cause-coloured and neutral; label and value                                                             |
| `chart`                     | line (a dash per series), stacked bar (gaps between segments), timeline lanes, sparkline, legend, empty |
| `tabs`                      | current, with count                                                                                     |
| `breadcrumbs`               | one style                                                                                               |
| `select`                    | switcher, filter, range                                                                                 |
| `button`                    | default, focus, disabled (local actions only)                                                           |
| `callout`                   | accent edge                                                                                             |
| `facts`                     | a definition list                                                                                       |
| `code` and `log`            | inline code; a log block that scrolls and follows the theme (or not: section 8)                         |
| `timestamp`                 | absolute and relative age (ticking)                                                                     |
| `duration` and `number`     | one format each                                                                                         |
| `kanban`                    | column with count; card default; run-wait card (dashed); empty column                                   |
| `needs-you`                 | a list with a count; the "nothing waits on you" state                                                   |
| `drawer`                    | open; closed by × and Escape                                                                            |
| `event-feed`                | timestamped lines; empty                                                                                |
| `tree`                      | nested list                                                                                             |
| `link`                      | internal, external                                                                                      |
| `theme-toggle`              | system, light, dark                                                                                     |
| `refresh-control` (**new**) | live, paused, and the time of the last update                                                           |

## 7. Deliverables

1. **Foundation sheet.** Every token in light and dark, with name, value and use. Include a contrast table for each text and non-text pair, and mark each ratio pass or fail at the threshold it needs.
2. **Component sheet.** Every component in section 6 in every listed state, in both modes, at real sizes and with real wording from the demo (section 3). Name each component exactly as listed, so the names can become CSS class names.
3. **Page compositions:**
   - the Factory dashboard in the `busy`, `quiet`, `cap-reached` and `server-stale` scenarios;
   - the past-runs dashboard on All repositories, a run page, and the Spec page;
   - the live run board, with a fresh heartbeat and with a stale one.

   Draw each in light and dark, at desktop width and at a narrow width.

4. **A one-page guide to a new dashboard:** which components to reach for, how to show unknown, stale and failed states, and what never to do (colour alone, a web font, a write control).
5. **A hand-off spec** the maintainer can implement as one CSS file:
   - the custom-property names, such as `--color-fg-default`;
   - each component's class name and its parts;
   - where each status word maps.

   No framework and no build step.

## 8. Decisions to make

Propose an answer with a reason for each. The maintainer confirms.

1. **Do Orchestrate states get colour?** The proposal is role-coloured status pills with words in both families, and cause colours as swatches only. This changes Orchestrate's documented "states are grey" rule.
2. **Overdue and stale.** Is overdue `severe` or `danger`? Is stale always `attention`, or `danger` once the data is very old?
3. **Ten causes.** Keep ten hues with labels, group them (for example the six avoidable causes in one family), or use a colour-blind-safe set of five or six plus patterns?
4. **One content width** for both families: 1,120px or 1,280px. Should wide tables wrap or scroll?
5. **A theme toggle on the Factory page?** Its live page and its file page cannot share a saved choice.
6. **Browser floor.** Is `light-dark()` acceptable, meaning browsers from before May 2024 get no colours?
7. **Size budgets** for the shared CSS and for each page type.
8. **Pausing live updates.** Is a pause control required, and should it also hold the board's 15-second reload?
9. **The log block.** Keep it always dark like a terminal, or have it follow the theme?
10. **Dates.** Use one absolute format (ISO with `Z`, or local time with the zone), and decide when to show a relative age.

## 9. Out of scope

- Any change to what the pages show, or to how data is read.
- New panels or features.
- Marketing pages, logos, illustration and icon families. Use simple shapes, or Unicode marks the system font has.
- Anything that needs a network, a web font or a JavaScript framework.
