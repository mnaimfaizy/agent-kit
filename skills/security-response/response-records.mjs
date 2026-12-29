// The Response record format: settings, the record's marker and body, and
// table C's checks through C4, with the reads every script shares. The skill
// runs it only through response-source.mjs, and it has met only a fake API.
// The rules are in docs/design/response-records.md.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Copied from cli/src/security/confidential-destination.mjs, since the skill is
// installed without the CLI; a suite holds each copy equal to its original.
export const MARKER_PREFIX = "<!-- agent-kit-delivery ";
export const MARKER_SUFFIX = " -->";
export const REPORT_TITLE = "Confidential security audit report";
export const BODY_LIMIT = 65536;
export const PER_PAGE = 100;

export const RECORD_PREFIX = "<!-- agent-kit-response ";
export const RECORD_SUFFIX = " -->";
export const RULE_VERSION = 1;

export const SCHEMA = JSON.parse(
  readFileSync(new URL("./response-record.schema.json", import.meta.url), "utf8"),
);

export const HEX40 = /^[0-9a-f]{40}$/;
export const HEX64 = /^[0-9a-f]{64}$/;
export const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
export const positive = (v) => Number.isSafeInteger(v) && v >= 1;
export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
export const own = (object, key) => Object.hasOwn(object, key);

// Every failure leaves through these, with a fixed message and no cause, so no
// value from an answer, a record or the settings travels in an error.
export class Unreadable extends Error {
  constructor() {
    super("the Reporting destination could not be read");
  }
}
export const unreadable = () => {
  throw new Unreadable();
};
export async function guarded(fn) {
  try {
    return await fn();
  } catch {
    throw new Unreadable();
  }
}

// UTF-8 byte order is code-point order, as `serialise` in the CLI sorts keys.
const byCodePoint = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** The canonical JSON the CLI's `serialise` writes, as a string. */
export function canonical(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    const keys = Object.keys(value).sort(byCodePoint);
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  }
  throw new TypeError("a record holds only JSON values");
}

// U+2028 and U+2029 end a line for some readers, so they are shown as escapes too.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/gu;
const HIDDEN_ONE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/u;
export const shown = (text) =>
  text.replace(HIDDEN, (c) => `\\u${c.codePointAt(0).toString(16).padStart(4, "0")}`);

// A fence longer than any backtick run in the text cannot be closed by it, so
// nothing in it is read as Markdown.
export function fenced(value) {
  const text = shown(String(value));
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return text === "" ? `${fence}\n${fence}` : `${fence}\n${text}\n${fence}`;
}

export const field = (label, value) => `**${label}**\n\n${fenced(value)}`;

/** The body after the first line as `content` is taken over it. */
export const normalised = (rest) => rest.replace(/\r\n?/g, "\n").replace(/\s+$/u, "");

export const firstLine = (body) => body.split("\n", 1)[0].replace(/\r$/, "");

/** The text after the first line, or null for a body of one line. */
export const restOf = (body) => {
  const at = body.indexOf("\n");
  return at === -1 ? null : body.slice(at + 1);
};

const isFence = (line) => line.length >= 3 && [...line].every((c) => c === "`");

/**
 * The blocks of a body as `field` and headings write them, joined by blank
 * lines: `{ heading }`, `{ label, value }`, `{ value }` for a bare fence, or
 * `{ text }`. It reads line by line, with no pattern that can backtrack, and
 * answers null for text it cannot split. A caller writes the blocks again and
 * compares, so only a body in the exact written form is read.
 * @param {string} text
 * @returns {object[] | null}
 */
export function blocksOf(text) {
  const lines = text.split("\n");
  const blocks = [];
  const fence = (at) => {
    if (at >= lines.length || !isFence(lines[at])) return null;
    for (let end = at + 1; end < lines.length; end += 1) {
      if (lines[end] === lines[at]) return { value: lines.slice(at + 1, end).join("\n"), end };
    }
    return null;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("## ")) {
      blocks.push({ heading: line.slice(3) });
      i += 1;
    } else if (line.length > 4 && line.startsWith("**") && line.endsWith("**")) {
      if (lines[i + 1] !== "") return null;
      const read = fence(i + 2);
      if (read === null) return null;
      blocks.push({ label: line.slice(2, -2), value: read.value });
      i = read.end + 1;
    } else if (isFence(line)) {
      const read = fence(i);
      if (read === null) return null;
      blocks.push({ value: read.value });
      i = read.end + 1;
    } else {
      blocks.push({ text: line });
      i += 1;
    }
    if (i < lines.length) {
      if (lines[i] !== "" || i + 1 === lines.length) return null;
      i += 1;
    }
  }
  return blocks;
}

// The subset of JSON Schema the committed schema uses; any other keyword fails,
// so a schema change this cannot read is never read as a pass.
const KNOWN = new Set([
  "$schema",
  "title",
  "description",
  "type",
  "enum",
  "pattern",
  "maxLength",
  "minimum",
  "maximum",
  "required",
  "additionalProperties",
  "properties",
  "items",
  "minItems",
  "anyOf",
]);
const TYPES = {
  object: isObject,
  array: Array.isArray,
  string: (v) => typeof v === "string",
  integer: Number.isSafeInteger,
  null: (v) => v === null,
};

/** Whether `value` passes `schema`, read as the subset above. */
export function fits(schema, value) {
  if (!isObject(schema) || Object.keys(schema).some((k) => !KNOWN.has(k))) return false;
  if (own(schema, "type") && !(own(TYPES, schema.type) && TYPES[schema.type](value))) return false;
  if (own(schema, "enum") && !schema.enum.some((v) => v === value)) return false;
  if (own(schema, "anyOf") && !schema.anyOf.some((s) => fits(s, value))) return false;
  if (typeof value === "string") {
    if (own(schema, "pattern") && !new RegExp(schema.pattern, "u").test(value)) return false;
    if (own(schema, "maxLength") && [...value].length > schema.maxLength) return false;
  }
  if (typeof value === "number") {
    if (own(schema, "minimum") && value < schema.minimum) return false;
    if (own(schema, "maximum") && value > schema.maximum) return false;
  }
  if (Array.isArray(value)) {
    if (own(schema, "minItems") && value.length < schema.minItems) return false;
    if (own(schema, "items") && !value.every((v) => fits(schema.items, v))) return false;
  }
  if (isObject(value)) {
    const props = schema.properties ?? {};
    if ((schema.required ?? []).some((k) => !own(value, k))) return false;
    for (const key of Object.keys(value)) {
      if (own(props, key)) {
        if (!fits(props[key], value[key])) return false;
      } else if (schema.additionalProperties === false) return false;
    }
  }
  return true;
}

const SETTING_KEYS = ["destination", "owner", "source", "publisher", "operators"];
const badSettings = () => {
  throw new TypeError("the settings are not ones the response scripts take");
};

/**
 * A frozen copy of `settings`, or a TypeError that names no value.
 * @param {object} settings
 * @returns {{ destination: number, owner: number, source: number, publisher: number, operators: { account: number, from: number }[] }}
 */
export function readSettings(settings) {
  if (!isObject(settings) || Object.getPrototypeOf(settings) !== Object.prototype) badSettings();
  const keys = Object.keys(settings);
  if (keys.length !== SETTING_KEYS.length || !SETTING_KEYS.every((k) => own(settings, k))) {
    badSettings();
  }
  const { destination, owner, source, publisher, operators } = settings;
  if (![destination, owner, source, publisher].every(positive)) badSettings();
  if (!Array.isArray(operators)) badSettings();
  const seen = new Set();
  const list = operators.map((op) => {
    if (!isObject(op) || Object.keys(op).length !== 2 || !own(op, "account") || !own(op, "from")) {
      badSettings();
    }
    if (!positive(op.account) || !Number.isSafeInteger(op.from) || op.from < 0) badSettings();
    if (seen.has(op.account)) badSettings();
    seen.add(op.account);
    return Object.freeze({ account: op.account, from: op.from });
  });
  return Object.freeze({
    destination,
    owner,
    source,
    publisher,
    operators: Object.freeze(list),
  });
}

// A value a person reads in one fence: no character that `shown` would change,
// so the body read back gives the same value; a line value holds no line feed.
const text = (v) => typeof v === "string" && !HIDDEN_ONE.test(v);
const line = (v) => text(v) && v !== "" && !v.includes("\n") && v.trim() === v;
const oneOf = (list) => (v) => list.includes(v);
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const date = (v) => {
  const m = typeof v === "string" ? DATE.exec(v) : null;
  if (m === null) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === v;
};
const TAG = /^[A-Za-z0-9][A-Za-z0-9._/+-]{0,199}$/;
const REF = /^[A-Za-z0-9][A-Za-z0-9._/:#-]{0,199}$/;
const matches = (pattern) => (v) => typeof v === "string" && pattern.test(v);

export const OUTCOMES = ["confirmed", "rejected", "duplicate", "below-floor"];
export const SEVERITIES = ["critical", "high", "medium", "low"];
export const DISPOSITIONS = ["rejected", "duplicate", "accepted-risk", "fixed", "released"];

const RATIONALE = ["Rationale", "rationale", text];

// Each kind's fields, in body order: label, key, check, and when it is present.
export const KINDS = Object.freeze({
  evidence: [
    ["Outcome", "outcome", oneOf(OUTCOMES)],
    ["Of", "of", (v) => matches(KEBAB)(v) && v.length <= 200, (vs) => vs.outcome === "duplicate"],
    RATIONALE,
  ],
  severity: [["Severity", "severity", oneOf(SEVERITIES)], RATIONALE],
  "accepted-risk": [
    ["Reason", "reason", (v) => text(v) && v.trim() !== ""],
    ["Review or expiry", "review", (v) => text(v) && v.trim() !== ""],
  ],
  fixed: [["Checked", "checked", (v) => text(v) && v.trim() !== ""], RATIONALE],
  close: [["Disposition", "disposition", oneOf(DISPOSITIONS)], RATIONALE],
  "fork-pr": [["Pull request", "ref", (v) => line(v) && REF.test(v)], RATIONALE],
  "fix-commit": [["Commit", "commit", matches(HEX40)], RATIONALE],
  release: [["Tag", "tag", (v) => line(v) && TAG.test(v)], RATIONALE],
  "cve-request": [["Date", "date", date], RATIONALE],
});

const present = (spec, values) => spec.length < 4 || spec[3](values);

function readValues(kind, values) {
  if (!own(KINDS, kind) || !isObject(values)) return null;
  const specs = KINDS[kind].filter((s) => present(s, values));
  const keys = Object.keys(values);
  if (keys.length !== specs.length || !specs.every(([, key]) => own(values, key))) return null;
  return specs.every(([, key, check]) => check(values[key])) ? specs : null;
}

const bodyText = (specs, values) =>
  specs.map(([label, key]) => field(label, values[key])).join("\n\n");

export const recordId = ({ kind, scope, replaces, content }) =>
  sha256(canonical({ kind, scope, replaces, content }));

const markerLine = (marker) => `${RECORD_PREFIX}${canonical(marker)}${RECORD_SUFFIX}`;

const occurrenceOrder = (a, b) =>
  a.delivery < b.delivery ? -1 : a.delivery > b.delivery ? 1 : a.finding - b.finding;

// What the schema cannot state about a marker: occurrences in order, once each.
function inOrder(occurrences) {
  return occurrences.every((o, i) => i === 0 || occurrenceOrder(occurrences[i - 1], o) < 0);
}

/**
 * A record's body for `{ kind, scope, replaces, values }`: the marker line,
 * then each of the kind's fields fenced. A TypeError that names no value for
 * anything else.
 * @param {object} record
 * @returns {string}
 */
export function recordBody(record) {
  const bad = () => {
    throw new TypeError("the record is not one the response scripts write");
  };
  if (!isObject(record)) bad();
  const keys = Object.keys(record);
  const wanted = ["kind", "scope", "replaces", "values"];
  if (keys.length !== wanted.length || !wanted.every((k) => own(record, k))) bad();
  const { kind, scope, replaces, values } = record;
  const specs = readValues(kind, values);
  if (specs === null) bad();
  const rest = bodyText(specs, values);
  const content = sha256(normalised(rest));
  let copy;
  try {
    copy = JSON.parse(canonical({ kind, scope, replaces, content }));
  } catch {
    bad();
  }
  const marker = { version: 1, id: recordId(copy), ...copy };
  if (!fits(SCHEMA, marker) || !inOrder(marker.scope.occurrences)) bad();
  const body = `${markerLine(marker)}\n${rest}`;
  if (Buffer.byteLength(body, "utf8") > BODY_LIMIT) bad();
  return body;
}

/** Whether a comment's body starts as a Response record does. */
export const claimsRecord = (body) => typeof body === "string" && body.startsWith(RECORD_PREFIX);

/**
 * The marker and values of a record's body, or null where the marker line does
 * not parse, is not its canonical form, fails the schema, or the body is not in
 * the form `recordBody` writes for its kind: table C, row C1.
 * @param {string} body
 * @returns {{ marker: object, values: object, rest: string } | null}
 */
export function readRecord(body) {
  if (!claimsRecord(body)) return null;
  const line = firstLine(body);
  if (!line.endsWith(RECORD_SUFFIX)) return null;
  let marker;
  try {
    marker = JSON.parse(line.slice(RECORD_PREFIX.length, -RECORD_SUFFIX.length));
  } catch {
    return null;
  }
  if (!fits(SCHEMA, marker) || !inOrder(marker.scope.occurrences)) return null;
  if (markerLine(marker) !== line) return null;
  const rest = restOf(body);
  if (rest === null) return null;
  const blocks = blocksOf(normalised(rest));
  if (blocks === null || !blocks.every((b) => own(b, "label"))) return null;
  const values = Object.create(null);
  const specs = KINDS[marker.kind];
  for (const block of blocks) {
    const spec = specs.find(([label]) => label === block.label);
    if (spec === undefined || own(values, spec[1])) return null;
    values[spec[1]] = block.value;
  }
  const plain = { ...values };
  const read = readValues(marker.kind, plain);
  if (read === null || bodyText(read, plain) !== normalised(rest)) return null;
  return { marker, values: plain, rest };
}

const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** Milliseconds for a timestamp GitHub writes, or a throw. */
export function timeOf(stamp) {
  if (typeof stamp !== "string" || !STAMP.test(stamp)) unreadable();
  const ms = Date.parse(stamp);
  if (!Number.isSafeInteger(ms)) unreadable();
  return ms;
}

/**
 * Table C, rows C1 to C4, for one comment as `readDestination` gives it:
 * `{ result, record }`, with `result` null when it passes all four.
 * @param {{ author: number | null, created: number, updated: number, body: string }} comment
 * @param {ReturnType<typeof readSettings>} settings
 */
export function checkThroughC4(comment, settings) {
  const record = readRecord(comment.body);
  if (record === null) return { result: "malformed", record: null };
  const { author } = comment;
  const operator = settings.operators.find((op) => op.account === author);
  if (!positive(author) || operator === undefined || author === settings.publisher) {
    return { result: "not-approved-account", record };
  }
  if (operator.from > comment.created) return { result: "not-yet-approved", record };
  const { marker } = record;
  const edited =
    sha256(normalised(record.rest)) !== marker.content ||
    recordId(marker) !== marker.id ||
    comment.updated !== comment.created;
  return edited ? { result: "edited", record } : { result: null, record };
}

// One request; a throw or an answer in another shape is a failed read, and a
// 3xx, like any status but the one expected, is never followed.
export async function send(request, method, path, body) {
  let answer;
  try {
    answer = await request(body === undefined ? { method, path } : { method, path, body });
  } catch {
    return null;
  }
  if (!isObject(answer) || !Number.isSafeInteger(answer.status)) return null;
  return answer;
}

export async function read(request, path, status = 200) {
  const answer = await send(request, "GET", path);
  if (answer === null || answer.status !== status) unreadable();
  return answer;
}

function nextPage(headers) {
  const link = isObject(headers) ? (headers.link ?? headers.Link) : undefined;
  if (link === undefined) return false;
  if (typeof link !== "string") unreadable();
  return /<[^>]*>;\s*rel="next"/.test(link);
}

// Every page of a listing, or a throw: a part of a listing is never read as all of it.
export async function everyPage(request, path) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const sep = path.includes("?") ? "&" : "?";
    const { body, headers } = await read(request, `${path}${sep}per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(body) || !body.every(isObject)) unreadable();
    items.push(...body);
    if (!nextPage(headers)) return items;
  }
}

/** The `api.request` of `api`, bound, or a TypeError that names no value. */
export function requestOf(api) {
  if (!isObject(api) || typeof api.request !== "function") {
    throw new TypeError("the scripts need an api with a request function");
  }
  return api.request.bind(api);
}
