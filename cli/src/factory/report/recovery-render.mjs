// The text report and the dashboard draw these same rows, so the two forms cannot disagree.

const pct = (r) => `${Math.round(r * 1000) / 10}%`;

function duration(seconds) {
  if (seconds === null) return "n/a";
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  const h = seconds / 3600;
  return h >= 48 ? `${Math.round((h / 24) * 10) / 10}d` : `${Math.round(h * 10) / 10}h`;
}

/** A figure as a person reads it: a count always beside its denominator, a missing one never a zero. */
export function figureText(f) {
  if (f.state === "unknown") return `unknown (${f.reason})`;
  if (f.state === "estimated") {
    const gap = f.of > f.priced ? `; priced ${f.priced} of ${f.of} runs` : "";
    return `about $${f.usd.toFixed(2)} (${f.basis}${gap})`;
  }
  if ("denominator" in f)
    return `${f.count} of ${f.denominator}${f.rate === null ? " (no rate)" : ` (${pct(f.rate)})`}`;
  return String(f.value);
}

const listed = (outcomes) =>
  Object.entries(outcomes)
    .filter(([, n]) => n)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ") || "none";

const row = (label, state, text) => ({ label, state, text });
const ofFigure = (label, f) => row(label, f.state, figureText(f));

function spanRow(label, s) {
  if (s.state === "unknown") return ofFigure(label, s);
  const of = s.of === undefined ? "" : ` of ${s.of} resolved`;
  const gap = s.unmeasured ? `, ${s.unmeasured} with no provable start` : "";
  return row(
    label,
    "known",
    `${s.measured} measured${of}${gap}; median ${duration(s.median)}, p90 ${duration(s.p90)}`,
  );
}

function trackerRows(t) {
  const r = t.repairs;
  const h = t.holds;
  return [
    h.state === "unknown"
      ? ofFigure("Active holds", h)
      : row(
          "Active holds",
          "known",
          `${figureText(h.tasks)} open tasks (${
            h.overdue === null
              ? `${h.active} held; whether any is past the escalation time is unknown, the config could not be read`
              : `${h.waiting} waiting, ${h.overdue} past the escalation time of ${h.escalate_after_hours}h`
          })`,
        ),
    ...(r.state === "unknown"
      ? [ofFigure("Repair runs", r)]
      : [
          row("Repair runs", "known", `${r.runs}; ${listed(r.outcomes)}`),
          ofFigure("Repairs pushed, of all runs", r.pushed),
          ofFigure("Still red after a push", r.still_red),
          ofFigure("Corrected in one round", r.correction),
        ]),
    spanRow("Failure note to repair push", t.push_seconds),
  ];
}

function costRows(c) {
  if (c.state === "unknown") return [ofFigure("Recovery cost", c)];
  const m = c.measured_tokens;
  return [
    row(
      "Tokens, measured",
      "known",
      `${m.value} over ${m.runs} of ${c.model_started} runs that started a model; ${c.unmeasured_runs} unmeasured, charged at their reservation (${c.charged_tokens} charged in all)${c.unreadable ? `; ${c.unreadable} unreadable reservations not counted` : ""}`,
    ),
    ofFigure("Price, estimated", c.estimated_price),
    ofFigure("Runs refused by a budget", c.refusals),
  ];
}

function monitoringRow(m) {
  if (m.state === "unknown") return ofFigure("Monitoring", m);
  const seen =
    m.last_observation.state === "unknown"
      ? `unknown (${m.last_observation.reason})`
      : m.last_observation.seen
        ? m.last_observation.stale
          ? "stale"
          : "fresh"
        : "none recorded";
  const problems =
    m.permission_problems.state === "unknown"
      ? `permission problems unknown (${m.permission_problems.reason})`
      : `${m.permission_problems.value} permission problems`;
  return row(
    "Monitoring",
    "known",
    `${m.status}; last observation ${seen}; ${problems}; ${m.notification_failures} notification failures (${m.gave_up} gave up)`,
  );
}

function recordRows(rec) {
  if (rec.state === "unknown") return [ofFigure("Recovery records", rec)];
  const i = rec.incidents;
  const p = rec.proposals;
  return [
    i.state === "unknown"
      ? ofFigure("Incidents", i)
      : row(
          "Incidents",
          "known",
          `${i.total} in the window, ${i.open} open, ${figureText(i.resolved_share)} resolved${i.unreadable ? `; ${i.unreadable} unreadable records` : ""}`,
        ),
    spanRow("Recovery time", rec.recovery_seconds),
    ...costRows(rec.costs),
    p.state === "unknown"
      ? ofFigure("Proposals accepted", p)
      : row("Proposals accepted", "known", `${figureText(p.accepted)} decided`),
    monitoringRow(rec.monitoring),
  ];
}

/**
 * What a reader is shown of the section.
 * @returns {{ rows: { label: string, state: "known" | "unknown" | "estimated", text: string }[], categories: { name: string, runs: number, outcomes: string }[] }}
 */
export function recoveryRowsOf(section) {
  return {
    rows: [...trackerRows(section.tracker), ...recordRows(section.records)],
    categories: Object.entries(section.tracker.repairs.categories ?? {})
      .filter(([, c]) => c.runs)
      .map(([name, c]) => ({ name, runs: c.runs, outcomes: listed(c.outcomes) })),
  };
}

/** The lines of the text report's section, or none when the report carries no CI recovery data. */
export function recoveryLines(section) {
  if (!section) return [];
  const { rows, categories } = recoveryRowsOf(section);
  return [
    "",
    "CI recovery (read only: nothing here starts, retries or publishes anything):",
    ...rows.map((r) => `  ${r.label}: ${r.text}`),
    ...categories.map((c) => `  ${c.name}: ${c.runs} (${c.outcomes})`),
  ];
}
