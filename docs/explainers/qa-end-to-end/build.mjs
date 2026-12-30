// Builds docs/explainers/qa-end-to-end.html from data.mjs, runtime.js, style.css and
// anchors.json. The page is generated: edit these sources, never the HTML.
//
//   node docs/explainers/qa-end-to-end/build.mjs           write the page
//   node docs/explainers/qa-end-to-end/build.mjs --check   exit 1 if the page is not the build's
//
// scripts/explainer-qa-end-to-end.static.test.mjs checks the page against the tree (README.md).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BASE, DATA, HEAD, HEADER, MANIFEST, MARKER, P } from "./data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const PAGE = join(here, "..", "qa-end-to-end.html");
const ANCHORS = JSON.parse(readFileSync(join(here, "anchors.json"), "utf8"));
const HOOK =
  "  window.__qaStage = { stage: story, positions: positions, jump: jump, gates: gates, answers: answers, get cur() { return cur; }, stepForward: stepForward, togglePlay: togglePlay, get playing() { return playing; } };\n";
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
const r = (list) => `<span class="refs">(${list.map(c).join(", ")})</span>`;
const { QP, QAN, QAD, MQ, WEB, HTTP, SBD, MP4, REP, DEC, FRE, FCO, CQA, STC, RUW, CAW } = P;
const { SHT, DT, A3, A20, A32, A33, A48, EXC, OWN } = P;
const ZL = Object.fromEntries(DATA.zones.map((z) => [z.id, z.label]));
const ADR = (path) => "../adr/" + path.split("/").pop();

// ---- checks on the data before writing ----
const edgeSet = new Set(DATA.edges.flatMap((e) => [e.a + ">" + e.b, e.b + ">" + e.a]));
const beatIds = new Set();
for (const ch of DATA.chapters)
  for (const b of ch.beats) {
    if (beatIds.has(b.id)) throw new Error(`${b.id}: duplicate beat id`);
    beatIds.add(b.id);
    const words = b.caption.trim().split(/\s+/).length;
    if (words > 15) throw new Error(`${b.id}: caption has ${words} words`);
    if (!b.in && !edgeSet.has(b.from + ">" + b.to)) throw new Error(`${b.id}: no edge`);
    if (b.in && b.from) throw new Error(`${b.id}: both in and from`);
    if (!b.refs?.length) throw new Error(`${b.id}: no refs`);
    if (!DATA.actors[b.actor]) throw new Error(`${b.id}: no actor ${b.actor}`);
    for (const d of b.delta)
      if (!DATA.initial[d.zone]?.some((e) => e.key === d.key))
        throw new Error(`${b.id}: no state entry ${d.zone}.${d.key}`);
  }
for (const z of DATA.zones)
  for (const e of DATA.initial[z.id])
    if (!DATA.inspect[z.id + ":" + e.key]) throw new Error(`${z.id}.${e.key}: no inspector record`);
// A plan reaches the runner only through the plan file (ADR 0003); the Factory never drives the app.
for (const e of DATA.edges) {
  const ends = [e.a, e.b].sort().join(" ");
  if (ends === "compose runner")
    throw new Error(`edge ${e.id}: qa-plan never hands manual-qa a plan directly`);
  if (e.a === "factory" || e.b === "factory")
    if (![e.a, e.b].includes("pr"))
      throw new Error(`edge ${e.id}: the Factory reaches only the pull request`);
}
for (const x of DATA.checkpoints)
  if (!beatIds.has(x.before)) throw new Error(`${x.id}: before ${x.before}, no such beat`);
for (const h of DATA.halts)
  if (!beatIds.has(h.before ?? h.after)) throw new Error(`${h.id}: no such beat`);
for (const sha of [BASE, HEAD])
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`${sha}: not 40-hex`);
// The state at each chapter's end is the one the chapter says.
{
  const state = JSON.parse(JSON.stringify(DATA.initial));
  const apply = (delta) => {
    for (const d of delta || []) state[d.zone].find((e) => e.key === d.key).value = d.value;
  };
  for (const ch of DATA.chapters) {
    apply(ch.start);
    for (const b of ch.beats) apply(b.delta);
    for (const [k, v] of Object.entries(ch.end)) {
      const [zone, key] = k.split(".");
      const got = state[zone].find((e) => e.key === key)?.value;
      if (got !== v) throw new Error(`${ch.id} ends with ${k} = ${got}, not ${v}`);
    }
  }
}

// ---- beat log ----
const allBeats = DATA.chapters.flatMap((ch) => ch.beats);
const glyph = { compose: "◆", runner: "●", drivers: "▲", factory: "■" };
function beatLi(b, ci, bi) {
  const route = b.in ? `in ${ZL[b.in]}` : `${ZL[b.from]} → ${ZL[b.to]}`;
  const d = b.detail || {};
  return `            <li class="log-beat" data-beat="${b.id}">
              <a class="log-go" href="#story" data-go-beat="${b.id}"><span class="n">${ci + 1}.${bi + 1}</span> <span class="actor" title="${esc(DATA.actors[b.actor])}"><span aria-hidden="true">${glyph[b.actor]}</span><span class="sr-only">${esc(DATA.actors[b.actor])}:</span></span> <span class="route">${esc(route)}</span>${b.msg ? " " + c(b.msg) : ""} <span class="cap">${esc(b.caption)}</span>${b.derived ? ' <span class="muted">(derived from the code, not read in one place)</span>' : ""}</a>
              <div class="detail">
                ${d.shape ? `<pre>${esc(d.shape)}</pre>` : ""}
                ${d.note ? `<p>${esc(d.note)}</p>` : ""}
                ${refs(b.refs)}
              </div>
            </li>`;
}
const haltLi = (h) =>
  `            <li class="log-halt"><span aria-hidden="true">✋</span> <strong>Halt.</strong> Waits on: ${esc(h.waitsOn)} Gate action: “${esc(h.gate)}”. ${refs(h.refs)}</li>`;
function logHtml() {
  return DATA.chapters
    .map((ch, ci) => {
      const items = [];
      ch.beats.forEach((b, bi) => {
        const h = DATA.halts.find((x) => x.before === b.id);
        if (h) items.push(haltLi(h));
        const cp = DATA.checkpoints.find((x) => x.before === b.id);
        if (cp)
          items.push(`            <li class="log-cp"><strong>Predict.</strong> ${esc(cp.question)} Choices: ${cp.choices.map(esc).join(" · ")}.
              <div class="detail"><p>Answer: ${esc(cp.choices[cp.correct])}. ${esc(cp.why)}</p>${refs(cp.refs)}</div>
            </li>`);
        items.push(beatLi(b, ci, bi));
        const after = DATA.halts.find((x) => x.after === b.id);
        if (after) items.push(haltLi(after));
      });
      const end = Object.entries(ch.end)
        .map(([k, v]) => `${esc(k)} ${c(v)}`)
        .join("; ");
      const halted = DATA.halts.some((h) => ch.beats.some((b) => b.id === (h.before ?? h.after)));
      return `        <li class="log-ch" data-chapter="${ch.id}">
          <h3 class="log-ch-title"><a class="log-go" href="#story" data-go-chapter="${ch.id}">${ci + 1}. ${esc(ch.title)}${halted ? ' <span aria-label="(has a halt)">✋</span>' : ""}</a></h3>
          <p class="settles">Settles: ${esc(ch.settles)}</p>
${
  ch.disclaimer
    ? `          <p class="log-disclaimer"><strong>Example premise.</strong> ${esc(ch.disclaimer)}</p>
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

// ---- static fallback diagram: the two-row layout at a fixed size; each edge carries a letter,
// and the list under it names the beats that cross that edge ----
function beatsOn(e) {
  const out = [];
  DATA.chapters.forEach((ch, ci) =>
    ch.beats.forEach((b, bi) => {
      if (b.in) return;
      if ((b.from === e.a && b.to === e.b) || (b.from === e.b && b.to === e.a))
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
const FBL = (() => {
  const W = 1100,
    g = 34,
    avail = W - 3 * g,
    fr = [0.23, 0.27, 0.27, 0.23];
  const xs = [],
    ws = [];
  let x = 0;
  for (const f of fr) {
    xs.push(x);
    ws.push(avail * f);
    x += avail * f + g;
  }
  const h1 = 130,
    L1 = h1 + 18,
    L2 = h1 + 40,
    top2 = h1 + 96,
    L3 = top2 - 16,
    h2 = 130;
  const row1 = ["compose", "plan", "runner", "drivers"],
    row2 = ["pr", "factory", "evidence", "app"];
  const Zr = {};
  row1.forEach((id, i) => (Zr[id] = { x: xs[i], y: 0, w: ws[i], h: h1 }));
  row2.forEach((id, i) => (Zr[id] = { x: xs[i], y: top2, w: ws[i], h: h2 }));
  const at = (id, f) => Zr[id].x + Zr[id].w * f;
  const path = (a, fa, b, fb, ly, ya, yb) => ({
    pts: [
      [at(a, fa), ya],
      [at(a, fa), ly],
      [at(b, fb), ly],
      [at(b, fb), yb],
    ],
    tag: [(at(a, fa) + at(b, fb)) / 2, ly],
  });
  const drop = (a, fa, b, fb, ly) => {
    const p = path(a, fa, b, fb, ly, h1, top2);
    if (at(a, fa) === at(b, fb)) p.tag = [at(a, fa), (L2 + top2) / 2 + 4];
    return p;
  };
  const E = {
    "compose-plan": path("compose", 0.7, "plan", 0.3, L1, h1, h1),
    "plan-runner": path("plan", 0.7, "runner", 0.12, L1, h1, h1),
    "runner-drivers": path("runner", 0.8, "drivers", 0.2, L1, h1, h1),
    "compose-pr": drop("compose", 0.15, "pr", 0.15, L2),
    "runner-pr": drop("runner", 0.35, "pr", 0.35, L2),
    "runner-evidence": drop("runner", 0.6, "evidence", 0.6, L2),
    "drivers-evidence": drop("drivers", 0.4, "evidence", 0.85, L2),
    "drivers-app": drop("drivers", 0.75, "app", 0.75, L2),
    "factory-pr": path("factory", 0.3, "pr", 0.65, L3, top2, top2),
  };
  return { W, H: top2 + h2 + 2, Zr, E };
})();
const edgeTag = Object.fromEntries(DATA.edges.map((e, i) => [e.id, String.fromCharCode(65 + i)]));
const f1 = (n) => n.toFixed(1);
function fallbackSvg() {
  const lines = DATA.edges
    .map(
      (e) =>
        `<polyline class="edge" points="${FBL.E[e.id].pts.map((p) => p.map(f1).join(",")).join(" ")}"/>`,
    )
    .join("");
  const tags = DATA.edges
    .map((e) => {
      const [tx, ty] = FBL.E[e.id].tag;
      return `<circle cx="${f1(tx)}" cy="${f1(ty)}" r="9" class="fb-tag"/><text x="${f1(tx)}" y="${f1(ty + 4)}" class="fb-tagt" text-anchor="middle">${edgeTag[e.id]}</text>`;
    })
    .join("");
  const boxes = DATA.zones
    .map((z) => {
      const b = FBL.Zr[z.id],
        ins = inBeats(z.id);
      const rows = [];
      for (let i = 0; i < ins.length; i += 7) rows.push(ins.slice(i, i + 7).join(" "));
      return (
        `<rect x="${f1(b.x)}" y="${b.y}" width="${f1(b.w)}" height="${b.h}" rx="10" class="fb-zone fb-${z.id}${z.contract ? " fb-contract" : ""}"/>` +
        `<text x="${f1(b.x + 12)}" y="${b.y + 26}" class="fb-label">${esc(z.label)}</text>` +
        `<text x="${f1(b.x + 12)}" y="${b.y + 46}" class="fb-note">${esc(z.role)}</text>` +
        rows
          .map(
            (row, i) =>
              `<text x="${f1(b.x + 12)}" y="${b.y + 70 + i * 18}" class="fb-note">${i ? "" : "in: "}${row}</text>`,
          )
          .join("")
      );
    })
    .join("");
  return `<svg viewBox="0 0 ${FBL.W} ${FBL.H}" role="img" aria-label="Static diagram: the eight zones and their edges, each edge lettered" aria-describedby="fallback-desc"><desc id="fallback-desc">Top row: qa-plan in the developer's checkout, the QA Plan file (contract 1, drawn with a double border), manual-qa, and the drivers. Bottom row: the pull request's comments (holding contract 2, the header line), the Factory QA Stage, the working_dir evidence, and the app under test. qa-plan joins the plan file and the pull request; the plan file joins manual-qa, so a plan reaches manual-qa only through the file. manual-qa joins the drivers, the evidence and the pull request. The drivers join the app and the evidence. The Factory joins only the pull request: it has no edge to the app or a driver, and runs nothing. Each edge carries a letter; the list below names the beats that cross it, as chapter.beat in the beat log. "in" marks a beat inside one zone.</desc>
          ${lines}${boxes}${tags}
        </svg>`;
}
function fallbackList() {
  return `<ul class="fb-list">
${DATA.edges
  .map(
    (e) =>
      `            <li><strong>${edgeTag[e.id]}</strong> ${esc(ZL[e.a])} – ${esc(ZL[e.b])}: ${beatsOn(e).join(", ") || '<span class="muted">no beat in the story</span>'}</li>`,
  )
  .join("\n")}
          </ul>`;
}

// ---- state records (static inspector content for every zone and state entry) ----
function recordsHtml() {
  return DATA.zones
    .map((z) => {
      const entries = DATA.initial[z.id]
        .map((e) => {
          const rec = DATA.inspect[z.id + ":" + e.key];
          const kind = e.kind === "contract" ? " ▣ contract" : "";
          return `            <dd><strong>${esc(rec.title)}</strong> <span class="muted">(${esc(e.label)}${kind})</span><pre class="shape">${esc(rec.shape)}</pre>${refs(rec.refs)}</dd>`;
        })
        .join("\n");
      return `            <dt>${esc(z.label)} <span class="muted">(${esc(z.role)})</span></dt>
            <dd>${refs(z.refs)}</dd>
${entries}`;
    })
    .join("\n");
}

const legend = `<ul class="legend" aria-label="Who acts, and what the marks mean">
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1 L13 7 L7 13 L1 7 Z" class="amark"/></svg> qa-plan <span class="muted">(dashed capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5" class="amark"/></svg> manual-qa <span class="muted">(thick capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.5 L12.5 12 L1.5 12 Z" class="amark"/></svg> a driver <span class="muted">(dotted capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><rect x="2.5" y="2.5" width="9" height="9" class="amark"/></svg> the Factory's engine <span class="muted">(square capsule)</span></li>
          <li class="glyph-note"><span aria-hidden="true">▣</span> contract: the plan file, and the header line, double-bordered · <span aria-hidden="true">✓</span> passed or accepted · <span aria-hidden="true">◐</span> held for a person <span class="muted">(dashed, not a pass and not a failure)</span> · <span aria-hidden="true">✋</span> a halt: the real process waits on a person</li>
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
${rowsList.map((row) => `              <tr>${row.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("\n")}
            </tbody>
          </table></div>`;
const list = (items) => `          <ul>
${items.map((i) => `            <li>${i}</li>`).join("\n")}
          </ul>`;
const cs = (xs) => xs.map(c).join(", ");
const M = MANIFEST;

const driverTable = table(
  ["Driver", "Observes", "Notes"],
  [
    [c("web.mjs"), cs(["screen"]), "Its stills, and each step's subject and visible text."],
    [
      "The host's built-in browser, by its network reader",
      cs(["screen", "body"]),
      "Not headers. It can miss a request, so an empty list proves nothing.",
    ],
    ["Claude in Chrome", cs(["screen"]), "Headers are not promised."],
    [
      `${c("http.mjs")}, and ${c("curl")}`,
      cs(["headers", "cookies", "httponly-cookies", "status", "body"]),
      `All cookies, including ${c("HttpOnly")}.`,
    ],
    ["Desktop control", cs(["screen"]), "On the app, or its simulator."],
    ["Any other browser tool", cs(["screen"]), ""],
    [`A driver that can open a ${c("file://")} address`, cs(["local-file"]), "Only such a driver."],
  ],
);

const mappingTable = table(
  ["The report comment", c("factory/qa"), "Description"],
  [
    ["the Stage has just started", c("pending"), c("qa started")],
    ["no valid header", c("error"), c("no valid qa result")],
    ["a header for another commit", c("error"), c("qa result is for another commit")],
    [c("no manual QA needed"), c("success"), c("passed")],
    [c("result=failed"), c("failure"), c("failed")],
    [`${c("result=passed")}, ${c("left-for-person=0")}`, c("success"), c("passed")],
    [
      `${c("result=passed")}, ${c("left-for-person=<n>")} over 0`,
      c("success"),
      c("passed; held <n>"),
    ],
  ],
);

const reference = [
  panel(
    "contracts",
    "The two contracts",
    "what must you change together?",
    `          <h4>Contract 1: the plan file</h4>
${list([
  `A plan's first line is its marker, such as ${c(MARKER)}. It matches ${c("/^<!-- qa-plan format=(\\d+) subject=#(\\d+) pr=#(\\d+) -->$/")}. ${r([QAD + ":1823"])}`,
  `The formats read are ${cs(M.planFormatsRead.map(String))}; the composer writes ${c("format=" + M.planFormatWritten)}, the last of them. ${r([QAD + ":1735", QAD + ":1737"])}`,
  `A copy refuses any other ${c("format")}, and a field in a plan older than the field. ${r([QAN + ":31"])}`,
  `The plan has nine ${c("##")} sections, in a fixed order, and no other. ${r([QAN + ":9-21"])}`,
  `${cs(M.planSharedFiles)} are owned by ${c("qa-plan")}; ${c("manual-qa")} carries byte-identical copies, and a contract test fails when either pair differs. ${r([SHT + ":16", A3 + ":7"])}`,
  `A change to the plan format or the config reader is made in ${c("qa-plan")} and copied into ${c("manual-qa")} in the same change. ${r([A3 + ":19"])}`,
  `One config file, the first of ${cs(["qa.config.yml", "qa.config.yaml", "qa.config.json"])} present, has the top keys ${cs(["working_dir", "plan", "hazards", "run", "report"])}. ${r([QAD + ":14-21"])}`,
  `A mistake in ${c("run:")} never stops ${c("qa-plan")}, and one in ${c("plan:")} never stops ${c("manual-qa")}. ${r([QAD + ":565-566"])}`,
])}
          <h4>Contract 2: the header line</h4>
${list([
  `The report comment's first line is ${c(M.reportMarker)}. ${c("report.mjs")} and ${c("checks/qa.mjs")} each define it, with the same value. ${r([REP + ":18", CQA + ":24"])}`,
  `The header has two forms: ${c("QA Report: result=passed|failed; commit=<sha>; left-for-person=<n>; deferred=<n>")} and ${c("QA Report: no manual QA needed; commit=<sha>")}. ${r([REP + ":43-47", CQA + ":30-33"])}`,
  `${c("<sha>")} is 40 hex digits, or 64, in both readers. ${r([REP + ":23", CQA + ":29"])}`,
  `Both readers accept ${c("<n>")} as ${c("0")}, or one to six digits with no leading zero. ${r([CQA + ":26", REP + ":45"])}`,
  `${c("report.mjs")} skips a ${c("**Stale:**")} line before the header; ${c("checks/qa.mjs")} does not, by design, so a report marked stale reads as ${c("error")}. ${r([REP + ":102", CQA + ":13-16"])}`,
  `Two writers write it: ${c("report.mjs")} for a person's run, with ${c("passed")} or ${c("failed")} and any counts, and the Factory's one renderer, with only ${c("no manual QA needed")} or ${c("passed")}, ${c("1")}, ${c("0")}. ${r([REP + ":1264-1266", FRE + ":27", FRE + ":39"])}`,
  `The Factory's ${c("factory/qa")} check reads only the newest report comment its engine's identity wrote. ${r([FCO + ":153-162"])}`,
  `A test parses the renderer's output with both readers, for both verdicts. ${r([DT + ":98", A48 + ":16"])}`,
  `A malformed header, or counts that disagree with the list, means no report. ${r([A33 + ":21"])}`,
])}`,
  ),
  panel(
    "surfaces",
    "Surfaces, Observes: and drivers",
    "where can a scenario run?",
    `${list([
      `The Surfaces are ${cs(M.planSurfaces)}. ${r([QAD + ":64"])}`,
      `${c("run.surface")} in the config may be one Surface or a list of them. ${r([QAD + ":587", QAD + ":590"])}`,
      `The ${c("Observes:")} values are ${cs(M.planObservesValues)}. ${r([QAD + ":1671-1679"])}`,
      `The ${c("Capture:")} values are ${cs(M.planCaptureValues)}. ${r([QAD + ":1693"])}`,
      `With no ${c("Capture:")}, a scenario keeps ${c("transcript")} on ${c("api")} and ${c("screenshot")} elsewhere. ${r([QAD + ":2591"])}`,
      `A scenario drives its effective surface: its own ${c("Surface:")}, else the Run brief's. ${r([MQ + ":186"])}`,
      `One driver runs a whole scenario; with no driver that observes every value it lists, the scenario is left for a person before the stack starts. ${r([MQ + ":205"])}`,
    ])}
          <p>What each driver observes, as the source dates it (2026-12-30). ${r([MQ + ":207", MQ + ":209-219"])}</p>
${driverTable}
${list([
  `${c("http.mjs")}: ${c("node http.mjs run <sequence.json> --base <address> --log <path>")}. Exit 0: every request completed. Exit 1: refused, or a request did not complete. Exit 2: usage. ${r([HTTP + ":932", HTTP + ":941", HTTP + ":987", HTTP + ":999"])}`,
  `${c("web.mjs")}: ${c("node web.mjs run <sequence.json> --base <address> --out <dir> [--sign-in-host <host>]… [--sign-in-service <host>]… [--video] [--playwright-dir <dir>]")}. ${r([WEB + ":1587"])}`,
  `${c("web.mjs")} exit 0: every action completed. Exit 1: the sequence was refused, or an action did not complete. ${r([WEB + ":1672", WEB + ":1715"])}`,
  `${c("web.mjs")} exit 2: usage, a refused sign-in host, no Playwright with Chromium, a bad Playwright dir, or Chromium did not start. ${r([WEB + ":1607", WEB + ":1675", WEB + ":1677-1678", WEB + ":1700"])}`,
  `Playwright is loaded from the repository under test, and never installed. ${r([P.MAD + ":990", P.MAD + ":1000", P.MAD + ":1106", WEB + ":1594"])}`,
  `Its exit says whether the actions completed, not whether the scenario passed: ${c("web.mjs")} makes no assertions. ${r([MQ + ":418", P.A8 + ":7"])}`,
  `A request that carries a sign-in value to a host the run has not checked is blocked, and recorded by host and variable name; a sign-in it stops is left for a person, never a FAIL. ${r([MQ + ":308", MQ + ":422"])}`,
  `Its actions are ${cs(M.webDriverActions)}. ${r([WEB + ":15-21"])}`,
  `A placeholder name matches ${c("^QA_[A-Z0-9_]+$")}, and a placeholder goes only in a ${c("fill")}'s value. ${r([WEB + ":79", WEB + ":247"])}`,
  `The ${c("desktop")} and ${c("mobile")} Surfaces are driven by the harness's simulator, emulator or desktop tool, and ${c("recorder.mjs")} records their steps; this page does not stage them. ${r([MQ + ":189-190"])}`,
])}`,
  ),
  panel(
    "stills",
    "Stills versus video (ADR 0020)",
    "why the two differ: do not “fix” one to match the other.",
    `${list([
      `A still is withheld while a password field holds a value or a field holds a sign-in value, and redacted on a copy when a sign-in value shows as page text. ${r([WEB + ":679", WEB + ":681", WEB + ":1490-1494"])}`,
      `A step record has the keys ${cs(M.webStepRecordKeys)}. ${r([WEB + ":24-33"])}`,
      `A video cannot withhold a moment, so on ${c("web")} a role's sign-in plays on camera; on ${c("mobile")} and ${c("desktop")} none does. ${r([A20 + ":7", A20 + ":13"])}`,
      `A field filled from a placeholder shows dots and is filled in one go: masking is best-effort. ${r([WEB + ":1423-1429", A20 + ":7"])}`,
      `A Scenario account's sign-in is never on camera: its Scene opens on its first step. ${r([A20 + ":9", A20 + ":19"])}`,
      `The Session kinds are ${cs(M.videoSessionKinds)}; on ${c("web")}, a ${c("role")} or ${c("nobody")} Session opens at its recording's start. ${r([SBD + ":27", MP4 + ":160-166"])}`,
      `Scenes split at each change of Session. ${r([SBD + ":221-226"])}`,
      `Every still and caption the Storyboard and the MP4 show goes through a privacy check first. ${r([MQ + ":474", MQ + ":482"])}`,
      `${c("report.mjs evidence")} warns, and never refuses, when a picked MP4 plays a role's sign-in; the warning names roles only. ${r([REP + ":363", REP + ":401", REP + ":1947-1948", A20 + ":19"])}`,
      `A still and a video follow different rules on purpose: nobody should change one to match the other without revisiting ADR 0020. ${r([A20 + ":17", "GLOSSARY.md (Storyboard)"])}`,
    ])}`,
  ),
  panel(
    "results",
    "Results and headlines",
    "what does a report's verdict mean?",
    `${list([
      `Every scenario gets exactly one of five results: ${cs(M.reportResults)}. ${r([REP + ":260-266", MQ + ":35"])}`,
      `A report opens with one of three headlines: ${cs(M.reportHeadlines)}. ${r([REP + ":271-275"])}`,
      `${c("QA failed")}: any row is ${c("FAIL: regression")}, or the run stopped on a blocking outcome. ${r([MQ + ":627", REP + ":302"])}`,
      `${c("QA passed, with items listed")}: no regression, but a row is ${c("FAIL: pre-existing")}, ${c("Not proven")} or ${c("left for a person")}; or Results is ${c("None.")}. ${r([MQ + ":628", REP + ":303-304"])}`,
      `${c("QA passed")}: every row is ${c("PASS")}. ${r([MQ + ":629", REP + ":305"])}`,
      `An open Review box is not a row. It goes under Follow-ups, for a person, and the posted comment lists it under Left for a person. ${r([MQ + ":506", REP + ":1236-1254", "GLOSSARY.md (Review box)"])}`,
      `The posted header says ${c("failed")} only when the headline is ${c("QA failed")}. ${r([REP + ":1263-1266"])}`,
      `${c("report.mjs")} has the subcommands ${cs(["read", "merge", "find", "stale", "comment", "summary", "tracker", "evidence"])}. ${r([REP + ":2005", REP + ":2014", REP + ":2022"])}`,
      `A person's report comment is one per pull request, edited on a re-run; a comment someone else wrote is never edited. ${r([MQ + ":533", A33 + ":27", "GLOSSARY.md (QA Report)"])}`,
    ])}`,
  ),
  panel(
    "places",
    "Places",
    "which left-for-a-person items hold a merge?",
    `${list([
      `The default Places are ${cs(M.reportDefaultPlaces)}. ${r([QAD + ":23"])}`,
      `Only ${cs(M.reportDefaultHoldingPlaces)} holds a merge; the others are deferred. ${r([QAD + ":24", MQ + ":565", "GLOSSARY.md (Place)"])}`,
      `${c("report.places: none")} turns Places off: items carry no Place, and all hold. ${r([QAD + ":461", MQ + ":565"])}`,
      `${c("left-for-person=")} counts the items in a Place that holds; ${c("deferred=")} counts the rest. ${r([REP + ":1260-1266"])}`,
      `The Factory's held item uses the Place ${c(M.factoryHeldPlace)}. It is its own constant, not imported from ${c("manual-qa")}'s config, with the same value. ${r([DEC + ":23"])}`,
    ])}`,
  ),
  panel(
    "factory",
    "The Factory QA Stage",
    "what does the Factory do, and what does it never do?",
    `${list([
      `The Caller ${c("factory-qa.yml")} has the jobs ${cs(["target", "start", "qa", "check", "release", "record"])}. ${r([CAW + ":45", CAW + ":77", CAW + ":95", CAW + ":107", CAW + ":135", CAW + ":170"])}`,
      `${c("qa")} calls the reusable ${c("factory-qa-reusable.yml")}. ${r([CAW + ":101"])}`,
      `The reusable's one job, ${c("declare")}, holds ${cs(["contents: read", "issues: read", "pull-requests: write"])}, takes no secret and runs no agent. ${r([RUW + ":44-50", A48 + ":13"])}`,
      `It runs ${c("sweep.mjs qa-declare")} from the default branch's bundle. ${r([RUW + ":53-55", RUW + ":63"])}`,
      `${c("check")} runs ${c("sweep.mjs qa-check")} with ${c("statuses: write")}. ${r([CAW + ":119", CAW + ":131"])}`,
      `The decision reads the ${c("qa")} sentence of the latest valid engine-authored plan comment, the paths of the final diff, and the rule ${c(M.factoryQaRuleKey)}. ${r([DEC + ":26", DEC + ":63-70", FCO + ":197-202"])}`,
      `It gives ${c("none-needed")} only when the sentence is ${c("none")} and the rule finds no app path; four other cases are held. ${r([DEC + ":70-85"])}`,
      `A missing rule fails closed: every path counts as an app path. ${r([DEC + ":75-79"])}`,
      `One renderer writes the engine's report: never ${c("failed")}, and ${c("passed")} only with the one held item. ${r([FRE + ":9-10", FRE + ":23-49"])}`,
      `The check's context is ${c(M.factoryQaStatusContext)}. ${r([STC + ":10", CQA + ":22"])}`,
      `${c("factory/qa")} is repeated as a literal in the record and report readers, with the same value. ${r(["cli/src/factory/records/record.mjs:33", "cli/src/factory/report/facts.mjs:33"])}`,
    ])}
${mappingTable}
          ${refs([CQA + ":72-84", "GLOSSARY.md (Stage check)"])}
${list([
  `A held report reads as ${c("success")}, ${c("passed; held 1")}: the task reaches the merge gate, which routes it to a human merge. ${r([A48 + ":15"])}`,
  `A new Consumer starts with ${c("qa.app_paths")} ${cs(M.newConsumerAppPaths.map((p) => JSON.stringify(p)))}, so every report is held until its maintainers narrow it. ${r([EXC + ":19", A48 + ":30"])}`,
  `Agent-kit's own rule is narrowed to two orchestrate pages. ${r([OWN + ":45"])}`,
])}`,
  ),
  panel(
    "autonomous",
    "In an autonomous run (ADR 0032)",
    "what replaces each wait on a person?",
    `${list([
      `Once QA is approved in the Dispatch Plan, nothing is asked mid-run. ${r([A32 + ":20", A32 + ":24"])}`,
      `Each wait becomes a fact asked once in the Dispatch Plan, a Ruling by the Chief of Staff, or a hold for close-out. ${r([A32 + ":26-28"])}`,
      `Review boxes are ruled on quoted evidence and never ticked by an agent. ${r([A32 + ":30"])}`,
      `Uploads are one opt-in in the Dispatch Plan, and there is no stale edit. ${r([A32 + ":40"])}`,
      `Each skill's table names the steps that wait on a person, and what replaces each wait. ${r([QP + ":46-54", MQ + ":111-117"])}`,
    ])}`,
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
<title>QA end to end</title>
<!--
  Explainer Page (system stage) for Agent-kit's QA: what travels from qa-plan to manual-qa, which
  driver runs each scenario and what evidence it keeps, and what the posted header must say for
  the Factory's factory/qa status. Every fact is cited to source; the citation-anchors block holds
  the text each cited line must have. The beat log, the static diagram and the state records are
  prerendered from the qa-data block; the stage and the inspector render from it at run time.
  Machines read the qa-end-to-end-manifest block.
-->
<script>
  (function () {
    var root = document.documentElement;
    root.classList.add('js');
    try {
      var saved = localStorage.getItem('qa-end-to-end-theme');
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
      <h1>QA end to end</h1>
      <button id="theme" class="t js-only" type="button">Theme: auto</button>
    </div>
    <p class="question">When a change needs manual QA, what travels from <code>qa-plan</code> to <code>manual-qa</code>, which driver runs each scenario and what evidence it keeps, and what must the posted report say for the pull request to merge? Where must a person step in?</p>
  </header>

  <main>
    <section id="story" class="explainer" aria-label="Story">
      <div class="stage-live js-only">
        <nav class="rail" id="rail" aria-label="Chapters"></nav>
        <p class="chapter-line" id="chapter-line"></p>
        <div class="stage-box">
          <svg id="story-stage" class="stage" role="group" tabindex="0" aria-label="Stage: qa-plan, the QA Plan file, manual-qa, the drivers, the app under test, the working_dir evidence, the pull request's comments and the Factory QA Stage, with the current message" aria-describedby="story-desc"><desc id="story-desc">Eight zones. Two are contracts: the QA Plan file, the only thing that crosses from qa-plan to manual-qa, and the header line in the pull request's report comment, the only thing the Factory's factory/qa status reads. qa-plan writes the plan file and delivers it to the pull request. manual-qa reads the file, hands each scenario to one driver, keeps evidence in working_dir, and posts one report comment. The Factory QA Stage joins only the pull request: it runs no agent and drives nothing. Arrow keys step through the story while focus is inside it.</desc></svg>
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
        <figcaption>The stage without script: the eight zones and their edges. The beats that cross each edge, as chapter.beat in the beat log below (◆ qa-plan · ● manual-qa · ▲ a driver · ■ the Factory's engine mark who acts there):
          ${fallbackList()}
        </figcaption>
      </figure>
      <!-- fallback:end -->
      <p class="reading-test"><strong>Reading test.</strong> If your change edits the plan format, raise <code>format</code> in both copies of <code>adapter.mjs</code> and <code>ANATOMY.md</code> in the same change. If it edits the header, a test must parse the output with both <code>report.mjs</code> and <code>checks/qa.mjs</code>. ${r([SHT + ":16", DT + ":98"])}</p>
      <p class="muted example-note">The story is one example change: subject #118, pull request #130, head <code>${HEAD}</code>, merge-base <code>${BASE}</code>. Its S2 is ANATOMY.md's S3 ${r([QAN + ":212-231"])}. Ids, numbers and shas are examples; the rules are the source's. The full header the zones cut short is <code>${esc(HEADER)}</code>.</p>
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
${reference}
      <p class="muted foot">Source: <code>skills/qa-plan/</code>, <code>skills/manual-qa/</code>, <code>cli/src/factory/qa/</code>, <code>cli/src/factory/checks/</code> and the <code>factory-qa</code> workflows, at main b9929a17. Line numbers are as read when this page was built. See <a href="../qa.md">docs/qa.md</a> and <a href="../factory/qa.md">docs/factory/qa.md</a>; the decisions are <a href="${ADR(A3)}">ADR 0003</a>, <a href="${ADR(A20)}">ADR 0020</a>, <a href="${ADR(A33)}">ADR 0033</a> and <a href="${ADR(A48)}">ADR 0048</a>.</p>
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

<script type="application/json" id="qa-data">
${JSON.stringify(DATA, null, 1).replace(/</g, "\\u003c")}
</script>
<script type="application/json" id="qa-end-to-end-manifest">
${JSON.stringify(MANIFEST, null, 2).replace(/</g, "\\u003c")}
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
        "docs/explainers/qa-end-to-end.html is not the build of its sources: run node docs/explainers/qa-end-to-end/build.mjs",
      );
      process.exit(1);
    }
    console.log("qa-end-to-end.html is up to date");
  } else {
    writeFileSync(PAGE, html);
    console.log("wrote", PAGE, html.length, "bytes;", allBeats.length, "beats");
  }
}
