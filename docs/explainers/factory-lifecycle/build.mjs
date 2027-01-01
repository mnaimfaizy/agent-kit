// Builds docs/explainers/factory-lifecycle.html from data.mjs, runtime.js, style.css and
// anchors.json. The page is generated: edit these sources, never the HTML.
//
//   node docs/explainers/factory-lifecycle/build.mjs           write the page
//   node docs/explainers/factory-lifecycle/build.mjs --check   exit 1 if the page is not the build's
//
// scripts/explainer-factory-lifecycle.static.test.mjs checks the page against the tree (README.md).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DATA, MANIFEST, P } from "./data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const PAGE = join(here, "..", "factory-lifecycle.html");
const ANCHORS = JSON.parse(readFileSync(join(here, "anchors.json"), "utf8"));
const HOOK =
  "  window.__factoryStage = { stage: story, positions: positions, jump: jump, gates: gates, answers: answers, get cur() { return cur; }, stepForward: stepForward, togglePlay: togglePlay, get playing() { return playing; } };\n";
// SWEEP=1 builds a test copy with a hook for the width sweep and click tests; the shipped page has none.
const runtime = readFileSync(join(here, "runtime.js"), "utf8").replace(
  "  show(0);\n",
  (process.env.SWEEP ? HOOK : "") + "  show(0);\n",
);
const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const c = (s) => `<code>${esc(s)}</code>`;
const refs = (list) => `<p class="refs">Refs: ${list.map(c).join(", ")}</p>`;
const {
  SC,
  ST,
  MV,
  CK,
  SEC,
  GC,
  GT,
  DP,
  DR,
  CFG,
  WF,
  RP,
  RF,
  REL,
  RC,
  RM,
  RO,
  GS,
  FA,
  TR,
  GU,
  BP,
  BU,
  SH,
  ADR44,
  EX,
} = P;
const ZL = Object.fromEntries(DATA.zones.map((z) => [z.id, z.label]));

// ---- checks on the data before writing ----
const edgeSet = new Set(DATA.edges.flatMap((e) => [e.a + ">" + e.b, e.b + ">" + e.a]));
for (const ch of DATA.chapters)
  for (const b of ch.beats) {
    const words = b.caption.trim().split(/\s+/).length;
    if (words > 15) throw new Error(`${b.id}: caption has ${words} words`);
    if (!b.in && !edgeSet.has(b.from + ">" + b.to)) throw new Error(`${b.id}: no edge`);
    if (!b.refs?.length) throw new Error(`${b.id}: no refs`);
  }

// ---- beat log ----
const allBeats = DATA.chapters.flatMap((ch) => ch.beats);
const glyph = { dispatcher: "■", stage: "◆", person: "●", event: "▶", report: "⬢" };
function beatLi(b, ci, bi) {
  const route = b.in ? `in ${ZL[b.in]}` : `${ZL[b.from]} → ${ZL[b.to]}`;
  const d = b.detail || {};
  return `            <li class="log-beat" data-beat="${b.id}">
              <a class="log-go" href="#story" data-go-beat="${b.id}"><span class="n">${ci + 1}.${bi + 1}</span> <span class="actor" title="${esc(DATA.actors[b.actor])}"><span aria-hidden="true">${glyph[b.actor]}</span><span class="sr-only">${esc(DATA.actors[b.actor])}:</span></span> <span class="route">${esc(route)}</span>${b.msg ? " " + c(b.msg) : ""} <span class="cap">${esc(b.caption)}</span>${b.derived ? ' <span class="muted">(derived: example values)</span>' : ""}</a>
              <div class="detail">
                ${d.shape ? `<pre>${esc(d.shape)}</pre>` : ""}
                ${d.note ? `<p>${esc(d.note)}</p>` : ""}
                ${refs(b.refs)}
              </div>
            </li>`;
}
function logHtml() {
  return DATA.chapters
    .map((ch, ci) => {
      const items = [];
      ch.beats.forEach((b, bi) => {
        const h = DATA.halts.find((x) => x.before === b.id);
        if (h)
          items.push(
            `            <li class="log-halt"><span aria-hidden="true">✋</span> <strong>Halt.</strong> ${esc(h.waitsOn)} Gate action: “${esc(h.gate)}”. ${refs(h.refs)}</li>`,
          );
        const cp = DATA.checkpoints.find((x) => x.before === b.id);
        if (cp)
          items.push(`            <li class="log-cp"><strong>Predict.</strong> ${esc(cp.question)} Choices: ${cp.choices.map(esc).join(" · ")}.
              <div class="detail"><p>Answer: ${esc(cp.choices[cp.correct])}. ${esc(cp.why)}</p>${refs(cp.refs)}</div>
            </li>`);
        items.push(beatLi(b, ci, bi));
      });
      const end = Object.entries(ch.end)
        .map(([k, v]) => `${esc(k)} ${c(v)}`)
        .join("; ");
      const halted = DATA.halts.some((h) => ch.beats.some((b) => b.id === h.before));
      return `        <li class="log-ch" data-chapter="${ch.id}">
          <h3 class="log-ch-title"><a class="log-go" href="#story" data-go-chapter="${ch.id}">${ci + 1}. ${esc(ch.title)}${halted ? ' <span aria-label="(has a halt)">✋</span>' : ""}</a></h3>
          <p class="settles">Settles: ${esc(ch.settles)}</p>
${
  ch.disclaimer
    ? `          <p class="log-disclaimer"><strong>Example scenario.</strong> ${esc(ch.disclaimer)}${ch.startNote ? " " + esc(ch.startNote) : ""}</p>
`
    : ""
}          <ol class="log-beats">
${items.join("\n")}
          </ol>
          <p class="log-end"><strong>End state:</strong> ${end}.</p>
        </li>`;
    })
    .join("\n");
}

// ---- static fallback diagram: the wide 4 × 2 layout at a fixed size; each edge carries a letter,
// and the list under it names the beats that cross that edge ----
function beatsOn(edgeId) {
  const e = DATA.edges.find((x) => x.id === edgeId);
  const out = [];
  DATA.chapters.forEach((ch, ci) =>
    ch.beats.forEach((b, bi) => {
      if (!b.in && ((b.from === e.a && b.to === e.b) || (b.from === e.b && b.to === e.a)))
        out.push(`${ci + 1}.${bi + 1}`);
    }),
  );
  return out;
}
function inBeats(zone) {
  const out = [];
  DATA.chapters.forEach((ch, ci) =>
    ch.beats.forEach((b, bi) => {
      if (b.in === zone) out.push(`${ci + 1}.${bi + 1}`);
    }),
  );
  return out;
}
const FB = (() => {
  const W = 1100,
    g = 40,
    avail = W - 3 * g,
    fr = [0.24, 0.28, 0.24, 0.24];
  const xs = [],
    ws = [];
  let x = 0;
  for (const f of fr) {
    xs.push(x);
    ws.push(avail * f);
    x += avail * f + g;
  }
  const h1 = 96,
    L1 = h1 + 20,
    L2 = h1 + 38,
    L3 = h1 + 56,
    bandTop = h1 + 68,
    CB = 40;
  const L4 = bandTop + CB + 14,
    L5 = L4 + 18,
    top2 = L5 + 22,
    h2 = 96;
  const pos = {
    report: [0, 0],
    issue: [1, 0],
    dispatcher: [2, 0],
    control: [3, 0],
    person: [0, 1],
    pr: [1, 1],
    stage: [2, 1],
    gate: [3, 1],
  };
  const Zr = (id) => {
    const [c, r] = pos[id];
    return { x: xs[c], y: r ? top2 : 0, w: ws[c], h: r ? h2 : h1 };
  };
  const at = (id, f) => {
    const z = Zr(id);
    return z.x + z.w * f;
  };
  const yEdge = (id) => (pos[id][1] ? top2 : h1);
  const hop = (a, fa, b, fb, ly, t = 0.5) => {
    const pts = [
      [at(a, fa), yEdge(a)],
      [at(a, fa), ly],
      [at(b, fb), ly],
      [at(b, fb), yEdge(b)],
    ];
    return { pts, tag: [at(a, fa) + (at(b, fb) - at(a, fa)) * t, ly] };
  };
  const down = (a, fa, b, fb) => ({
    pts: [
      [at(a, fa), h1],
      [at(b, fb), top2],
    ],
    tag: [at(a, fa), bandTop + CB / 2],
  });
  const E = {
    "issue-report": hop("issue", 0.1, "report", 0.85, L1),
    "issue-dispatcher": hop("issue", 0.9, "dispatcher", 0.1, L1),
    "dispatcher-control": hop("dispatcher", 0.9, "control", 0.1, L1),
    "report-person": down("report", 0.4, "person", 0.4),
    "dispatcher-stage": down("dispatcher", 0.5, "stage", 0.5),
    "control-gate": down("control", 0.6, "gate", 0.6),
    "person-issue": hop("person", 0.8, "issue", 0.25, L2, 0.7),
    "dispatcher-pr": hop("dispatcher", 0.3, "pr", 0.55, L2, 0.75),
    "dispatcher-gate": hop("dispatcher", 0.75, "gate", 0.3, L2),
    "stage-issue": hop("stage", 0.25, "issue", 0.75, L3, 0.2),
    "gate-pr": hop("gate", 0.12, "pr", 0.85, L4, 0.3),
    "person-pr": hop("person", 0.92, "pr", 0.08, L5),
    "stage-pr": hop("stage", 0.1, "pr", 0.95, L5),
  };
  return { W, H: top2 + h2 + 2, Zr, E };
})();
const edgeTag = Object.fromEntries(DATA.edges.map((e, i) => [e.id, String.fromCharCode(65 + i)]));
function fallbackSvg() {
  const lines = DATA.edges
    .map(
      (e) =>
        `<polyline class="edge" points="${FB.E[e.id].pts.map((p) => p.map((n) => n.toFixed(1)).join(",")).join(" ")}"/>`,
    )
    .join("");
  const tags = DATA.edges
    .map((e) => {
      const [tx, ty] = FB.E[e.id].tag;
      return `<circle cx="${tx.toFixed(1)}" cy="${ty.toFixed(1)}" r="9" class="fb-tag"/><text x="${tx.toFixed(1)}" y="${(ty + 4).toFixed(1)}" class="fb-tagt" text-anchor="middle">${edgeTag[e.id]}</text>`;
    })
    .join("");
  const boxes = DATA.zones
    .map((z) => {
      const r = FB.Zr(z.id),
        ins = inBeats(z.id);
      return (
        `<rect x="${r.x.toFixed(1)}" y="${r.y}" width="${r.w.toFixed(1)}" height="${r.h}" rx="10" class="fb-zone fb-${z.id}"/>` +
        `<text x="${(r.x + 12).toFixed(1)}" y="${r.y + 26}" class="fb-label">${esc(z.label)}</text>` +
        `<text x="${(r.x + 12).toFixed(1)}" y="${r.y + 48}" class="fb-note">${esc(z.role)}</text>` +
        (ins.length
          ? `<text x="${(r.x + 12).toFixed(1)}" y="${r.y + 80}" class="fb-note">in: ${ins.join(" ")}</text>`
          : "")
      );
    })
    .join("");
  return `<svg viewBox="0 0 ${FB.W} ${FB.H}" role="img" aria-label="Static diagram: the eight zones and their edges, each edge lettered" aria-describedby="fallback-desc"><desc id="fallback-desc">Top row: factory report, Issue, Dispatcher, Control issue. Bottom row: Person, Pull request, Stage job, Merge gate. Each edge carries a letter; the list below the diagram names the beats that cross it, as chapter.beat in the beat log. "in" marks a beat inside one zone.</desc>
          ${lines}${boxes}${tags}
        </svg>`;
}
function fallbackList() {
  return `<ul class="fb-list">
${DATA.edges.map((e) => `            <li><strong>${edgeTag[e.id]}</strong> ${esc(ZL[e.a])} – ${esc(ZL[e.b])}: ${beatsOn(e.id).join(", ") || '<span class="muted">no beat in the story</span>'}</li>`).join("\n")}
          </ul>`;
}

// ---- state records (static inspector content for every zone and state entry) ----
function recordsHtml() {
  return DATA.zones
    .map((z) => {
      const entries = DATA.initial[z.id]
        .map((e) => {
          const r = DATA.inspect[z.id + ":" + e.key];
          return `            <dd><strong>${esc(r.title)}</strong> <span class="muted">(${esc(e.label)})</span><pre class="shape">${esc(r.shape)}</pre>${refs(r.refs)}</dd>`;
        })
        .join("\n");
      return `            <dt>${esc(z.label)} <span class="muted">(${esc(z.role)})</span></dt>
            <dd>${refs(z.refs)}</dd>
${entries}`;
    })
    .join("\n");
}

const legend = `<ul class="legend" aria-label="Who acts">
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><rect x="2.5" y="2.5" width="9" height="9" class="amark"/></svg> Dispatcher action <span class="muted">(square capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1 L13 7 L7 13 L1 7 Z" class="amark"/></svg> Stage job <span class="muted">(dashed capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5" class="amark"/></svg> Person, a Human move <span class="muted">(thick capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 2.5 L12 7 L2.5 11.5 Z" class="amark"/></svg> GitHub event <span class="muted">(dotted capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M13 7 L10 12.2 L4 12.2 L1 7 L4 1.8 L10 1.8 Z" class="amark"/></svg> factory report, reads only <span class="muted">(dash-dot capsule)</span></li>
        </ul>`;

// ---- reference panels ----
const panel = (id, title, settles, body) => `      <section class="ref-panel">
        <h3><button class="ref-toggle" type="button" aria-expanded="false" aria-controls="ref-${id}">${title}</button></h3>
        <div class="ref-body" id="ref-${id}">
          <p class="settles">Settles: ${settles}</p>
${body}
        </div>
      </section>`;
const table = (
  head,
  rowsList,
  cls = "",
) => `          <div class="table-wrap"><table${cls ? ` class="${cls}"` : ""}>
            <thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead>
            <tbody>
${rowsList.map((r) => `              <tr>${r.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("\n")}
            </tbody>
          </table></div>`;
const yes = '<span aria-hidden="true">●</span> yes',
  no = '<span aria-hidden="true">○</span> no';
const m = (s) => `<span class="muted">${esc(s)}</span>`;

const states = table(
  ["State", "What runs", "Holds a slot?", "Holds Allowed paths?", "How it leaves"],
  [
    [
      c("factory:queued"),
      "Nothing yet; the next sweep claims it.",
      no,
      no,
      `→ planning (Claim, plan Stage), if it has ${c("ready-for-agent")}. → planned, for an approved plan. → resolving, for an answered conflict request, or a yes at the resolution limit. ⏸ needs-decision: no ${c("ready-for-agent")}, an empty answer, or ${c("max_attempts")} failed Attempts.`,
    ],
    [
      c("factory:planning"),
      "plan",
      yes,
      no,
      "→ planned with a valid plan. ⏸ needs-decision with questions or a held plan. ↩ queued when the plan fails, is malformed or its Claim expires.",
    ],
    [
      c("factory:planned"),
      "Nothing; waits for a build slot and for no overlapping held paths.",
      no,
      no,
      "→ building (build Claim, build Stage).",
    ],
    [
      c("factory:building"),
      "build",
      yes,
      yes,
      "→ reviewing on a verified head. ↩ planned on red CI, a failure note or an expired Claim. ⏸ needs-decision for wider paths, build questions or the Attempt limit.",
    ],
    [
      c("factory:reviewing"),
      "review; not started while the head conflicts with its base",
      yes,
      yes,
      `→ checking on the engine's ${c("factory/review")} success. → review-responding on a review failure. ↩ building on a review failure when the engine does not run that Stage. ⏸ needs-decision when only declined Blocking threads fail it. → resolving when the head conflicts.`,
    ],
    [
      c("factory:review-responding"),
      "review-respond: a Response round answers the open threads on the pull request's own branch",
      yes,
      yes,
      `→ reviewing once the round pushed a head. ↩ building when the round cannot run. ⏸ needs-decision when the round pushed nothing, or the Attempts are used up.`,
    ],
    [
      c("factory:checking"),
      "qa, with security beside it; neither starts while the head conflicts",
      yes,
      yes,
      `→ ready-to-merge when ${c("factory/qa")} is success and ${c("factory/security")} is ${c("passed")}. ↩ building when either fails. → resolving when the head conflicts.`,
    ],
    [
      c("factory:resolving"),
      "resolve: merges the base into a conflicted head",
      yes,
      yes,
      "→ checking once the resolved head's CI passes. ↩ planned when that CI fails. ⏸ needs-decision when the resolver asks a person. Any other run that pushes nothing is a failed Attempt and runs again.",
    ],
    [
      c("factory:repairing-ci"),
      "ci-repair: the factory-ci-repair Caller runs it; off by default, the sweep hands a red head here only when ci_repair is on and the Stage is supported",
      yes,
      yes,
      "→ reviewing once the repair ended done and the head's CI is green. ↩ planned when the repair fails, errors or expires. Only a repair Claim that a deferred Claim's handoff names supports the label.",
    ],
    [
      c("factory:ready-to-merge"),
      "No Stage; the merge gate judges it each sweep.",
      no,
      yes,
      "→ merged once the pull request is merged. ↩ checking when the head moved. → resolving when the head conflicts.",
    ],
    [c("factory:merged"), "Nothing. Terminal.", no, no, "■ It does not leave."],
    [
      c("factory:needs-decision"),
      "Nothing; it waits for a person.",
      no,
      no,
      "✋ Only a person moves it: answer (→ queued) or another Human move.",
    ],
  ],
);

const back = table(
  ["Move", "Why", "Refs"],
  [
    [
      `↩ ${c("planning")} → ${c("queued")}`,
      "The plan failed, was malformed, or its Claim expired: one failed Attempt.",
      `${c(SC + ":2743-2758")}, ${c(SC + ":1034")}`,
    ],
    [
      `↩ ${c("building")} → ${c("planned")}`,
      "Red CI, a failure note, or an expired Claim: one failed Attempt.",
      `${c(SC + ":3068-3070")}, ${c(SC + ":3029-3070")}, ${c(SC + ":1046")}`,
    ],
    [
      `→ ${c("reviewing")} → ${c("review-responding")}`,
      `${c("factory/review")} failed: a Response round starts on the pull request, with no new build Attempt.`,
      `${c(SC + ":3308")}, ${c(SC + ":2532-2559")}`,
    ],
    [
      `↩ ${c("reviewing")} → ${c("building")}`,
      `${c("factory/review")} failed on an engine that does not run the review-respond Stage: the findings are commented and a new build Attempt starts.`,
      c(SC + ":3322-3324"),
    ],
    [
      `↩ ${c("review-responding")} → ${c("building")}`,
      "The round cannot run (the gate refused it, no open pull request, or its Caller is missing): a build Attempt starts from main instead.",
      `${c(SC + ":3450-3463")}, ${c(SC + ":3604")}`,
    ],
    [
      `✋ ${c("reviewing")} / ${c("review-responding")} → ${c("needs-decision")}`,
      `Only declined Blocking threads fail the review, or a round pushed nothing: one Decision Request of kind ${c("review-respond")}.`,
      `${c(SC + ":3253")}, ${c(SC + ":3650")}`,
    ],
    [
      `↩ ${c("checking")} → ${c("building")}`,
      `${c("factory/qa")} or ${c("factory/security")} failed: a new build Attempt starts.`,
      c(SC + ":4352-4376"),
    ],
    [
      `↩ ${c("ready-to-merge")} → ${c("checking")}`,
      "The gate found no passing QA and security checks on the head: the head moved.",
      `${c(GT + ":185-192")}, ${c(GC + ":236-237")}`,
    ],
    [
      `↩ ${c("planning")} → ${c("queued")}, ${c("building")} → ${c("planned")}`,
      `${c("factory:paused")} was removed after a pause (resumed). No Attempt was spent.`,
      `${c(SC + ":2597-2606")}, ${c(SC + ":2598-2606")}`,
    ],
    [
      `✋ ${c("planning")} → ${c("needs-decision")}`,
      `The planner asked questions, or the plan is held by ${c("plan_approval")}.`,
      `${c(SC + ":2674-2686")}, ${c(DP + ":47-52")}, ${c(DP + ":98-128")}`,
    ],
    [
      `✋ ${c("building")} → ${c("needs-decision")}`,
      "The builder asked for wider Allowed paths, or ended on build questions. Not an Attempt.",
      c(SC + ":2998-3010"),
    ],
    [
      `✋ ${c("resolving")} → ${c("needs-decision")}`,
      "The resolver asked how to resolve a conflict, or for wider Allowed paths. Not an Attempt.",
      c(SC + ":4430-4441"),
    ],
    [
      `✋ ${c("queued")} / ${c("reviewing")} / ${c("checking")} → ${c("needs-decision")}`,
      `${c("max_attempts")} failed Attempts.`,
      `${c(SC + ":4848-4858")}, ${c(SC + ":3289-3303")}, ${c(SC + ":4322-4337")}`,
    ],
    [
      `✋ ${c("queued")} → ${c("needs-decision")}`,
      `No ${c("ready-for-agent")}, or an empty answer to a Decision Request.`,
      `${c(SC + ":4653-4669")}, ${c(SC + ":4688-4708")}`,
    ],
  ],
);

const moves = table(
  ["Human move", "What the person does"],
  [
    ["enter", `Add ${c("factory:queued")} to an issue with no Factory state.`],
    [
      "enter a spec",
      `Add ${c("factory:spec")} to a parent issue: each open sub-issue with no Factory state is queued.`,
    ],
    ["pause / unpause", `Add or remove ${c("factory:paused")}.`],
    ["needs-decision", `Set ${c("factory:needs-decision")} from any state. The Claim is released.`],
    ["answer", `Swap ${c("factory:needs-decision")} for ${c("factory:queued")}.`],
    [
      "restart",
      `Set ${c("factory:queued")} from any non-terminal state. The Claim is released and Attempts reset.`,
    ],
    ["withdraw", "Remove every Factory label."],
  ],
);

// Every hold reason decideGate can return, verbatim, with its line.
const holdReasons = [
  ["pull request unreadable", 224],
  ["draft pull request", 128],
  ["draft state unreadable", 129],
  ["pull request text is for <sha7>, not this head", 135],
  ["<outcome> work: a person decides", 136],
  ["Merge risk was not assessed", 147],
  ["risk high in the pull request text", 151],
  ["Stage checks unreadable", 227],
  ["review not passed", 241],
  ["qa held <n>", 246],
  ["qa not exactly passed", 246],
  ["security not passed", 249],
  ["required CI unreadable", 262],
  ["no required CI in the ruleset", 263],
  ["CI on the head unreadable", 264],
  ["required CI not green: <names>", 269],
  ["base CI unreadable", 277],
  ["base not green", 278],
  ["Allowed paths unreadable", 283],
  ["outside Allowed paths: <paths>", 286],
  ["Guarded path: <paths>", 289],
  ["changed files unreadable", 290],
  ["paused", 292],
  ["Kill switch off", 293],
  ["tier <tier>", 296],
  ["up to date unreadable", 301],
  ["conflicts with the base", 299],
  ["conflict unreadable", 304],
  ["behind the base", 305],
  ["mode unreadable", 308],
  ["mode off", 310],
  ["another merge goes first in this sweep", 323],
];
const holdList = `          <ul class="holds">
${holdReasons.map(([s, l]) => `            <li>${c(s)} <span class="muted">${esc(GC)}:${l}</span></li>`).join("\n")}
          </ul>`;

const cfgTable = table(
  [
    "Setting",
    "Code default",
    "Config unreadable or invalid",
    "agent-kit (.github/factory/config.json)",
    "Example blueprint (examples/factory/factory-config.json)",
  ],
  [
    [
      c("plan_approval"),
      `${c("high")} ${m(ST + ":86; " + DP + ":10, :25, :36")}`,
      `${c("low")}, holds every plan ${m(DP + ":26-42")}`,
      `${c("low")} ${m(CFG + ":4")}`,
      `${c("low")} ${m(EX + ":5")}`,
    ],
    [
      c("merge.mode"),
      `${c("off")} ${m(ST + ":88; cli/src/factory/gate/config.mjs:9")}`,
      m("not covered here"),
      `${c("shadow")} ${m(CFG + ":52")}`,
      `${c("shadow")} ${m(EX + ":21")}`,
    ],
    [
      c("merge.auto_tiers"),
      `${c('["low"]')} ${m(ST + ":88; " + GC + ":37; cli/src/factory/gate/config.mjs:9")}`,
      m("not covered here"),
      `${c('["low"]')} ${m(CFG + ":53")}`,
      `${c('["low"]')} ${m(EX + ":21")}`,
    ],
    [
      c("max_running"),
      `${c("3")} ${m(ST + ":79")}`,
      m("not covered here"),
      `${c("3")} ${m(CFG + ":2")}`,
      `${c("3")} ${m(EX + ":2")}`,
    ],
    [
      c("max_attempts"),
      `${c("3")} ${m(ST + ":80")}`,
      m("not covered here"),
      `${c("3")} ${m(CFG + ":3")}`,
      `${c("3")} ${m(EX + ":3")}`,
    ],
    [
      c("budget.daily_tokens"),
      m("not covered here"),
      m("not covered here"),
      `${c("8000000")} ${m(CFG + ":48")}`,
      `${c("40000000")} ${m(EX + ":20")}`,
    ],
    [
      c("CLAIM_GRACE_MINUTES"),
      `${c("15")} ${m(ST + ":116")}`,
      m("not a config key"),
      m("not a config key"),
      m("not a config key"),
    ],
    [
      "Rollout phase it matches",
      `none: no phase has ${c("mode: off")} ${m(RO + ":16-36")}`,
      m("not covered here"),
      `Phase 0 or 1: the Kill switch decides ${m(RO + ":17-18")}`,
      `Phase 0 or 1: the Kill switch decides ${m(RO + ":17-18")}`,
    ],
  ],
);

const refusalTable = table(
  ["Refusal value", "Stage check description", "What a maintainer fixes"],
  [
    [
      c("credential:<secret>"),
      c("needs secret <name>"),
      "The harness's model credential was not passed.",
    ],
    [
      c("advisories-token"),
      c("needs advisories token"),
      "The security audit's advisories token is missing or cannot write advisories.",
    ],
    [
      c("threat-pack"),
      c("needs threat pack"),
      "The security audit's Threat pack (threat model or findings ledger) is not on the trusted branch.",
    ],
    [
      c("harness:<name>"),
      c("harness <name> not wired"),
      "The harness is not wired for the Stage, or has no Launcher path.",
    ],
  ],
);

const phaseTable = table(
  ["Phase", "Name", "Kill switch", c("plan_approval"), c("merge.mode"), c("auto_tiers")],
  MANIFEST.rolloutPhases.map((p) => [
    String(p.phase),
    esc(p.name),
    c(p.kill),
    c(p.plan),
    c(p.mode),
    c(JSON.stringify(p.tiers)),
  ]),
  "phase-table",
);

const reference = [
  panel(
    "states",
    "The twelve states",
    "what does this label mean?",
    `${states}
          <ul>
            <li>The twelve states, in lifecycle order, are the only Factory states; ${c("factory:paused")} and ${c("factory:spec")} are markers, not states. ${refs([ST + ":8-21", ST + ":48"])}</li>
            <li>The Stage for each running state comes from one table. ${refs([ST + ":67-76"])}</li>
            <li>The slot and path columns come from two constant lists. ${refs([ST + ":24-32", ST + ":38-46"])}</li>
            <li>The "How it leaves" column follows the sweep core's header. ${refs([SC + ":1030-1084"])}</li>
          </ul>`,
  ),
  panel(
    "back",
    "Every way back",
    "why did my task go backwards?",
    `          <p>↩ marks a move back, ✋ a move to a person. Forward moves (→) are the story above.</p>
${back}`,
  ),
  panel(
    "attempts",
    "Attempts and the limit",
    "why won't it retry forever?",
    `          <ul>
            <li>A failed Attempt is counted for a failed build, changes requested, a failed check, or an expired Claim. ${refs(["GLOSSARY.md (Attempt)"])}</li>
            <li>At ${c("max_attempts")} (3 in code and in both configs) the sweep posts one Decision Request of kind ${c("attempts")} and moves the task to ${c("needs-decision")}. ${refs([SC + ":4848-4858", SC + ":3289-3303", SC + ":4322-4337"])}</li>
            <li>Successful resolutions have their own cap, ${c("max_resolutions")} (3 by default): the next conflict posts a Decision Request of kind ${c("resolutions")} instead of starting the resolve Stage, and moves the task to ${c("needs-decision")}. ${refs([SC + ":2499-2515"])}</li>
            <li>A person's answer starts the Attempt count again. ${refs([SC + ":1079-1081"])}</li>
            <li>A request for wider Allowed paths and unresolved build questions are not Attempts. ${refs([SC + ":2998-3010"])}</li>
            <li>A refused Stage is not an Attempt either: it is paused (see "When a Stage is refused"). ${refs([SC + ":2567-2584"])}</li>
            <li>More: <a href="../factory/attempts.md">docs/factory/attempts.md</a>.</li>
          </ul>`,
  ),
  panel(
    "moves",
    "The seven Human moves",
    "what may I change by hand?",
    `${moves}
          <ul>
            <li>Every other move a person makes to a Factory label is reverted. ${refs([MV + ":1-2"])}</li>
            <li>No forward jump is a Human move: a person who wants to merge merges. ${refs([MV + ":6-7"])}</li>
            <li>The engine itself may add ${c("factory:paused")} when it saw a Stage refused or took a security hold, ${c("factory:queued")} on each sub-issue when it enters a spec, and ${c("factory:needs-decision")} on a sub-issue that nests another spec; those adds stand on their evidence, any other add that is not a write user's is reverted, and only a person removes ${c("factory:paused")}. ${refs(["cli/src/factory/labels/reconcile.mjs:153-162", "cli/src/factory/labels/evidence.mjs:174-218"])}</li>
            <li>More: <a href="../factory/labels.md">docs/factory/labels.md</a>.</li>
          </ul>`,
  ),
  panel(
    "gate",
    "Merge gate modes and holds",
    "why is my PR held?",
    `          <ul>
            <li>The modes are ${c("off")}, ${c("shadow")} and ${c("on")}. ${refs([GC + ":35"])}</li>
            <li>In ${c("shadow")} the gate decides and comments ("Would merge at &lt;sha&gt;."); it never merges. ${refs([GT + ":42-43", "cli/src/factory/gate/comment.mjs:55"])}</li>
            <li>Only ${c("on")} dispatches a merge, and only for a ${c("merge")} decision. ${refs([GT + ":196-199"])}</li>
            <li>${c("on")} acts as ${c("shadow")} while the gate is tripped, while the trip cannot be read, or until the shadow bar is met again. ${refs([GC + ":48-60"])}</li>
            <li>A revert or regression of one of the gate's merges trips it (see "The control issue"). ${refs([GC + ":166-168"])}</li>
            <li>The decisions are ${c("merge")}, ${c("update")}, ${c("resolve")}, ${c("hold")}, ${c("back-to-checking")} and ${c("merged")}. ${refs([GC + ":156-164"])}</li>
            <li>The Risk tier is the highest of the plan's tier, the risk rules on the final diff and a ${c("risk:<tier>")} label. ${refs([GC + ":84-114"])}</li>
            <li>${c("high")} is never an auto tier, whatever the config says. ${refs([GC + ":65-69", "cli/src/factory/gate/config.mjs:49-50"])}</li>
            <li>The Guarded paths are ${c(".github/factory/**")}, ${c(".github/workflows/**")} and ${c(".github/agent-factory/**")}, and the trust anchors the security Stages read from the default branch: ${c(".security/**")}, ${c(".agent-kit/harnesses/**")}, ${c("security/threat-model.md")} and ${c("security/findings-ledger.md")}. Touching one raises the tier to ${c("high")} and is itself a hold reason. ${refs([GU + ":11-26", GC + ":111", GC + ":289"])}</li>
          </ul>
          <h4>Every hold reason</h4>
          <p>The gate holds when any of these stands. The strings are verbatim; ${c("<…>")} is filled in.</p>
${holdList}
          <p>More: <a href="../factory/merge-gate.md">docs/factory/merge-gate.md</a>.</p>`,
  ),
  panel(
    "config",
    "Defaults vs agent-kit's config",
    "which numbers apply here?",
    `${cfgTable}
          <ul>
            <li>The story follows agent-kit's config: ${c("plan_approval")} ${c("low")}, so every plan waits, and ${c("merge.mode")} ${c("shadow")}, so a person merges.</li>
            <li>That config is Phase 0 or 1; the Kill switch, which this page cannot read, decides which. ${refs([RO + ":16-18", RO + ":54-64", CFG + ":4", CFG + ":52"])}</li>
            <li>A config with neither key (the code defaults ${c("high")} and ${c("off")}) matches no phase, because no phase has ${c("merge.mode")} ${c("off")}. ${refs([RO + ":16-36", ST + ":86", ST + ":88"])}</li>
            <li>The Dispatcher's cron is ${c("*/15 * * * *")} in agent-kit's workflow and in the example. ${refs([WF + ":20-21", "examples/factory/factory-dispatcher.yml:19-20"])}</li>
            <li>${c("agent-kit doctor")} checks the Factory's files and setup, and ${c("factory setup")} ends with a read-only "Still to set" list of missing Stage credentials. ${refs(["cli/src/factory/setup/still-to-set.mjs:28", "cli/src/factory/setup/still-to-set.mjs:1-10"])}</li>
          </ul>`,
  ),
  panel(
    "pause",
    "Pause and the Kill switch",
    "how do I stop it?",
    `          <ul>
            <li>${c("factory:paused")} cancels each live Stage by its nonce and releases its Claim as ${c("paused")}; that is never an Attempt, and nothing else starts or moves. ${refs([SC + ":2175-2196"])}</li>
            <li>A person with write access sets it; the engine may also add it on a refusal or a security hold, and that add stands. Only a person removes it. ${refs(["cli/src/factory/labels/reconcile.mjs:153-162"])}</li>
            <li>Removing the label resumes the task: ${c("planning")} goes back to ${c("queued")}, ${c("building")} to ${c("planned")}, and the other states pick up from their own evidence. ${refs([SC + ":2562-2565", SC + ":2597-2606", SC + ":2598-2606"])}</li>
            <li>A Kill switch that is not exactly ${c("true")} makes the sweep post one notice and do nothing else: no Claim, move, comment or merge. A running Stage finishes. ${refs([SC + ":1126-1128"])}</li>
            <li>The pause and Kill switch lines restate the sweep core's header comment, the documented contract. ${refs([SC + ":1111-1129"])}</li>
            <li>A paused task holds no slot. ${refs([SC + ":1259-1262"])}</li>
            <li>More: <a href="../factory/pause.md">docs/factory/pause.md</a>.</li>
          </ul>`,
  ),
  panel(
    "refused",
    "When a Stage is refused",
    "why is my task paused when nobody paused it?",
    `          <ul>
            <li>A plan, build, review, review-respond, security, resolve or ci-repair Stage refused before its Launcher started, for a reason only a maintainer can fix, is paused, not retried, and is not an Attempt. QA is never refused. ${refs([RP + ":21-22", SC + ":1111-1129"])}</li>
            <li>The refusal is one value of a closed list; anything else is no refusal and keeps the retry rules. ${refs([RF + ":1-19", RF + ":54-68", RF + ":71-79"])}</li>
          </ul>
${refusalTable}
          <ul>
            <li>Plan and build have no Stage check: the sweep reads the refusal from the engine's release comment for the live Claim, its ${c("Refused:")} line. ${refs([SC + ":2567-2584", RP + ":51-60", REL + ":251"])}</li>
            <li>Review and security write an ${c("error")} Stage check whose description is the refusal; the sweep reads it from the engine's check, newer than the live Claim. ${refs(["cli/src/factory/checks/review.mjs:59-60", SEC + ":42-43", SC + ":3355-3366", SC + ":4135-4152", SC + ":4208-4211"])} Where the security evidence is needed, a security refusal counts only when the evidence shows that no audit was executed. ${refs([SC + ":1897-1901"])}</li>
            <li>The sweep's actions, in order: one engine comment naming the Stage, the refusal and the fix (marker reason ${c("refused-<stage>-<claim>")}); add ${c("factory:paused")} (reason ${c("refused")}); release the Claim ${c("paused")}. ${refs([RP + ":66-67", RP + ":70-84", RP + ":107-134"])}</li>
            <li>The comment tells the person to remove ${c("factory:paused")} once it is fixed. ${refs([RP + ":82"])}</li>
            <li>The refused run's release comment reads ${c("refused before it started")} and carries ${c("tokens=0")}; its marker keeps outcome ${c("failed")}, so older readers still parse it. The Daily cap and the report count it at 0. The sweep still releases the Claim ${c("paused")}, so no Attempt is spent. ${refs(["cli/src/factory/claims/command.mjs:181-194", REL + ":244-251"])}</li>
            <li>Resume after the label is removed: ${c("planning")} → ${c("queued")}, ${c("building")} → ${c("planned")} (the next build is a new Attempt number, so a new branch); review and security claim again. ${refs([SC + ":2597-2606", SC + ":2598-2606", SC + ":2928", SC + ":3405-3415"])}</li>
          </ul>`,
  ),
  panel(
    "evidence",
    "The evidence trail",
    "where do the numbers come from?",
    `          <ul>
            <li>Every Stage run ends with an engine release comment on the issue: ${c("<!-- factory:release v=1 claim=… stage=… attempt=… outcome=… tokens=… -->")}. ${refs([REL + ":6", REL + ":116"])}</li>
            <li>Its outcomes are ${c("done")}, ${c("failed")}, ${c("error")}, ${c("stopped:turns")}, ${c("stopped:minutes")} and ${c("stopped:tokens")}. ${refs([REL + ":41-48"])}</li>
            <li>A run that did not end ${c("done")} may add human lines ${c("Reason:")}, ${c("Run:")} and ${c("Refused:")}; the reasons are ${c("no-code")}, ${c("agent-failed")}, ${c("limit-turns")}, ${c("limit-minutes")}, ${c("limit-tokens")}, ${c("no-result")} and ${c("refused")}. ${refs([REL + ":58-66", REL + ":244-251"])}</li>
            <li>The gate leaves one gate comment on the pull request: ${c("Would merge at <sha>.")} in shadow, or ${c("Held: tier <t> only (would merge at <sha>).")} when the tier alone holds. ${refs(["cli/src/factory/gate/comment.mjs:55", "cli/src/factory/gate/comment.mjs:66", FA + ":49-72"])}</li>
            <li>Each Stage run also yields a ${c("run-record/2")} Run Record; its ${c("exit")} is one of a closed list. ${refs(["cli/src/factory/records/record.mjs:15", "cli/src/factory/records/record.mjs:22-29", "cli/src/factory/records/record.mjs:149-174"])}</li>
            <li>On the Workflow engine the record goes to a private sink repository, create-only; a sink that is not private gets nothing. ${refs(["cli/src/factory/records/sink.mjs:23-57"])}</li>
            <li>The tracker is the source of truth for metrics: ${c("factory report")} and the Daily cap compute from the tracker, never from the sink, which is kept for drill-down only. ${refs([ADR44 + ":7", ADR44 + ":17"])}</li>
          </ul>`,
  ),
  panel(
    "rollout",
    "Rollout phases and bars",
    "how does the Factory earn the right to merge by itself?",
    `${phaseTable}
          <ul>
            <li>A phase is never a config key; the report reads it off the config values. ${refs([RO + ":1-3", RO + ":54-65"])}</li>
            <li>0 → 1: no bar; the owner turns the Kill switch on. ${refs([RO + ":141-146"])}</li>
            <li>1 → 2: at least 10 terminal ${c("low")} and ${c("medium")} tasks over 7 days, merge rate at least 0.7, first-pass at least 0.5, escalation at most 0.3, and a revert rate of 0 with at least one merged task. ${refs([RO + ":39-45", RO + ":70-112"])}</li>
            <li>2 → 3: the shadow bar on ${c("low")} and a ${c("low")} revert rate of 0; 3 → 4: the same on ${c("medium")}. ${refs([RO + ":115-128", RO + ":148-152"])}</li>
            <li>The shadow bar: at least 20 decisions on the tier over at least 14 days, each merged by a person unchanged, none reverted within 7 days; it is kept for ${c("low")} and ${c("medium")}. ${refs([GS + ":19-20", GS + ":73-86"])}</li>
            <li>A shadow decision is confirmed when a person merged the pull request at the head the gate judged; any divergence fails the bar. ${refs([GS + ":10-12", GS + ":80"])}</li>
            <li>${c("factory report")} reads the tracker only, with a default window of ${c("30d")}; it reports metrics overall, by Risk tier and by merge path, and its output is ${c("factory-report/1")} with a ${c("rollout")} section. ${refs([RC + ":1-3", RC + ":19-26", RM + ":87-123", "cli/src/factory/report/build.mjs:18"])}</li>
            <li>The report never moves a phase. A person reads it and opens a pull request changing ${c(".github/factory/config.json")}, a Guarded path, so the gate never auto-merges it. ${refs([RO + ":135-153", GU + ":11-26"])}</li>
            <li>agent-kit's own config is Phase 0 or 1 (the Kill switch decides); a config on the code defaults matches no phase. ${refs([CFG + ":4", CFG + ":52", RO + ":16-36"])}</li>
          </ul>`,
  ),
  panel(
    "control",
    "The control issue",
    "where does the Factory keep its own state?",
    `          <ul>
            <li>One pinned issue, marked ${c("<!-- factory:control v=1 -->")}. ${refs([BP + ":17-19"])}</li>
            <li>The trip marker: ${c("<!-- factory:trip v=1 at=… state=(tripped|cleared) -->")}. ${refs([TR + ":6", TR + ":20-22"])}</li>
            <li>A revert of a pull request the gate merged, or a regression issue linking one, within 7 days of the merge, trips the gate; while tripped, ${c("on")} acts as ${c("shadow")}. ${refs([TR + ":1-3", GC + ":48-60"])}</li>
            <li>A person with write access clears it by editing the marker to ${c("state=cleared")}; ${c("on")} returns only once the shadow bar is met again, counted from the trip. ${refs([TR + ":8-11", TR + ":76-86"])}</li>
            <li>The trip is read only when ${c("merge.mode")} is ${c("on")}. ${refs([SH + ":155-156"])}</li>
            <li>Daily cap notices are posted at 80% and 100% of the cap, once per threshold per UTC day, marked ${c("factory:budget-notice")}. ${refs([BU + ":22", BU + ":212-214"])}</li>
            <li>agent-kit's cap is ${c("budget.daily_tokens")} ${c("8000000")}. ${refs([CFG + ":48"])}</li>
            <li>The Engine lease, a comment on the same issue, belongs to the Orchestrate engine only. ${refs(["cli/src/factory/engine/lease.mjs:1-10"])}</li>
          </ul>`,
  ),
  panel(
    "records",
    "State records",
    "what does each zone hold?",
    `          <dl class="records">
${recordsHtml()}
          </dl>`,
  ),
].join("\n");

const css = readFileSync(join(here, "style.css"), "utf8");

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agentic Software Factory</title>
<!--
  Explainer Page (system stage) for agent-kit's Factory on the Workflow engine: one issue from
  factory:queued to factory:merged, then one example of the Factory watched and tuned over time.
  Every fact is cited to source; the citation-anchors block holds the text each cited line must have. The beat log, the static diagram
  and the state records are prerendered from the factory-data block; the stage and the inspector
  render from it at run time. Machines read the factory-lifecycle-manifest block.
-->
<script>
  (function () {
    var root = document.documentElement;
    root.classList.add('js');
    try {
      var saved = localStorage.getItem('factory-lifecycle-theme');
      if (saved === 'light' || saved === 'dark') root.setAttribute('data-theme', saved);
    } catch (e) {
      /* opaque origin: fall back to the system theme */
    }
  })();
</script>
<style>
${css}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div class="title-row">
      <h1>Agentic Software Factory</h1>
      <button id="theme" class="t js-only" type="button">Theme: auto</button>
    </div>
    <p class="subtitle">The Factory's lifecycle: one issue, and the Factory over time.</p>
    <p class="question">How does an issue move from <code>factory:queued</code> to <code>factory:merged</code> (which state, what moves it, which Stage, where a person must act), and how is the Factory itself watched and tuned, from shadow to auto-merge?</p>
  </header>

  <main>
    <section id="story" class="explainer" aria-label="Story">
      <div class="stage-live js-only">
        <nav class="rail" id="rail" aria-label="Chapters"></nav>
        <p class="chapter-line" id="chapter-line"></p>
        <div class="stage-box">
          <svg id="story-stage" class="stage" role="group" tabindex="0" aria-label="Stage: the factory report, the issue, the Dispatcher, the control issue, the person, the pull request, the Stage job and the merge gate, with the current message" aria-describedby="story-desc"><desc id="story-desc">Eight zones. The issue shows its one Factory state label, which only the Dispatcher or a person's Human move changes; the Stage job never touches it. The Dispatcher talks to the issue, the Stage job, the pull request, the merge gate and the control issue. The Stage job writes to the issue and the pull request. The person writes to the issue and merges pull requests. The gate writes to the pull request and reads the trip from the control issue. The factory report reads the issue's evidence and reports to the person. Arrow keys step through the story while focus is inside it.</desc></svg>
        </div>
        ${legend}
        <div class="dock">
        <div class="prompt" id="prompt" hidden></div>
        <div class="transport" role="group" aria-label="Story controls">
          <button id="back" class="t" type="button">Back</button>
          <button id="play" class="t primary" type="button">Play</button>
          <button id="next" class="t" type="button" aria-describedby="next-why">Next</button>
          <button id="replay" class="t" type="button" aria-label="Replay chapter">↺ Replay</button>
          <div class="speed" role="group" aria-label="Speed">
            <button class="t sp" type="button" data-speed="0.5" aria-pressed="false">0.5×</button>
            <button class="t sp" type="button" data-speed="1" aria-pressed="true">1×</button>
            <button class="t sp" type="button" data-speed="2" aria-pressed="false">2×</button>
          </div>
          <label class="scrub"><span class="sr-only">Beat in this chapter</span><input id="scrub" type="range" min="0" max="1" step="1" value="0"></label>
          <span id="next-why" class="sr-only"></span>
        </div>
        </div>
        <p id="live" class="sr-only" aria-live="polite"></p>
      </div>
      <!-- fallback:start -->
      <figure class="stage-fallback">
        <div class="fb-scroll">
        ${fallbackSvg()}
        </div>
        <figcaption>The stage without script: the eight zones and their edges. The beats that cross each edge, as chapter.beat in the beat log below (■ Dispatcher · ◆ Stage job · ● Person · ▶ GitHub event · ⬢ factory report mark who acts there):
          ${fallbackList()}
        </figcaption>
      </figure>
      <!-- fallback:end -->
    </section>

    <section id="log-section" aria-labelledby="log-h">
      <div class="sec-head">
        <h2 id="log-h">Beat log</h2>
        <label class="switch js-only"><input type="checkbox" id="open-all"> Open all details</label>
      </div>
      <!-- log:start -->
      <ol class="log" id="log">
${logHtml()}
      </ol>
      <!-- log:end -->
    </section>

    <section id="reference" aria-labelledby="ref-h">
      <div class="sec-head">
        <h2 id="ref-h">Reference</h2>
        <button id="expand-all" class="t js-only" type="button" aria-expanded="false">Expand all</button>
      </div>
      <p class="reading-test"><strong>Reading test.</strong> If your change makes the Factory move a task, the move must be a Dispatcher action on one of the twelve states in <code>states.mjs</code>, never a label a Stage's agent writes, and a pass or fail must arrive as a Stage check written by the engine's identity on the exact head commit; and if your change affects what the report counts, it must be computable from the tracker (release and gate comments, merges), never from the Run Record sink.</p>
${reference}
      <p class="muted foot">The same twelve states apply on the Orchestrate engine (<code>factory run</code>); this page draws only the Workflow engine. Before its first Claim, <code>factory run</code> refuses to start (exit 2) when a Stage's harness is not wired or its model key is missing (<code>cli/src/factory/run/command.mjs:289-297</code>, <code>cli/src/factory/run/secrets.mjs:107-133</code>). See <a href="../factory/engine.md">docs/factory/engine.md</a>.</p>
      <p class="muted foot">Source: <code>cli/src/factory/</code>, <code>docs/adr/</code>, <code>.github/factory/config.json</code>, <code>.github/workflows/factory-dispatcher.yml</code> and <code>examples/factory/</code>, at main 18de6f2. Line numbers are as read when this page was built. Factory docs: <a href="../factory/dispatcher.md">dispatcher.md</a>, <a href="../factory/plan.md">plan.md</a>, <a href="../factory/build.md">build.md</a>, <a href="../factory/review.md">review.md</a>, <a href="../factory/qa.md">qa.md</a>, <a href="../factory/security.md">security.md</a>, <a href="../factory/resolve.md">resolve.md</a>, <a href="../factory/decisions.md">decisions.md</a>, <a href="../factory/slots.md">slots.md</a>, <a href="../factory/report.md">report.md</a>, <a href="../factory/budget.md">budget.md</a>.</p>
    </section>
  </main>
</div>

<aside id="inspector" class="inspector" role="dialog" aria-modal="false" aria-labelledby="insp-title" hidden>
  <div class="insp-head">
    <h2 id="insp-title">Details</h2>
    <button id="insp-close" class="t" type="button">Close</button>
  </div>
  <div class="insp-body" id="insp-body"></div>
</aside>

<script type="application/json" id="factory-data">
${JSON.stringify(DATA, null, 1).replace(/</g, "\\u003c")}
</script>
<script type="application/json" id="factory-lifecycle-manifest">
${JSON.stringify(MANIFEST, null, 2)}
</script>
<script type="application/json" id="citation-anchors">
${JSON.stringify(ANCHORS, null, 1).replace(/</g, "\\u003c")}
</script>
<script>
${runtime}</script>
</body>
</html>
`;
// No line ends in whitespace (the repository's trailing-whitespace hook would change the page).
export const html = page.replace(/[ \t]+$/gm, "");
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(PAGE, "utf8");
    } catch {}
    if (current !== html) {
      console.error(
        "docs/explainers/factory-lifecycle.html is not the build of its sources: run node docs/explainers/factory-lifecycle/build.mjs",
      );
      process.exit(1);
    }
    console.log("factory-lifecycle.html is up to date");
  } else {
    writeFileSync(PAGE, html);
    console.log("wrote", PAGE, html.length, "bytes;", allBeats.length, "beats");
  }
}
