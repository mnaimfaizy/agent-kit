// The kit's own text in a pull request body: two managed blocks (revision
// evidence, merge risk) and, inside the first, one state line the merge gate
// reads (head, outcome, risk, owed evidence, records). A refresh rewrites only
// those blocks; a person's text beside them stays, and an edit inside one is
// kept whole in a `<details>` beside the fresh block. Pure text. Contract
// suite: scripts/cli-pull-request-refresh.static.test.mjs.
// See ADR 0063.

import { createHash } from "node:crypto";

import { evidenceRecordProblem } from "../evidence/record.mjs";
import { renderRevisionEvidence } from "../evidence/render.mjs";
import { evidenceFreshness } from "../evidence/freshness.mjs";

export const MANAGED_IDS = Object.freeze(["revision-evidence", "merge-risk"]);
export const STATE_OUTCOMES = Object.freeze(["complete", "partial", "blocked", "failed"]);
export const RISK_VALUES = Object.freeze(["low", "medium", "high", "unknown"]);
/** The most base64 text of records a body carries; past it the records are left out and the state says so. */
export const RECORDS_CAP = 24_000;

const SHA = /^[0-9a-f]{40}$/;
const OPEN = /^<!-- agent-kit:managed v=1 id=([a-z-]+) sha=([0-9a-f]{12}) -->$/;
const CLOSE = /^<!-- \/agent-kit:managed id=([a-z-]+) -->$/;
const STATE =
  /^<!-- agent-kit:state v=1 head=([0-9a-f]{40}) outcome=([a-z]+) risk=([a-z]+) required=([a-z,-]+) records=([A-Za-z0-9_-]*) -->$/;

const digest = (text) => createHash("sha256").update(text.trim()).digest("hex").slice(0, 12);

/** A block's text between its two markers. */
export function managedBlock(id, content) {
  if (!MANAGED_IDS.includes(id)) throw new Error(`not a managed block: ${id}`);
  const text = content.trim();
  return [
    `<!-- agent-kit:managed v=1 id=${id} sha=${digest(text)} -->`,
    text,
    `<!-- /agent-kit:managed id=${id} -->`,
  ].join("\n");
}

const KEPT_LOCAL = /^kept local, sha256:[0-9a-f]{12}$/;

/** A record kept local has its output stood in for by a digest, so the body never carries what the record says stays on the machine. */
function withoutLocalOutput(record) {
  if (record.storage?.type !== "local-only") return record;
  const out = { ...record };
  for (const side of ["base", "head"]) {
    const o = record[side]?.observation;
    if (typeof o?.output !== "string" || KEPT_LOCAL.test(o.output)) continue;
    const digest = createHash("sha256").update(o.output).digest("hex").slice(0, 12);
    out[side] = { ...record[side], observation: { ...o, output: `kept local, sha256:${digest}` } };
  }
  return out;
}

/**
 * The state line.
 * @param {{ head: string, outcome: string, risk: string, required: string[], records: object[] }} state
 */
export function stateLine({ head, outcome, risk, required, records: given }) {
  if (!SHA.test(head ?? "")) throw new Error("the state head is not a full revision");
  if (!STATE_OUTCOMES.includes(outcome)) throw new Error("the state outcome is not known");
  if (!RISK_VALUES.includes(risk))
    throw new Error("the state risk is not low, medium, high or unknown");
  for (const record of given) {
    const problem = evidenceRecordProblem(record);
    if (problem) throw new Error(`an evidence record is not valid: ${problem}`);
  }
  const records = given.map(withoutLocalOutput);
  const encoded = records.length ? Buffer.from(JSON.stringify(records)).toString("base64url") : "";
  if (encoded.length > RECORDS_CAP)
    throw new Error("the evidence records are too large to carry in the body");
  return `<!-- agent-kit:state v=1 head=${head} outcome=${outcome} risk=${risk} required=${required.length ? required.join(",") : "none"} records=${encoded} -->`;
}

/**
 * The state a body carries, or null: no line, more than one, or one that does not parse
 * (records included) is unreadable, and a reader holds on unreadable.
 * @returns {{ head: string, outcome: string, risk: string, required: string[], records: object[] } | null}
 */
export function readState(body) {
  const lines = String(body ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("<!-- agent-kit:state"));
  if (lines.length !== 1) return null;
  const m = STATE.exec(lines[0]);
  if (!m) return null;
  const [, head, outcome, risk, required, encoded] = m;
  if (!STATE_OUTCOMES.includes(outcome) || !RISK_VALUES.includes(risk)) return null;
  let records = [];
  if (encoded) {
    try {
      records = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    } catch {
      return null;
    }
    if (!Array.isArray(records) || records.some((r) => evidenceRecordProblem(r))) return null;
  }
  const kinds = required === "none" ? [] : required.split(",");
  return { head, outcome, risk, required: kinds, records };
}

/**
 * What the change still owes at `head`: a required kind is met only by a verified
 * record taken on that head. Every other state is named.
 * @returns {{ kind: string, why: string }[]}
 */
export function unmetEvidence({ required, records, head }) {
  const unmet = [];
  for (const kind of required) {
    const ofKind = records.filter((r) => r.kind === kind);
    if (!ofKind.length) {
      unmet.push({ kind, why: "no record" });
    } else if (
      ofKind.some((r) => r.status === "verified" && evidenceFreshness(r, head) === "current")
    ) {
      continue;
    } else if (ofKind.some((r) => r.status === "verified")) {
      unmet.push({ kind, why: "outdated: taken on another head" });
    } else {
      const stale = ofKind.every((r) => evidenceFreshness(r, head) === "outdated");
      unmet.push({ kind, why: `${ofKind[0].status}${stale ? " and outdated" : ""}` });
    }
  }
  return unmet;
}

/**
 * The revision-evidence block's text for a head: the state line, then what the
 * records show (empty when there is nothing to show).
 */
export function evidenceBlockText({ state, text }) {
  const shown = renderRevisionEvidence({
    records: state.records,
    head: state.head,
    requirements: {
      unmet: unmetEvidence({ required: state.required, records: state.records, head: state.head }),
    },
    text,
  });
  return [stateLine(state), shown].filter(Boolean).join("\n\n");
}

/**
 * The body cut at its managed blocks. A block with a missing or unmatched marker,
 * a second block of the same id, or one nested in another is not a block: its
 * lines stay human text.
 * @returns {Array<{ type: "text", lines: string[] } | { type: "block", id: string, sha: string, lines: string[] }>}
 */
function split(body) {
  const lines = String(body).replace(/\r\n?/g, "\n").split("\n");
  const parts = [];
  const seen = new Set();
  let text = [];
  const flush = () => {
    if (text.length) parts.push({ type: "text", lines: text });
    text = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(lines[i].trim());
    if (open && MANAGED_IDS.includes(open[1]) && !seen.has(open[1])) {
      let end = -1;
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j].trim();
        if (OPEN.test(t)) break;
        if (CLOSE.exec(t)?.[1] === open[1]) {
          end = j;
          break;
        }
      }
      if (end !== -1) {
        flush();
        seen.add(open[1]);
        parts.push({ type: "block", id: open[1], sha: open[2], lines: lines.slice(i + 1, end) });
        i = end;
        continue;
      }
    }
    text.push(lines[i]);
  }
  flush();
  return parts;
}

const SECTION = /^ {0,3}##[ \t]+(.*?)[ \t]*$/;
const KEEP_NOTE = (id) =>
  `<details><summary>Your edit to the ${id.replace(/-/g, " ")} block, kept by agent-kit</summary>`;

/** The content of each managed block a body carries, by id (the first of each id). */
export function managedContents(body) {
  const out = {};
  for (const part of split(body))
    if (part.type === "block") out[part.id] = part.lines.join("\n").trim();
  return out;
}

/**
 * Put the fresh managed blocks into `current`, a person's body, and keep every word
 * of theirs. `fresh` maps each id to its new content.
 *  - A block the kit wrote and nobody changed is replaced.
 *  - A block whose content differs from its recorded digest was edited by a
 *    person: it is replaced, and what they wrote is kept in a `<details>` before it.
 *  - A block that is missing (never there, or its markers deleted) is added at the end
 *    of its section: Merge risk's must be the last thing there, so text of a
 *    person's that follows it is moved above it.
 * @param {string} current
 * @param {Record<string, string>} fresh
 * @returns {{ body: string, notes: string[] }}
 */
export function reconcileBody(current, fresh) {
  const notes = [];
  const parts = split(current);
  const present = new Set(parts.filter((p) => p.type === "block").map((p) => p.id));
  const out = [];
  for (const part of parts) {
    if (part.type === "text") {
      out.push(...part.lines);
      continue;
    }
    if (!(part.id in fresh)) {
      out.push(
        `<!-- agent-kit:managed v=1 id=${part.id} sha=${part.sha} -->`,
        ...part.lines,
        `<!-- /agent-kit:managed id=${part.id} -->`,
      );
      continue;
    }
    const was = part.lines.join("\n");
    if (digest(was) !== part.sha) {
      notes.push(`kept a person's edit inside the ${part.id} block`);
      // A blockquote of the edit would be agent text; a `<details>` of a person's own words is theirs.
      // The kept text must not carry a marker the kit would read.
      const kept = was.trim().replace(/<!--(\s*\/?agent-kit:)/g, "&lt;!--$1");
      out.push(KEEP_NOTE(part.id), "", kept, "", "</details>", "");
    }
    out.push(managedBlock(part.id, fresh[part.id]));
  }
  let body = out.join("\n");
  for (const id of MANAGED_IDS) {
    if (present.has(id) || !(id in fresh)) continue;
    body = insertIntoSection(
      body,
      id === "merge-risk" ? "Merge risk" : "Evidence",
      managedBlock(id, fresh[id]),
    );
    notes.push(`added the ${id} block`);
  }
  body = hoistAboveRiskBlock(body);
  return { body: body.replace(/\n{3,}/g, "\n\n").replace(/\n*$/, "\n"), notes };
}

/** Merge risk must end with the Reversible line, which is the block's last line: text a person left after the block goes above it. */
function hoistAboveRiskBlock(body) {
  const lines = body.split("\n");
  const open = lines.findIndex((l) =>
    l.trim().startsWith("<!-- agent-kit:managed v=1 id=merge-risk "),
  );
  const close = lines.findIndex((l) => l.trim() === "<!-- /agent-kit:managed id=merge-risk -->");
  if (open === -1 || close < open) return body;
  let end = lines.length;
  for (let i = close + 1; i < lines.length; i++) {
    if (SECTION.test(lines[i])) {
      end = i;
      break;
    }
  }
  const after = lines.slice(close + 1, end);
  if (after.every((l) => l.trim() === "")) return body;
  return [
    ...lines.slice(0, open),
    ...after.filter((l, i, a) => !(l.trim() === "" && (i === 0 || i === a.length - 1))),
    "",
    ...lines.slice(open, close + 1),
    "",
    ...lines.slice(end),
  ].join("\n");
}

/** Add `text` at the end of the named `##` section (the end of the body when it has none, but never past Merge risk's last line). */
function insertIntoSection(body, title, text) {
  const lines = body.split("\n");
  let from = -1;
  let to = lines.length;
  let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^ {0,3}(`{3,}|~{3,})/.test(lines[i])) fence = !fence;
    const h = fence ? null : SECTION.exec(lines[i]);
    if (!h) continue;
    if (from !== -1) {
      to = i;
      break;
    }
    if (h[1] === title) from = i;
  }
  if (from === -1) return `${body.replace(/\n*$/, "\n")}\n## ${title}\n\n${text}\n`;
  const before = lines.slice(0, to);
  while (before.length && before.at(-1).trim() === "") before.pop();
  return [...before, "", ...text.split("\n"), "", ...lines.slice(to)].join("\n");
}

/**
 * A person-edited body made safe for the runner's shape check: a `## heading` the
 * kit does not define becomes a bold line, so the words stay and no section is
 * added.
 */
export function demoteUnknownHeadings(body, known) {
  let fence = false;
  return String(body)
    .split("\n")
    .map((line) => {
      if (/^ {0,3}(`{3,}|~{3,})/.test(line)) fence = !fence;
      const h = fence ? null : SECTION.exec(line);
      return h && !known.includes(h[1]) ? `**${h[1].replace(/\*/g, "")}**` : line;
    })
    .join("\n");
}

/**
 * The refreshed body of an open pull request.
 * @param {object} input
 * @param {string} input.body the pull request's body as it is now
 * @param {string} input.head the pull request's current head
 * @param {{ tier: string, text: string } | null} [input.risk] the Merge risk reassessed from the diff
 * @param {{quote: (s: string) => string, line: (s: string) => string}} input.text
 * @param {string[]} [input.knownSections]
 * @returns {{ body: string, notes: string[] } | { refused: string }}
 */
export function refreshBody({ body, head, risk = null, text, knownSections = [] }) {
  if (!SHA.test(head ?? "")) return { refused: "the head is not a full revision" };
  const state = readState(body);
  if (!state)
    return {
      refused:
        "the body has no readable agent-kit state line: it was not opened by the kit, or the line was edited",
    };
  const next = { ...state, head, risk: risk?.tier ?? state.risk };
  const fresh = { "revision-evidence": evidenceBlockText({ state: next, text }) };
  if (risk) fresh["merge-risk"] = risk.text;
  const merged = reconcileBody(
    knownSections.length ? demoteUnknownHeadings(body, knownSections) : body,
    fresh,
  );
  return merged;
}
