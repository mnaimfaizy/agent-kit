// The Chief of Staff's Rulings in factory mode (spec #500, ADR 0040): what counts as
// evidence, the trusted block the engine renders into the pull request body, and the
// reader the review Stage uses to hold each Ruling against its evidence. Pure: no IO.
// Contract suite: scripts/factory-outbox-rulings.test.mjs over
// scripts/fixtures/factory/outbox/rulings/.
//
// A factory Ruling cites only what GitHub still shows: `path:line@SHA`, a tracker
// permalink, a check or Actions run link, or an earlier Ruling's id. Local command
// output dies with the sandbox, so it is not evidence.

import { untrustedText } from "../checks/plan-header.mjs";

export const RULING_ID = /^R[1-9][0-9]{0,3}$/;
export const RULING_CAPS = Object.freeze({
  question: 500,
  option: 200,
  choice: 200,
  reason: 1500,
  evidence: 300,
});
export const MAX_RULING_OPTIONS = 6;
export const MAX_RULING_EVIDENCE = 8;
export const MAX_RULINGS = 40;

const PATH_AT_SHA =
  /^([A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*):([1-9][0-9]{0,6})(?:-([1-9][0-9]{0,6}))?@([0-9a-f]{40})$/;
const RULING_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * The form one piece of evidence takes, or null when it is no evidence GitHub still shows.
 * @param {string} text
 * @param {{ repo: string, earlier?: string[] }} where `earlier`: the ids of Rulings already made
 * @returns {"path-line" | "tracker-permalink" | "run-link" | "ruling" | null}
 */
export function evidenceForm(text, { repo, earlier = [] }) {
  const value = String(text ?? "").trim();
  if (value === "" || value !== String(text) || /[\s\u0000-\u001f\u007f`<>]/.test(value))
    return null;
  if (RULING_ID.test(value)) return earlier.includes(value) ? "ruling" : null;
  const at = PATH_AT_SHA.exec(value);
  if (at) {
    if (at[1].split("/").some((s) => s === "." || s === "..")) return null;
    if (at[3] !== undefined && Number(at[3]) < Number(at[2])) return null;
    return "path-line";
  }
  if (!RULING_REPO.test(repo ?? "")) return null;
  const slug = repo.replace(/[.]/g, "\\.");
  const base = `https://github\\.com/${slug}`;
  if (
    new RegExp(
      `^${base}/(?:issues|pull)/[1-9][0-9]*(?:#(?:issuecomment|discussion_r|pullrequestreview)-?[0-9]+)?$`,
    ).test(value) ||
    new RegExp(
      `^${base}/pull/[1-9][0-9]*/(?:files|commits/[0-9a-f]{40})(?:#diff-[0-9a-f]+(?:R|L)[0-9]+)?$`,
    ).test(value)
  )
    return "tracker-permalink";
  if (
    new RegExp(`^${base}/actions/runs/[1-9][0-9]*(?:/job/[1-9][0-9]*)?$`).test(value) ||
    new RegExp(`^${base}/runs/[1-9][0-9]*$`).test(value)
  )
    return "run-link";
  return null;
}

const rulingText = (value, cap) => (typeof value === "string" ? untrustedText(value, cap) : "");

/**
 * Checks a Ruling entry's own fields. Returns the reasons it is refused (none when it holds).
 * @param {object} ruling `{ id, question, options, choice, reason, evidence }`
 * @param {{ repo: string, earlier?: string[] }} where
 * @returns {string[]}
 */
export function rulingProblems(ruling, where) {
  const problems = [];
  if (!ruling || typeof ruling !== "object" || Array.isArray(ruling))
    return ["a ruling is an object"];
  if (!RULING_ID.test(ruling.id ?? "")) problems.push("the ruling id is R<n>");
  else if ((where.earlier ?? []).includes(ruling.id))
    problems.push(`${ruling.id} was already made`);
  for (const key of ["question", "choice", "reason"]) {
    if (typeof ruling[key] !== "string" || ruling[key].trim() === "")
      problems.push(`${key} is empty`);
    else if (ruling[key].length > RULING_CAPS[key] * 4) problems.push(`${key} is too long`);
  }
  const options = ruling.options;
  if (
    !Array.isArray(options) ||
    options.length < 2 ||
    options.length > MAX_RULING_OPTIONS ||
    !options.every((o) => typeof o === "string" && o.trim() !== "")
  ) {
    problems.push(`options are two to ${MAX_RULING_OPTIONS} non-empty strings`);
  } else if (typeof ruling.choice === "string" && !options.includes(ruling.choice)) {
    problems.push("the choice is not one of the options");
  }
  const evidence = ruling.evidence;
  if (!Array.isArray(evidence) || evidence.length === 0 || evidence.length > MAX_RULING_EVIDENCE) {
    problems.push(`a ruling cites one to ${MAX_RULING_EVIDENCE} pieces of evidence`);
  } else {
    for (const item of evidence) {
      if (typeof item !== "string" || evidenceForm(item, where) === null) {
        problems.push(
          `evidence ${JSON.stringify(String(item).slice(0, 60))} is not path:line@SHA, a tracker permalink, a check or run link, or an earlier ruling`,
        );
      }
    }
  }
  return problems;
}

/** Evidence was checked on its way in; a piece with a space or markup in it is dropped here, never passed through untrustedText (an `@` before a SHA would be broken). */
const plainEvidence = (e) => (/^[^\s<>`]{1,300}$/.test(String(e)) ? String(e) : "[not shown]");

const oneLine = (value, cap) => rulingText(value, cap).replace(/\s+/g, " ");

/**
 * The trusted Rulings block for a pull request body. The engine alone writes it.
 * @param {Array<{ id: string, question: string, options: string[], choice: string, reason: string, evidence: string[] }>} rulings
 * @returns {string} empty when there are none
 */
export function renderRulingsBlock(rulings) {
  if (!rulings?.length) return "";
  const items = rulings
    .slice(0, MAX_RULINGS)
    .flatMap((r) => [
      `### ${r.id}: ${oneLine(r.question, RULING_CAPS.question)}`,
      "",
      `- **Options:** ${r.options.map((o) => oneLine(o, RULING_CAPS.option)).join(" | ")}`,
      `- **Choice:** ${oneLine(r.choice, RULING_CAPS.choice)}`,
      `- **Reason:** ${oneLine(r.reason, RULING_CAPS.reason)}`,
      `- **Evidence:** ${r.evidence.map(plainEvidence).join(" ")}`,
      "",
    ]);
  return [
    `<!-- factory:rulings v=1 count=${Math.min(rulings.length, MAX_RULINGS)} -->`,
    "## Rulings",
    "",
    "The Chief of Staff ruled on these without a person. The review Stage holds each one against the evidence it cites; a Ruling that does not hold is a Finding above nit.",
    "",
    ...items,
    "<!-- /factory:rulings -->",
  ].join("\n");
}

/**
 * The Rulings a pull request body carries in its trusted block, or null when it has no block.
 * @returns {null | Array<{ id: string, question: string, choice: string, reason: string, evidence: string[] }>}
 */
export function parseRulingsBlock(body) {
  const match =
    /<!-- factory:rulings v=1 count=([0-9]+) -->\n([\s\S]*?)\n<!-- \/factory:rulings -->/.exec(
      // A body saved in GitHub's web editor comes back with CRLF line endings.
      String(body ?? "").replace(/\r\n/g, "\n"),
    );
  if (!match) return null;
  const rulings = [];
  for (const part of match[2].split(/^### /m).slice(1)) {
    const head = /^(R[1-9][0-9]*): (.*)$/m.exec(part);
    if (!head) continue;
    const field = (name) => new RegExp(`^- \\*\\*${name}:\\*\\* (.*)$`, "m").exec(part)?.[1] ?? "";
    rulings.push({
      id: head[1],
      question: head[2],
      choice: field("Choice"),
      reason: field("Reason"),
      evidence: field("Evidence").split(" ").filter(Boolean),
    });
  }
  return rulings;
}

/**
 * What the review Stage holds each Ruling in a pull request's body to: the evidence forms.
 * A Ruling with none, or with a piece GitHub no longer shows (local output, a bare claim), is a Finding.
 * @returns {Array<{ id: string, problem: string }>}
 */
export function rulingFindings(body, { repo }) {
  const rulings = parseRulingsBlock(body);
  if (rulings === null) return [];
  const earlier = [];
  const found = [];
  for (const r of rulings) {
    if (r.evidence.length === 0) found.push({ id: r.id, problem: "cites no evidence" });
    for (const item of r.evidence) {
      if (evidenceForm(item, { repo, earlier }) === null) {
        found.push({
          id: r.id,
          problem: `cites ${item}, which is not evidence GitHub still shows`,
        });
      }
    }
    earlier.push(r.id);
  }
  return found;
}
