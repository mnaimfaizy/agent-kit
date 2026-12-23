// Reads a structured report (audit-structured.schema.json) into the same
// `report` part the Markdown adapter gives for the same content. Its schema is
// versioned, so an unknown key at any level is refused, never kept.

import { readFileSync } from "node:fs";

import { problems } from "../harness/custom/schema.mjs";
import { DEEP, conceptId } from "./audit-report.mjs";

const SCHEMA = JSON.parse(
  readFileSync(new URL("../../audit-structured.schema.json", import.meta.url), "utf8"),
);

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

// JSON.parse keeps the last of two equal keys, and other readers keep the
// first or refuse, so a kept input would mean different things to each. Run
// on text that already parsed; keys compare after unescaping.
function hasDuplicateKey(text) {
  const keys = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      const top = keys.at(-1);
      if (expectKey && top) {
        const key = JSON.parse(text.slice(i, end + 1));
        if (top.has(key)) return true;
        top.add(key);
        expectKey = false;
      }
      i = end;
    } else if (c === "{") {
      keys.push(new Set());
      expectKey = true;
    } else if (c === "[") {
      keys.push(null);
    } else if (c === "}" || c === "]") {
      keys.pop();
    } else if (c === ",") {
      expectKey = keys.at(-1) instanceof Set;
    }
  }
  return false;
}

// A Markdown report decodes to well-formed text only, so a lone surrogate here
// could stand for no Markdown report.
function wellFormed(value) {
  if (typeof value === "string") return value.isWellFormed();
  if (typeof value !== "object" || value === null) return true;
  return Object.entries(value).every(([k, v]) => k.isWellFormed() && wellFormed(v));
}

/**
 * The `report` part, or the reason the bytes are refused: `unknown-version`,
 * `unsupported-mode`, `malformed` or `contradictory` (only a full report that
 * says whether a finding was introduced; the caller compares the rest).
 * @param {Uint8Array} bytes
 * @returns {{ report: object } | { reason: string }}
 */
export function readStructuredReport(bytes) {
  let text;
  let doc;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    doc = JSON.parse(text);
  } catch {
    return { reason: "malformed" };
  }
  if (!isObject(doc)) return { reason: "malformed" };
  if (doc.version !== 1) return { reason: "unknown-version" };
  if (isObject(doc.header) && typeof doc.header.mode === "string" && DEEP.test(doc.header.mode)) {
    return { reason: "unsupported-mode" };
  }
  // The schema first: it walks no deeper than itself, so the walk below meets
  // only its known shape, however deep the input nests.
  if (problems(SCHEMA, doc).length || hasDuplicateKey(text) || !wellFormed(doc)) {
    return { reason: "malformed" };
  }
  const { header, findings, notes } = doc;
  const count = header.finding_count;
  if (!Number.isSafeInteger(count) || count < 0) return { reason: "malformed" };
  const pr = header.mode === "pr";
  if (findings.some((f) => Object.hasOwn(f, "introduced") !== pr)) {
    return { reason: pr ? "malformed" : "contradictory" };
  }
  return {
    report: {
      header: { ...header, other: [] },
      findings: findings.map((f) => ({ ...f, concept_id: conceptId(f.concept_id), other: [] })),
      notes,
    },
  };
}
