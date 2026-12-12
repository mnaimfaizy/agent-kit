// PROTOTYPE, throwaway: runs after the real page's script and shares its globals (h, pill, table,
// panel, body, tokens, PANELS, summary, draw, shown...). It swaps the Daily cap section's renderer
// for the variant in `?variant=` and adds the floating switcher.
const C = JSON.parse(document.getElementById("cost-proto").textContent);
const VARIANTS = [
  ["A", "In place"],
  ["B", "Run ledger"],
  ["C", "Two lenses"],
];
const params = new URLSearchParams(location.search);
let variant = VARIANTS.some((v) => v[0] === params.get("variant")) ? params.get("variant") : "A";

const KINDS = [
  { k: "input", label: "Input", color: "var(--chart-1)" },
  { k: "cw", label: "Cache write", color: "var(--chart-7)" },
  { k: "cr", label: "Cache read", color: "var(--chart-6)" },
  { k: "out", label: "Output", color: "var(--chart-5)" },
];
const SUB = C.paid === "sub";
const money = (x) => "$" + x.toFixed(2);
const est = (x) => (x == null ? null : "≈ " + money(x));
const sw = (color, cls) =>
  h("i", { class: "ak-swatch" + (cls ? " " + cls : ""), style: "--fill:" + color });
const engineOf = (e) => C.engines[e.engine];
const dateLabel = (iso) => {
  const d = new Date(iso + "T00:00:00Z");
  return d.getUTCDate() + " " + MONTHS[d.getUTCMonth()];
};

const costLine = (ed) =>
  SUB
    ? "paid by a subscription: not billed per token"
    : est(ed.costTotal) +
      " estimated" +
      (ed.unpriced ? " · " + plural(ed.unpriced, "run") + " with no price" : "");
const priceNote = () =>
  h(
    "div",
    {
      class: "ak-note ak-role-" + (C.priceList.stale ? "attention" : "neutral"),
      style: "margin-top:var(--space-5)",
    },
    mark(C.priceList.stale ? "attention" : "neutral"),
    h(
      "span",
      null,
      C.priceList.stale ? h("b", null, "Prices may be out of date. ") : null,
      "Price list last checked " +
        dateLabel(C.priceList.checked) +
        " (" +
        plural(C.priceList.age, "day") +
        " ago). Estimates are display only: only the Daily cap starts or stops work. ",
      muted("Sample prices in this prototype."),
    ),
  );

// The Daily cap meter with spent split by kind; the part with no split (unknown totals, Claims
// that left no release) in the quiet colour; held hatched.
const splitMeter = (e, ed, opts) => {
  const scale = e.spent > e.cap ? e.cap / e.spent : 1;
  const w = (n) => Math.max(n / e.cap, 0) * 100 * scale + "%";
  const free = Math.max(e.cap - e.spent - e.reserved, 0);
  const segs = KINDS.map((k) =>
    h("span", {
      class: "ak-meter__fill",
      style: "width:" + w(ed.kinds[k.k]) + ";--fill:" + k.color,
      title: k.label + " " + tokens(ed.kinds[k.k]),
    }),
  );
  if (ed.noSplit)
    segs.push(
      h("span", {
        class: "ak-meter__fill",
        style: "width:" + w(ed.noSplit) + ";--fill:var(--cause-quiet)",
        title: "no split " + tokens(ed.noSplit),
      }),
    );
  const heldW = (Math.min(e.reserved, Math.max(e.cap - e.spent, 0)) / e.cap) * 100 + "%";
  segs.push(
    h("span", { class: "ak-meter__fill ak-meter__fill--reserved", style: "width:" + heldW }),
  );
  return h(
    "div",
    { class: "ak-meter" },
    opts?.top === false
      ? null
      : h(
          "div",
          { class: "ak-meter__top" },
          h(
            "span",
            { class: "ak-num" },
            h("b", null, tokens(e.spent)),
            " spent · ",
            h("b", null, tokens(e.reserved)),
            " held · " + tokens(free) + " free",
          ),
          h("span", { class: "ak-num ak-muted" }, "cap " + tokens(e.cap)),
        ),
    h(
      "div",
      {
        class: "ak-meter__track",
        style: opts?.tall ? "height:16px" : null,
        role: "img",
        "aria-label":
          tokens(e.spent) + " spent and " + tokens(e.reserved) + " held of " + tokens(e.cap),
      },
      segs,
    ),
    opts?.legend === false
      ? null
      : h(
          "div",
          { class: "ak-meter__legend" },
          KINDS.map((k) =>
            h(
              "span",
              null,
              sw(k.color),
              " " + k.label + " ",
              h("b", { class: "ak-num" }, tokens(ed.kinds[k.k])),
            ),
          ),
          ed.noSplit
            ? h(
                "span",
                null,
                sw("var(--cause-quiet)"),
                " no split ",
                h("b", { class: "ak-num" }, tokens(ed.noSplit)),
              )
            : null,
          h(
            "span",
            null,
            sw("var(--color-accent-fg)", "ak-hatch"),
            " held ",
            h("b", { class: "ak-num" }, tokens(e.reserved)),
          ),
        ),
  );
};

const kindTable = (e, ed) => {
  const spent = e.spent || 1;
  const rows = KINDS.map((k) => ({
    cells: [
      h("span", null, sw(k.color), " " + k.label),
      tokens(ed.kinds[k.k]),
      percent(ed.kinds[k.k], spent),
      SUB ? muted("—") : est(ed.costs[k.k]),
    ],
  }));
  if (ed.noSplit)
    rows.push({
      cells: [
        muted("No split: charged at its cap"),
        tokens(ed.noSplit),
        percent(ed.noSplit, spent),
        muted("—"),
      ],
    });
  rows.push({
    cells: [
      h("b", null, "Spent today"),
      h("b", null, tokens(e.spent)),
      "100%",
      h("b", null, SUB ? "not billed" : est(ed.costTotal)),
    ],
  });
  return table(
    [
      "Kind",
      { label: "Tokens", num: true },
      { label: "Share", num: true },
      { label: "Est. cost", num: true },
    ],
    rows,
  );
};

const runRow = (r) =>
  r.kind === "split"
    ? [
        clock(new Date(r.endedAt)),
        h("span", { class: "ak-mono ak-muted" }, "#" + r.issue),
        r.stage,
        h("span", { class: "ak-mono" }, r.model),
        r.credential,
        tokens(r.split.input),
        tokens(r.split.cw),
        tokens(r.split.cr),
        tokens(r.split.out),
        h("b", null, tokens(r.total)),
        r.cost != null ? est(r.cost) : muted(r.label),
      ]
    : [
        clock(new Date(r.endedAt)),
        h("span", { class: "ak-mono ak-muted" }, "#" + r.issue),
        r.stage,
        muted("—"),
        muted("—"),
        "",
        "",
        "",
        "",
        r.kind === "unknown" ? h("span", { title: "charged at its cap" }, tokens(r.total)) : "0",
        r.kind === "unknown" ? pill("attention", "no total", r.label) : muted(r.label),
      ];
const RUN_HEAD = [
  "Ended",
  "Task",
  "Stage",
  "Model",
  "Paid by",
  { label: "Input", num: true },
  { label: "Cache write", num: true },
  { label: "Cache read", num: true },
  { label: "Output", num: true },
  { label: "Total", num: true },
  { label: "Est. cost", num: true },
];
const runsTable = (ed) =>
  ed.runs.length
    ? table(
        RUN_HEAD,
        [...ed.runs].reverse().map((r) => ({ cells: runRow(r) })),
        { min: 960 },
      )
    : empty("No run has finished today.");

const advisory = () => {
  const share = C.oneTask.hold / C.daily;
  const role = share >= 0.5 ? "attention" : "neutral";
  return h(
    "div",
    { class: "ak-note ak-role-" + role },
    mark(role),
    h(
      "span",
      null,
      h(
        "b",
        null,
        "One size-m task holds " +
          tokens(C.oneTask.hold) +
          " while it runs (" +
          percent(C.oneTask.hold, C.daily) +
          " of the Daily cap). ",
      ),
      "It typically uses " +
        tokens(C.oneTask.typical) +
        ". " +
        (share >= 0.5
          ? "Raise budget.daily_tokens, or lower the per-run caps toward typical use."
          : "The caps leave room for several tasks a day."),
    ),
  );
};
const capsTable = () =>
  table(
    [
      "Stage",
      { label: "Cap", num: true },
      { label: "Typical use", num: true },
      { label: "Runs (30 days)", num: true },
      { label: "Typical of cap", num: true },
      { label: "Cap of the day", num: true },
    ],
    C.caps.map((c) => ({
      cells: [
        c.stage,
        tokens(c.cap),
        c.runs < 3 ? muted("too few runs") : tokens(c.typical),
        c.runs,
        c.runs < 3 ? muted("—") : percent(c.typical, c.cap),
        percent(c.cap, C.daily),
      ],
    })),
  );

// A: the current panels, each with the split meter, the kinds and today's runs added.
const variantA = (data, repo) => {
  const out = budget(data, repo);
  if (data.status !== "ok") return out;
  for (const e of data.engines) {
    const p = out.find((s) => s.id === "budget-" + e.engine),
      ed = engineOf(e);
    if (!p || e.blocked || !ed) continue;
    p.querySelector(".ak-panel__meta").append(
      " · " + (SUB ? "not billed per token" : est(ed.costTotal) + " est."),
    );
    p.querySelector(".ak-meter").replaceWith(splitMeter(e, ed));
    const b = p.querySelector(".ak-panel__body");
    b.append(
      h("div", { class: "ak-panel__sub" }, "Spent by kind of token"),
      h("div", { class: "ak-flush" }, kindTable(e, ed)),
      h(
        "div",
        { class: "ak-panel__sub" },
        "Finished today ",
        h("span", { class: "ak-badge" }, ed.runs.length),
      ),
      h("div", { class: "ak-flush" }, runsTable(ed)),
      priceNote(),
    );
  }
  return [
    ...out,
    panel(
      "caps",
      12,
      "Per-run caps against typical use",
      "typical = median of finished runs, last 30 days",
      null,
      body(advisory()),
      h("div", { class: "ak-panel__body ak-panel__body--flush" }, capsTable()),
    ),
  ];
};

// B: one ledger per engine: every run of the day as a row, finished and running, totals at the foot.
const variantB = (data, repo) => {
  const title = h(
    "h2",
    { class: "ak-section-title" },
    "Today against the Daily cap ",
    h("small", null, "since 00:00 UTC · every run of the day"),
  );
  if (data.status !== "ok") return budget(data, repo);
  const wide = 12;
  return [
    title,
    ...data.engines.map((e) => {
      const ed = engineOf(e);
      if (e.blocked || !ed) return budget({ ...data, engines: [e] }, repo)[1];
      const free = Math.max(e.cap - e.spent - e.reserved, 0);
      const finished = ed.runs.map((r) => ({
        cells: [
          pill(
            r.kind === "unknown" ? "attention" : "success",
            r.kind === "unknown" ? "no total" : "done",
          ),
          ...runRow(r),
        ],
      }));
      const running = e.reservations.map((r) => ({
        cells: [
          pill("accent", "running"),
          muted("now"),
          h("span", { class: "ak-mono ak-muted" }, "#" + r.issue),
          r.stage,
          muted("—"),
          muted("—"),
          "",
          "",
          "",
          "",
          h("span", { class: "ak-hatch", style: "padding:0 4px" }, "held " + tokens(r.tokens)),
          muted("no split until it ends"),
        ],
      }));
      const k = (key) => h("b", null, tokens(ed.kinds[key]));
      const foot = [
        {
          cells: [
            h("b", null, "Spent"),
            "",
            "",
            "",
            "",
            "",
            k("input"),
            k("cw"),
            k("cr"),
            k("out"),
            h("b", null, tokens(e.spent)),
            h("b", null, SUB ? "not billed" : est(ed.costTotal)),
          ],
        },
        {
          cells: [
            h("b", null, "Held"),
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            h("b", null, tokens(e.reserved)),
            muted("—"),
          ],
        },
        {
          severe: e.spent >= e.cap,
          cells: [
            h("b", null, "Free"),
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            "",
            h("b", null, tokens(free) + " of " + tokens(e.cap)),
            "",
          ],
        },
      ];
      const fits = h(
        "div",
        { class: "ak-fits", style: "margin-top:var(--space-4)" },
        e.answer.stages.map((s) =>
          h(
            "span",
            null,
            muted(s.stage),
            s.fits
              ? pill("success", "fits", tokens(s.own) + " needed")
              : pill("attention", "waits", s.reason),
          ),
        ),
      );
      const chips = h(
        "div",
        { class: "ak-fits", style: "margin-top:var(--space-4)" },
        C.caps.map((c) =>
          h(
            "span",
            { class: "ak-badge", style: "height:auto;padding:4px 8px;font-size:var(--text-sm)" },
            c.stage +
              " · cap " +
              tokens(c.cap) +
              " · typical " +
              (c.runs < 3 ? "?" : tokens(c.typical)),
          ),
        ),
      );
      return panel(
        "budget-" + e.engine,
        wide,
        e.engine + " engine",
        ["cap " + tokens(e.cap), " · ", h("code", null, e.source ?? "budget.daily_tokens")],
        e.answer.canStart ? pill("success", "can start") : pill("danger", "none start"),
        body(splitMeter(e, ed, { legend: false }), fits),
        h(
          "div",
          { class: "ak-panel__body ak-panel__body--flush" },
          table(["Status", ...RUN_HEAD], [...finished, ...running, ...foot], { min: 1080 }),
        ),
        body(h("div", { class: "ak-panel__sub" }, "Per-run caps"), advisory(), chips, priceNote()),
      );
    }),
  ];
};

// C: two lenses per engine: the Daily cap (enforced, tokens) beside the estimated cost (display
// only, money); the caps drawn against the day; the runs folded away.
const bar = (part, whole, color) =>
  h(
    "div",
    { style: "height:8px;border-radius:2px;background:var(--color-bg-subtle);overflow:hidden" },
    h("div", {
      style:
        "height:100%;width:" + Math.min(part / (whole || 1), 1) * 100 + "%;background:" + color,
    }),
  );
const variantC = (data, repo) => {
  const title = h(
    "h2",
    { class: "ak-section-title" },
    "Today against the Daily cap ",
    h("small", null, "tokens decide; money is an estimate"),
  );
  if (data.status !== "ok") return budget(data, repo);
  const out = [title];
  for (const e of data.engines) {
    const ed = engineOf(e);
    if (e.blocked || !ed) {
      out.push(budget({ ...data, engines: [e] }, repo)[1]);
      continue;
    }
    const pctSpent = percent(e.spent, e.cap);
    out.push(
      panel(
        "budget-" + e.engine,
        6,
        "Daily cap · " + e.engine,
        "enforced, in tokens",
        e.answer.canStart ? pill("success", "can start") : pill("danger", "none start"),
        body(
          h(
            "div",
            {
              style:
                "display:flex;align-items:baseline;gap:var(--space-4);margin-bottom:var(--space-5)",
            },
            h(
              "span",
              {
                class: "ak-tile__value",
                style: e.spent >= e.cap ? "color:var(--color-severe-fg)" : null,
              },
              pctSpent,
            ),
            muted("spent · + " + percent(e.reserved, e.cap) + " held · cap " + tokens(e.cap)),
          ),
          splitMeter(e, ed, { tall: true }),
          h(
            "div",
            { class: "ak-fits" },
            e.answer.stages.map((s) =>
              h(
                "span",
                null,
                muted(s.stage),
                s.fits ? pill("success", "fits") : pill("attention", "waits", s.reason),
              ),
            ),
          ),
          e.reservations.length
            ? h(
                "div",
                { class: "ak-muted", style: "margin-top:var(--space-5);font-size:var(--text-sm)" },
                "Held by " +
                  e.reservations
                    .map((r) => "#" + r.issue + " " + r.stage + " " + tokens(r.tokens))
                    .join(" · "),
              )
            : null,
        ),
      ),
    );
    const spent = e.spent || 1;
    const costTotal = ed.costTotal || 1;
    const lens = SUB
      ? [
          h("span", { class: "ak-tile__value ak-tile__value--word" }, "Not billed per token"),
          muted(" paid by a subscription"),
        ]
      : [
          h("span", { class: "ak-tile__value" }, est(ed.costTotal)),
          muted(
            " today · " +
              plural(ed.priced, "priced run") +
              (ed.unpriced ? " · " + ed.unpriced + " with no price" : ""),
          ),
        ];
    out.push(
      panel(
        "cost-" + e.engine,
        6,
        "Estimated cost · " + e.engine,
        "display only, from the Price list",
        null,
        body(
          h(
            "div",
            {
              style:
                "display:flex;align-items:baseline;gap:var(--space-4);flex-wrap:wrap;margin-bottom:var(--space-5)",
            },
            lens,
          ),
          h(
            "div",
            { class: "ak-label", style: "margin-bottom:var(--space-3)" },
            SUB ? "Share of tokens" : "Share of tokens (top) and of cost (below)",
          ),
          h(
            "div",
            {
              style:
                "display:grid;grid-template-columns:110px 1fr 56px;gap:6px 12px;align-items:center;font-size:var(--text-sm)",
            },
            KINDS.map((k) => [
              h("span", null, sw(k.color), " " + k.label),
              h(
                "div",
                { style: "display:grid;gap:3px" },
                bar(ed.kinds[k.k], spent, k.color),
                SUB ? null : bar(ed.costs[k.k], costTotal, "var(--color-fg-muted)"),
              ),
              h(
                "span",
                { class: "ak-num", style: "text-align:right" },
                percent(ed.kinds[k.k], spent),
                SUB ? null : h("br"),
                SUB ? null : muted(percent(ed.costs[k.k], costTotal)),
              ),
            ]),
          ),
          h(
            "div",
            { class: "ak-label", style: "margin:var(--space-6) 0 var(--space-3)" },
            "By Stage",
          ),
          h(
            "dl",
            { class: "ak-facts" },
            Object.entries(ed.byStage).map(([s, v]) => [
              h("dt", null, s),
              h("dd", { class: "ak-num" }, tokens(v.tokens) + (SUB ? "" : " · " + est(v.cost))),
            ]),
          ),
          priceNote(),
        ),
      ),
    );
  }
  const scale = Math.max(C.daily, ...C.caps.map((c) => c.cap));
  const capRows = [
    ...C.caps,
    {
      stage: "one size-m task",
      cap: C.oneTask.hold,
      typical: C.oneTask.typical,
      runs: 99,
      task: true,
    },
  ].map((c) => [
    h("span", { style: c.task ? "font-weight:var(--weight-strong)" : null }, c.stage),
    h(
      "div",
      {
        style: "position:relative;height:14px;background:var(--color-bg-subtle);border-radius:2px",
      },
      h("div", {
        style:
          "position:absolute;inset:0 auto 0 0;width:" +
          (c.cap / scale) * 100 +
          "%;box-shadow:inset 0 0 0 1.5px var(--color-border-strong);border-radius:2px",
      }),
      c.runs < 3
        ? null
        : h("div", {
            style:
              "position:absolute;inset:3px auto 3px 0;width:" +
              (c.typical / scale) * 100 +
              "%;background:var(--color-accent-fg);border-radius:2px",
          }),
      h("div", {
        style:
          "position:absolute;top:-3px;bottom:-3px;width:2px;left:calc(" +
          (C.daily / scale) * 100 +
          "% - 1px);background:var(--color-fg-default)",
        title: "Daily cap",
      }),
    ),
    h(
      "span",
      { class: "ak-num ak-muted" },
      "cap " +
        tokens(c.cap) +
        " · " +
        (c.runs < 3 ? "too few runs" : "typical " + tokens(c.typical)),
    ),
  ]);
  out.push(
    panel(
      "caps",
      12,
      "Per-run caps against the day",
      "outline = cap · fill = typical use · line = Daily cap " + tokens(C.daily),
      null,
      body(
        advisory(),
        h(
          "div",
          {
            style:
              "display:grid;grid-template-columns:130px 1fr 190px;gap:8px 16px;align-items:center;margin-top:var(--space-6);font-size:var(--text-sm)",
          },
          capRows,
        ),
      ),
    ),
  );
  const details = h(
    "details",
    null,
    h(
      "summary",
      {
        style:
          "cursor:pointer;padding:var(--space-5) var(--space-6);font-weight:var(--weight-strong)",
      },
      "Today’s finished runs, with their token split",
    ),
    data.engines.map((e) =>
      engineOf(e)
        ? [h("div", { class: "ak-panel__sub" }, e.engine + " engine"), runsTable(engineOf(e))]
        : null,
    ),
  );
  out.push(h("section", { class: "ak-panel ak-span-12", id: "runs" }, details));
  return out;
};

const RENDER = { A: variantA, B: variantB, C: variantC };
PANELS.find((p) => p.id === "budget").render = (data, repo) => RENDER[variant](data, repo);

// The tiles: an estimate beside each engine's budget, and the Price list's age.
const baseSummary = summary;
summary = (repo) => {
  const out = baseSummary(repo);
  const data = repo.panels.budget;
  if (data?.status === "ok") {
    for (const t of out.querySelectorAll(".ak-tile")) {
      const label = t.querySelector(".ak-tile__label")?.textContent ?? "";
      const e = data.engines.find((x) => label === "Budget · " + x.engine);
      if (!e || !engineOf(e)) continue;
      if (variant === "C") {
        t.after(
          tile(
            "Estimated cost · " + e.engine,
            SUB ? word("Not billed") : est(engineOf(e).costTotal),
            SUB ? "paid by a subscription" : "display only · never limits work",
          ),
        );
      } else
        t.querySelector(".ak-tile__sub").append(
          " · " + (SUB ? "not billed per token" : est(engineOf(e).costTotal)),
        );
    }
  }
  out.append(
    tile(
      "Price list",
      word("Checked " + dateLabel(C.priceList.checked)),
      plural(C.priceList.age, "day") + " ago" + (C.priceList.stale ? " · may be out of date" : ""),
      C.priceList.stale ? "attention" : null,
    ),
  );
  return out;
};

// The floating switcher: not part of the design being judged.
const setParam = (k, v, reload) => {
  const q = new URLSearchParams(location.search);
  q.set(k, v);
  if (reload) {
    location.search = q.toString();
    return;
  }
  history.replaceState(null, "", "?" + q.toString());
};
const go = (step) => {
  const i = VARIANTS.findIndex((v) => v[0] === variant);
  variant = VARIANTS[(i + step + VARIANTS.length) % VARIANTS.length][0];
  setParam("variant", variant);
  draw(shown);
  switcher.render();
};
const seg = (label, key, options, current) =>
  h(
    "span",
    { style: "display:inline-flex;gap:2px;align-items:center" },
    h("span", { style: "opacity:.7;margin-right:4px" }, label),
    options.map(([v, text]) => {
      const b = h(
        "button",
        {
          type: "button",
          "aria-pressed": String(v === current),
          style:
            "font:inherit;border:0;border-radius:999px;padding:4px 10px;cursor:pointer;" +
            (v === current
              ? "background:var(--color-bg-page);color:var(--color-fg-default)"
              : "background:transparent;color:inherit"),
        },
        text,
      );
      b.addEventListener("click", () => setParam(key, v, true));
      return b;
    }),
  );
const switcher = h("div", {
  role: "region",
  "aria-label": "Prototype switcher",
  style:
    "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:50;display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:8px 16px;max-width:calc(100vw - 32px);padding:8px 14px;border-radius:999px;background:var(--color-fg-default);color:var(--color-bg-page);font:600 13px system-ui,sans-serif;box-shadow:var(--shadow-overlay)",
});
switcher.render = () => {
  const arrow = (text, step, name) => {
    const b = h(
      "button",
      {
        type: "button",
        "aria-label": name,
        style:
          "font:inherit;border:0;background:transparent;color:inherit;cursor:pointer;font-size:16px;padding:2px 8px",
      },
      text,
    );
    b.addEventListener("click", () => go(step));
    return b;
  };
  const v = VARIANTS.find((x) => x[0] === variant);
  switcher.replaceChildren(
    h(
      "span",
      { style: "display:inline-flex;align-items:center" },
      arrow("←", -1, "Previous variant"),
      h(
        "span",
        { style: "min-width:150px;text-align:center" },
        "PROTOTYPE · " + v[0] + " (" + v[1] + ")",
      ),
      arrow("→", 1, "Next variant"),
    ),
    seg(
      "Day",
      "scenario",
      C.scenarios.map((s) => [s, s]),
      C.scenario,
    ),
    seg(
      "Paid by",
      "paid",
      [
        ["api", "API key"],
        ["sub", "subscription"],
      ],
      C.paid,
    ),
    seg(
      "Prices",
      "prices",
      [
        ["current", "current"],
        ["stale", "stale"],
      ],
      C.prices,
    ),
  );
};
switcher.render();
document.body.append(switcher);
document.getElementById("root").style.paddingBottom = "96px";
document.addEventListener("keydown", (ev) => {
  const t = ev.target;
  if (t && t.closest?.("input, textarea, [contenteditable]")) return;
  if (ev.key === "ArrowLeft") go(-1);
  if (ev.key === "ArrowRight") go(1);
});
draw(shown);
