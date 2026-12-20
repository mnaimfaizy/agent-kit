// The Factory dashboard's page: one self-contained HTML string, no external file, font or script.
// It only reads: no form, no input, nothing that writes, no token. Its only controls are Pause
// (stop drawing pushed changes) and the theme toggle, both kept in this browser. Everything from
// the tracker (issue titles included) reaches the DOM through `textContent`, never as markup.
// The look is the shared dashboard theme, `THEME` from `theme.mjs`, which is
// `skills/orchestrate/pages/theme.css` byte for byte, plus a few page rules that use its tokens.
// Summary tiles come first, then the panels: the script's `PANELS` list maps each `panels.<id>` of
// the model to sections of the grid, so another panel adds an entry there and a key in `model.mjs`.

import { FEED_WINDOW_DAYS } from "../sweep/feed.mjs";
import { THEME } from "./theme.mjs";

// The page's own rules: layout only, every value a theme token.
const PAGE_STYLE = `
.ak{margin:0;min-height:100vh}
.ak-summary{margin-bottom:var(--space-6)}
.ak-tile__sub{font-size:var(--text-sm);color:var(--color-fg-muted)}
.ak-tile__value .ak-unknown,.ak-tile__value--word{font-size:var(--text-xl);line-height:1.4}
.ak-banner{margin-bottom:var(--space-7)}
.ak-banner ul{margin:var(--space-4) 0 0;padding-left:var(--space-6);font-size:var(--text-md);display:grid;gap:var(--space-1)}
.ak-grid>.ak-section-title{grid-column:1/-1;margin:var(--space-6) 0 calc(-1*var(--space-2));font-size:var(--text-lg)}
.ak-section-title small{font-weight:var(--weight-regular);font-size:var(--text-md);color:var(--color-fg-muted)}
.ak-panel .ak-panel__sub:first-child{margin-top:0}
.ak-panel>.ak-panel__sub{margin:var(--space-5) var(--space-6) var(--space-3)}
.ak-panel>.ak-panel__sub:first-of-type{margin-top:0}
.ak-panel>.ak-note,.ak-panel>.ak-empty{margin:0 var(--space-6) var(--space-6)}
.ak-panel>.ak-scroll{padding-bottom:var(--space-2)}
.ak-fits{display:flex;flex-wrap:wrap;gap:var(--space-4) var(--space-6);margin-top:var(--space-6);font-size:var(--text-md)}
.ak-fits>span{display:inline-flex;align-items:center;gap:var(--space-3)}
.ak-waits{display:grid;gap:var(--space-3);margin-top:var(--space-5)}
.ak-flush{margin:0 calc(-1*var(--space-6));width:calc(100% + 2*var(--space-6))}
.ak-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:var(--space-4);margin:var(--space-4) 0}
.ak-metric{padding:var(--space-4) var(--space-5);background:var(--color-bg-subtle);border-radius:var(--radius-md)}
.ak-metric b{display:block;font-size:var(--text-xl);font-variant-numeric:tabular-nums}
.ak-engine+.ak-engine{margin-top:var(--space-8)}
.ak-skel-lines{display:grid;gap:var(--space-5)}
`;

// The client script. `STATE` is the first state; in live mode `/events` pushes each change.
// Written without template literals, so nothing in it is read as this module's interpolation.
// `renderPage` strips leading indentation and own-line `//` comments, so the script holds no multi-line string or template literal and no string line starting with `//`.
const SCRIPT = `
const store = (kind) => { try { return window[kind]; } catch { return null; } };
const THEMES = ["system", "light", "dark"];
const applyTheme = (t) => { if (t === "light" || t === "dark") document.documentElement.dataset.theme = t; else delete document.documentElement.dataset.theme; };
applyTheme(store("localStorage")?.getItem("ak-theme"));

const h = (tag, attrs, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) if (v != null && v !== false) el.setAttribute(k, v === true ? "" : v);
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
const pill = (role, text, title) => h("span", { class: "ak-pill ak-role-" + role, title }, text);
const mark = (role) => h("i", { class: "ak-mark ak-role-" + role, "aria-hidden": "true" });
const unknown = (title) => h("span", { class: "ak-unknown", title }, "unknown");
const muted = (text, title) => h("span", { class: "ak-muted", title }, text);
const empty = (text) => h("div", { class: "ak-empty" }, text);
const task = (issue, title) => h("div", { class: "ak-trunc", title: "#" + issue + (title ? " " + title : "") },
  h("span", { class: "ak-mono ak-muted" }, "#" + issue), title ? " " + title : "");
const table = (head, rows, opts) => h("div", { class: "ak-scroll" },
  h("table", { class: "ak-table ak-table--condensed" + (opts?.sticky ? " ak-table--sticky" : ""), style: opts?.min ? "min-width:" + opts.min + "px" : null },
    h("thead", null, h("tr", null, head.map((c) => h("th", { class: c.num ? "num" : null }, c.label ?? c)))),
    h("tbody", null, rows.map((r) => h("tr", { class: r.severe ? "is-severe" : null },
      r.cells.map((c, i) => h("td", { class: head[i].num ? "num" : head[i].cls ?? null }, c)))))));
const panel = (id, span, title, meta, end, ...body) => h("section", { class: "ak-panel ak-span-" + span, id },
  h("div", { class: "ak-panel__head" }, h("h2", null, title), meta ? h("span", { class: "ak-panel__meta" }, meta) : null,
    end ? h("div", { class: "ak-panel__end" }, end) : null), ...body);
const body = (...kids) => h("div", { class: "ak-panel__body" }, ...kids);

// Times: a relative age within a day, then the short UTC form; the exact value on hover.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n) => String(n).padStart(2, "0");
const clock = (d) => pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes());
const short = (iso) => { const d = new Date(iso); return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()] + " " + clock(d); };
const span = (ms) => {
  const m = Math.round(Math.abs(ms) / 60000);
  if (m < 1) return "under 1m";
  if (m < 60) return m + "m";
  const hrs = Math.floor(m / 60), min = m % 60;
  return hrs < 3 && min ? hrs + "h " + min + "m" : hrs + "h";
};
const DAY = 86400000;
const when = (iso, ref) => {
  if (!iso) return null;
  const ms = Date.parse(ref) - Date.parse(iso);
  const text = Math.abs(ms) >= DAY ? short(iso) : ms >= 0 ? span(ms) + " ago" : "in " + span(ms);
  return h("time", { datetime: iso, title: short(iso) + " UTC" }, text);
};
const tokens = (n) => {
  if (n == null) return null;
  const f = (v, u) => (Math.round(v * 10) / 10).toLocaleString("en-US") + u;
  return n >= 1e6 ? f(n / 1e6, "M") : n >= 1e3 ? f(n / 1e3, "K") : n.toLocaleString("en-US");
};
const usd = (n) => (n > 0 && n < 0.01 ? "<$0.01" : "$" + n.toFixed(2));
const STALE = "prices may be out of date";
const percent = (part, whole) => Math.round((part / whole) * 100) + "%";
const plural = (n, one, many) => n + " " + (n === 1 ? one : many ?? one + "s");

// An Actions run as a status word: each branch of the run's status crossed with its conclusion.
const runCell = (claim) => {
  if (claim.engine !== "workflow") return muted("\\u2014", "Orchestrate Claims have no Actions run");
  const r = claim.actionsRun;
  if (r == null) return pill("neutral", "no run found");
  if (r.unread) return pill("attention", "unknown", "Actions runs unread: " + r.unread);
  const word = r.status === "completed"
    ? ({ success: ["success", "passed"], failure: ["danger", "failed"], timed_out: ["danger", "timed out"], startup_failure: ["danger", "failed"], cancelled: ["neutral", "cancelled"], skipped: ["neutral", "skipped"] })[r.conclusion] ?? ["neutral", r.conclusion ?? "completed"]
    : r.status === "in_progress" ? ["accent", "in progress"] : ["neutral", (r.status ?? "queued").replace(/_/g, " ")];
  const p = pill(word[0], word[1], r.status + (r.conclusion ? " (" + r.conclusion + ")" : ""));
  return r.url ? h("a", { href: r.url, rel: "noreferrer noopener", target: "_blank", class: "ak-ext", style: "text-decoration:none" }, p) : p;
};
const overdueFirst = (at) => (a, b) => (b.overdue === true) - (a.overdue === true) || Date.parse(at(a) ?? 0) - Date.parse(at(b) ?? 0);

// The summary strip: what is stuck, what runs, whether new work can start, and each engine's budget.
const tile = (label, value, sub, role) => h("div", { class: "ak-tile" + (role ? " is-role ak-role-" + role : "") },
  h("span", { class: "ak-tile__label" }, label), h("span", { class: "ak-tile__value" }, value), sub ? h("span", { class: "ak-tile__sub" }, sub) : null);
const word = (text) => h("span", { class: "ak-tile__value--word" }, text);
// The day's Estimated cost for the Budget tile: a figure, "not billed per token", or nothing.
const estimateNote = (e) => {
  const x = e.estimate;
  if (!x) return "";
  const part = x.priced ? " \\u00b7 est. " + usd(x.usd) : x.notBilled ? " \\u00b7 not billed per token" : x.unpriced ? " \\u00b7 no price for this model" : "";
  return part + (part && x.stale ? " (" + STALE + ")" : "");
};
const summary = (repo) => {
  const run = repo.panels.running, budget = repo.panels.budget, ref = repo.readAt;
  const out = h("div", { class: "ak-tiles ak-summary" });
  if (run) {
    const claims = run.claims.filter((c) => c.overdue), checks = run.checks.filter((c) => c.overdue);
    const ages = [...claims.map((c) => c.claimedAt), ...checks.map((c) => c.pendingSince)].filter(Boolean).map(Date.parse);
    const n = claims.length + checks.length;
    out.append(tile("Overdue", n, n
      ? [claims.length && plural(claims.length, "Claim"), checks.length && plural(checks.length, "Stage check")].filter(Boolean).join(", ") + (ages.length ? " \\u00b7 oldest " + span(Date.parse(ref) - Math.min(...ages)) : "")
      : "nothing is stuck", n ? "severe" : null));
    const engines = {};
    for (const c of run.claims) engines[c.engine] = (engines[c.engine] ?? 0) + 1;
    const parts = Object.entries(engines).map(([e, k]) => k + " " + e);
    out.append(tile("Running", run.claims.length, run.claims.length || run.checks.length
      ? [plural(run.claims.length, "Claim") + (parts.length ? " \\u00b7 " + parts.join(", ") : ""), run.checks.length && plural(run.checks.length, "Stage check")].filter(Boolean).join(" \\u00b7 ")
      : "no Claim, no Stage check"));
    const k = run.workflow.killSwitch;
    if (k === "false") out.append(tile("New Claims", word("None start"), "the Kill switch is off", "attention"));
    else if (budget?.status === "ok") {
      const starts = budget.engines.filter((e) => e.answer.canStart);
      const waits = budget.engines.flatMap((e) => e.blocked ? [e.engine + ": unreadable"] : e.answer.stages.filter((s) => !s.fits).map((s) => e.engine + ": " + s.stage + " waits"));
      out.append(starts.length
        ? tile("New Claims", word("Can start"), waits.length ? waits.join(" \\u00b7 ") : (k === "true" ? "every Stage fits" : "the Kill switch is unread"), k === "true" ? null : "attention")
        : tile("New Claims", word("None start"), waits.join(" \\u00b7 "), "danger"));
    } else out.append(tile("New Claims", word(k === "true" ? "Can start" : "Unknown"), k === "true" ? "no Daily cap limits them" : "the Kill switch is unread", k === "true" ? null : "attention"));
  }
  if (budget?.status === "ok") {
    for (const e of budget.engines) {
      out.append(e.blocked || e.cap == null
        ? tile("Budget \\u00b7 " + e.engine, unknown(e.blocked ?? "the cap is unreadable"), e.cap == null ? "cap unreadable" : "cap " + tokens(e.cap))
        : tile("Budget \\u00b7 " + e.engine, [percent(e.spent, e.cap), " ", h("small", null, "+ " + percent(e.reserved, e.cap) + " held")],
          tokens(e.spent) + " spent of " + tokens(e.cap) + estimateNote(e), e.spent >= e.cap ? "severe" : null));
    }
  } else if (budget) out.append(tile("Daily cap", word("not configured"), "nothing limits a new Claim"));
  const prices = budget?.priceList;
  if (prices) {
    out.append(tile("Price list", h("time", { datetime: prices.checked }, prices.checked),
      prices.stale ? STALE + " \\u00b7 checked " + plural(prices.ageDays, "day") + " ago" : "checked " + plural(prices.ageDays, "day") + " ago",
      prices.stale ? "attention" : null));
  }
  return out;
};

const running = (data, repo) => {
  const ref = repo.readAt;
  const claims = [...data.claims].sort(overdueFirst((c) => c.claimedAt));
  const checks = [...data.checks].sort(overdueFirst((c) => c.pendingSince));
  const meta = plural(data.claims.length, "Claim") + " \\u00b7 " + plural(data.checks.length, "Stage check");
  const main = data.claims.length || data.checks.length
    ? panel("running", 8, "What\\u2019s running now", meta, null,
      h("div", { class: "ak-panel__sub" }, "Claims"),
      claims.length ? table([{ label: "Task", cls: "title" }, "Claim", "Stage", { label: "Attempt", num: true }, "Engine", { label: "Claimed", cls: "nowrap" }, { label: "Expires", cls: "nowrap" }, "Actions run"],
        claims.map((c) => ({ severe: c.overdue, cells: [task(c.issue, c.title), c.overdue ? pill("severe", "overdue") : pill("accent", "claimed"), c.stage, c.attempt, c.engine, when(c.claimedAt, ref), when(c.expiresAt, ref), runCell(c)] })),
        { sticky: true, min: 820 }) : empty("No live Claim."),
      h("div", { class: "ak-panel__sub" }, "Stage checks pending"),
      checks.length ? table([{ label: "Task", cls: "title" }, "Check", "Stage", "Head", { label: "Pending since", cls: "nowrap" }],
        checks.map((c) => ({ severe: c.overdue, cells: [task(c.issue, c.title), c.overdue ? pill("severe", "overdue") : pill("accent", "pending"), c.stage, h("span", { class: "ak-mono" }, c.head.slice(0, 7)), when(c.pendingSince, ref) ?? unknown("not read")] })),
        { min: 620 }) : empty("No Stage check is pending."))
    : panel("running", 8, "What\\u2019s running now", null, null, body(empty("No live Claim and no pending Stage check.")));
  const k = data.workflow.killSwitch, o = data.orchestrate;
  const dl = (...rows) => h("dl", { class: "ak-facts" }, rows.flat());
  const issueLink = (n) => /^[\\w.-]+\\/[\\w.-]+$/.test(repo.repo) ? h("a", { href: "https://github.com/" + repo.repo + "/issues/" + n, rel: "noreferrer" }, "#" + n) : "#" + n;
  const engines = panel("engines", 4, "Engines", null, null, body(
    h("div", { class: "ak-label" }, "Workflow engine"),
    dl(h("dt", null, "Kill switch"), h("dd", null,
      k === "true" ? [pill("success", "on"), " ", muted(["AGENT_KIT_FACTORY_ENABLED is true"])]
        : k === "false" ? [pill("attention", "off"), " ", muted("nothing is claimed or moved")]
          : [unknown(), " ", muted("the variable was not readable")])),
    h("div", { class: "ak-label", style: "margin-top:var(--space-6)" }, "Orchestrate engine"),
    o.identity
      ? dl(h("dt", null, "Engine lease"), h("dd", null, o.lease
          ? [pill("success", "held"), " ", h("span", { class: "ak-mono" }, o.lease.host), " ", muted("until " + clock(new Date(o.lease.expires)) + " UTC", short(o.lease.expires) + " UTC")]
          : [pill("neutral", "none"), " ", muted("no Engine lease stands")]),
        h("dt", null, "Login"), h("dd", null, h("span", { class: "ak-mono" }, o.identity), o.controlIssue ? [" \\u00b7 control issue ", issueLink(o.controlIssue)] : null))
      : h("p", { class: "ak-muted", style: "margin:0" }, "The engine's login is unknown, so no lease is looked for.")));
  engines.style.alignSelf = "start";
  return [main, engines];
};

const answerText = (a) => {
  if (a.canStart) {
    const waits = a.stages.filter((s) => !s.fits).map((s) => s.stage);
    return waits.length
      ? "A new Claim can start, except for the Stages that wait: " + waits.join(", ") + "."
      : "A new Claim can start.";
  }
  return "No new Claim can start: " + a.reason;
};
const KINDS = [
  { key: "input", label: "Input", color: "var(--chart-1)" },
  { key: "cacheWrite", label: "Cache write", color: "var(--chart-7)" },
  { key: "cacheRead", label: "Cache read", color: "var(--chart-6)" },
  { key: "output", label: "Output", color: "var(--chart-5)" },
];
const costCell = (c) => c == null ? muted("\\u2014")
  : c.kind === "estimate" ? usd(c.usd)
    : c.kind === "not-billed" ? muted("not billed per token")
      : muted("no price for this model");
const NOTES = { "no-total": "no total: charged at its cap", "no-release": "no release: charged at its cap", "no-agent": "no agent ran", "no-split": "no split" };
const ledger = (e) => {
  const gap = (n) => Array(n).fill("");
  const none = () => muted("\u2014");
  const finished = e.runs.map((r) => ({ cells: [
    r.note === "no-total" ? pill("attention", "no total") : r.note === "no-release" ? pill("attention", r.status) : pill(r.status === "done" ? "success" : "danger", r.status),
    r.endedAt ? h("time", { datetime: r.endedAt, title: short(r.endedAt) + " UTC" }, clock(new Date(r.endedAt))) : none(),
    task(r.issue, r.title), r.stage,
    r.model ? [r.model, r.note === "unreliable" ? pill("attention", "unreliable", "the kinds do not add up to the total") : null] : (r.note ? (r.note === "no-agent" || r.note === "no-split" ? muted(NOTES[r.note]) : pill("attention", NOTES[r.note])) : none()),
    r.credential ? r.credential.replace("-", " ") : none(),
    ...KINDS.map((k) => (r.split ? tokens(r.split[k.key]) : "")),
    h("b", null, tokens(r.total)),
    costCell(r.cost),
  ] }));
  const running = e.running.map((r) => ({ cells: [pill("accent", "running"), muted("now"), task(r.issue, r.title), r.stage, muted("no split until it ends"), ...gap(5), h("span", { class: "ak-hatch" }, "held " + tokens(r.held)), muted("no estimate for held tokens")] }));
  const foot = (label, kinds, n, extra, cost, title) => ({ severe: extra, cells: [h("b", { title }, label), ...gap(5), ...(kinds ?? gap(4)), h("b", null, n), cost ?? ""] });
  const x = e.estimate;
  const spentCost = x.priced
    ? [h("b", null, usd(x.usd)), x.unpriced ? muted(" + " + plural(x.unpriced, "run") + " with no figure") : null, x.stale ? [" ", pill("attention", STALE)] : null]
    : x.notBilled ? muted("not billed per token") : x.unpriced ? muted("no price for this model") : muted("\\u2014");
  const rows = [
    ...finished, ...running,
    foot("Spent", KINDS.map((k) => h("b", null, tokens(e.kinds[k.key]))), tokens(e.spent), false, spentCost),
    ...(e.noSplit ? [foot("No split", null, tokens(e.noSplit), false, null, "charged at its total, or at its cap where the total is unknown")] : []),
    foot("Held", null, tokens(e.reserved)),
    foot("Free", null, tokens(e.free) + " of " + tokens(e.cap), e.spent >= e.cap),
  ];
  return table(["Status", "Ended", { label: "Task", cls: "title" }, "Stage", "Model", "Paid by", ...KINDS.map((k) => ({ label: k.label, num: true })), { label: "Total", num: true }, { label: "Estimated cost", num: true }], rows, { min: 1240 });
};
const typicalPanel = (t) => {
  const daily = t.dailyTokens;
  const w = t.warning;
  const warn = w ? h("div", { class: "ak-note ak-role-attention" }, mark("attention"), h("span", null, h("b", null, "One task fills most of the day. "),
    "One size-m task's caps (plan, build m, review, security) hold " + tokens(w.tokens) + ", " + percent(w.tokens, daily) + " of the Daily cap" + (w.typical != null ? "; it typically uses " + tokens(w.typical) : "") + ". Raise ", h("code", null, "budget.daily_tokens"), ", or lower the per-run caps toward typical use.")) : null;
  if (t.status !== "ok") return panel("budget-typical", 12, "Per-run caps against typical use", null, null, body(warn, empty("Typical use is not shown: " + t.reason + ".")));
  const none = () => muted("\u2014");
  const rows = t.rows.map((r) => ({ cells: [r.label, r.cap == null ? unknown("this Stage's cap is unreadable") : tokens(r.cap),
    r.tooFew ? muted("too few runs", "fewer than " + t.minRuns + " finished runs in the window") : tokens(r.typical),
    [r.runs, r.unknown ? muted(" + " + r.unknown + " at cap", "finished with no total: charged at the cap, left out of the median") : null],
    r.typicalShare == null ? none() : percent(r.typical, r.cap), r.capShare == null ? none() : percent(r.cap, daily)] }));
  return panel("budget-typical", 12, "Per-run caps against typical use", "median of finished runs of tasks closed in the last " + t.days + " days" + (t.stale ? " \u00b7 report read failed: figures may be old" : ""), null,
    w || t.unsized ? body(warn, t.unsized ? h("div", { class: "ak-note" }, plural(t.unsized, "build run") + " with no readable plan are in no size.") : null) : null,
    table(["Stage", { label: "Cap", num: true }, { label: "Typical use", num: true }, { label: "Runs", num: true }, { label: "Typical of cap", num: true }, { label: "Cap of Daily cap", num: true }], rows, { min: 640 }));
};
const budget = (data, repo) => {
  const title = h("h2", { class: "ak-section-title" }, "Today against the Daily cap ", h("small", null, "since 00:00 UTC"));
  if (data.status === "none") {
    return [title, panel("budget", 12, "Daily cap", null, null, body(empty("No Daily cap is configured (set budget.daily_tokens in the factory config, or the AGENT_KIT_FACTORY_DAILY_TOKENS variable), so nothing limits a new Claim.")))];
  }
  const wide = data.engines.length === 1 ? 12 : 6;
  return [title, ...data.engines.map((e) => {
    const meta = [e.cap != null ? "cap " + tokens(e.cap) : "cap unreadable", e.source ? [" \\u00b7 ", h("code", null, e.source)] : null];
    if (e.blocked) {
      // The sweep's own wording, carried by the model from admissionOf(): the page does not rebuild it.
      return panel("budget-" + e.engine, wide, e.engine + " engine", meta, pill("danger", "none start"),
        body(h("div", { class: "ak-note ak-role-danger" }, mark("danger"), h("span", null, h("b", null, "No new Claim. "), e.answer.reason + "."))));
    }
    const scale = e.spent > e.cap ? e.cap / e.spent : 1;
    const width = (n) => Math.max(n / e.cap, 0) * 100 * scale + "%";
    const swatch = (fill, cls) => h("i", { class: "ak-swatch" + (cls ? " " + cls : ""), style: "--fill:" + fill });
    const parts = [...KINDS.map((k) => ({ label: k.label, color: k.color, n: e.kinds[k.key] })), { label: "No split", color: "var(--cause-quiet)", n: e.noSplit }];
    const heldWidth = width(Math.min(e.reserved, Math.max(e.cap - e.spent, 0) / scale));
    const meter = h("div", { class: "ak-meter" },
      h("div", { class: "ak-meter__top" },
        h("span", { class: "ak-num" }, h("b", null, tokens(e.spent)), " spent \\u00b7 ", h("b", null, tokens(e.reserved)), " held \\u00b7 " + tokens(e.free) + " free"),
        h("span", { class: "ak-num ak-muted" }, "cap " + tokens(e.cap))),
      h("div", { class: "ak-meter__track", role: "img", "aria-label": tokens(e.spent) + " spent and " + tokens(e.reserved) + " held of " + tokens(e.cap) },
        parts.map((p) => h("span", { class: "ak-meter__fill", style: "width:" + width(p.n) + ";--fill:" + p.color })), h("span", { class: "ak-meter__fill ak-meter__fill--reserved", style: "width:" + heldWidth })),
      h("div", { class: "ak-meter__legend" },
        parts.filter((p, i) => i < KINDS.length || p.n).map((p) => h("span", null, swatch(p.color), " " + p.label + " ", h("b", { class: "ak-num" }, tokens(p.n)))),
        h("span", null, swatch("var(--color-accent-fg)", "ak-hatch"), " held ", h("b", { class: "ak-num" }, tokens(e.reserved)))));
    const stages = e.answer.stages;
    const fits = h("div", { class: "ak-fits", "aria-label": answerText(e.answer) }, stages.map((s) => h("span", null, muted(s.stage),
      s.own == null ? unknown("this Stage's cap is unreadable") : s.fits ? pill("success", "fits", tokens(s.own) + " needed") : pill("attention", "does not fit", s.reason))));
    const waits = stages.filter((s) => !s.fits && s.reason);
    return panel("budget-" + e.engine, wide, e.engine + " engine", meta,
      e.answer.canStart ? pill(waits.length ? "attention" : "success", waits.length ? "some wait" : "can start") : pill("danger", "none start"),
      body(meter, fits,
        waits.length ? h("div", { class: "ak-waits" }, waits.map((s) => h("div", { class: "ak-note ak-role-attention" }, mark("attention"), h("span", null, h("b", null, s.stage + " waits. "), s.reason)))) : null),
      h("div", { class: "ak-panel__sub" }, "Today's runs ", h("span", { class: "ak-badge" }, e.runs.length + e.running.length)),
      h("div", { class: "ak-panel__body ak-panel__body--flush" }, ledger(e)));
  }), typicalPanel(data.typical)];
};

// A count that could not be read shows as a message, never as a zero.
const specs = (data) => panel("specs", 12, "Specs", plural(data.specs.length, "spec"), null,
  data.specs.length
    ? table([{ label: "Spec", cls: "title" }, { label: "Sub-issues", num: true }, { label: "Queued", num: true }, { label: "Running", num: true }, { label: "Merged", num: true }, { label: "Closed", num: true }, { label: "Other", num: true }],
      data.specs.map((sp) => ({ cells: sp.counts
        ? [task(sp.issue, sp.title), sp.subIssues, sp.counts.queued, sp.counts.running, sp.counts.merged, sp.counts.closed, sp.counts.other]
        : [task(sp.issue, sp.title), sp.subIssues, ...[1, 2, 3, 4, 5].map(() => unknown("sub-issues unread: " + sp.unread))] })),
      { min: 640 })
    : body(empty("No open spec. Add factory:spec to a parent issue to hand the Factory a spec.")));

const KIND_ROLE = { "paused": "attention", "released-paused": "attention", "decision-request": "attention", "budget-notice": "attention", "refused": "danger", "gate-trip": "danger", "stopped": "severe" };
const feed = (data, repo) => panel("feed", 12, "Recent pauses, refusals and escalations", "last ${FEED_WINDOW_DAYS} days \\u00b7 " + data.items.length, null,
  data.items.length
    ? table(["When", "Task", "Kind", { label: "Reason", cls: "wrap" }, ""],
      data.items.map((i) => ({ cells: [when(i.at, repo.readAt) ?? unknown("no time recorded"), h("span", { class: "ak-mono" }, "#" + i.issue),
        pill(KIND_ROLE[i.kind] ?? "neutral", i.kind.replace(/-/g, " ")), i.reason,
        /^https:\\/\\/github\\.com\\//.test(i.url) ? h("a", { href: i.url, rel: "noreferrer", class: "ak-ext" }, "open") : muted("no link")] })),
      { min: 640 })
    : body(empty("No pause, refusal or escalation in the last ${FEED_WINDOW_DAYS} days.")));

const pct = (r) => r == null ? "\\u2014" : new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 }).format(r);
const secs = (s) => {
  if (s == null) return "\\u2014";
  const m = Math.round(s / 60), d = Math.floor(m / 1440), hr = Math.floor((m % 1440) / 60);
  return d ? d + "d" + (d < 3 && hr ? " " + hr + "h" : "") : hr ? hr + "h" + (hr < 3 && m % 60 ? " " + (m % 60) + "m" : "") : m + "m";
};
const num = (n) => n == null ? "\\u2014" : tokens(n);
const metricRow = (label, m) => [label, m.terminal, m.merged, pct(m.merge_rate), pct(m.first_pass.rate), secs(m.lead_time_seconds.median), secs(m.lead_time_seconds.p90), pct(m.escalation.rate), m.revert.reverted + " of " + m.revert.merged, num(m.tokens.median), num(m.tokens.total)];
const analytics = (data) => {
  const meta = "last " + data.days + " days" + (data.readAt ? " \\u00b7 read " + short(data.readAt) + " UTC" : "");
  const stale = data.error ? h("div", { class: "ak-note ak-role-attention" }, mark("attention"), h("span", null, h("b", null, "Stale. "), "The report read failed (" + data.error + ")." + (data.readAt ? " Showing the read of " + short(data.readAt) + " UTC." : " No read yet."))) : null;
  const p = panel("analytics", 12, "Analytics", meta, null);
  if (data.error) p.classList.add("is-stale");
  if (!data.engines.length) { p.append(body(stale ?? empty("The report has not been read yet."))); return p; }
  p.append(body(stale, data.engines.map((e) => {
    const o = e.report.overall;
    const metric = (label, value) => h("div", { class: "ak-metric" }, h("span", { class: "ak-tile__label" }, label), h("b", null, value));
    return h("div", { class: "ak-engine" },
      h("div", null, h("b", null, e.engine + " engine "), h("span", { class: "ak-mono ak-muted" }, e.identity)),
      h("div", { class: "ak-metrics" }, metric("Merge rate", pct(o.merge_rate)), metric("First pass", pct(o.first_pass.rate)), metric("Lead time p50", secs(o.lead_time_seconds.median)),
        metric("Lead time p90", secs(o.lead_time_seconds.p90)), metric("Escalated", pct(o.escalation.rate)), metric("Reverted", o.revert.reverted + " of " + o.revert.merged),
        metric("Specs entered", e.report.specs.entered), metric("Spec plans run", e.report.specs.spec_plans), metric("Specs closed", e.report.specs.closed)),
      h("div", { class: "ak-flush" }, table(["Tier", { label: "Done", num: true }, { label: "Merged", num: true }, { label: "Merge rate", num: true }, { label: "First pass", num: true }, { label: "Lead p50", num: true }, { label: "Lead p90", num: true }, { label: "Escalated", num: true }, { label: "Reverted", num: true }, { label: "Tokens median", num: true }, { label: "Tokens total", num: true }],
        [metricRow("All", o), ...Object.entries(e.report.tiers).map(([tier, m]) => metricRow(tier, m))].map((cells) => ({ cells })), { min: 820 })),
      e.report.warnings.map((w) => h("div", { class: "ak-note ak-role-attention", style: "margin-top:var(--space-4)" }, mark("attention"), h("span", null, w))));
  })));
  return p;
};

// The rows arrive as words from the model: unknown stays unknown, an estimate says so, and a rate
// carries its count and denominator.
const recovery = (data) => panel("recovery", 12, "CI recovery", "read only", null,
  h("div", { class: "ak-flush" }, table([{ label: "Figure", cls: "title" }, { label: "Value", cls: "wrap" }],
    data.rows.map((r) => ({ cells: [r.label, r.state === "unknown" ? unknown(r.text) : r.state === "estimated" ? [pill("attention", "estimated"), " " + r.text] : r.text] })), { min: 480 })),
  data.categories.length ? h("div", { class: "ak-flush" }, table([{ label: "Category", cls: "title" }, { label: "Runs", num: true }, { label: "Outcomes", cls: "wrap" }],
    data.categories.map((c) => ({ cells: [c.name, c.runs, c.outcomes] })), { min: 480 })) : null);

// One entry per panel, in page order. Another panel adds its own here.
const PANELS = [
  { id: "running", title: "What's running now", render: running },
  { id: "specs", title: "Specs", render: specs },
  { id: "budget", title: "Today against the Daily cap", render: budget },
  { id: "feed", title: "Recent pauses, refusals and escalations", render: feed },
  { id: "analytics", title: "Analytics", render: analytics },
  { id: "recovery", title: "CI recovery", render: recovery },
];

// The header's refresh control: what this page shows now, and Pause. Pause is kept for this tab
// in sessionStorage, so the address's hash stays free.
const LIVE = document.body.dataset.mode === "live";
const INTERVAL = Number(document.body.dataset.interval) || null;
let paused = LIVE && store("sessionStorage")?.getItem("ak-paused") === "1";
// The state on the page, and the newest pushed while paused: only Resume draws that one.
let shown = null;
let pending = null;
const button = (text, onClick, attrs) => { const b = h("button", { type: "button", class: "ak-btn ak-btn--sm", ...attrs }, text); b.addEventListener("click", onClick); return b; };
const refresh = (state) => {
  const readAt = state.model ? Object.values(state.model.repos)[0]?.readAt : null;
  const every = INTERVAL ? "every " + span(INTERVAL).replace(/m$/, " min") : null;
  let role, word, detail;
  if (!LIVE) [role, word, detail] = ["neutral", "Snapshot", readAt ? "read " + short(readAt) + " UTC" : null];
  else if (paused) [role, word, detail] = ["neutral", "Paused", "changes are held until you resume"];
  else if (state.error && !state.model) [role, word, detail] = ["danger", "Retrying", every];
  else if (state.error) {
    const age = Date.now() - Date.parse(readAt);
    [role, word, detail] = [INTERVAL && age > 3 * INTERVAL ? "severe" : "attention", "Stale", "last good read " + (age >= DAY ? short(readAt) + " UTC" : span(age) + " ago")];
  } else if (!state.model) [role, word, detail] = ["neutral", "Reading the tracker\\u2026", null];
  else [role, word, detail] = ["success", "Live", every];
  return h("span", { class: "ak-refresh ak-role-" + role, role: "status" }, mark(role), h("b", null, word), detail ? " \\u00b7 " + detail + " " : " ",
    LIVE ? button(paused ? "Resume" : "Pause", () => { paused = !paused; store("sessionStorage")?.setItem("ak-paused", paused ? "1" : "0"); const next = paused ? shown : pending ?? shown; pending = null; draw(next); }, { "aria-pressed": String(paused) }) : null);
};
const themeToggle = () => {
  const now = store("localStorage")?.getItem("ak-theme") ?? "system";
  return h("div", { class: "ak-theme", role: "group", "aria-label": "Theme" }, THEMES.map((t) =>
    button(t[0].toUpperCase() + t.slice(1), () => { store("localStorage")?.setItem("ak-theme", t); applyTheme(t); draw(shown); }, { class: null, "aria-pressed": String(t === now) })));
};

const draw = (state) => {
  shown = state;
  const repo = state.model ? Object.values(state.model.repos)[0] : null;
  const name = repo?.repo ?? document.body.dataset.repo ?? "Factory";
  const header = document.getElementById("header");
  header.replaceChildren(h("div", { class: "ak-header__in" },
    h("div", { class: "ak-header__title" }, h("span", { class: "ak-brand ak-label" }, "Factory"), h("h1", null, name),
      h("span", { class: "ak-header__meta" }, repo ? (state.error ? "Last good read " : "Read ") + short(repo.readAt) + " UTC" : state.error ? "Not read yet" : "Reading\\u2026")),
    h("div", { class: "ak-header__actions" }, refresh(state), themeToggle())));
  const root = document.getElementById("root");
  root.replaceChildren();
  const every = INTERVAL ? " The page reads again every " + span(INTERVAL).replace(/m$/, " min") + "." : "";
  if (state.error && !state.model) {
    root.append(h("div", { class: "ak-banner ak-role-danger", role: "alert" }, mark("danger"), h("div", { class: "ak-banner__body" },
      h("b", null, "The first read failed. "), state.error + ". Nothing has been read yet, so there is nothing to show." + every)),
      h("section", { class: "ak-panel" }, body(empty("No data yet. If this keeps failing, check that gh auth status works on this machine and that GitHub is up."))));
    return;
  }
  if (!state.model) {
    root.append(h("div", { class: "ak-loading" }, mark("neutral"), "Reading the tracker\\u2026 the first read can take a minute."),
      h("div", { class: "ak-grid", style: "margin-top:var(--space-6)" }, [["What\\u2019s running now", 8], ["Engines", 4], ["Today against the Daily cap", 12]].map(([t, s]) =>
        panel(null, s, t, null, null, body(h("div", { class: "ak-skel-lines" }, ["92%", "78%", "85%"].map((w) => h("div", { class: "ak-skel", style: "width:" + w }))))))));
    return;
  }
  // One banner at most: a stale read, with the read's own warnings inside it.
  const warnings = repo.warnings;
  if (state.error || warnings.length) {
    const role = "attention";
    const list = warnings.length ? h("ul", null, warnings.map((w) => h("li", null, w))) : null;
    root.append(h("div", { class: "ak-banner ak-role-" + role, role: "status" }, mark(role), h("div", { class: "ak-banner__body" },
      state.error
        ? [h("b", null, "Stale. "), "The last read failed (" + state.error + "). Everything below is from the read of " + short(repo.readAt) + " UTC." + every]
        : [h("b", null, warnings.length === 1 ? "One part of this read is missing or uses a default. " : warnings.length + " parts of this read are missing or use defaults. "), "Each panel shows what it could read."],
      list)));
  }
  root.append(summary(repo));
  const grid = h("div", { class: "ak-grid" });
  for (const p of PANELS) {
    if (!repo.panels[p.id]) continue;
    const drawn = [p.render(repo.panels[p.id], repo)].flat();
    for (const section of drawn) {
      if (state.error && section.classList.contains("ak-panel")) section.classList.add("is-stale");
      grid.append(section);
    }
  }
  root.append(grid);
};
draw(JSON.parse(document.getElementById("state").textContent));
if (LIVE) {
  const events = new EventSource("/events");
  events.addEventListener("state", (e) => { const s = JSON.parse(e.data); if (paused) pending = s; else draw(s); });
}
`;

/** JSON that is safe inside a `<script type="application/json">`: no `<` can close it. */
export const embedJson = (value) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);

/**
 * @param {{ state: { model: object | null, stale: boolean, error: string | null }, mode: "live" | "once", intervalMs?: number, repo?: string }} input
 *   `repo` names the page before its first read lands.
 * @returns {string} the whole page
 */
export function renderPage({ state, mode, intervalMs, repo }) {
  const interval =
    Number.isInteger(intervalMs) && intervalMs > 0 ? ` data-interval="${intervalMs}"` : "";
  const named =
    typeof repo === "string" && repo ? ` data-repo="${repo.replace(/[^\w./-]/g, "")}"` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Factory dashboard</title>
<style>${THEME}
${PAGE_STYLE}</style>
</head>
<body class="ak" data-mode="${mode}"${interval}${named}>
<header class="ak-header" id="header"></header>
<main class="ak-container" id="root"></main>
<script type="application/json" id="state">${embedJson(state)}</script>
<script>${SCRIPT.replace(/^[ \t]+/gm, "").replace(/^\/\/.*\n/gm, "")}</script>
</body>
</html>
`;
}
