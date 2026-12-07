// The Factory dashboard's page: one self-contained HTML string, no external file, font or script.
// The page only reads: it has no form, no button that writes and no token. Everything from the
// tracker (issue titles included) reaches the DOM through `textContent`, never as markup.
//
// The four panels (What's running now, Today against the Daily cap, Recent pauses, refusals and
// escalations, Analytics): the script keeps a `PANELS` list, and each panel is one function from
// the model's `panels.<id>` to a section. Another panel adds an entry there and a key in
// `model.mjs`, and restructures nothing.

import { FEED_WINDOW_DAYS } from "../sweep/feed.mjs";

const STYLE = `
:root { color-scheme: light dark; --bg:#fff; --fg:#1b1f24; --muted:#59636e; --line:#d1d9e0; --warn:#9a6700; --bad:#cf222e; --ok:#1a7f37; }
@media (prefers-color-scheme: dark) { :root { --bg:#0d1117; --fg:#e6edf3; --muted:#8b949e; --line:#30363d; --warn:#d29922; --bad:#ff7b72; --ok:#3fb950; } }
body { font: 14px/1.45 system-ui, sans-serif; background: var(--bg); color: var(--fg); margin: 0 auto; max-width: 70rem; padding: 1rem 16px 3rem; }
h1 { font-size: 1.25rem; margin: 0 0 .25rem; } h2 { font-size: 1.05rem; margin: 1.5rem 0 .5rem; } h3 { font-size: .95rem; margin: 1rem 0 .25rem; }
.muted { color: var(--muted); } .overdue { color: var(--bad); font-weight: 600; } .warn { color: var(--warn); } .ok { color: var(--ok); }
.banner { border: 1px solid var(--warn); color: var(--warn); padding: .5rem .75rem; border-radius: 6px; margin: .75rem 0; }
.table-wrap { overflow-x: auto; } table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: .3rem .6rem; border-bottom: 1px solid var(--line); white-space: nowrap; } th { color: var(--muted); font-weight: 600; }
section { border-top: 1px solid var(--line); }
`;

// The client script. `STATE` is the first state; in live mode `/events` pushes each change.
const SCRIPT = `
const h = (tag, attrs, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) if (v != null) el.setAttribute(k, v);
  for (const kid of kids.flat()) if (kid != null) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
};
const table = (head, rows, empty) => rows.length
  ? h("div", { class: "table-wrap" }, h("table", null, h("thead", null, h("tr", null, head.map((c) => h("th", null, c)))), h("tbody", null, rows.map((r) => h("tr", null, r.map((c) => h("td", null, c)))))))
  : h("p", { class: "muted" }, empty);
const runCell = (claim) => {
  if (claim.engine !== "workflow") return h("span", { class: "muted" }, "n/a");
  const r = claim.actionsRun;
  if (r == null) return h("span", { class: "muted" }, "no run found");
  if (r.unread) return h("span", { class: "warn", title: r.unread }, "unread");
  const label = r.status + (r.conclusion ? " (" + r.conclusion + ")" : "");
  return r.url ? h("a", { href: r.url, rel: "noreferrer noopener", target: "_blank" }, label) : label;
};
const running = (data) => {
  const out = h("div", null);
  out.append(h("h3", null, "Claims"), table(
    ["Task", "Stage", "Attempt", "Engine", "Claimed at", "Expires at", "Actions run", ""],
    data.claims.map((c) => ["#" + c.issue + " " + c.title, c.stage, c.attempt, c.engine, c.claimedAt, c.expiresAt, runCell(c), c.overdue ? h("span", { class: "overdue" }, "overdue") : ""]),
    "No live Claim."));
  out.append(h("h3", null, "Stage checks pending"), table(
    ["Task", "Stage", "Head", "Pending since", ""],
    data.checks.map((c) => ["#" + c.issue + " " + c.title, c.stage, c.head.slice(0, 7), c.pendingSince ?? "unknown", c.overdue ? h("span", { class: "overdue" }, "overdue") : ""]),
    "No Stage check is pending."));
  const o = data.orchestrate;
  out.append(h("h3", null, "Orchestrate engine: Engine lease"),
    o.lease ? h("p", null, "Held by " + o.lease.host + ", until " + o.lease.expires + ".") : h("p", { class: "muted" }, o.identity ? "No Engine lease stands." : "The engine's login is unknown, so no lease is looked for."));
  const k = data.workflow.killSwitch;
  out.append(h("h3", null, "Workflow engine: Kill switch"),
    h("p", { class: k === "true" ? "ok" : "warn" }, k === "true" ? "On (AGENT_KIT_FACTORY_ENABLED is true)." : k === "false" ? "Off: nothing is claimed or moved." : "Unknown: the variable was not readable."));
  return out;
};
const tokens = (n) => n.toLocaleString("en-US") + " tokens";
const answerText = (a) => {
  if (a.canStart) {
    const waits = a.stages.filter((s) => !s.fits).map((s) => s.stage);
    return waits.length
      ? "A new Claim can start, except for the Stages that wait: " + waits.join(", ") + "."
      : "A new Claim can start.";
  }
  return "No new Claim can start: " + a.reason;
};
const budget = (data) => {
  const out = h("div", null);
  if (data.status === "none") {
    out.append(h("p", { class: "muted" }, "No Daily cap is configured (set budget.daily_tokens in the factory config, or the AGENT_KIT_FACTORY_DAILY_TOKENS variable), so nothing limits a new Claim."));
    return out;
  }
  for (const e of data.engines) {
    out.append(h("h3", null, e.engine + " engine"));
    if (e.blocked) {
      // The sweep's own wording, carried by the model from admissionOf(): the page does not rebuild it.
      out.append(h("p", { class: "warn" }, e.answer.reason + "."));
      continue;
    }
    out.append(
      h("p", null, "Since 00:00 UTC: " + tokens(e.spent) + " spent, " + tokens(e.reserved) + " reserved, of a cap of " + tokens(e.cap) + " (" + e.source + ")."),
      h("p", { class: e.answer.canStart ? "ok" : "warn" }, answerText(e.answer)));
    out.append(table(["Stage", "Cap", "Answer"],
      e.answer.stages.map((s) => [s.stage, s.own == null ? "unreadable" : tokens(s.own), s.fits ? "fits" : s.reason]),
      "No Stage."));
    out.append(h("h3", null, "Reservations"), table(["Task", "Stage", "Tokens held"],
      e.reservations.map((r) => ["#" + r.issue + (r.title ? " " + r.title : ""), r.stage, tokens(r.tokens)]),
      "No Stage is running, so nothing is reserved."));
  }
  return out;
};
const feed = (data) => table(["When", "Task", "Kind", "Reason", "Link"],
  data.items.map((i) => [i.at ?? "unknown", "#" + i.issue, i.kind, i.reason,
    /^https:\\/\\/github\\.com\\//.test(i.url) ? h("a", { href: i.url, rel: "noreferrer" }, "open") : "no link"]),
  "No pause, refusal or escalation in the last ${FEED_WINDOW_DAYS} days.");
const pct = (r) => r == null ? "n/a" : new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 }).format(r);
const secs = (s) => s == null ? "n/a" : new Intl.NumberFormat("en-US", { style: "unit", unit: "second", unitDisplay: "narrow" }).format(s);
const num = (n) => n == null ? "n/a" : n.toLocaleString("en-US");
const metricRow = (label, m) => [label, m.terminal, m.merged, pct(m.merge_rate), pct(m.first_pass.rate), secs(m.lead_time_seconds.median), secs(m.lead_time_seconds.p90), pct(m.escalation.rate), m.revert.reverted + " of " + m.revert.merged, num(m.tokens.median), num(m.tokens.total)];
const analytics = (data) => {
  const out = h("div", null);
  if (data.error) out.append(h("p", { class: "warn" }, "Stale: the report read failed (" + data.error + ")." + (data.readAt ? " Showing the read of " + data.readAt + "." : " No read yet.")));
  if (!data.engines.length) { if (!data.error) out.append(h("p", { class: "muted" }, "The report has not been read yet.")); return out; }
  out.append(h("p", { class: "muted" }, "The last " + data.days + " days, as factory report computes them. Read at " + data.readAt + "."));
  for (const e of data.engines) {
    out.append(h("h3", null, e.engine + " engine (" + e.identity + ")"));
    out.append(table(["", "Terminal", "Merged", "Merge rate", "First pass", "Lead median", "Lead p90", "Escalated", "Reverted", "Tokens median", "Tokens total"],
      [metricRow("All", e.report.overall), ...Object.entries(e.report.tiers).map(([tier, m]) => metricRow(tier, m))], "No task."));
    for (const w of e.report.warnings) out.append(h("p", { class: "warn" }, w));
  }
  return out;
};
// One entry per panel, in page order: the four panels above. Another panel adds its own here.
const PANELS = [
  { id: "running", title: "What's running now", render: running },
  { id: "budget", title: "Today against the Daily cap", render: budget },
  { id: "feed", title: "Recent pauses, refusals and escalations", render: feed },
  { id: "analytics", title: "Analytics", render: analytics },
];
const draw = (state) => {
  const root = document.getElementById("root");
  root.replaceChildren();
  const banner = document.getElementById("banner");
  banner.replaceChildren();
  if (state.error) banner.append(h("div", { class: "banner" }, "Stale: the last read failed (" + state.error + "). Showing the read of " + (state.model ? Object.values(state.model.repos)[0].readAt : "no read yet") + "."));
  if (!state.model) { root.append(h("p", { class: "muted" }, "Reading the tracker...")); return; }
  for (const repo of Object.values(state.model.repos)) {
    root.append(h("h1", null, repo.repo), h("p", { class: "muted" }, "Read at " + repo.readAt));
    for (const w of repo.warnings) root.append(h("p", { class: "warn" }, w));
    for (const panel of PANELS) {
      if (repo.panels[panel.id]) root.append(h("section", { id: panel.id }, h("h2", null, panel.title), panel.render(repo.panels[panel.id])));
    }
  }
};
draw(JSON.parse(document.getElementById("state").textContent));
if (document.body.dataset.mode === "live") {
  const events = new EventSource("/events");
  events.addEventListener("state", (e) => draw(JSON.parse(e.data)));
}
`;

/** JSON that is safe inside a `<script type="application/json">`: no `<` can close it. */
export const embedJson = (value) =>
  JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/[\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16)}`);

/**
 * @param {{ state: { model: object | null, stale: boolean, error: string | null }, mode: "live" | "once" }} input
 * @returns {string} the whole page
 */
export function renderPage({ state, mode }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Factory dashboard</title>
<style>${STYLE}</style>
</head>
<body data-mode="${mode}">
<div id="banner"></div>
<div id="root"></div>
<script type="application/json" id="state">${embedJson(state)}</script>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
