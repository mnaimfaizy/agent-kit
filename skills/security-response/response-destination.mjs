// Reading a Reporting destination with an Approved operator account's own
// login: every issue, table A for each, and the comments and Execution entry
// of each report. The skill runs it only through response-source.mjs, and it
// has met only a fake API. The rules are in docs/design/response-records.md.

import {
  HEX40,
  HEX64,
  MARKER_PREFIX,
  MARKER_SUFFIX,
  REPORT_TITLE,
  blocksOf,
  canonical,
  claimsRecord,
  everyPage,
  fenced,
  field,
  firstLine,
  guarded,
  isObject,
  normalised,
  own,
  positive,
  read,
  readSettings,
  requestOf,
  restOf,
  send,
  sha256,
  timeOf,
  unreadable,
} from "./response-records.mjs";

const FULL_NAME = /^(?!\.\.?\/)[A-Za-z0-9_.-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;

// The path a URL in an answer names, after the API's host, compared without
// case as GitHub compares repository names.
const namesRepo = (url, repo, tail = "") =>
  typeof url === "string" && url.toLowerCase().endsWith(`/repos/${repo}${tail}`.toLowerCase());

/**
 * The destination's repository as the authenticated user's listing and a read
 * by its name give it, with its id, owner and private visibility checked: the
 * full name and the repository's answer. It throws on any failed read or
 * other value.
 * @param {Function} request
 * @param {ReturnType<typeof readSettings>} settings
 */
export async function destinationRepo(request, settings) {
  const listed = (await everyPage(request, "/user/repos")).filter(
    (r) => r.id === settings.destination,
  );
  if (listed.length !== 1 || typeof listed[0].full_name !== "string") unreadable();
  if (!FULL_NAME.test(listed[0].full_name)) unreadable();
  const { body } = await read(request, `/repos/${listed[0].full_name}`);
  if (!isObject(body) || !isObject(body.owner) || typeof body.full_name !== "string") unreadable();
  const same =
    FULL_NAME.test(body.full_name) &&
    body.id === settings.destination &&
    body.owner.id === settings.owner &&
    body.owner.type === "User" &&
    body.private === true &&
    body.visibility === "private";
  if (!same) unreadable();
  return { name: body.full_name, repo: body };
}

export const MARKER_KEYS = ["version", "delivery", "part", "digest", "content"];

// The delivery marker schema, copied: a suite holds it equal to the CLI's file.
export function deliveryMarkerFits(marker) {
  if (!isObject(marker)) return false;
  const keys = Object.keys(marker);
  if (keys.length !== MARKER_KEYS.length || !MARKER_KEYS.every((k) => own(marker, k))) {
    return false;
  }
  return (
    marker.version === 1 &&
    ["execution", "report"].includes(marker.part) &&
    [marker.delivery, marker.digest, marker.content].every(
      (v) => typeof v === "string" && HEX64.test(v),
    )
  );
}

const deliveryLine = (marker) => `${MARKER_PREFIX}${canonical(marker)}${MARKER_SUFFIX}`;

function markerOf(line) {
  if (!line.startsWith(MARKER_PREFIX) || !line.endsWith(MARKER_SUFFIX)) return null;
  let marker;
  try {
    marker = JSON.parse(line.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length));
  } catch {
    return null;
  }
  if (!deliveryMarkerFits(marker)) return null;
  return deliveryLine(marker) === line ? marker : null;
}

// A line that starts like a marker but does not parse may still be this
// delivery's report, changed, so it counts when it names the delivery, as the
// delivery's own probe counts it.
function claims(line, delivery) {
  if (!line.startsWith(MARKER_PREFIX)) return false;
  const marker = markerOf(line);
  return marker === null ? line.includes(delivery) : marker.delivery === delivery;
}

// Copied from `reportText` in the CLI: the optional finding fields, in body order.
export const FINDING_LABELS = [
  "Title",
  "Severity",
  "Evidence class",
  "Introduced",
  "Asset",
  "Location",
  "Attack path",
  "Evidence",
  "Preconditions",
  "Fix direction",
];
const HEADER_LABELS = ["Mode", "Scope", "Date", "Max severity", "Finding count"];
const CONCEPT = "Concept id (provisional)";
const SOURCE_ID = /^[1-9][0-9]{0,15}$/;

function writtenAgain(blocks) {
  return blocks
    .map((b) =>
      own(b, "heading")
        ? `## ${b.heading}`
        : own(b, "label")
          ? field(b.label, b.value)
          : own(b, "value")
            ? fenced(b.value)
            : b.text,
    )
    .join("\n\n");
}

/**
 * The run and the findings of a Report issue's text after its marker line, read
 * by the exact shape `reportBody` writes, or null: `{ source, mode, head,
 * findings: [{ finding, concept }] }`.
 * @param {string} rest
 */
export function readReport(rest) {
  const text = normalised(rest);
  const blocks = blocksOf(text);
  if (blocks === null) return null;
  let i = 0;
  const heading = (name) => own(blocks[i] ?? {}, "heading") && blocks[i].heading === name;
  const label = (name) => own(blocks[i] ?? {}, "label") && blocks[i].label === name;
  const take = (name) => {
    if (!label(name)) return null;
    i += 1;
    return blocks[i - 1].value;
  };
  const pairs = () => {
    while (label("Name") && own(blocks[i + 1] ?? {}, "label") && blocks[i + 1].label === "Value") {
      i += 2;
    }
  };
  if (!heading("Run")) return null;
  i += 1;
  const source = take("Source repository id");
  const mode = take("Mode");
  const head = take("Head");
  if (source === null || !SOURCE_ID.test(source) || !Number.isSafeInteger(Number(source))) {
    return null;
  }
  if (!["full", "pr"].includes(mode) || head === null || !HEX40.test(head)) return null;
  if (mode === "pr") {
    const base = take("Base");
    if (base === null || !HEX40.test(base)) return null;
  }
  if (!heading("Header")) return null;
  i += 1;
  for (const name of HEADER_LABELS) if (take(name) === null) return null;
  pairs();
  const findings = [];
  while (heading(`Finding ${findings.length + 1}`)) {
    i += 1;
    let next = 0;
    while (next < FINDING_LABELS.length && i < blocks.length) {
      const at = FINDING_LABELS.indexOf(blocks[i].label, next);
      if (!own(blocks[i], "label") || at === -1) break;
      next = at + 1;
      i += 1;
    }
    const concept = take(CONCEPT);
    if (concept === null) return null;
    pairs();
    findings.push({ finding: findings.length + 1, concept });
  }
  if (findings.length === 0 || !heading("Notes")) return null;
  i += 1;
  const notes = blocks[i];
  const notesFit =
    notes !== undefined &&
    ((own(notes, "text") && notes.text === "No notes.") ||
      (own(notes, "value") && !own(notes, "label")));
  if (!notesFit || i + 1 !== blocks.length) return null;
  if (writtenAgain(blocks) !== text) return null;
  return { source: Number(source), mode, head, findings };
}

export const COMPLETIONS = [
  { state: "completed", keys: [] },
  { state: "no-report", keys: [] },
  {
    state: "stopped",
    keys: ["limit"],
    ok: (c) => ["wall clock", "turns", "tokens"].includes(c.limit),
  },
  { state: "failed", keys: ["exit_code"], ok: (c) => typeof c.exit_code === "number" },
];
export const ENTRY_KEYS = [
  "version",
  "source",
  "mode",
  "head",
  "run",
  "harness",
  "kit",
  "usage",
  "result",
];

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
// Only the pattern of a harness id, so an older copy still reads a newer harness.
const HARNESS = /^(?:[a-z0-9][a-z0-9-]*|custom:[A-Za-z0-9][A-Za-z0-9._-]*)$/;
const KIT = /^[0-9]+\.[0-9]+\.[0-9]+(?:-(?:alpha|beta|rc)\.[0-9]+)?$/;
const NO_RESULT_REASONS = ["run-not-completed", "nothing-handed-over", "transfer-refused"];

const exactly = (value, keys) =>
  isObject(value) && Object.keys(value).length === keys.length && keys.every((k) => own(value, k));

function factsFit({ run, harness, kit, usage }) {
  const usageFits =
    (exactly(usage, ["state"]) && usage.state === "unknown") ||
    (exactly(usage, ["state", "tokens"]) &&
      usage.state === "known" &&
      Number.isSafeInteger(usage.tokens) &&
      usage.tokens >= 0);
  return (
    exactly(run, ["id", "attempt"]) &&
    typeof run.id === "string" &&
    RUN_ID.test(run.id) &&
    positive(run.attempt) &&
    typeof harness === "string" &&
    HARNESS.test(harness) &&
    typeof kit === "string" &&
    KIT.test(kit) &&
    usageFits
  );
}

// The rows of `result` and `completion`: only these pairs are an entry.
function resultFits(entry) {
  const { result } = entry;
  const has = own(entry, "completion");
  if (exactly(result, ["state"]) && ["clean", "report-expected"].includes(result.state)) {
    return has && completionFits(entry.completion) && entry.completion.state === "completed";
  }
  if (!exactly(result, ["state", "reason"]) || result.state !== "no-valid-result") return false;
  if (!NO_RESULT_REASONS.includes(result.reason)) return false;
  if (result.reason === "run-not-completed") {
    return has && completionFits(entry.completion) && entry.completion.state !== "completed";
  }
  return !has;
}

function completionFits(c) {
  if (!isObject(c)) return false;
  const shape = COMPLETIONS.find((s) => s.state === c.state);
  if (shape === undefined) return false;
  const keys = ["state", ...shape.keys];
  if (Object.keys(c).length !== keys.length || !keys.every((k) => own(c, k))) return false;
  return shape.ok === undefined || shape.ok(c);
}

// The execution entry schema and the CLI's extra rules, copied: a suite holds
// them equal to the CLI's own reading of the entries `executionEntry` writes.
export function entryFits(file, bytes) {
  if (!isObject(file) || Object.keys(file).length !== 2) return false;
  const { marker, entry } = file;
  if (!deliveryMarkerFits(marker) || marker.part !== "execution" || !isObject(entry)) return false;
  const pr = entry.mode === "pr";
  const keys = [
    ...ENTRY_KEYS,
    ...(pr ? ["base"] : []),
    ...(own(entry, "completion") ? ["completion"] : []),
  ];
  if (Object.keys(entry).length !== keys.length || !keys.every((k) => own(entry, k))) return false;
  const fitsEntry =
    entry.version === 1 &&
    positive(entry.source) &&
    ["full", "pr"].includes(entry.mode) &&
    typeof entry.head === "string" &&
    HEX40.test(entry.head) &&
    (!pr || (typeof entry.base === "string" && HEX40.test(entry.base))) &&
    factsFit(entry) &&
    resultFits(entry);
  if (!fitsEntry) return false;
  return (
    Buffer.from(canonical(file), "utf8").equals(bytes) &&
    marker.content === sha256(canonical(entry))
  );
}

// GitHub's attribution, not proof, as "Attribution" in
// docs/design/confidential-destination.md gives it: one commit, its author and
// committer both the publisher, with a valid signature.
function writtenByPublisher(commits, publisher) {
  if (commits.length !== 1) return false;
  const { author, committer, commit } = commits[0];
  const ids = [author, committer].map((u) => (isObject(u) && positive(u.id) ? u.id : null));
  const signed = commit?.verification?.verified === true && commit.verification.reason === "valid";
  return ids.every((id) => id === publisher) && signed;
}

const entryPath = (delivery) => `executions/${delivery}.json`;

async function entryOf(request, repo, delivery, publisher) {
  const path = entryPath(delivery);
  const answer = await send(request, "GET", `/repos/${repo}/contents/${path}`);
  if (answer === null) unreadable();
  if (answer.status === 404) return null;
  if (answer.status !== 200) unreadable();
  const file = answer.body;
  const fitsFile =
    isObject(file) &&
    file.type === "file" &&
    file.path === path &&
    file.encoding === "base64" &&
    typeof file.content === "string" &&
    namesRepo(file.url?.split("?")[0], repo, `/contents/${path}`);
  if (!fitsFile) unreadable();
  const commits = await everyPage(request, `/repos/${repo}/commits?path=${path}`);
  if (commits.length === 0) unreadable();
  const bytes = Buffer.from(file.content, "base64");
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString("utf8"));
  } catch {
    return null;
  }
  if (!entryFits(parsed, bytes)) return null;
  if (!writtenByPublisher(commits, publisher)) return null;
  return parsed;
}

function checkedIssue(issue, repo) {
  const fitsIssue =
    positive(issue.number) &&
    namesRepo(issue.repository_url, repo) &&
    (issue.body === null || typeof issue.body === "string") &&
    (issue.user === null || isObject(issue.user)) &&
    typeof issue.title === "string";
  if (!fitsIssue) unreadable();
  return { ...issue, created: timeOf(issue.created_at) };
}

const author = (user) => (isObject(user) && positive(user.id) ? user.id : null);

/**
 * Table A for every issue but pull requests, in time order. Each issue is
 * `{ number, created, result }`; a report adds what table B reads, and an
 * `ambiguous-delivery` or `unconfirmed` issue adds the `concepts` it names.
 * @param {object[]} issues checked issues
 * @param {ReturnType<typeof readSettings>} settings
 * @param {(delivery: string) => Promise<object | null>} entry the Execution entry, or null
 */
export async function tableA(issues, settings, entry) {
  const lines = issues.map((issue) => (issue.body === null ? null : firstLine(issue.body)));
  const out = [];
  for (const [n, issue] of issues.entries()) {
    const at = { number: issue.number, created: issue.created };
    const line = lines[n];
    if (line === null || !line.startsWith(MARKER_PREFIX)) {
      out.push({ ...at, result: "ignored" });
      continue;
    }
    const marker = markerOf(line);
    const rest = restOf(issue.body);
    const report =
      marker !== null &&
      marker.part === "report" &&
      rest !== null &&
      marker.content === sha256(normalised(rest)) &&
      issue.title === REPORT_TITLE
        ? readReport(rest)
        : null;
    if (report === null) {
      out.push({ ...at, result: "malformed" });
      continue;
    }
    if (author(issue.user) !== settings.publisher) {
      out.push({ ...at, result: "foreign" });
      continue;
    }
    // The publisher wrote this body and it reads as a report, so its concept
    // ids are known even when A4 or A5 rules out its occurrences: a row they
    // name must not become final because the report stopped counting.
    const held = { ...at, concepts: report.findings.map((f) => f.concept) };
    const claimants = lines.filter((l) => l !== null && claims(l, marker.delivery)).length;
    if (claimants > 1) {
      out.push({ ...held, result: "ambiguous-delivery" });
      continue;
    }
    const file = await entry(marker.delivery);
    if (
      file === null ||
      file.marker.delivery !== marker.delivery ||
      file.marker.digest !== marker.digest ||
      file.entry.result.state !== "report-expected"
    ) {
      out.push({ ...held, result: "unconfirmed" });
      continue;
    }
    if (report.source !== settings.source || file.entry.source !== settings.source) {
      out.push({ ...at, result: "out-of-scope" });
      continue;
    }
    out.push({
      ...at,
      result: "report",
      delivery: marker.delivery,
      head: file.entry.head,
      completion: file.entry.completion.state,
      findings: report.findings,
    });
  }
  return out;
}

export function checkedComment(comment, repo, number) {
  const fitsComment =
    positive(comment.id) &&
    typeof comment.body === "string" &&
    (comment.user === null || isObject(comment.user)) &&
    namesRepo(comment.issue_url, repo, `/issues/${number}`);
  if (!fitsComment) unreadable();
  return {
    id: comment.id,
    issue: number,
    author: author(comment.user),
    created: timeOf(comment.created_at),
    updated: timeOf(comment.updated_at),
    body: comment.body,
  };
}

const byTime = (key) => (a, b) => a.created - b.created || a[key] - b[key];

function once(items, key) {
  const seen = new Set();
  for (const item of items) {
    if (seen.has(item[key])) unreadable();
    seen.add(item[key]);
  }
}

/**
 * Every issue of the destination, table A for each, and each report's comments
 * that start as a Response record, all in time order. A failed read or a
 * malformed page throws, with a fixed message.
 * @param {{ api: { request: Function }, settings: object }} options
 */
export async function readDestination(options) {
  const { api, settings: given } = isObject(options) ? options : {};
  const request = requestOf(api);
  const settings = readSettings(given);
  return guarded(() => readWith(request, settings));
}

export async function readWith(request, settings) {
  const { name } = await destinationRepo(request, settings);
  const listed = await everyPage(
    request,
    `/repos/${name}/issues?state=all&sort=created&direction=asc`,
  );
  const issues = listed
    .map((issue) => checkedIssue(issue, name))
    .filter((issue) => !own(issue, "pull_request"))
    .sort(byTime("number"));
  once(issues, "number");
  const classified = await tableA(issues, settings, (delivery) =>
    entryOf(request, name, delivery, settings.publisher),
  );
  const comments = [];
  for (const issue of classified.filter((i) => i.result === "report")) {
    const listedComments = await everyPage(
      request,
      `/repos/${name}/issues/${issue.number}/comments`,
    );
    comments.push(...listedComments.map((c) => checkedComment(c, name, issue.number)));
  }
  once(comments, "id");
  return {
    version: 1,
    issues: classified,
    comments: comments.filter((c) => claimsRecord(c.body)).sort(byTime("id")),
  };
}
