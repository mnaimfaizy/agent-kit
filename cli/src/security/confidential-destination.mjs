// The Reporting destination for a private GitHub repository: the `destination`
// that `deliveryPublisher` takes, over one injected API function. An execution
// entry is a file that a contents create without `sha` writes once; a report
// is one issue, which GitHub cannot create conditionally, so every probe lists
// every issue. Its rules, and what it cannot show, are in
// docs/design/confidential-destination.md.
// See ADR 0075

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { problems } from "../harness/custom/schema.mjs";
import { deliveryDigest, isNoResult } from "./audit-delivery.mjs";
import { serialise } from "./audit-payload.mjs";

const schemaOf = (name) =>
  JSON.parse(readFileSync(new URL(`../../${name}.schema.json`, import.meta.url), "utf8"));
const MARKER_SCHEMA = schemaOf("delivery-report-marker");
const ENTRY_SCHEMA = schemaOf("delivery-execution-entry");

export const REPORT_TITLE = "Confidential security audit report";
export const ENTRY_MESSAGE = "Record a security audit execution";
export const MARKER_PREFIX = "<!-- agent-kit-delivery ";
const MARKER_SUFFIX = " -->";

// GitHub documents no issue body limit, so this is the module's own, counted in
// UTF-8 bytes, never fewer than characters however they are counted.
export const BODY_LIMIT = 65536;

const CONTENTS_CREATED = 201;
// No status is documented as given before anything is written, so none is a refusal.
const CONTENTS_REFUSED = [];
const ISSUE_CREATED = 201;
const ISSUE_REFUSED = [];
const PER_PAGE = 100;

const HEX64 = /^[0-9a-f]{64}$/;
const FULL_NAME = /^(?!\.\.?\/)[A-Za-z0-9_.-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const positive = (v) => Number.isSafeInteger(v) && v >= 1;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// Every failure leaves through these, with a fixed message and no error cause so
// nothing from the subject, an answer or the repository travels in an error.
class Unreadable extends Error {
  constructor() {
    super("the Reporting destination could not be read");
  }
}
const unreadable = () => {
  throw new Unreadable();
};

// Any other throw, from an answer of an unexpected shape, is replaced so that
// its message cannot carry a value out.
async function guarded(fn) {
  try {
    return await fn();
  } catch {
    throw new Unreadable();
  }
}

/**
 * The parts a subject that `deliveryPublisher` accepts is delivered in: the
 * execution entry first, so a stop between the writes still leaves it.
 * @param {object} subject
 * @returns {string[]}
 */
export function deliveryParts(subject) {
  if (isObject(subject) && subject.version === 1 && isNoResult(subject)) return ["execution"];
  if (!isObject(subject) || subject.version !== 1 || !isObject(subject.envelope)) {
    throw new TypeError("the subject is not one a delivery accepts");
  }
  if (Object.hasOwn(subject, "refusal")) return ["execution"];
  if (!isObject(subject.report) || !Array.isArray(subject.report.findings)) {
    throw new TypeError("the subject is not one a delivery accepts");
  }
  return subject.report.findings.length ? ["execution", "report"] : ["execution"];
}

/** @param {string} delivery */
export const entryPath = (delivery) => `executions/${delivery}.json`;

// What the entry says of the result, one row each: only an opened payload with
// no findings is ever `clean`, and only an opened envelope gives a completion.
function resultOf(subject) {
  if (isNoResult(subject)) {
    return { result: { state: "no-valid-result", reason: subject.refusal.reason } };
  }
  const { completion } = subject.envelope;
  if (Object.hasOwn(subject, "refusal")) {
    return { result: { state: "no-valid-result", reason: "run-not-completed" }, completion };
  }
  const state = subject.report.findings.length ? "report-expected" : "clean";
  return { result: { state }, completion };
}

function runEntry(execution, facts, subject) {
  return {
    version: 1,
    source: execution.source,
    mode: execution.mode,
    head: execution.head,
    ...(execution.mode === "pr" ? { base: execution.base } : {}),
    run: facts.run,
    harness: facts.harness,
    kit: facts.kit,
    usage: facts.usage,
    ...resultOf(subject),
  };
}

/**
 * The execution entry's bytes for a delivery: `serialise({ marker, entry })`.
 * @param {{ delivery: string, digest: string, execution: object, facts: object, subject: object }} args
 * @returns {Buffer}
 */
export function executionEntry({ delivery, digest, execution, facts, subject }) {
  const entry = runEntry(execution, facts, subject);
  const marker = {
    version: 1,
    delivery,
    part: "execution",
    digest,
    content: sha256(serialise(entry)),
  };
  return serialise({ marker, entry });
}

// U+2028 and U+2029 end a line for some readers, so they are shown as escapes too.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/gu;
const shown = (text) =>
  text.replace(HIDDEN, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, "0")}`);

// A fence longer than any backtick run in the text cannot be closed by it, so
// nothing in it is read as Markdown.
function fenced(value) {
  const text = shown(String(value));
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return text === "" ? `${fence}\n${fence}` : `${fence}\n${text}\n${fence}`;
}

const field = (label, value) => `**${label}**\n\n${fenced(value)}`;
const others = (list) =>
  list.flatMap(({ name, value }) => [field("Name", name), field("Value", value)]);

const FINDING_FIELDS = [
  ["Title", "title"],
  ["Severity", "severity"],
  ["Evidence class", "evidence_class"],
  ["Introduced", "introduced"],
  ["Asset", "asset"],
  ["Location", "location"],
  ["Attack path", "attack_path"],
  ["Evidence", "evidence"],
  ["Preconditions", "preconditions"],
  ["Fix direction", "fix_direction"],
];

function reportText(subject) {
  const { envelope, report } = subject;
  const { header } = report;
  const blocks = [
    "## Run",
    field("Source repository id", envelope.source.id),
    field("Mode", envelope.mode),
    field("Head", envelope.head),
    ...(envelope.mode === "pr" ? [field("Base", envelope.base)] : []),
    "## Header",
    field("Mode", header.mode),
    field("Scope", header.scope),
    field("Date", header.date),
    field("Max severity", header.max_severity),
    field("Finding count", header.finding_count),
    ...others(header.other),
  ];
  report.findings.forEach((f, i) => {
    blocks.push(`## Finding ${i + 1}`);
    for (const [label, key] of FINDING_FIELDS) {
      if (Object.hasOwn(f, key)) blocks.push(field(label, f[key]));
    }
    blocks.push(field("Concept id (provisional)", f.concept_id.id), ...others(f.other));
  });
  blocks.push("## Notes", report.notes === null ? "No notes." : fenced(report.notes));
  return blocks.join("\n\n");
}

/**
 * The body after the marker line as `content` is taken over it: each CRLF and
 * lone CR read as LF, and white space at the end removed.
 * @param {string} rest
 * @returns {string}
 */
export const normalised = (rest) => rest.replace(/\r\n?/g, "\n").replace(/\s+$/u, "");

const markerLine = (marker) =>
  `${MARKER_PREFIX}${serialise(marker).toString("utf8")}${MARKER_SUFFIX}`;

/**
 * The report issue's body for a delivery: the marker line, then the report.
 * @param {{ delivery: string, digest: string, subject: object }} args
 * @returns {string}
 */
export function reportBody({ delivery, digest, subject }) {
  const rest = reportText(subject);
  const content = sha256(Buffer.from(normalised(rest), "utf8"));
  return `${markerLine({ version: 1, delivery, part: "report", digest, content })}\n${rest}`;
}

const overLimit = (body) => Buffer.byteLength(body, "utf8") > BODY_LIMIT;

function readBoundary(boundary) {
  const ids = isObject(boundary) ? boundary : {};
  const { destination, owner, publisher } = ids;
  if (![destination, owner, publisher].every(positive)) {
    throw new TypeError("the destination boundary needs three positive integer ids");
  }
  return { destination, owner, publisher };
}

// The path a URL in an answer names, after the API's host, compared without
// case as GitHub compares repository names.
const namesRepo = (url, repo, tail = "") =>
  typeof url === "string" && url.toLowerCase().endsWith(`/repos/${repo}${tail}`.toLowerCase());

/**
 * The `destination` adapter `deliveryPublisher` takes, over `api.request`.
 * @param {{ api: { request: Function }, boundary: { destination: number, owner: number, publisher: number } }} options
 * @returns {{ check: Function, probe: Function, create: Function }}
 */
export function confidentialDestination(options) {
  const { api, boundary } = isObject(options) ? options : {};
  if (!isObject(api) || typeof api.request !== "function") {
    throw new TypeError("the destination needs an api with a request function");
  }
  const ids = readBoundary(boundary);
  const io = { request: api.request.bind(api), ids };
  return {
    check: () => guarded(() => check(io)),
    probe: (args) => guarded(() => probe(io, args)),
    create: async (args) => {
      try {
        return await create(io, args);
      } catch {
        return UNKNOWN;
      }
    },
  };
}

// One request; a throw or an answer in another shape is a failed read, and a
// 3xx, like any status but the one expected, is never followed.
async function send(io, method, path, body) {
  let answer;
  try {
    answer = await io.request(body === undefined ? { method, path } : { method, path, body });
  } catch {
    return null;
  }
  if (!isObject(answer) || !Number.isSafeInteger(answer.status)) return null;
  return answer;
}

async function read(io, path, status = 200) {
  const answer = await send(io, "GET", path);
  if (answer === null || answer.status !== status) unreadable();
  return answer;
}

// GitHub documents no read of a repository by id, so the id is found in the
// installation's complete listing, and its name read; a rename keeps the id.
async function nameOf(io) {
  const pages = await installationRepositories(io);
  const named = pages.filter((r) => r.id === io.ids.destination);
  if (named.length !== 1 || typeof named[0].full_name !== "string") unreadable();
  if (!FULL_NAME.test(named[0].full_name)) unreadable();
  return named[0].full_name;
}

/**
 * Every repository the installation's token reaches, every page read as the
 * destination's own reads take it. It throws on any failed or partial read.
 * @param {{ request: Function }} api
 * @returns {Promise<object[]>}
 */
export function installationRepositories(api) {
  if (!isObject(api) || typeof api.request !== "function") {
    throw new TypeError("the listing needs an api with a request function");
  }
  const io = { request: api.request.bind(api) };
  return guarded(() => everyPage(io, "/installation/repositories", (b) => b?.repositories));
}

async function repository(io, name) {
  const { body } = await read(io, `/repos/${name}`);
  if (!isObject(body) || !isObject(body.owner) || typeof body.full_name !== "string") unreadable();
  if (!FULL_NAME.test(body.full_name) || typeof body.default_branch !== "string") unreadable();
  return body;
}

const repoOf = async (io) => {
  const body = await repository(io, await nameOf(io));
  if (body.id !== io.ids.destination) unreadable();
  return body;
};

function nextPage(headers) {
  const link = isObject(headers) ? (headers.link ?? headers.Link) : undefined;
  if (link === undefined) return false;
  if (typeof link !== "string") unreadable();
  return /<[^>]*>;\s*rel="next"/.test(link);
}

// Every page of a listing, or a throw: a part of a listing is never read as all of it.
async function everyPage(io, path, itemsOf = (body) => body) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const { body, headers } = await read(io, `${path}${sep}per_page=${PER_PAGE}&page=${page}`);
    const listed = itemsOf(body);
    if (!Array.isArray(listed) || !listed.every(isObject)) unreadable();
    items.push(...listed);
    if (!nextPage(headers)) return items;
  }
}

const READERS = [
  async (io, repo) => {
    const listed = await everyPage(io, `/repos/${repo}/collaborators?affiliation=all`);
    if (!listed.every((c) => positive(c.id))) unreadable();
    // The owner is bound by the repository read, so a listing without it passes.
    return listed.every((c) => c.id === io.ids.owner);
  },
  async (io, repo) => (await everyPage(io, `/repos/${repo}/invitations`)).length === 0,
  async (io, repo) => (await everyPage(io, `/repos/${repo}/keys`)).length === 0,
  async (io, repo) => (await everyPage(io, `/repos/${repo}/hooks`)).length === 0,
  async (io, repo) => {
    const { body } = await read(io, `/repos/${repo}/actions/permissions`);
    if (!isObject(body) || typeof body.enabled !== "boolean") unreadable();
    return body.enabled === false;
  },
];

async function check(io) {
  const { destination, owner } = io.ids;
  const changed = { id: destination, boundary: "changed" };
  // The listing binds the name to the id, so a failed repository read still lets
  // the readers be read under it: a change seen there wins over the failure.
  let name = await nameOf(io);
  let failed = false;
  try {
    const repo = await repository(io, name);
    if (typeof repo.owner.type !== "string" || typeof repo.private !== "boolean") unreadable();
    const same =
      repo.id === destination &&
      repo.owner.id === owner &&
      repo.owner.type === "User" &&
      repo.visibility === "private" &&
      repo.private === true;
    if (!same) return changed;
    name = repo.full_name;
  } catch {
    failed = true;
  }
  for (const reader of READERS) {
    try {
      if (!(await reader(io, name))) return changed;
    } catch {
      failed = true;
    }
  }
  if (failed) unreadable();
  return { id: destination, boundary: "approved" };
}

// A record that cannot be read as this format is still a record: it answers as
// one of another version, which the transitions suspend as incompatible.
const otherVersion = (delivery, part, writer) => ({
  delivery,
  part,
  digest: null,
  version: 0,
  writer,
});

function markerOf(line) {
  if (!line.startsWith(MARKER_PREFIX) || !line.endsWith(MARKER_SUFFIX)) return null;
  let marker;
  try {
    marker = JSON.parse(line.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length));
  } catch {
    return null;
  }
  if (!isObject(marker) || problems(MARKER_SCHEMA, marker).length) return null;
  return markerLine(marker) === line ? marker : null;
}

const recordOf = (marker, writer) => ({
  delivery: marker.delivery,
  part: marker.part,
  digest: marker.digest,
  version: 1,
  writer,
});

// GitHub's attribution, not proof: no documented commit field names who made
// it, so the account GitHub links as author and committer, with a valid
// signature, is taken as the writer and checked live at qualification. An
// email alone links any commit to an account, so it is never enough.
function commitWriter(commits, publisher) {
  if (commits.length !== 1) return "unknown";
  const { author, committer, commit } = commits[0];
  const ids = [author, committer].map((u) => (isObject(u) && positive(u.id) ? u.id : null));
  if (ids.some((id) => id !== null && id !== publisher)) return "other";
  const signed = commit?.verification?.verified === true && commit.verification.reason === "valid";
  return ids.every((id) => id === publisher) && signed ? "publisher" : "unknown";
}

// The pairs of `result` and `completion` an entry may hold: any other is not an entry.
function resultFits({ result, completion }) {
  const has = completion !== undefined;
  if (result.state === "clean" || result.state === "report-expected") {
    return has && completion.state === "completed";
  }
  if (result.reason === "run-not-completed") return has && completion.state !== "completed";
  return !has;
}

const factsFit = ({ run, usage }) =>
  positive(run.attempt) &&
  (usage.state === "unknown" || (Number.isSafeInteger(usage.tokens) && usage.tokens >= 0));

function entryFile(bytes, delivery, writer) {
  let file;
  try {
    file = JSON.parse(bytes.toString("utf8"));
  } catch {
    return otherVersion(delivery, "execution", writer);
  }
  const fits =
    isObject(file) &&
    !problems(ENTRY_SCHEMA, file).length &&
    positive(file.entry.source) &&
    (file.entry.mode === "pr") === Object.hasOwn(file.entry, "base") &&
    resultFits(file.entry) &&
    factsFit(file.entry) &&
    file.marker.part === "execution" &&
    serialise(file).equals(bytes) &&
    file.marker.content === sha256(serialise(file.entry));
  return fits ? recordOf(file.marker, writer) : otherVersion(delivery, "execution", writer);
}

async function probeEntry(io, delivery) {
  const repo = (await repoOf(io)).full_name;
  const path = entryPath(delivery);
  const answer = await send(io, "GET", `/repos/${repo}/contents/${path}`);
  if (answer === null) unreadable();
  if (answer.status === 404) return { found: "none" };
  if (answer.status !== 200) unreadable();
  const file = answer.body;
  const fits =
    isObject(file) &&
    file.type === "file" &&
    file.path === path &&
    file.encoding === "base64" &&
    typeof file.content === "string" &&
    namesRepo(file.url?.split("?")[0], repo, `/contents/${path}`);
  if (!fits) unreadable();
  const commits = await everyPage(io, `/repos/${repo}/commits?path=${path}`);
  if (commits.length === 0) unreadable();
  const writer = commitWriter(commits, io.ids.publisher);
  return {
    found: "one",
    record: entryFile(Buffer.from(file.content, "base64"), delivery, writer),
  };
}

const firstLine = (body) => body.split("\n", 1)[0].replace(/\r$/, "");

// A line that starts like a marker but does not parse may still be this
// delivery's report, changed, so it counts when it names the delivery.
function claims(line, delivery) {
  if (!line.startsWith(MARKER_PREFIX)) return false;
  const marker = markerOf(line);
  return marker === null ? line.includes(delivery) : marker.delivery === delivery;
}

function issueRecord(issue, delivery, publisher) {
  const user = issue.user;
  const writer = !isObject(user) ? "unknown" : user.id === publisher ? "publisher" : "other";
  const line = firstLine(issue.body);
  const marker = markerOf(line);
  if (marker === null || issue.title !== REPORT_TITLE)
    return otherVersion(delivery, "report", writer);
  const rest = issue.body.slice(issue.body.indexOf("\n") + 1);
  const content = sha256(Buffer.from(normalised(rest), "utf8"));
  if (!issue.body.includes("\n") || marker.content !== content) {
    return otherVersion(delivery, "report", writer);
  }
  return recordOf(marker, writer);
}

async function probeReport(io, delivery) {
  const repo = (await repoOf(io)).full_name;
  const listed = await everyPage(io, `/repos/${repo}/issues?state=all&sort=created&direction=asc`);
  const marked = new Map();
  for (const issue of listed) {
    if (!positive(issue.number) || !namesRepo(issue.repository_url, repo)) unreadable();
    if (!(issue.body === null || typeof issue.body === "string")) unreadable();
    if (!(issue.user === null || isObject(issue.user)) || typeof issue.title !== "string") {
      unreadable();
    }
    if (Object.hasOwn(issue, "pull_request")) continue;
    if (issue.body !== null && claims(firstLine(issue.body), delivery)) {
      marked.set(issue.number, issue);
    }
  }
  if (marked.size === 0) return { found: "none" };
  if (marked.size > 1) return { found: "many" };
  const [issue] = marked.values();
  return { found: "one", record: issueRecord(issue, delivery, io.ids.publisher) };
}

async function probe(io, args) {
  const { delivery, part } = isObject(args) ? args : {};
  if (typeof delivery !== "string" || !HEX64.test(delivery)) unreadable();
  if (part === "execution") return probeEntry(io, delivery);
  if (part === "report") return probeReport(io, delivery);
  return unreadable();
}

const REFUSED = Object.freeze({ outcome: "refused" });
const CREATED = Object.freeze({ outcome: "created" });
const UNKNOWN = Object.freeze({ outcome: "unknown" });

function planned(args) {
  if (!isObject(args)) return null;
  const { delivery, part, digest, subject, execution, facts } = args;
  if (typeof delivery !== "string" || !HEX64.test(delivery)) return null;
  try {
    if (typeof digest !== "string" || deliveryDigest(facts, subject).sha256 !== digest) return null;
    if (!deliveryParts(subject).includes(part)) return null;
    if (part === "execution") {
      return { part, bytes: executionEntry({ delivery, digest, execution, facts, subject }) };
    }
    const body = reportBody({ delivery, digest, subject });
    return overLimit(body) ? null : { part, body };
  } catch {
    return null;
  }
}

async function create(io, args) {
  const plan = planned(args);
  if (plan === null) return REFUSED;
  let repo;
  // A failed read before the write sends nothing, so the part may be created later.
  try {
    repo = await repoOf(io);
  } catch {
    return REFUSED;
  }
  // The read already holds who may see the write, so a change since `check()`
  // to the owner or visibility is refused at no cost; readers are not reread.
  const kept =
    repo.owner.id === io.ids.owner && repo.private === true && repo.visibility === "private";
  if (!kept) return REFUSED;
  return plan.part === "execution"
    ? createEntry(io, repo.full_name, args.delivery, plan.bytes)
    : createIssue(io, repo.full_name, plan.body);
}

async function createEntry(io, repo, delivery, bytes) {
  const path = entryPath(delivery);
  const answer = await send(io, "PUT", `/repos/${repo}/contents/${path}`, {
    message: ENTRY_MESSAGE,
    content: bytes.toString("base64"),
  });
  if (answer === null) return UNKNOWN;
  if (CONTENTS_REFUSED.includes(answer.status)) return REFUSED;
  const { body } = answer;
  const fits =
    answer.status === CONTENTS_CREATED &&
    isObject(body) &&
    isObject(body.content) &&
    body.content.path === path &&
    namesRepo(body.content.url?.split("?")[0], repo, `/contents/${path}`) &&
    isObject(body.commit);
  return fits ? CREATED : UNKNOWN;
}

async function createIssue(io, repo, text) {
  const answer = await send(io, "POST", `/repos/${repo}/issues`, {
    title: REPORT_TITLE,
    body: text,
  });
  if (answer === null) return UNKNOWN;
  if (ISSUE_REFUSED.includes(answer.status)) return REFUSED;
  const { body } = answer;
  const fits =
    answer.status === ISSUE_CREATED &&
    isObject(body) &&
    positive(body.number) &&
    namesRepo(body.repository_url, repo) &&
    typeof body.body === "string" &&
    firstLine(body.body) === firstLine(text);
  return fits ? CREATED : UNKNOWN;
}
