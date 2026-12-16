// Builds docs/explainers/setup-handoff.html from data.mjs, layout.js, runtime.js, style.css,
// page.html and anchors.json. The page is generated: edit these sources, never the HTML.
//
//   node docs/explainers/setup-handoff/build.mjs           write the page
//   node docs/explainers/setup-handoff/build.mjs --check   exit 1 if the page is not the build's
//
// scripts/explainer-setup-handoff.static.test.mjs checks the page against the tree (README.md).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CHECKS, DATA, MANIFEST, MATRIX, WRITES } from "./data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const PAGE = join(here, "..", "setup-handoff.html");
const read = (f) => readFileSync(join(here, f), "utf8").replace(/\r\n/g, "\n");
const ANCHORS = JSON.parse(read("anchors.json"));
const layoutSrc = read("layout.js");
// SWEEP=1 builds a test copy with a hook for width sweeps and click tests; the shipped page has none.
const HOOK =
  "  window.__explainer = { DATA: DATA, positions: positions, stateAt: stateAt, story: story, sbStage: sbStage, cur: function () { return cur; }, layout: layout, zoneH: zoneH, plan: plan };\n";
const runtime = read("runtime.js")
  .replace("/*LAYOUT*/", () => layoutSrc)
  .replace("/*HOOK*/\n", () => (process.env.SWEEP ? HOOK : ""));
const style = read("style.css");

const esc = (s) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const ZONE = Object.fromEntries(DATA.zones.map((z) => [z.id, z]));
const code = (r) => `<code>${esc(r)}</code>`;
const refs = (list) => `<p class="refs">Refs: ${list.map(code).join(", ")}</p>`;
const route = (b) =>
  b.in ? `in ${ZONE[b.in].label}` : `${ZONE[b.from].label} → ${ZONE[b.to].label}`;
const entryOf = (zone, key) => DATA.initial[zone].find((e) => e.key === key);
const valueOf = (key) => {
  const [zone, k] = key.split(".");
  const entry = entryOf(zone, k);
  return `${ZONE[zone].label} ${entry ? entry.label : k}`;
};

// ---- Beat log -------------------------------------------------------------------------------
const cpBefore = Object.fromEntries(DATA.checkpoints.map((c) => [c.before, c]));
let log = '<ol class="log" id="log">\n';
DATA.chapters.forEach((ch, ci) => {
  log += `<li class="log-ch" data-chapter="${ch.id}">\n`;
  log += `<h3 class="log-ch-title"><a class="log-go" href="#story" data-go-chapter="${ch.id}">${ci + 1}. ${esc(ch.title)}</a></h3>\n`;
  log += `<p class="settles">Settles: ${esc(ch.settles)}</p>\n`;
  log += '<ol class="log-beats">\n';
  ch.beats.forEach((b, bi) => {
    const cp = cpBefore[b.id];
    if (cp) {
      log += `<li class="log-cp"><strong>Predict.</strong> ${esc(cp.question)} Choices: ${cp.choices.map(esc).join(" · ")}.\n<div class="detail"><p>Answer: ${esc(cp.choices[cp.correct])}. ${esc(cp.why)}</p></div></li>\n`;
    }
    const glyph =
      b.outcome === "ok"
        ? ' <span class="glyph arrived" role="img" aria-label="passed">✓</span>'
        : "";
    log += `<li class="log-beat" data-beat="${b.id}">\n`;
    log += `<a class="log-go" href="#story" data-go-beat="${b.id}"><span class="n">${ci + 1}.${bi + 1}</span> <span class="route">${esc(route(b))}</span>${b.msg ? ` ${code(b.msg)}` : ""} <span class="cap">${esc(b.caption)}</span>${b.derived ? ' <span class="muted">(derived)</span>' : ""}${glyph}</a>\n`;
    log += '<div class="detail">\n';
    if (b.detail?.shape) log += `<pre>${esc(b.detail.shape)}</pre>\n`;
    if (b.detail?.note) log += `<p>${esc(b.detail.note)}</p>\n`;
    const changes = (b.delta || []).map((d) =>
      d.edge
        ? `edge ${d.edge}: ${d.value}`
        : `${ZONE[d.zone].label} ${entryOf(d.zone, d.key).label}: ${d.value}`,
    );
    if (changes.length) log += `<p class="note">State: ${changes.map(code).join("; ")}</p>\n`;
    log += refs(b.refs);
    log += "</div>\n</li>\n";
  });
  log += "</ol>\n";
  const endBits = Object.entries(ch.end).map(([k, v]) => `${esc(valueOf(k))} ${code(v)}`);
  log += `<p class="log-end"><strong>End state:</strong> ${esc(ch.endText)} ${endBits.join("; ")}.</p>\n`;
  log += "</li>\n";
});
log += "</ol>";

// ---- Static fallback diagram ------------------------------------------------------------------
const ROW = 40,
  HEAD = 40,
  TH = 26,
  PADB = 8;
const zoneH = (id) => {
  const list = DATA.initial[id];
  const plain = list.filter((e) => !e.tally).length;
  const tally = list.length - plain;
  return HEAD + plain * ROW + (tally ? TH + tally * ROW : 0) + PADB;
};
const layout = new Function(`${layoutSrc}; return layout;`)();
const FL = layout(1240, zoneH);
let fb = `<svg viewBox="0 0 ${FL.W} ${FL.H}" role="img" aria-label="Static diagram: GitHub and the trusted jobs above the Launcher; the setup container and the agent's container, each joined only to the Launcher, with no edge between the two containers" aria-describedby="fallback-desc"><desc id="fallback-desc">GitHub's launch job runs the Launcher on its runner and takes two files back as an artifact; no edge runs from GitHub to either container. The Launcher sits between the two containers. Each container is joined to the Launcher by docker exec or sbx exec with tar. There is no edge between the setup container and the agent's container: what crosses goes to the Launcher as one archive, is checked there, and goes down to the fresh container. The setup container is removed before the agent's container starts.</desc>\n`;
for (const e of DATA.edges)
  fb += `<polyline class="edge k-${e.kind} s-idle" points="${FL.edges[e.id].pts.map((p) => p.join(",")).join(" ")}"/>\n`;
const N = FL.noEdge;
fb += `<polyline class="nogap" points="${N.pts.map((p) => p.join(",")).join(" ")}"/><circle class="nobg" cx="${N.mark[0]}" cy="${N.mark[1]}" r="11"/><text class="notext" x="${N.mark[0]}" y="${N.mark[1] + 4.5}" text-anchor="middle">✕</text><text class="nolabel" x="${N.text[0]}" y="${N.text[1]}" text-anchor="${N.anchor}">${esc(DATA.noEdge)}</text>\n`;
for (const z of DATA.zones) {
  const r = FL.zones[z.id];
  fb += `<g class="zone kind-${z.kind}"><rect class="zbg" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="10"/>`;
  fb += `<text class="fb-label" x="${r.x + 12}" y="${r.y + 25}">${esc(z.label)}</text>`;
  if (z.role)
    fb += `<text class="fb-role" x="${r.x + r.w - 10}" y="${r.y + 25}" text-anchor="end">${esc(z.role)}</text>`;
  let y = r.y + HEAD;
  let headDone = false;
  for (const e of DATA.initial[z.id]) {
    if (e.tally && !headDone) {
      headDone = true;
      fb += `<text class="thead" x="${r.x + 12}" y="${y + 20}">${esc(z.tallyHead)}</text>`;
      y += TH;
    }
    fb += `<text class="${e.tally ? "tlabel" : "fb-row"}" x="${r.x + 12}" y="${y + 22}">${esc(e.label)}</text>`;
    y += ROW;
  }
  fb += "</g>\n";
}
fb += "</svg>";
const beatsOnEdge = {};
const beatsIn = {};
DATA.chapters.forEach((ch, ci) =>
  ch.beats.forEach((b, bi) => {
    const n = `${ci + 1}.${bi + 1}`;
    if (b.in) (beatsIn[b.in] ||= []).push(n);
    else {
      const e = DATA.edges.find(
        (x) => (x.a === b.from && x.b === b.to) || (x.a === b.to && x.b === b.from),
      );
      (beatsOnEdge[e.id] ||= []).push(n);
    }
  }),
);
let fbList = '<ul class="fb-edges">';
for (const e of DATA.edges)
  fbList += `<li><strong>${esc(ZONE[e.a].label)} – ${esc(ZONE[e.b].label)}</strong>: ${esc(e.label)}. Beats: ${(beatsOnEdge[e.id] || ["none"]).join(", ")}.</li>`;
for (const z of DATA.zones)
  if (beatsIn[z.id]) fbList += `<li>In ${esc(z.label)}: beats ${beatsIn[z.id].join(", ")}.</li>`;
const beatNo = (id) => {
  let n = null;
  DATA.chapters.forEach((ch, ci) =>
    ch.beats.forEach((b, bi) => {
      if (b.id === id) n = `${ci + 1}.${bi + 1}`;
    }),
  );
  return n;
};
fbList += `<li>No edge exists between the setup container and the agent's container, or from GitHub to either. The setup container is removed (beat ${beatNo("remove-2")}) before the agent's container starts (beat ${beatNo("remove-3")}).</li></ul>`;

// ---- State records ------------------------------------------------------------------------------
let records = '<h4>State records</h4>\n<dl class="records">\n';
for (const z of DATA.zones) {
  records += `<dt>${esc(z.label)}${z.role ? ` <span class="muted">(${esc(z.role)})</span>` : ""}</dt>\n<dd>Refs: ${z.refs.map(code).join(", ")}</dd>\n`;
  for (const e of DATA.initial[z.id]) {
    if (e.tally) continue;
    const rec = DATA.inspect[`${z.id}:${e.key}`];
    records += `<dd><strong>${esc(rec.title)}</strong> <span class="muted">(${esc(e.label)})</span><pre>${esc(rec.shape)}</pre>Refs: ${rec.refs.map(code).join(", ")}</dd>\n`;
  }
}
records += `<dt>Both containers: what setup wrote (an example)</dt>\n`;
for (const w of WRITES) {
  const rec = DATA.inspect[`write:${w.key}`];
  records += `<dd><strong>${esc(rec.title)}</strong><pre>${esc(rec.shape)}</pre>Refs: ${rec.refs.map(code).join(", ")}</dd>\n`;
}
records += "</dl>";

// ---- Reference tables ------------------------------------------------------------------------
let writes =
  '<div class="table-wrap"><table><thead><tr><th scope="col">Setup writes</th><th scope="col">Crosses?</th><th scope="col">Why</th><th scope="col">Refs</th></tr></thead><tbody>\n';
for (const w of WRITES)
  writes += `<tr><td>${code(w.label)}</td><td>${esc(w.agent.startsWith("↺") ? "↺ no: removed; the trusted commit's copy put back where it has one" : w.crosses === "yes" ? "✓ yes" : "✕ no")}</td><td>${esc(w.why)}</td><td>${w.refs.map(code).join(", ")}</td></tr>\n`;
writes += "</tbody></table></div>";

let checks =
  '<div class="table-wrap"><table><thead><tr><th scope="col">Check</th><th scope="col">Ref</th></tr></thead><tbody>\n';
for (const [t, ...r] of CHECKS)
  checks += `<tr><td>${esc(t)}</td><td>${r.map(code).join(", ")}</td></tr>\n`;
checks += "</tbody></table></div>";

let matrix = `<div class="table-wrap"><table class="matrix"><thead><tr><th scope="col">What</th>${MATRIX.cols.map((c) => `<th scope="col">${esc(c)}</th>`).join("")}</tr></thead><tbody>\n`;
for (const r of MATRIX.rows)
  matrix += `<tr><th scope="row">${esc(r.what)}</th>${r.cells
    .map(
      ([mark, note, rs]) =>
        `<td class="${mark === "✓" ? "yes" : "no"}"><span class="mk">${mark}</span> ${esc(note)}<br />${rs.map(code).join(", ")}</td>`,
    )
    .join("")}</tr>\n`;
matrix += "</tbody></table></div>";

const list = (items) => `<p>${items.map(code).join(", ")}</p>`;
const refusedSystem = list(MANIFEST.setupPathsRefusedSystem);
const refusedHome = list(MANIFEST.setupPathsRefusedInHome);

// ---- Sandbox rules ------------------------------------------------------------------------------
let rules =
  '<div class="table-wrap"><table class="sb-rules"><thead><tr><th scope="col">Rule</th><th scope="col">Answer</th><th scope="col">Refs</th></tr></thead><tbody>\n';
for (const r of DATA.sandbox.rules)
  rules += `<tr><td>${esc(r.rule)}</td><td>${esc(r.outcome)}</td><td>${r.refs.map(code).join(", ")}</td></tr>\n`;
rules += "</tbody></table></div>";

const page = read("page.html")
  .replace("/*STYLE*/", () => style)
  .replace("<!--LOG-->", () => log)
  .replace("<!--FALLBACK-->", () => fb)
  .replace("<!--FALLBACK-LIST-->", () => fbList)
  .replace("<!--RECORDS-->", () => records)
  .replace("<!--WRITES-->", () => writes)
  .replace("<!--CHECKS-->", () => checks)
  .replace("<!--MATRIX-->", () => matrix)
  .replace("<!--PATTERN-->", () => esc(MANIFEST.setupPathPattern))
  .replace("<!--REFUSED-SYSTEM-->", () => refusedSystem)
  .replace("<!--REFUSED-HOME-->", () => refusedHome)
  .replace("<!--RULES-->", () => rules)
  .replace("<!--DISCLAIMER-->", () => esc(DATA.sandbox.disclaimer))
  .replace("<!--ASSUMES-->", () => esc(DATA.sandbox.assumes))
  .replace("/*DATA*/", () => JSON.stringify(DATA, null, 1).replace(/</g, "\\u003c"))
  .replace("/*MANIFEST*/", () => JSON.stringify(MANIFEST, null, 2))
  .replace("/*ANCHORS*/", () => JSON.stringify(ANCHORS, null, 1).replace(/</g, "\\u003c"))
  .replace("/*RUNTIME*/", () => runtime);
// No line ends in whitespace (the repository's trailing-whitespace hook would change the page).
export const html = page.replace(/[ \t]+$/gm, "");

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(PAGE, "utf8").replace(/\r\n/g, "\n");
    } catch {}
    if (current !== html) {
      console.error(
        "docs/explainers/setup-handoff.html is not the build of its sources: run node docs/explainers/setup-handoff/build.mjs",
      );
      process.exit(1);
    }
    console.log("setup-handoff.html is up to date");
  } else {
    writeFileSync(PAGE, html);
    console.log("wrote", PAGE, html.length, "bytes");
  }
}
