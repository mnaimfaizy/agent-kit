// What the audit payload suites share: the security-advisory report fixtures,
// read as they are; copies changed in memory only; synthetic envelopes; and
// the check that a refusal carries nothing from its input.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { auditEnvelope, auditPayload } from "../cli/src/security/audit-payload.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURES = join(ROOT, "scripts/fixtures/security-advisory");

export const HEAD = "1".repeat(40);
export const BASE = "2".repeat(40);
export const SOURCE = { id: 4242, repository: "owner/repo" };

export const fixture = (name) => readFileSync(join(FIXTURES, `${name}.md`), "utf8");
export const record = (name) => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), "utf8"));

/** `text` with the one occurrence of `from` replaced; a second occurrence fails the test. */
export function change(text, from, to) {
  const at = text.indexOf(from);
  assert.ok(at !== -1 && text.indexOf(from, at + 1) === -1, `exactly one ${JSON.stringify(from)}`);
  return text.slice(0, at) + to + text.slice(at + from.length);
}

// The marker is added to a copy, never removed from it, as the fixture README
// allows: every copy stays a complete report apart from its one change.
export const marker = (name) => `MARKER-${name}-report`;
export function plant(text, name) {
  if (/^- \*\*Evidence:\*\* .*$/m.test(text)) {
    return text.replace(/^(- \*\*Evidence:\*\* .*)$/gm, `$1 ${marker(name)}`);
  }
  return text.replace("### Notes\n", `### Notes\n\n${marker(name)}\n`);
}

export const bytesOf = (input) => (typeof input === "string" ? Buffer.from(input, "utf8") : input);

/** The fields of a synthetic `completed` envelope for `bytes`. */
export function envelopeFields(bytes, { mode = "full", format = "markdown", ...rest } = {}) {
  return {
    version: 1,
    source: SOURCE,
    mode,
    head: HEAD,
    ...(mode === "pr" ? { base: BASE } : {}),
    completion: { state: "completed" },
    input: {
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      format,
    },
    ...rest,
  };
}

/** The result for `input` under a matching synthetic `completed` envelope. */
export function read(input, options) {
  const bytes = bytesOf(input);
  return auditPayload(auditEnvelope(envelopeFields(bytes, options)), bytes);
}

export const modeOf = (text) => (/^- \*\*Mode:\*\* pr$/m.test(text) ? "pr" : "full");

/** The payload of a report copy that must be valid. */
export function valid(text, options = {}) {
  const got = read(text, { mode: modeOf(text), ...options });
  assert.equal(got.ok, true, JSON.stringify(got));
  return got.payload;
}

const SEVERITY = /\b(?:critical|high|medium|low|none)\b/i;

/**
 * Asserts `got` is exactly the refusal named, and that it carries no marker,
 * finding title, count or severity from `input`.
 */
export function assertRefused(got, part, reason, input = "", name = "") {
  assert.deepEqual(got, { ok: false, part, reason });
  const said = JSON.stringify(got);
  const text = typeof input === "string" ? input : Buffer.from(input).toString("latin1");
  if (name) assert.ok(!said.includes(marker(name)), "no marker");
  assert.ok(!said.includes("MARKER-"), "no marker");
  for (const [, title] of text.matchAll(/^### F[0-9]+ [—-] (.+)$/gm)) {
    assert.ok(!said.includes(title), "no finding title");
  }
  assert.ok(!/[0-9]/.test(said), "no count");
  assert.ok(!SEVERITY.test(said), "no severity");
}
