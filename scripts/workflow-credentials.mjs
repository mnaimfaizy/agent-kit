// Where a workflow's text places credentials: the words of rule 5 of the
// inventory suite (scripts/cli-install-sites.static.test.mjs), kept apart so
// that other job rules use the same reading. They read text only: a value the
// runner builds at run time, an input or output that carries a secret, and
// what an action does with its inputs are not seen. A form these functions
// cannot read is returned as `unreadable`, so a check built on them fails
// rather than passes.

import { CREDENTIAL_VARS } from "../cli/src/deep-scan/credential-names.mjs";
import { isMapping } from "../cli/src/yaml-subset.mjs";

export const JOB_TOKEN = "job token";
export const UNREADABLE = "unreadable";

const TOKEN =
  /\s+|'(?:[^']|'')*'|[A-Za-z_][\w-]*|\d+(?:\.\d+)?|==|!=|<=|>=|&&|\|\||[()[\].,!<>*]|./gy;

/** The tokens of one expression, without white space. */
function tokens(expr) {
  const out = [];
  TOKEN.lastIndex = 0;
  let m;
  while (TOKEN.lastIndex < expr.length && (m = TOKEN.exec(expr))) {
    if (!/^\s+$/.test(m[0])) out.push(m[0]);
  }
  return out;
}

const literal = (t) => typeof t === "string" && /^'(?:[^']|'')*'$/.test(t);
const unquote = (t) => t.slice(1, -1).replace(/''/g, "'");
const isName = (t) => typeof t === "string" && /^[A-Za-z_][\w-]*$/.test(t);

/**
 * The `${{ }}` expressions in `text`. A `${{` with no `}}` after it, outside a
 * quoted string, cannot be read, and is returned in `unreadable`.
 */
export function expressionsIn(text) {
  const expressions = [];
  const unreadable = [];
  let from = 0;
  for (;;) {
    const open = text.indexOf("${{", from);
    if (open === -1) break;
    let i = open + 3;
    let close = -1;
    while (i < text.length) {
      if (text[i] === "'") {
        const end = text.indexOf("'", i + 1);
        if (end === -1) break;
        i = end + 1;
        continue;
      }
      if (text.startsWith("}}", i)) {
        close = i;
        break;
      }
      i++;
    }
    if (close === -1) {
      unreadable.push(text.slice(open));
      break;
    }
    expressions.push(text.slice(open + 3, close));
    from = close + 2;
  }
  return { expressions, unreadable };
}

/**
 * The references of one expression to the `secrets` context and to the job
 * token. A secret is `{ secret: NAME }`, its name as written, or
 * `{ secret: null }` when the reference names no single secret, such as
 * `toJSON(secrets)` or `secrets[inputs.name]`. A named secret compared with
 * `''` is no reference. The job token is `github.token`, `github['token']`, or
 * the whole `github` context, or `github[...]` with a key that is no literal.
 * Context names are compared in any case, as the runner does.
 */
export function referencesIn(expr) {
  const t = tokens(expr);
  const out = [];
  for (let i = 0; i < t.length; i++) {
    if (!isName(t[i]) || t[i - 1] === ".") continue;
    const word = t[i].toLowerCase();
    if (word !== "secrets" && word !== "github") continue;
    let key = null;
    let end = i;
    if (t[i + 1] === "." && isName(t[i + 2])) {
      key = t[i + 2];
      end = i + 2;
    } else if (t[i + 1] === "[" && literal(t[i + 2]) && t[i + 3] === "]") {
      key = unquote(t[i + 2]);
      end = i + 3;
    }
    if (word === "github") {
      if (key === null || key.toLowerCase() === "token") out.push({ token: true });
      continue;
    }
    if (key !== null) {
      const cmp = (a, b) => (a === "==" || a === "!=") && b === "''";
      const next = t[end + 1];
      // `secrets.X.y` reads into the value, so it still passes the secret.
      const compared = next !== "." && next !== "[" && cmp(next, t[end + 2]);
      const comparedBefore = cmp(t[i - 1], t[i - 2]) && next !== "." && next !== "[";
      if (compared || comparedBefore) continue;
    }
    out.push({ secret: key });
  }
  return out;
}

/** True for a model secret: a name in CREDENTIAL_VARS, or ending in `_` and one; `null` names none. */
export function isModelSecret(name) {
  if (name === null) return true;
  const upper = name.toUpperCase();
  return CREDENTIAL_VARS.some((v) => upper === v || upper.endsWith(`_${v}`));
}

const credentialName = (r) =>
  r.token ? JOB_TOKEN : r.secret === null ? "secret (no single name)" : `secret ${r.secret}`;

/**
 * Every credential that the strings under `value` give, each with `place`, or
 * with `place.key` where `value` is a mapping. The workflow reader resolves no
 * YAML anchor, alias, merge key or tag: a caller checks the file's text with
 * yamlReferenceLines.
 */
export function credentialsIn(value, place) {
  const out = [];
  const visit = (v, at) => {
    if (typeof v === "string") {
      const { expressions, unreadable } = expressionsIn(v);
      for (const text of unreadable) out.push({ credential: UNREADABLE, place: at, text });
      for (const e of expressions) {
        for (const r of referencesIn(e)) {
          out.push({
            credential: credentialName(r),
            place: at,
            ...(r.token ? { token: true } : { secret: r.secret, model: isModelSecret(r.secret) }),
          });
        }
      }
    } else if (Array.isArray(v)) {
      v.forEach((x, i) => visit(x, `${at}[${i}]`));
    } else if (isMapping(v)) {
      for (const [k, x] of Object.entries(v)) {
        visit(x, `${at}.${k}`);
      }
    }
  };
  visit(value, place);
  return out;
}

/** The action of a step, its `owner/repo[/path]` in lower case without the ref; null for a `run` step. */
export function actionOf(step) {
  if (!isMapping(step) || step.uses === undefined) return null;
  return String(step.uses).trim().replace(/@.*$/, "").toLowerCase();
}

// The workflow reader resolves no anchor, alias, merge key or tag, and may
// drop the lines under one, so a line that holds one cannot be read.
const YAML_REFERENCE =
  /(?:^\s*|:\s+|^\s*-\s+|[[{,]\s*)(?:[&*][\w.-]+(?=$|[\s,\]}])|!\S)|^\s*(?:-\s+)?["']?<<["']?\s*:/;

/**
 * The numbers of the lines of `text`, outside block scalars, that hold an
 * anchor, an alias, a merge key or a tag.
 */
export function yamlReferenceLines(text) {
  const out = [];
  let block = null;
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((line, i) => {
      const indent = line.length - line.trimStart().length;
      if (block !== null && (line.trim() === "" || indent > block)) return;
      block = null;
      const code = /^\s*#/.test(line) ? "" : line.replace(/\s#.*$/, "");
      const outside = code.replace(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|\$\{\{[\s\S]*?\}\}/g, "''");
      if (YAML_REFERENCE.test(outside)) out.push(i + 1);
      if (/(?:^|:\s|-\s)\s*[|>][-+0-9]*\s*$/.test(outside)) block = indent;
    });
  return out;
}

const BLOCK_START = /(?:^|:\s|-\s)\s*[|>][-+0-9]*\s*$/;
const VALUE_START = /(?:^|[:\-[{,?])\s*$/;

// Keys are not counted: nothing reads a credential from a key, so a `${{`
// in one is left unread and the counts differ.
/** The number of `${{` in every string value under `value`. */
function parsedOpenings(value) {
  if (typeof value === "string") return value.split("${{").length - 1;
  if (Array.isArray(value)) return value.reduce((n, x) => n + parsedOpenings(x), 0);
  if (isMapping(value)) return Object.values(value).reduce((n, x) => n + parsedOpenings(x), 0);
  return 0;
}

/**
 * Where the workflow reader cannot be shown to have read `text` as the runner
 * does, each as `{ line, why }`: a line with an anchor, alias, merge key or tag
 * (yamlReferenceLines); a `\x`, `\u` or `\U` escape in a double-quoted value
 * outside a block scalar, which the runner turns into any character and the
 * reader keeps as written; and, with `line` null, a count of `${{` in the
 * text outside comments that differs from the count in the values of
 * `parsed`, as when the reader drops a value it cannot read.
 */
export function readingProblems(text, parsed) {
  const out = yamlReferenceLines(text).map((line) => ({
    line,
    why: "a YAML anchor, alias, merge key or tag",
  }));
  let openings = 0;
  let block = null;
  let quote = null;
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .forEach((line, n) => {
      const indent = line.length - line.trimStart().length;
      if (block !== null && quote === null && (line.trim() === "" || indent > block)) {
        openings += line.split("${{").length - 1;
        return;
      }
      block = null;
      let escape = false;
      let end = line.length;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote === '"') {
          if (c === "\\") {
            if ("xuU".includes(line[i + 1] ?? "")) escape = true;
            i++;
          } else if (c === '"') quote = null;
        } else if (quote === "'") {
          if (c === "'" && line[i + 1] === "'") i++;
          else if (c === "'") quote = null;
        } else if ((c === '"' || c === "'") && VALUE_START.test(line.slice(0, i))) {
          quote = c;
        } else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
          end = i;
          break;
        }
      }
      if (escape) {
        out.push({ line: n + 1, why: "a \\x, \\u or \\U escape in a double-quoted value" });
      }
      const code = line.slice(0, end);
      openings += code.split("${{").length - 1;
      if (quote === null && BLOCK_START.test(code)) block = indent;
    });
  const read = parsedOpenings(parsed);
  if (read !== openings) {
    out.push({
      line: null,
      why: `${openings} \`\${{\` outside comments, of which the reader holds ${read}`,
    });
  }
  return out;
}

/** The actions that take the job token by default, through their `token` input. */
export const TOKEN_ACTIONS = Object.freeze(["actions/checkout", "actions/setup-node"]);

/**
 * Every credential a step is given: what its `env`, `with` and `run` refer to,
 * and the job token when it uses an action of TOKEN_ACTIONS.
 */
export function stepCredentials(step) {
  if (!isMapping(step)) return [{ credential: UNREADABLE, place: "step", text: String(step) }];
  const out = [];
  if (TOKEN_ACTIONS.includes(actionOf(step))) {
    out.push({ credential: JOB_TOKEN, place: "uses", token: true });
  }
  for (const key of ["env", "with", "run"]) {
    if (step[key] !== undefined) out.push(...credentialsIn(step[key], key));
  }
  return out;
}

/**
 * The credentials a job is given before any step: the workflow's `env`, and
 * the job's `env`, `container` and `services`.
 */
export function jobCredentials(workflow, job) {
  return [
    ...credentialsIn(workflow?.env, "workflow env"),
    ...credentialsIn(job?.env, "job env"),
    ...credentialsIn(job?.container, "container"),
    ...credentialsIn(job?.services, "services"),
  ];
}

/**
 * True when the job's token is write-capable: the job's `permissions`, or the
 * workflow's where the job sets none, hold a `write` or are `write-all`, or
 * neither is set. A value this cannot read, such as an expression, counts as
 * write-capable.
 */
export function isWriteCapable(workflow, job) {
  const perms = job?.permissions ?? workflow?.permissions;
  if (perms === undefined || perms === null || perms === "") return true;
  if (isMapping(perms)) {
    return Object.values(perms).some((v) => !["read", "none"].includes(String(v).trim()));
  }
  const text = String(perms).trim();
  if (text === "read-all" || text === "{}") return false;
  return true;
}

/** True when a checkout step keeps no credentials: its `persist-credentials` is `false`. */
export function dropsCredentials(step) {
  return String(step?.with?.["persist-credentials"] ?? "").trim() === "false";
}
