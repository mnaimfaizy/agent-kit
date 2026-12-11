// The detector: file text, rules and ledger in, flagged comments out. Pure: it
// reads no file and knows nothing about the repository it runs in.

import { createHash } from "node:crypto";

import { readComments } from "./comments.mjs";

/** A comment's identity in the ledger: its text with all spacing ignored. */
export function fingerprint(text) {
  return createHash("sha256").update(String(text).replace(/\s+/g, "")).digest("hex").slice(0, 16);
}

const URLS = /\b[a-z][a-z+.-]*:\/\/\S+/gi;
const REFERENCE = /\bspecs?\s+#\d+\b|\bADR[\s-]?\d+\b|(?<!&)#[1-9]\d{0,5}(?![0-9A-Za-z])/gi;
const ALLOWED_HEADER_LINE = /^See ADR[ -]?\d+\.?$/i;
// After a form of be or get, the third phrase states a purpose, not history.
const HISTORY =
  /\b(?:previously|formerly|no\s+longer|(?<!\b(?:is|are|be|being|get|gets)\s+)used\s+to)\b/gi;
const DIVIDER = /^(?:-{3,}|={3,}|~{3,}|_{4,}|\*{4,}|#{4,}|\/{4,}|[─━═]{2,})(?=\s|$|[-=─━═*#/])/;

/** The comment as one string, and the file line of any offset in it. */
function joined(lines) {
  const text = lines.map((line) => line.text).join("\n");
  const lineAt = (offset) => lines[text.slice(0, offset).split("\n").length - 1].line;
  return { text, lineAt };
}

function matches(lines, pattern) {
  const { text, lineAt } = joined(lines);
  return [...text.matchAll(pattern)]
    .filter((match) => match[0] !== "")
    .map((match) => {
      const first = lineAt(match.index);
      const last = lineAt(match.index + match[0].length - 1);
      return {
        lines: Array.from({ length: last - first + 1 }, (_, i) => first + i),
        match: match[0].replace(/\s+/g, " "),
      };
    });
}

const SMALL_WORDS = new Set(["a", "an", "the", "of"]);

const words = (text) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((word) => (word.length > 3 ? word.replace(/s$/, "") : word));

function restates(comment) {
  if (comment.length !== 1 || !comment.nextCode || comment.scope === "header") return false;
  const said = words(comment.text).filter((word) => !SMALL_WORDS.has(word));
  const names = new Set(words(comment.nextCode));
  return said.length > 0 && said.every((word) => names.has(word));
}

const BUILTIN = {
  references(comment) {
    let allowed = comment.scope === "header";
    const lines = comment.lines.map((line) => {
      if (allowed && ALLOWED_HEADER_LINE.test(line.text)) {
        allowed = false;
        return { ...line, text: "" };
      }
      return { ...line, text: line.text.replace(URLS, " ") };
    });
    return matches(lines, REFERENCE).map((hit) => ({
      ...hit,
      message: `comment cites ${hit.match}; say the reason instead`,
    }));
  },
  history(comment) {
    return matches(comment.lines, HISTORY).map((hit) => ({
      ...hit,
      message: `comment narrates history ("${hit.match}"); describe the code as it is`,
    }));
  },
  "header-length"(comment, { max_lines }) {
    if (comment.scope !== "header" || comment.length <= max_lines) return [];
    return [
      {
        lines: comment.lines.map((line) => line.line),
        match: "",
        message: `file header is ${comment.length} lines; the cap is ${max_lines}`,
      },
    ];
  },
  divider(comment) {
    return comment.lines
      .filter((line) => DIVIDER.test(line.text))
      .map((line) => ({ lines: [line.line], match: line.text, message: "divider comment" }));
  },
  "restates-name"(comment) {
    if (!restates(comment)) return [];
    return [
      {
        lines: [comment.start],
        match: comment.text,
        message: "comment may only restate the names on the next line",
        candidate: true,
      },
    ];
  },
};

const ledgered = (ledger, path, print) =>
  ledger.some((entry) => entry.path === path && entry.fingerprint === print);

/**
 * @param {string} path repository-relative, with forward slashes
 * @param {string} text the file's content
 * @param {import("./config.mjs").Rules} rules
 * @param {{path: string, fingerprint: string}[]} [ledger]
 * @returns {{rule: string, severity: "fail"|"warn", candidate: boolean, path: string,
 *   start: number, line: number, lines: number[], match: string, message: string,
 *   fingerprint: string}[]} in line order; `start` is the comment's first line and
 *   `lines` are the file lines the hit covers
 */
export function detect(path, text, rules, ledger = []) {
  const flags = [];
  for (const comment of readComments(path, text)) {
    const print = fingerprint(comment.text);
    if (ledgered(ledger, path, print)) continue;
    const add = (rule, severity, hit) =>
      flags.push({
        rule,
        severity,
        candidate: false,
        path,
        start: comment.start,
        line: hit.lines[0],
        fingerprint: print,
        ...hit,
      });

    for (const [name, check] of Object.entries(BUILTIN)) {
      const settings = rules.builtin[name];
      if (settings.severity === "off") continue;
      for (const hit of check(comment, settings)) add(name, settings.severity, hit);
    }
    for (const rule of rules.custom) {
      if (rule.severity === "off") continue;
      if (rule.scope !== "any" && rule.scope !== comment.scope) continue;
      for (const hit of matches(comment.lines, rule.regex))
        add(rule.name, rule.severity, { ...hit, message: rule.message });
    }
  }
  return flags.sort((a, b) => a.line - b.line);
}

/** One hit as a line of output. */
export function describeHit(hit) {
  const kind = hit.candidate ? " (candidate)" : "";
  return `${hit.path}:${hit.line}: ${hit.severity} [${hit.rule}] ${hit.message}${kind} {${hit.fingerprint}}`;
}

const LABEL = /^(?:(?:TODO|FIXME|HACK|XXX)\b:?|(?:[A-Z]{3,}|[A-Z][a-z]+):(?=\s))/;

/**
 * Frequent comment openings that no rule covers, such as a repeated `HACK:`.
 * For a person to read; nothing writes them into a config.
 *
 * @param {{path: string, text: string}[]} files
 * @returns {{pattern: string, count: number, example: {path: string, line: number}}[]}
 */
export function suggestRules(files, rules, ledger = [], { minimum = 3 } = {}) {
  const seen = new Map();
  for (const { path, text } of files) {
    const flagged = new Set(detect(path, text, rules, ledger).map((flag) => flag.fingerprint));
    for (const comment of readComments(path, text)) {
      const print = fingerprint(comment.text);
      if (flagged.has(print) || ledgered(ledger, path, print)) continue;
      const pattern = LABEL.exec(comment.text)?.[0];
      if (!pattern) continue;
      const entry = seen.get(pattern) ?? {
        pattern,
        count: 0,
        example: { path, line: comment.start },
      };
      entry.count += 1;
      seen.set(pattern, entry);
    }
  }
  return [...seen.values()]
    .filter((entry) => entry.count >= minimum)
    .sort((a, b) => b.count - a.count || a.pattern.localeCompare(b.pattern));
}
