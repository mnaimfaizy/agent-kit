// Builds docs/explainers/deep-scan.html from data.mjs, runtime.js, style.css and anchors.json.
// The page is generated: edit these sources, never the HTML.
//
//   node docs/explainers/deep-scan/build.mjs           write the page
//   node docs/explainers/deep-scan/build.mjs --check   exit 1 if the page is not the build's
//
// scripts/explainer-deep-scan.test.mjs checks the page against the tree (README.md).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DATA, MANIFEST, P } from "./data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const PAGE = join(here, "..", "deep-scan.html");
const ANCHORS = JSON.parse(readFileSync(join(here, "anchors.json"), "utf8"));
const HOOK =
  "  window.__deepScanStage = { stage: story, positions: positions, jump: jump, gates: gates, answers: answers, stateAt: stateAt, get cur() { return cur; }, stepForward: stepForward, togglePlay: togglePlay, get playing() { return playing; } };\n";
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
const { AG, RE, LC, LI, SR, WF, DEEP, TM, FL, TRI, RUN } = P;
const M = MANIFEST;
const L = M.deepScanDefaultLimits;
const V = M.verificationRunLimits;
const CI = M.ciWorkflowLimitDefaults;
const n = (x) => x.toLocaleString("en-US");
const ZL = Object.fromEntries(DATA.zones.map((z) => [z.id, z.label]));

// ---- checks on the data before writing ----
const edgeSet = new Set(DATA.edges.flatMap((e) => [e.a + ">" + e.b, e.b + ">" + e.a]));
const keys = new Set(
  Object.entries(DATA.initial).flatMap(([z, list]) => list.map((e) => `${z}:${e.key}`)),
);
for (const ch of DATA.chapters)
  for (const b of ch.beats) {
    const words = b.caption.trim().split(/\s+/).length;
    if (words > 15) throw new Error(`${b.id}: caption has ${words} words`);
    if (!b.in && !edgeSet.has(b.from + ">" + b.to)) throw new Error(`${b.id}: no edge`);
    if (!b.refs?.length) throw new Error(`${b.id}: no refs`);
    for (const d of b.delta)
      if (!keys.has(`${d.zone}:${d.key}`)) throw new Error(`${b.id}: no entry ${d.zone}.${d.key}`);
  }
for (const k of keys) if (!DATA.inspect[k]) throw new Error(`no inspector record for ${k}`);

// ---- beat log ----
const allBeats = DATA.chapters.flatMap((ch) => ch.beats);
const glyph = { launcher: "■", agent: "◆", person: "●", ci: "▶", proxy: "⬢" };
function beatLi(b, ci, bi) {
  const route = b.in ? `in ${ZL[b.in]}` : `${ZL[b.from]} → ${ZL[b.to]}`;
  const d = b.detail || {};
  return `            <li class="log-beat" data-beat="${b.id}">
              <a class="log-go" href="#story" data-go-beat="${b.id}"><span class="n">${ci + 1}.${bi + 1}</span> <span class="actor" title="${esc(DATA.actors[b.actor])}"><span aria-hidden="true">${glyph[b.actor]}</span><span class="sr-only">${esc(DATA.actors[b.actor])}:</span></span> <span class="route">${esc(route)}</span>${b.msg ? " " + c(b.msg) : ""} <span class="cap">${esc(b.caption)}</span></a>
              <div class="detail">
                ${d.shape ? `<pre>${esc(d.shape)}</pre>` : ""}
                ${d.note ? `<p>${esc(d.note)}</p>` : ""}
                ${refs(b.refs.concat(d.refs || []))}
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
    ? `          <p class="log-disclaimer"><strong>An example, not a real finding.</strong> ${esc(ch.disclaimer)}</p>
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

// ---- static fallback diagram: the wide two-row layout at a fixed size; each edge carries a
// letter, and the list under it names the beats that cross that edge ----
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
    cw = (W - 3 * g) / 4,
    xs = [0, cw + g, 2 * (cw + g), 3 * (cw + g)];
  const h1 = 96,
    L1 = h1 + 20,
    L2 = h1 + 36,
    bandTop = h1 + 50,
    CB = 40,
    L4 = bandTop + CB + 14,
    top2 = L4 + 22;
  const Z = {
    repo: { x: xs[0], y: 0, w: cw, h: h1 },
    launcher: { x: xs[1], y: 0, w: cw, h: h1 },
    proxy: { x: xs[2], y: 0, w: cw, h: h1 },
    model: { x: xs[3], y: h1 - 64, w: cw * 0.72, h: 64 },
    response: { x: xs[0], y: top2, w: cw, h: 96 },
    github: { x: xs[1], y: top2, w: cw, h: 96 },
    sandbox: { x: xs[2], y: top2, w: 2 * cw + g, h: 120 },
  };
  const at = (id, f) => Z[id].x + Z[id].w * f;
  const hop = (a, fa, ya, b, fb, yb, ly) => ({
    pts: [
      [at(a, fa), ya],
      [at(a, fa), ly],
      [at(b, fb), ly],
      [at(b, fb), yb],
    ],
    tag: [(at(a, fa) + at(b, fb)) / 2, ly],
  });
  const down = (x, y0, y1) => ({
    pts: [
      [x, y0],
      [x, y1],
    ],
    tag: [x, bandTop + CB / 2],
  });
  const doorIn = Z.sandbox.x + 0.1 * cw;
  const E = {
    "repo-launcher": hop("repo", 0.85, h1, "launcher", 0.15, h1, L1),
    "launcher-sandbox": {
      pts: [
        [at("launcher", 0.85), h1],
        [at("launcher", 0.85), L2],
        [doorIn, L2],
        [doorIn, top2],
      ],
      tag: [(at("launcher", 0.85) + doorIn) / 2, L2],
    },
    "sandbox-proxy": down(at("proxy", 0.5), top2, h1),
    "proxy-model": hop("proxy", 0.85, h1, "model", 0.3, h1, L1),
    "launcher-github": down(at("launcher", 0.5), h1, top2),
    "github-response": hop("github", 0.15, top2, "response", 0.85, top2, L4),
    "response-repo": down(at("repo", 0.4), top2, h1),
  };
  const sb = Z.sandbox;
  return {
    W,
    H: top2 + sb.h + 40,
    Z,
    E,
    stub: [sb.x + sb.w / 2, sb.y + sb.h, sb.y + sb.h + 26],
  };
})();
const edgeTag = Object.fromEntries(DATA.edges.map((e, i) => [e.id, String.fromCharCode(65 + i)]));
const f1 = (x) => x.toFixed(1);
function fallbackSvg() {
  const lines = DATA.edges
    .map(
      (e) =>
        `<polyline class="edge" points="${FB.E[e.id].pts.map((p) => p.map(f1).join(",")).join(" ")}"/>`,
    )
    .join("");
  const tags = DATA.edges
    .map((e) => {
      const [tx, ty] = FB.E[e.id].tag;
      return `<circle cx="${f1(tx)}" cy="${f1(ty)}" r="9" class="fb-tag"/><text x="${f1(tx)}" y="${f1(ty + 4)}" class="fb-tagt" text-anchor="middle">${edgeTag[e.id]}</text>`;
    })
    .join("");
  const boxes = DATA.zones
    .map((z) => {
      const r = FB.Z[z.id],
        ins = inBeats(z.id);
      return (
        `<rect x="${f1(r.x)}" y="${f1(r.y)}" width="${f1(r.w)}" height="${r.h}" rx="10" class="fb-zone fb-${z.id}"/>` +
        `<text x="${f1(r.x + 12)}" y="${f1(r.y + 26)}" class="fb-label">${esc(z.label)}</text>` +
        `<text x="${f1(r.x + 12)}" y="${f1(r.y + 46)}" class="fb-note">${esc(z.role)}</text>` +
        (ins.length
          ? `<text x="${f1(r.x + 12)}" y="${f1(r.y + 80)}" class="fb-note">in: ${ins.join(" ")}</text>`
          : "")
      );
    })
    .join("");
  const [sx, sy0, sy1] = FB.stub;
  const stub = `<line x1="${f1(sx)}" y1="${f1(sy0)}" x2="${f1(sx)}" y2="${f1(sy1)}" class="stub-line"/><text x="${f1(sx - 8)}" y="${f1(sy1 + 4)}" class="stub-label" text-anchor="end">⇡ setup egress to the registries, removed at the cut (beats 2.4, 2.5)</text>`;
  return `<svg viewBox="0 0 ${FB.W} ${FB.H}" role="img" aria-label="Static diagram: the seven zones and their edges, each edge lettered" aria-describedby="fallback-desc"><desc id="fallback-desc">Top row: Repository, Launcher, Model proxy, Model API. Bottom row: Security Response Run, GitHub, and the Sandbox, drawn sealed with a heavy outline. The launcher and the model proxy run on your machine; GitHub and the Security Response Run are private; the Model API is outside. Each edge carries a letter; the list below the diagram names the beats that cross it, as chapter.beat in the beat log. "in" marks a beat inside one zone. A dashed stub below the sandbox is setup's registry egress, removed at the cut.</desc>
          ${lines}${boxes}${tags}${stub}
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
          const link = r.link
            ? `<p>More: <a href="${esc(r.link.href)}">${esc(r.link.text)}</a></p>`
            : "";
          return `            <dd><strong>${esc(r.title)}</strong> <span class="muted">(${esc(e.label)})</span><pre class="shape">${esc(r.shape)}</pre>${link}${refs(r.refs)}</dd>`;
        })
        .join("\n");
      return `            <dt>${esc(z.label)} <span class="muted">(${esc(z.role)})</span></dt>
            <dd>${refs(z.refs)}</dd>
${entries}`;
    })
    .join("\n");
}

const legend = `<ul class="legend" aria-label="Who acts, and what the marks mean">
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><rect x="2.5" y="2.5" width="9" height="9" class="amark"/></svg> Launcher <span class="muted">(square capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1 L13 7 L7 13 L1 7 Z" class="amark"/></svg> Agent, in the sandbox <span class="muted">(dashed capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M13 7 L10 12.2 L4 12.2 L1 7 L4 1.8 L10 1.8 Z" class="amark"/></svg> Model proxy <span class="muted">(dash-dot capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 2.5 L12 7 L2.5 11.5 Z" class="amark"/></svg> CI delivery step <span class="muted">(dotted capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5" class="amark"/></svg> Maintainer <span class="muted">(thick capsule)</span></li>
        </ul>
        <ul class="legend" aria-label="Sandbox marks">
          <li><svg viewBox="0 0 16 10" aria-hidden="true"><rect x="1" y="1" width="14" height="8" rx="2" class="door"/></svg> a door in the sandbox wall: the brief in and the report out; model calls out</li>
          <li>Network: <span class="mono">⇡ setup egress: registries only</span> · <span class="mono">✕ cut</span> · <span class="mono">⇄ model route only</span> · <span class="mono">■ closed</span></li>
          <li>Reproduced: <span class="mono">✓ yes</span> · <span class="mono">✕ no</span> · <span class="mono">⊘ not attempted</span></li>
        </ul>`;

// ---- reference panels ----
const panel = (id, title, settles, body) => `      <section class="ref-panel">
        <h3><button class="ref-toggle" type="button" aria-expanded="false" aria-controls="ref-${id}">${title}</button></h3>
        <div class="ref-body" id="ref-${id}">
          <p class="settles">Settles: ${settles}</p>
${body}
        </div>
      </section>`;
const table = (head, rowsList) => `          <div class="table-wrap"><table>
            <thead><tr>${head.map((h) => `<th scope="col">${h}</th>`).join("")}</tr></thead>
            <tbody>
${rowsList.map((r) => `              <tr>${r.map((x) => `<td>${x}</td>`).join("")}</tr>`).join("\n")}
            </tbody>
          </table></div>`;
const derived = '<span class="derived">derived</span>';

const ledgerTable = table(
  ["The finding matches a ledger concept with Status", "Reproduced: yes", "Reproduced: no"],
  [
    [
      `${c("rejected")} or ${c("accepted-risk")}`,
      "Reported, marked as reopening that decision.",
      "Skipped: the human decision stands.",
    ],
    [
      `${c("fixed")}, or ${c("released <tag>")} ${derived}`,
      "Reported, as a regression.",
      "Skipped.",
    ],
  ],
);

const boundaryTable = table(
  ["In, through the copy-in door", "Out"],
  [
    [
      `A git archive of the trusted ref, at ${c(M.sandboxPaths.workspace)}. ${refs([LC + ":249-290"])}`,
      `Model calls, through the model proxy on your machine. ${refs([SR + ":155-204"])}`,
    ],
    [
      `The grounding files, at ${c(M.sandboxPaths.grounding)}. ${refs([LC + ":249-290"])}`,
      `The one report file, copied out from ${c(M.sandboxPaths.report)}. ${refs([LC + ":479-480"])}`,
    ],
    [`The brief, at ${c(M.sandboxPaths.brief)}. ${refs([LC + ":354-395"])}`, ""],
    [
      `On a Verification run, the finding file, after setup and the cut. ${refs([LC + ":354-356"])}`,
      "",
    ],
  ],
);

const limitsTable = table(
  ["Limit", "Default", "Who enforces it"],
  [
    [
      "Setup wall clock",
      `${L.setupMinutes} min`,
      "The launcher, from the image step until the agent step starts.",
    ],
    ["Scan wall clock", `${L.scanMinutes} min`, "The launcher, over the agent step alone."],
    [
      "Turns",
      String(L.turns),
      `The launcher's own ${c("--max-turns")} on the harness's command line.`,
    ],
    ["Tokens", n(L.tokens), "The model proxy, which counts the model API's returned usage."],
  ],
);

const reference = [
  panel(
    "pack",
    "The Threat pack, and why both files",
    "why does a Deep scan need a threat model and a ledger?",
    `          <ul>
            <li>The Threat pack is the threat model and the findings ledger. ${refs(["GLOSSARY.md (Threat pack)"])}</li>
            <li>The threat model is what the agent walks: scope, assets, trust boundaries, attack paths. ${refs([TM + ":7-37"])}</li>
            <li>The audit reports only Medium+ findings reachable through a path the model describes, or one as concrete. So a vague model gives a vague scan. ${refs([TM + ":3"])}</li>
            <li>The ledger is what makes repeat scans skip what is known. ${refs([FL + ":3"])}</li>
            <li>The ledger is public, so it holds only concept id, status, dates, advisory and a short note. ${refs([FL + ":5"])}</li>
            <li>Without either file, the scan refuses to start. ${refs([AG + ":147-153"])}</li>
            <li>They are found at the security-audit Caller's ${c("threat_model_path")} and ${c("findings_ledger_path")}, else at ${c(M.defaultThreatPackPaths.threatModel)} and ${c(M.defaultThreatPackPaths.findingsLedger)}. ${refs([AG + ":25-29", AG + ":188-230"])}</li>
            <li>Each Threat pack file handed in is at most 512 KiB. ${refs([AG + ":97", AG + ":180-182"])}</li>
          </ul>`,
  ),
  panel(
    "ledger",
    "The ledger's rules",
    "why did a finding I rejected come back, or not?",
    `${ledgerTable}
          <ul>
            <li>Deep and static runs share one concept-id space; a finding that matches a ledger row reuses its concept id. ${refs([DEEP + ":30-32", "GLOSSARY.md (Concept id)"])}</li>
            <li>The two rows follow the procedure's ledger rules. ${refs([DEEP + ":35", DEEP + ":36"])}</li>
            <li>${derived} Treating ${c("released <tag>")} as fixed is read from the ledger's status values, not stated by the procedure. ${refs([FL + ":9"])}</li>
            <li>${derived} The procedure also names an "open" ledger concept; the ledger as written holds none (a concept under response is in a draft advisory, which the scan does not see). ${refs([DEEP + ":34", FL + ":9", RUN + ":288-292"])}</li>
            <li>Only a Security Response Run's ${c("close")} writes the ledger, or the maintainer by hand. ${refs([FL + ":3", "GLOSSARY.md (Security Response Run)"])}</li>
            <li>Triage never edits it: its outcome carries a proposed row. ${refs([TRI + ":21"])}</li>
            <li>The audit and the Deep scan never write it: no field or flag says which concept reproduced. ${refs([DEEP + ":38"])}</li>
          </ul>`,
  ),
  panel(
    "boundary",
    "What crosses the boundary",
    "what may go in or come out of the sandbox?",
    `${boundaryTable}
          <ul>
            <li>Everything else stays and is destroyed with the sandbox: the transcript, shell history, app logs and scratch scripts. ${refs([DEEP + ":11"])}</li>
            <li>The launcher checks from the host that the network is cut, and again that only the model route is open. It does not claim the sandbox cannot be escaped. ${refs([SR + ":145-152", SR + ":198-201"])}</li>
            <li>A Reproduction is recorded as an Observation in prose, never as a runnable recipe. ${refs(["GLOSSARY.md (Reproduction)", DEEP + ":10"])}</li>
          </ul>`,
  ),
  panel(
    "limits",
    "Limits",
    "what stops a run, and who stops it?",
    `${limitsTable}
          <ul>
            <li>These are ${c("agent-kit deep-scan")}'s defaults. ${refs([LI + ":11-16"])}</li>
            <li>The CI workflow's input defaults match: ${c("setup_minutes")} ${CI.setup_minutes}, ${c("scan_minutes")} ${CI.scan_minutes}, ${c("max_turns")} ${CI.max_turns}, ${c("max_tokens")} ${n(CI.max_tokens)}. ${refs([WF + ":54-73"])}</li>
            <li>CI also caps setup plus scan at ${M.ciPhaseCapMinutes} minutes, under a ${M.ciJobTimeoutMinutes}-minute job timeout. ${refs([WF + ":124", WF + ":155"])}</li>
            <li>A Verification run uses ${V.scanMinutes} scan minutes and ${V.turns} turns. ${refs([LI + ":22-26"])}</li>
            <li>The Scan recipe can never set a limit. ${refs([RE + ":43-46"])}</li>
            <li>A stopped run exits ${M.deepScanStoppedExit}, and the launcher adds ${c("Stopped:")} with one of ${M.deepScanStoppedValues.map(c).join(", ")}. ${refs([LI + ":47-48", LI + ":43-45"])}</li>
            <li>A harness with no turn limit ignores the turns limit. ${refs([LI + ":1-5"])}</li>
          </ul>`,
  ),
  panel(
    "recipe",
    "The Scan recipe's fields",
    "what can the recipe say?",
    `          <ul>
            <li>The fields, the complete list: ${M.scanRecipeFields.map(c).join(", ")}. ${refs([RE + ":27-39"])}</li>
            <li>It is read from ${c(M.defaultScanRecipePath)} at the trusted ref. ${refs([RE + ":19"])}</li>
            <li>The Scan recipe sits beside the Threat pack, not in it. ${refs(["GLOSSARY.md (Scan recipe)"])}</li>
            <li>Setup runs its steps in this order: ${M.deepScanSetupOrder.map(c).join(", ")}. ${refs([LC + ":92-93"])}</li>
          </ul>`,
  ),
  panel(
    "verify",
    "Verification run, in three lines",
    "how is a fix checked?",
    `          <ul>
            <li>A confirm-only Deep scan on a fix branch: it takes a finding file and re-attempts each Reproduction. ${refs([DEEP + ":40-42", "GLOSSARY.md (Verification run)"])}</li>
            <li>It reports no new findings. ${refs([DEEP + ":40-42"])}</li>
            <li>Its report never leaves the maintainer's machine. ${refs([DEEP + ":40-42"])}</li>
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
<title>How a Deep scan finds a vulnerability</title>
<!--
  Explainer Page (system stage) for agent-kit's Deep scan: one run from the trusted ref, through the
  sealed sandbox, to a private draft advisory, then the Security Response Run that writes the
  findings ledger the next scan reads. Every fact is cited to source; the citation-anchors block
  holds the text each cited line must have. The beat log, the static diagram and the state records
  are prerendered from the deep-scan-data block; the stage and the inspector render from it at run
  time. Machines read the deep-scan-manifest block.
-->
<script>
  (function () {
    var root = document.documentElement;
    root.classList.add('js');
    try {
      var saved = localStorage.getItem('deep-scan-theme');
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
      <h1>How a Deep scan finds a vulnerability</h1>
      <button id="theme" class="t js-only" type="button">Theme: auto</button>
    </div>
    <p class="question">What does a Deep scan do, step by step, to find a vulnerability, and what do the threat model and the findings ledger change about what it looks for and what it reports?</p>
  </header>

  <main>
    <section id="story" class="explainer" aria-label="Story">
      <div class="stage-live js-only">
        <nav class="rail" id="rail" aria-label="Chapters"></nav>
        <p class="chapter-line" id="chapter-line"></p>
        <div class="stage-box">
          <svg id="story-stage" class="stage" role="group" tabindex="0" aria-label="Stage: the repository, the launcher, the model proxy, the model API, the Security Response Run, GitHub and the sandbox, with the current message" aria-describedby="story-desc"><desc id="story-desc">Seven zones. The sandbox is sealed, drawn with a heavy outline, and has two doors: the launcher copies the brief in and the one report file out through one, and model calls leave through the other, to the model proxy on your machine, which forwards them to the model API. Setup's egress to the registries is a dashed stub, removed at the cut. The launcher reads the repository at the trusted ref and, in CI, its delivery step files a private draft advisory on GitHub; a Security Response Run reads the drafts and writes the findings ledger back to the repository. Arrow keys step through the story while focus is inside it.</desc></svg>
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
        <figcaption>The stage without script: the seven zones and their edges. The beats that cross each edge, as chapter.beat in the beat log below (■ launcher · ◆ agent · ⬢ model proxy · ▶ CI delivery step · ● maintainer mark who acts there):
          ${fallbackList()}
        </figcaption>
      </figure>
      <!-- fallback:end -->
    </section>

    <p class="reading-test"><strong>Reading test.</strong> If your change lets anything but the report file leave the sandbox, lets a setup step see the brief or the finding file, or puts a finding's body in a log, an artifact or the ledger, it breaks the Deep scan's contract. <span class="refs">Refs: ${[
      DEEP + ":9-11",
      LC + ":354-356",
      WF + ":602",
      FL + ":5",
    ]
      .map(c)
      .join(", ")}</span></p>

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
      <p class="muted foot">A Deep scan is a ${c("security-audit")} run that also builds, runs and probes the repository's own code inside a sandbox (${c("GLOSSARY.md (Deep scan)")}). Its findings reach people only by Private delivery (${c("GLOSSARY.md (Private delivery)")}). This page is not a setup guide: for the sandbox runtimes, installing, credentials and each harness, see <a href="../security-audit.md">docs/security-audit.md</a>.</p>
      <p class="muted foot">Source: <code>cli/src/deep-scan.mjs</code>, <code>cli/src/deep-scan/</code>, <code>skills/security-audit/</code>, <code>skills/security-finding-triage/</code>, <code>skills/security-response/</code>, <code>examples/threat-pack/</code> and <code>.github/workflows/deep-scan-reusable.yml</code>, at main 950fcffd. Line numbers are as read when this page was built. Example A, example B and the example ledger line are illustrations, not real findings.</p>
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

<script type="application/json" id="deep-scan-data">
${JSON.stringify(DATA, null, 1).replace(/</g, "\\u003c")}
</script>
<script type="application/json" id="deep-scan-manifest">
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
        "docs/explainers/deep-scan.html is not the build of its sources: run node docs/explainers/deep-scan/build.mjs",
      );
      process.exit(1);
    }
    console.log("deep-scan.html is up to date");
  } else {
    writeFileSync(PAGE, html);
    console.log("wrote", PAGE, html.length, "bytes;", allBeats.length, "beats");
  }
}
