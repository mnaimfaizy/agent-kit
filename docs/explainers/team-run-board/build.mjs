// Builds docs/explainers/team-run-board.html from data.mjs, runtime.js, style.css and
// anchors.json. The page is generated: edit these sources, never the HTML.
//
//   node docs/explainers/team-run-board/build.mjs           write the page
//   node docs/explainers/team-run-board/build.mjs --check   exit 1 if the page is not the build's
//
// scripts/explainer-team-run-board.test.mjs checks the page against the tree (README.md).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DATA, HEADLINES, MANIFEST, OPS, P } from "./data.mjs";

const here = dirname(fileURLToPath(import.meta.url));
export const PAGE = join(here, "..", "team-run-board.html");
const ANCHORS = JSON.parse(readFileSync(join(here, "anchors.json"), "utf8"));
const HOOK =
  "  window.__teamRunStage = { stage: story, positions: positions, jump: jump, gates: gates, answers: answers, get cur() { return cur; }, stepForward: stepForward, togglePlay: togglePlay, get playing() { return playing; }, layout: layout };\n";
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
const { TEAM, RUN, TRK, GH, GL, CFG, REC, SKILL, CONF, ADR14, ADR15 } = P;
const ZL = Object.fromEntries(DATA.zones.map((z) => [z.id, z.label]));

// ---- checks on the data before writing ----
const edgeSet = new Set(DATA.edges.flatMap((e) => [e.a + ">" + e.b, e.b + ">" + e.a]));
const beatIds = new Set();
for (const ch of DATA.chapters)
  for (const b of ch.beats) {
    const words = b.caption.trim().split(/\s+/).length;
    if (words > 15) throw new Error(`${b.id}: caption has ${words} words`);
    if (!b.in && !edgeSet.has(b.from + ">" + b.to)) throw new Error(`${b.id}: no edge`);
    if (!b.refs?.length) throw new Error(`${b.id}: no refs`);
    if (!DATA.actors[b.actor]) throw new Error(`${b.id}: unknown actor ${b.actor}`);
    beatIds.add(b.id);
  }
for (const x of [...DATA.halts, ...DATA.checkpoints])
  if (!beatIds.has(x.before)) throw new Error(`${x.id}: before ${x.before} is no beat`);
for (const e of DATA.edges)
  if (e.a !== "tracker" && e.b !== "tracker")
    throw new Error(`${e.id}: every edge meets the tracker`);

// ---- beat log ----
const allBeats = DATA.chapters.flatMap((ch) => ch.beats);
const glyph = { read: "▶", write: "■", asked: "◆", person: "●", local: "○" };
function beatLi(b, ci, bi) {
  const route = b.in ? `in ${ZL[b.in]}` : `${ZL[b.from]} → ${ZL[b.to]}`;
  const d = b.detail || {};
  return `            <li class="log-beat" data-beat="${b.id}">
              <a class="log-go" href="#story" data-go-beat="${b.id}"><span class="n">${ci + 1}.${bi + 1}</span> <span class="actor" title="${esc(DATA.actors[b.actor])}"><span aria-hidden="true">${glyph[b.actor]}</span><span class="sr-only">${esc(DATA.actors[b.actor])}:</span></span> <span class="route">${esc(route)}</span>${b.msg ? " " + c(b.msg) : ""} <span class="cap">${esc(b.caption)}</span>${b.derived ? ' <span class="muted">(derived: the scenario\'s moment)</span>' : ""}</a>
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
  ch.startNote
    ? `          <p class="log-disclaimer"><strong>Before this chapter.</strong> ${esc(ch.startNote)}</p>
${(ch.start || [])
  .filter((d) => d.card)
  .map(
    (
      d,
    ) => `          <div class="detail"><p>The row comment then (illustrative values):</p><pre>${esc(d.card)}</pre></div>
`,
  )
  .join("")}`
    : ""
}          <ol class="log-beats">
${items.join("\n")}
          </ol>
          <p class="log-end"><strong>End state:</strong> ${end}.</p>
        </li>`;
    })
    .join("\n");
}

// ---- static fallback diagram: the wide layout at a fixed size; each edge carries a letter, and
// the list under it names the beats that cross that edge ----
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
    colW = (W - 2 * g) / 3,
    h1 = 96,
    band = 70,
    hT = 110,
    obsW = 2 * colW + g;
  const Zr = {
    alex: { x: 0, y: 0, w: colW, h: h1 },
    sam: { x: colW + g, y: 0, w: colW, h: h1 },
    priya: { x: 2 * (colW + g), y: 0, w: colW, h: h1 },
    tracker: { x: 0, y: h1 + band, w: W, h: hT },
    observer: { x: (W - obsW) / 2, y: h1 + band + hT + band, w: obsW, h: 80 },
  };
  const cx = (id) => Zr[id].x + Zr[id].w / 2;
  const E = {};
  for (const t of ["alex", "sam", "priya"])
    E[`${t}-tracker`] = {
      pts: [
        [cx(t), h1],
        [cx(t), h1 + band],
      ],
      tag: [cx(t), h1 + band / 2],
    };
  E["observer-tracker"] = {
    pts: [
      [cx("observer"), Zr.observer.y],
      [cx("observer"), Zr.tracker.y + hT],
    ],
    tag: [cx("observer"), Zr.tracker.y + hT + band / 2],
  };
  return { W, H: Zr.observer.y + 82, Zr, E };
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
      const r = FB.Zr[z.id],
        ins = inBeats(z.id);
      return (
        `<rect x="${r.x.toFixed(1)}" y="${r.y}" width="${r.w.toFixed(1)}" height="${r.h}" rx="10" class="fb-zone fb-${z.id}"/>` +
        `<text x="${(r.x + 12).toFixed(1)}" y="${r.y + 26}" class="fb-label">${esc(z.label)}</text>` +
        `<text x="${(r.x + 12).toFixed(1)}" y="${r.y + 48}" class="fb-note">${esc(z.role)}</text>` +
        (ins.length
          ? `<text x="${(r.x + 12).toFixed(1)}" y="${r.y + 72}" class="fb-note">in: ${ins.join(" ")}</text>`
          : "")
      );
    })
    .join("");
  return `<svg viewBox="0 0 ${FB.W} ${FB.H}" role="img" aria-label="Static diagram: three teammates' machines, the tracker and an observer, each edge lettered" aria-describedby="fallback-desc"><desc id="fallback-desc">Top row: @alex's machine, @sam's machine, @priya's machine, alike. Under them the tracker with its remote. Under it, anyone running --status --spec 400. Every edge meets the tracker; there is no edge between two machines. Each edge carries a letter; the list below the diagram names the beats that cross it, as chapter.beat in the beat log. "in" marks a beat inside one zone.</desc>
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

const legend = `<ul class="legend" aria-label="What crosses an edge">
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M2.5 2.5 L12 7 L2.5 11.5 Z" class="amark"/></svg> Tracker read <span class="muted">(dotted capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><rect x="2.5" y="2.5" width="9" height="9" class="amark"/></svg> Routine write, approved at go <span class="muted">(solid capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1 L13 7 L7 13 L1 7 Z" class="amark"/></svg> Write on the human's yes <span class="muted">(thick dashed capsule)</span></li>
          <li><svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5" class="amark"/></svg> A person on the tracker <span class="muted">(no capsule: not a run)</span></li>
          <li><span aria-hidden="true">✎</span> the row (current assignee's) · <span aria-hidden="true">⤳</span> an older or stale row comment</li>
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
const m = (s) => `<span class="muted">${esc(s)}</span>`;

const writers = table(
  ["Writer", "What", "On which tickets", "Approved how"],
  [
    [
      "This teammate's own Chief of Staff",
      `the row comment (${c("write-row")}) and the state label (${c("set-state")})`,
      "only its own: the ticket's single assignee is this teammate, re-read just before every write",
      `a routine write, approved once at go ${m(TEAM + ":63, :169, :205")}`,
    ],
    [
      "A Chief of Staff",
      `a missing state label (${c("create-label")})`,
      "the repository",
      `a write as the human: asked in the Dispatch Plan, never routine ${m(TEAM + ":72; " + TRK + ":13")}`,
    ],
    [
      "The old owner's Chief of Staff",
      "the last row write: dropped, handed off to the new owner",
      "the ticket handed off, once",
      `on the human's yes, and never repeated ${m(TEAM + ":207, :225")}`,
    ],
    ["Nobody's Chief of Staff", "the assignee", "any ticket", `a person sets it ${m(TEAM + ":5")}`],
    [
      "Nobody's Chief of Staff",
      "a change, merge or comment",
      "a teammate's ticket, pull request or branch",
      `never ${m(TEAM + ":263")}`,
    ],
  ],
);
const opsTable = table(
  ["Operation", "Kind", "What it gives"],
  Object.entries(MANIFEST.trackerOperations).map(([op, kind]) => [
    c(op),
    esc(kind),
    esc(OPS[op].gives),
  ]),
);
const rowParts = table(
  ["Part", "What it says"],
  [
    [
      "Headline",
      "One sentence: where the ticket stands, in the words the States and labels table gives for its fine state.",
    ],
    [
      "State label and fine state",
      `The ticket's state label, as ${c("team.labels")} names it, and its fine state: the state of its building or analysis Delegation on the local board.`,
    ],
    [
      "Waiting on",
      "One line for each open Decision Request that waits on this teammate: its question, in one line, written for publication. Left out when there is none.",
    ],
    ["Assignee", "This teammate."],
    ["Branch", `The Delegation's branch and its head's short SHA, or ${c("none yet")}.`],
    ["Pull request", `Its number, or ${c("none yet")}.`],
    [
      "Parked on",
      "While the ticket is parked: each blocker not merged yet, with whose ticket it is, or that nobody runs it yet. Left out otherwise.",
    ],
    [
      "Decision authority",
      `${c("relay")} or ${c("autonomous")}: this teammate's own, from their go.`,
    ],
    [
      "Rulings",
      "In an autonomous run, how many Rulings about this ticket's branch await review, shown only while not zero. Only the count.",
    ],
    [
      "Conflicts with",
      "Each open pull request of a teammate's ticket that this ticket's branch conflicts with. Left out when there is none.",
    ],
    [
      "Recent activity",
      `The last ${c("team.recent_activity")} milestones, newest first, each with its time in UTC.`,
    ],
    [
      "Updated",
      "The time of the row's last change, in UTC. Nothing in the row says whether the run is alive.",
    ],
    ["Footer", "Who keeps the row, and that a person's edit is overwritten on the next write."],
    [
      "Marker",
      "Hidden: the ticket's number, this run's id (its run folder's name) and the author's login. The row operation finds a row by it.",
    ],
  ],
);
const ROW_FORM = [
  "**<headline>**",
  "",
  "`<state label>` · <fine state>",
  "",
  "> **Waiting on @<login>:** <question>",
  "",
  "- **Assignee:** @<login>",
  "- **Branch:** `<branch>` at `<head>`",
  "- **Pull request:** #<pr>",
  "- **Parked on:** #<blocker> (@<teammate>) merged",
  "- **Decision authority:** <relay, or autonomous>",
  "- **Rulings: <N> awaiting @<login>'s review**",
  "- **Conflicts with:** #<pr> (@<teammate>), first merged wins",
  "",
  "**Recent activity**",
  "",
  "- <MM-DD HH:MMZ> <milestone>",
  "",
  "Updated <YYYY-MM-DD HH:MMZ>.",
  "",
  "<sub>Maintained by orchestrate for @<login>'s Team Run. Edits here are overwritten.</sub>",
  "",
  "<!-- orchestrate:shared-board-row ticket=<n> run=<run> author=@<login> -->",
].join("\n");
const statesTable = table(
  ["Fine state", "Coarse state (label)", "Headline"],
  Object.entries(MANIFEST.fineToCoarseState).map(([fine, coarse]) => [
    c(fine),
    coarse === "none" ? m("none") : c(coarse),
    esc(HEADLINES[fine]),
  ]),
);
const trackerTable = table(
  [c("pinned"), c("detected"), "The tracker"],
  [
    ["null", "a tracker", "That tracker."],
    [
      "a tracker",
      "null, or the same one",
      "The pinned one. An unknown host, such as a self-hosted GitLab on its own domain, is what the pin is for.",
    ],
    [
      "a tracker",
      "another tracker",
      "They disagree: a Decision Request before anything else, never a silent choice.",
    ],
    [
      "null",
      "null (an unknown host)",
      "A Decision Request: which tracker are the spec's tickets on?",
    ],
  ],
);
const milestones = [
  "planned",
  "parked on #<blocker>",
  "unparked: #<blocker> merged",
  "spawned from <branch>@<head>",
  "reported",
  "verified",
  "sent back",
  "stalled",
  "pull request #<pr> opened",
  "pushed <head>",
  "stopped on a Decision Request",
  "question answered",
  "QA passed on <head>",
  "QA failed on <head>",
  "crashed, branch kept at <head>",
  "restarted from <head>",
  "ready to merge",
  "merged",
  "dropped",
  "handed off to @<login> at `<branch>@<head>`",
  "handed off to @<login>, not started",
  "picked up from @<login> at `<branch>@<head>`",
];

const reference = [
  panel(
    "writers",
    "Who writes what",
    "who may write on which ticket, and on whose approval?",
    `${writers}
          <ul>
            <li>Neither GitHub nor GitLab locks a comment or a label against a second writer: the last write wins, with no error to the one that lost. ${refs([ADR14 + ":7"])}</li>
            <li>So each ticket's row has one writer: the Chief of Staff of its current assignee. ${refs([TEAM + ":82", "GLOSSARY.md (Shared Board)"])}</li>
            <li>The tracker's assignee is the human's to set, and the only sign of whose ticket it is. ${refs([TEAM + ":5"])}</li>
          </ul>
          <h4>The tracker operations, and only these</h4>
${opsTable}
          ${refs([TRK + ":5-17"])}`,
  ),
  panel(
    "row",
    "The row, field by field",
    "what does a row comment say, and what may it never say?",
    `          <pre class="shape">${esc(ROW_FORM)}</pre>
          ${refs([TEAM + ":92-116"])}
${rowParts}
          ${refs([TEAM + ":120-135"])}
          <ul>
            <li>Every free-text piece (the headline, each question, each milestone) is written by the Chief of Staff for publication, never copied from a brief, a log or command output. ${refs([TEAM + ":86"])}</li>
            <li>A row never carries the Handle, the Executor kind, the Model or the Wave. ${refs([TEAM + ":87"])}</li>
            <li>No line starts with ${c("/")}: GitLab runs such a line of a note as a quick action. ${refs([TEAM + ":88"])}</li>
            <li>The marker is ${c(MANIFEST.rowMarkerPrefix + "ticket=<n> run=<run> author=@<login> -->")}; the ${c("row")} operation finds rows by its prefix on both trackers. ${refs([TEAM + ":115", GH + ":72", GL + ":87"])}</li>
          </ul>`,
  ),
  panel(
    "states",
    "States and labels",
    "what does this ticket's label mean, and which fine state put it there?",
    `${statesTable}
          ${refs([TEAM + ":141-161"])}
          <ul>
            <li>The six coarse states are ${MANIFEST.teamStates.map(c).join(", ")}. ${refs([CFG + ":298-305", TEAM + ":44"])}</li>
            <li>The default labels are ${Object.values(MANIFEST.defaultTeamLabels).map(c).join(", ")}: ${c("team: <state>")}, with ${c("_")} as a space. ${refs([CFG + ":345-347", CONF + ":300"])}</li>
            <li>A ticket carries exactly one: ${c("set-state")} adds its coarse state's label and removes any other of the six, after the row, and reads the labels back. ${refs([TEAM + ":163-165"])}</li>
            <li>On a hand-off the label is left as it is, for the new owner to set. ${refs([TEAM + ":228"])}</li>
          </ul>`,
  ),
  panel(
    "milestones",
    "Milestones",
    "what can the Recent activity list say?",
    `          <ul class="holds">
${milestones.map((x) => `            <li>${c(x)}</li>`).join("\n")}
          </ul>
          ${refs([TEAM + ":187-197"])}
          <ul>
            <li>The list keeps the last ${c("team.recent_activity")} milestones, ${MANIFEST.recentActivityDefault} by default, each with its time in UTC; the setting is a whole number of 1 or more. ${refs([TEAM + ":185", CFG + ":343", CFG + ":1183-1186", CONF + ":298"])}</li>
          </ul>`,
  ),
  panel(
    "ownership",
    "Ownership edge cases",
    "what happens when people change things mid-run?",
    `          <ul>
            <li><strong>A person edits a row:</strong> overwritten on the next write; the render is compared with the run folder's copy, never the comment, so an edit alone causes no write. ${refs([TEAM + ":255"])}</li>
            <li><strong>A person deletes a row:</strong> re-created on the next write, with a new comment id on the board. ${refs([TEAM + ":256"])}</li>
            <li><strong>A person removes the label:</strong> restored on the next state change; until then the row is the record. ${refs([TEAM + ":257"])}</li>
            <li><strong>Two runs of one teammate:</strong> only the marker's run id tells them apart; the run that finds another's id writes nothing there and asks: resume that run, or take the row over. ${refs([TEAM + ":244-249"])}</li>
            <li><strong>Which comment is the row:</strong> the current assignee's, newest by ${c("updated_at")}; with none, the newest of all, shown as stale. Nothing deletes the older ones. ${refs([TEAM + ":240"])}</li>
            <li><strong>A lost machine:</strong> the Shared Board cannot rebuild a run; a new Team Run takes the old rows over and restarts unfinished tickets from their branch heads. ${refs([RUN + ":212-220", ADR15 + ":21"])}</li>
            <li><strong>A write fails:</strong> it is logged with what the tracker printed, and the run goes on; the Shared Board never holds up the work. ${refs([TEAM + ":181"])}</li>
          </ul>`,
  ),
  panel(
    "local",
    "What stays local",
    "what does a teammate never see of my run?",
    `          <ul>
            <li>The Shared Board publishes only the row and the state label. The briefs, reports, full Decision Requests and answers, the Ruling Ledger, evidence, Activity Logs and QA files stay in the run folder. ${refs([TEAM + ":281", "GLOSSARY.md (Decision Request)"])}</li>
            <li>${c("--resume")} and verification read the run folder, never the row. ${refs([TEAM + ":82"])}</li>
            <li>The local ${c("board.html")} links to the Shared Board on the spec's issue, ${c("https://<repo>/issues/<spec>")} (${c("/-/issues/")} on GitLab), and never copies a teammate's row. ${refs([TEAM + ":279", REC + ":2536-2541", RUN + ":162"])}</li>
          </ul>`,
  ),
  panel(
    "tracker",
    "Find the tracker",
    "which tracker does a Team Run write on?",
    `${trackerTable}
          ${refs([TEAM + ":11-16"])}
          <ul>
            <li>The config's ${c("tracker")} is one of ${MANIFEST.trackerValues.map(c).join(", ")}; detection knows ${Object.entries(
              MANIFEST.trackerHosts,
            )
              .map(([h, t]) => `${c(h)} → ${c(t)}`)
              .join(" and ")}. ${refs([CFG + ":271-273"])}</li>
            <li>On GitLab, where the row says ${c("#<pr>")}, it writes the merge request as ${c("!<mr>")}. ${refs([GL + ":17"])}</li>
            <li>No Team Run has been verified on a real tracker: both tracker files are Support Level ${c("documented")}. ${refs([GH + ":4", GL + ":4"])}</li>
          </ul>`,
  ),
  panel(
    "why",
    "Why it is shaped this way",
    "why not one shared document?",
    `          <ul>
            <li>Rejected: the whole board in the spec issue's body or one pinned comment. Every write replaces the whole board, so two teammates lose each other's rows, silently. ${refs([ADR14 + ":13"])}</li>
            <li>Rejected: one comment per teammate. A reassignment moves a row between comments, and only one comment can be pinned. ${refs([ADR14 + ":14"])}</li>
            <li>Rejected as the record: a GitHub Projects board. It needs the ${c("project")} token scope and project access, and has no GitLab Free equivalent. ${refs([ADR14 + ":15"])}</li>
            <li>Rejected: a whole-board summary rebuilt from the rows. It brings back a shared whole-board write. ${refs([ADR14 + ":16"])}</li>
            <li>Rejected: moving the run folder to the tracker. It publishes briefs, logs and evidence, and makes ${c("--resume")} depend on the network and on other people's edits. ${refs([ADR15 + ":15"])}</li>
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
<title>The Team Run's Shared Board</title>
<!--
  Explainer Page (system stage) for orchestrate's Team Run: three teammates' runs on one spec, each
  writing only its own tickets' rows on the tracker, and anyone reading the whole board from it.
  Every fact is cited to source; the citation-anchors block holds the text each cited line must
  have. The beat log, the static diagram and the state records are prerendered from the
  team-run-board-data block; the stage and the inspector render from it at run time. Machines read
  the team-run-board-manifest block.
-->
<script>
  (function () {
    var root = document.documentElement;
    root.classList.add('js');
    try {
      var saved = localStorage.getItem('team-run-board-theme');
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
      <h1>The Team Run's Shared Board</h1>
      <button id="theme" class="t js-only" type="button">Theme: auto</button>
    </div>
    <p class="question">When three of us each run <code>/orchestrate --spec &lt;n&gt; --team</code>, who writes what on the tracker, when, and what happens when a ticket is blocked on, conflicts with, or is reassigned to a teammate?</p>
  </header>

  <main>
    <section id="story" class="explainer" aria-label="Story">
      <div class="stage-live js-only">
        <nav class="rail" id="rail" aria-label="Chapters"></nav>
        <p class="chapter-line" id="chapter-line"></p>
        <div class="stage-box">
          <svg id="story-stage" class="stage" role="group" tabindex="0" aria-label="Stage: @alex's, @sam's and @priya's machines, the tracker, and an observer, with the current message" aria-describedby="story-desc"><desc id="story-desc">Five zones. Three teammates' machines, alike, each with its own Chief of Staff and run folder. The tracker, with spec #400's five tickets: each shows its assignees, its one state label and its row comments with their author's login. An observer running --status --spec 400. Every edge goes between a zone and the tracker; there is no edge between two teammates' machines. A person's action on the tracker, such as assigning or merging, is shown inside the tracker, not as a message. Arrow keys step through the story while focus is inside it.</desc></svg>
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
        <figcaption>The stage without script: three machines, the tracker and an observer. Every edge meets the tracker. The beats that cross each edge, as chapter.beat in the beat log below (▶ read · ■ routine write · ◆ write on the human's yes · ● a person · ○ inside one zone):
          ${fallbackList()}
        </figcaption>
      </figure>
      <!-- fallback:end -->
      <p class="reading-test"><strong>Reading test.</strong> If your change makes a Chief of Staff write on a ticket whose single assignee is not its own login (other than a hand-off's last row write), adds an edge between two teammates' machines, or makes <code>--resume</code> read state back from a row, it breaks the Shared Board.</p>
      <p class="muted">The scenario is illustrative: spec #400, the logins, run id <code>${DATA.runId}</code>, branch names, heads, times and the question's text are invented. Every rule it follows is cited.</p>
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
      <p class="muted foot">Terms: GLOSSARY.md (Team Run), GLOSSARY.md (Shared Board), GLOSSARY.md (Chief of Staff), GLOSSARY.md (Decision Request), GLOSSARY.md (Delegation).</p>
      <p class="muted foot">Source: <code>skills/orchestrate/</code> (<code>TEAM.md</code>, <code>RUN.md</code>, <code>TRACKERS.md</code>, <code>trackers/</code>, <code>config.mjs</code>, <code>records.mjs</code>) and ADRs 0014 and 0015, at main 04f5370. Line numbers are as read when this page was built. More: <a href="../orchestrate.md">docs/orchestrate.md</a>, <a href="../adr/0014-a-team-runs-shared-board-is-one-single-writer-row-per-ticket.md">ADR 0014</a>, <a href="../adr/0015-the-shared-board-is-a-published-projection-of-each-local-run-folder.md">ADR 0015</a>.</p>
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

<script type="application/json" id="team-run-board-data">
${JSON.stringify(DATA, null, 1).replace(/</g, "\\u003c")}
</script>
<script type="application/json" id="team-run-board-manifest">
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
        "docs/explainers/team-run-board.html is not the build of its sources: run node docs/explainers/team-run-board/build.mjs",
      );
      process.exit(1);
    }
    console.log("team-run-board.html is up to date");
  } else {
    writeFileSync(PAGE, html);
    console.log("wrote", PAGE, html.length, "bytes;", allBeats.length, "beats");
  }
}
