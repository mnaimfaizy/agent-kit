// Builds docs/explainers/launcher-sandbox.html from data.mjs, layout.js, runtime.js, style.css,
// page.html and anchors.json. The page is generated: edit these sources, never the HTML.
//
//   node docs/explainers/launcher-sandbox/build.mjs           write the page
//   node docs/explainers/launcher-sandbox/build.mjs --check   exit 1 if the page is not the build's
//
// scripts/explainer-launcher-sandbox.static.test.mjs checks the page against the tree (README.md).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DATA, MANIFEST } from "./data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const PAGE = join(here, "..", "launcher-sandbox.html");
const read = (f) => readFileSync(join(here, f), "utf8").replace(/\r\n/g, "\n");
const ANCHORS = JSON.parse(read("anchors.json"));
const layoutSrc = read("layout.js");
// SWEEP=1 builds a test copy with a hook for width sweeps and click tests; the shipped page has none.
const HOOK =
  "  window.__explainer = { DATA: DATA, positions: positions, stateAt: stateAt, story: story, sbStage: sbStage, cur: function () { return cur; }, layout: layout, zoneH: zoneH };\n";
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
const valueOf = (key) => {
  const [zone, k] = key.split(".");
  const entry = DATA.initial[zone].find((e) => e.key === k);
  return `${ZONE[zone].label} ${entry ? entry.label : k}`;
};

// ---- Beat log -------------------------------------------------------------------------------
const cpBefore = Object.fromEntries(DATA.checkpoints.map((c) => [c.before, c]));
let log = '<ol class="log" id="log">\n';
DATA.chapters.forEach((ch, ci) => {
  log += `<li class="log-ch" data-chapter="${ch.id}">\n`;
  log += `<h3 class="log-ch-title"><a class="log-go" href="#story" data-go-chapter="${ch.id}">${ci + 1}. ${esc(ch.title)}${ch.optional ? " (optional)" : ""}</a></h3>\n`;
  log += `<p class="settles">Settles: ${esc(ch.settles)}</p>\n`;
  if (ch.optional)
    log += `<p class="settles"><em>${esc(ch.optional)}</em>${ch.optionalRefs ? " " + ch.optionalRefs.map(code).join(", ") : ""}</p>\n`;
  log += '<ol class="log-beats">\n';
  ch.beats.forEach((b, bi) => {
    const cp = cpBefore[b.id];
    if (cp) {
      log += `<li class="log-cp"><strong>Predict.</strong> ${esc(cp.question)} Choices: ${cp.choices.map(esc).join(" · ")}.\n<div class="detail"><p>Answer: ${esc(cp.choices[cp.correct])}. ${esc(cp.why)}</p></div></li>\n`;
    }
    const glyph =
      b.outcome === "refused"
        ? ' <span class="glyph refused" role="img" aria-label="refusal">!</span>'
        : "";
    log += `<li class="log-beat" data-beat="${b.id}">\n`;
    log += `<a class="log-go" href="#story" data-go-beat="${b.id}"><span class="n">${ci + 1}.${bi + 1}</span> <span class="route">${esc(route(b))}</span>${b.msg ? ` ${code(b.msg)}` : ""} <span class="cap">${esc(b.caption)}</span>${glyph}</a>\n`;
    log += '<div class="detail">\n';
    if (b.detail?.shape) log += `<pre>${esc(b.detail.shape)}</pre>\n`;
    if (b.detail?.note) log += `<p>${esc(b.detail.note)}</p>\n`;
    const changes = (b.delta || []).map((d) =>
      d.edge
        ? `edge ${d.edge}: ${d.value}`
        : `${ZONE[d.zone].label} ${DATA.initial[d.zone].find((e) => e.key === d.key).label}: ${d.value}`,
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
const zoneH = (id) => 40 + ZONE[id].rows * 40 + 8;
const layout = new Function(`${layoutSrc}; return layout;`)();
const FL = layout(1240, zoneH);
let fb = `<svg viewBox="0 0 ${FL.W} ${FL.H}" role="img" aria-label="Static diagram: the runner host with the Launcher, the isolated network and the model proxy; the model API and the publish job outside it" aria-describedby="fallback-desc"><desc id="fallback-desc">The Launcher copies files into the setup container and the agent's container through docker exec and tar, not a network. The only network edge out of the agent's container goes to the relay, then to the host-side model proxy, then to the model API. The setup container's edge to the relay goes on to a host egress proxy for the declared registries and is cut before the agent starts. The publish job receives the result and bundle as files. There is no edge from the agent's container to the model API, to the Launcher over a network, or to GitHub.</desc>\n`;
const R = FL.regions;
fb += `<rect class="region host" x="1" y="1" width="${R.host.w - 2}" height="${R.host.h - 2}" rx="14"/><text class="rlabel" x="14" y="22">Runner host · the Launcher's CI job</text>\n`;
fb += `<rect class="region net" x="${R.net.x}" y="${R.net.y}" width="${R.net.w}" height="${R.net.h}" rx="12"/><text class="nlabel" x="${R.net.x + 12}" y="${R.net.y + 22}">Isolated network · --internal, no route out</text>\n`;
for (const e of DATA.edges) {
  const st = e.kind === "net" ? (e.id === "setup-relay" ? "cut" : "open") : "idle";
  fb += `<polyline class="edge k-${e.kind} s-${st}" points="${FL.edges[e.id].pts.map((p) => p.join(",")).join(" ")}"/>\n`;
  if (st === "cut") {
    const m = FL.edges[e.id].pts[1];
    fb += `<g class="cutmark"><circle class="cutbg" cx="${m[0]}" cy="${m[1]}" r="9"/><text class="cuttext" x="${m[0]}" y="${m[1] + 4}" text-anchor="middle">✕</text></g>\n`;
  }
}
for (const z of DATA.zones) {
  const r = FL.zones[z.id];
  const rx = z.id === "model" ? 22 : 10;
  fb += `<g class="zone kind-${z.kind}"><rect class="zbg" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${rx}"/>`;
  if (z.kind === "sandbox")
    fb += `<rect class="wall" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="${rx}"/>`;
  fb += `<text class="fb-label" x="${r.x + 12}" y="${r.y + 25}">${esc(z.label)}</text>`;
  if (z.role)
    fb += `<text class="fb-role" x="${r.x + r.w - 10}" y="${r.y + 25}" text-anchor="end">${esc(z.role)}</text>`;
  DATA.initial[z.id].forEach((e, i) => {
    fb += `<text class="fb-row" x="${r.x + 12}" y="${r.y + 40 + i * 40 + 22}">${esc(e.label)}</text>`;
  });
  fb += "</g>\n";
}
const O = FL.opening;
fb += `<rect class="gap" x="${O.x - 4}" y="${O.y - 11}" width="8" height="22"/><polyline class="edge k-net s-open" points="${FL.edges["sandbox-relay"].pts.map((p) => p.join(",")).join(" ")}"/><text class="otext" x="${O.x + 32}" y="${O.y + 20}" text-anchor="middle">only exit</text>
`;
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
fbList +=
  "<li>No edge exists from the agent's container to the model API, to the Launcher over a network, or to GitHub; none from the setup container to GitHub either.</li></ul>";

// ---- State records ------------------------------------------------------------------------------
let records = '<h4>State records</h4>\n<dl class="records">\n';
for (const z of DATA.zones) {
  records += `<dt>${esc(z.label)}${z.role ? ` <span class="muted">(${esc(z.role)})</span>` : ""}</dt>\n<dd>Refs: ${z.refs.map(code).join(", ")}</dd>\n`;
  for (const e of DATA.initial[z.id]) {
    const rec = DATA.inspect[`${z.id}:${e.key}`];
    records += `<dd><strong>${esc(rec.title)}</strong> <span class="muted">(${esc(e.label)})</span><pre>${esc(rec.shape)}</pre>Refs: ${rec.refs.map(code).join(", ")}</dd>\n`;
  }
}
records += "</dl>";

// ---- Sandbox rules ------------------------------------------------------------------------------
let rules =
  '<div class="table-wrap"><table class="sb-rules"><thead><tr><th scope="col">The agent tries</th><th scope="col">Rule</th><th scope="col">Outcome</th></tr></thead><tbody>\n';
for (const a of DATA.sandbox.actions)
  rules += `<tr><td>${esc(a.label)}</td><td>${esc(a.rule)}</td><td>${esc(a.outcome)}</td></tr>\n`;
rules += "</tbody></table></div>";

const page = read("page.html")
  .replace("/*STYLE*/", () => style)
  .replace("<!--LOG-->", () => log)
  .replace("<!--FALLBACK-->", () => fb)
  .replace("<!--FALLBACK-LIST-->", () => fbList)
  .replace("<!--RECORDS-->", () => records)
  .replace("<!--RULES-->", () => rules)
  .replace("<!--DISCLAIMER-->", () => esc(DATA.sandbox.disclaimer))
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
        "docs/explainers/launcher-sandbox.html is not the build of its sources: run node docs/explainers/launcher-sandbox/build.mjs",
      );
      process.exit(1);
    }
    console.log("launcher-sandbox.html is up to date");
  } else {
    writeFileSync(PAGE, html);
    console.log("wrote", PAGE, html.length, "bytes");
  }
}
