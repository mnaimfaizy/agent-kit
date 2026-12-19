// The report as text for a person, and as stable JSON. Pure.

import { recoveryLines } from "./recovery-render.mjs";

const pct = (r) => (r === null ? "n/a" : `${Math.round(r * 1000) / 10}%`);
const num = (n) => (n === null ? "n/a" : String(n));

function duration(seconds) {
  if (seconds === null) return "n/a";
  const h = seconds / 3600;
  return h >= 48 ? `${Math.round((h / 24) * 10) / 10}d` : `${Math.round(h * 10) / 10}h`;
}

function pad(rows) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r) =>
    r
      .map((c, i) => String(c).padEnd(widths[i]))
      .join("  ")
      .trimEnd(),
  );
}

function metricRow(label, m) {
  return [
    label,
    m.terminal,
    pct(m.merge_rate),
    pct(m.first_pass.rate),
    `${duration(m.lead_time_seconds.median)} / ${duration(m.lead_time_seconds.p90)}`,
    pct(m.escalation.rate),
    pct(m.revert.rate),
    `${num(m.tokens.median)} / ${m.tokens.total}`,
  ];
}

const mark = (met) => (met === null ? "-" : met ? "met" : "not met");

/** The text report. */
export function renderText(report) {
  const out = [];
  out.push(
    `Factory report for ${report.repo}: ${report.overall.terminal} terminal tasks in the last ${report.window.days} days (${report.window.since} to ${report.window.until})`,
    "",
  );
  const head = [
    "",
    "tasks",
    "merge",
    "first-pass",
    "lead median/p90",
    "escalation",
    "revert 7d",
    "tokens median/total",
  ];
  const rows = [head, metricRow("all", report.overall)];
  for (const [tier, m] of Object.entries(report.tiers)) {
    if (m.terminal) rows.push(metricRow(tier, m));
  }
  out.push(...pad(rows), "");
  out.push("By merge path (merged tasks):");
  out.push(
    ...pad(
      Object.entries(report.merge_paths).map(([path, p]) => [
        path,
        p.merged,
        `lead ${duration(p.lead_time_seconds.median)} / ${duration(p.lead_time_seconds.p90)}`,
        `revert ${pct(p.revert.rate)} (${p.revert.reverted}/${p.revert.merged})`,
      ]),
    ),
    "",
  );
  const t = report.token_totals;
  out.push(
    `Token totals over merged tasks: ${t.stage_runs} Stage runs, ${t.counted} counted, ${t.missing} missing, ${t.edited} edited (the last two at the Stage's cap).`,
    "",
  );

  const countLine = (label, c) => {
    const byTier = Object.entries(c.tiers)
      .filter(([, n]) => n.total)
      .map(([tier, n]) => `${tier} ${n.total}`);
    return `${label}: ${c.total}, on ${c.tasks} of ${report.overall.terminal} terminal tasks${byTier.length ? ` (${byTier.join(", ")})` : ""}.`;
  };
  out.push(
    countLine("Conflicts", report.conflicts),
    countLine("Resolutions", report.resolutions),
    `Specs: ${report.specs.entered} entered, ${report.specs.spec_plans} Spec plans run, ${report.specs.closed} closed (${report.specs.closed_by_factory} by the Factory).`,
    "",
  );

  const r = report.rollout;
  if (r.problems?.length) {
    out.push(`Rollout phase: unknown (${r.problems.join("; ")}).`);
  } else if (r.phase === null) {
    out.push(
      r.candidates.length
        ? `Rollout phase: Phase ${r.candidates.join(" or ")} (the Kill switch could not be read).`
        : "Rollout phase: the effective config matches no phase.",
    );
  } else {
    out.push(`Rollout phase: Phase ${r.phase}, ${r.name}.`);
  }
  out.push(
    `  Kill switch ${r.effective.kill_switch ?? "unread"}, plan_approval ${r.effective.plan_approval}, merge.mode ${r.effective.merge_mode}, auto_tiers [${r.effective.auto_tiers.join(", ")}].`,
  );
  if (r.next) {
    out.push(`Next, Phase ${r.next.phase}: ${r.next.bar}. Bar ${mark(r.next.met)}.`);
    for (const c of r.next.checks) {
      out.push(
        `  ${c.met ? "[x]" : "[ ]"} ${c.name}: ${c.value === null ? "n/a" : c.value}${c.want ? ` (want ${c.want})` : ""}`,
      );
    }
  }
  if (report.gate) {
    const g = report.gate;
    out.push(
      "",
      `Shadow-to-on bar (${g.bar.decisions} decisions over ${g.bar.days} days, none reverted within ${g.bar.revert_days}):`,
    );
    out.push(
      `  Latest trip: ${g.latest_trip ?? "none"}${g.latest_trip ? " (counted from here)" : ""}`,
    );
    for (const [tier, s] of Object.entries(g.tiers)) {
      out.push(
        `  ${tier}: ${s.confirmed} confirmed of ${s.would_merge} would-merge and ${s.tier_only_holds} tier-only holds; ${s.diverged} diverged, ${s.reverted} reverted, ${s.pending} pending, ${s.days} days. Bar ${mark(s.met)}.`,
      );
      for (const c of s.checks) out.push(`    ${c.met ? "[x]" : "[ ]"} ${c.name}: ${c.value}`);
    }
  }
  out.push(...recoveryLines(report.ci_recovery));
  for (const w of report.warnings) out.push("", `warning: ${w}`);
  return out.join("\n");
}

/** The JSON report: two-space indented, keys in the order `buildReport` builds them. */
export const renderJson = (report) => JSON.stringify(report, null, 2);
