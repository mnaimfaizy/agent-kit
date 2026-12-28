// What the four response scripts are given, and the one script of the skill
// that reaches Git, the person's own `gh` login or the network: `settings` from
// the reporting policy at the remote's default branch, `api` over that login,
// and `sources` from Git and the API. No mode runs it yet. The rules are in
// docs/design/response-records.md.
// See ADR 0077

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";

import { readDestination } from "./response-destination.mjs";
import { rebuild } from "./response-rebuild.mjs";

// The skill is installed without the CLI, so what it needs of the CLI is
// copied below; shared.static.test.mjs holds each copy to its original.

const POLICY_SCHEMA = JSON.parse(
  readFileSync(new URL("./reporting-policy.schema.json", import.meta.url), "utf8"),
);
const KEY_SET_SCHEMA = JSON.parse(
  readFileSync(new URL("./transfer-key-set.schema.json", import.meta.url), "utf8"),
);

// Copied from cli/src/harness/custom/schema.mjs.

const KNOWN = new Set([
  "$schema",
  "title",
  "description",
  "errorMessage",
  "type",
  "enum",
  "pattern",
  "maxLength",
  "minItems",
  "items",
  "properties",
  "required",
  "additionalProperties",
  "propertyNames",
  "anyOf",
  "not",
]);

const typeOf = (value) => (value === null ? "null" : Array.isArray(value) ? "array" : typeof value);

const at = (path, key) => (path === "" ? key : `${path}.${key}`);

function problems(schema, value, path = "") {
  const unknown = Object.keys(schema).find((keyword) => !KNOWN.has(keyword));
  if (unknown !== undefined) {
    throw new Error(`the Custom harness schema uses ${unknown}, which this version cannot check`);
  }
  const where = path === "" ? "the file" : path;
  const own = (said) => [`${where}: ${schema.errorMessage ?? said}`];
  if (schema.not !== undefined && problems(schema.not, value, path).length === 0) {
    return own("is not allowed");
  }
  if (schema.type !== undefined && typeOf(value) !== schema.type) {
    return own(`must be of type ${schema.type}`);
  }
  if (schema.enum !== undefined && !schema.enum.includes(value)) {
    return own(`must be one of ${schema.enum.join(", ")}`);
  }
  if (schema.anyOf !== undefined && !schema.anyOf.some((s) => !problems(s, value, path).length)) {
    return own("matches none of the forms it may take");
  }
  const found = [];
  if (typeof value === "string") {
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      return own(`is longer than ${schema.maxLength} characters`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) {
      return own(`must match ${schema.pattern}`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      return own(`needs at least ${schema.minItems} item(s)`);
    }
    if (schema.items !== undefined) {
      value.forEach((item, i) => found.push(...problems(schema.items, item, `${path}[${i}]`)));
    }
  }
  if (typeOf(value) === "object") {
    for (const name of schema.required ?? []) {
      if (!Object.hasOwn(value, name)) found.push(`${where}: the ${name} key is missing`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (schema.propertyNames !== undefined) {
        found.push(...problems(schema.propertyNames, key, at(path, key)));
      }
      if (Object.hasOwn(schema.properties ?? {}, key)) {
        found.push(...problems(schema.properties[key], item, at(path, key)));
      } else if (schema.additionalProperties === false) {
        found.push(`${where}: unknown key ${JSON.stringify(key)}`);
      } else if (schema.additionalProperties !== undefined) {
        found.push(...problems(schema.additionalProperties, item, at(path, key)));
      }
    }
  }
  return found;
}

// Copied from cli/src/security/repeated-key.mjs.

function hasRepeatedKey(text) {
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

// Copied from cli/src/security/transfer-key-set.mjs.

const whole = (v) => Number.isSafeInteger(v) && v >= 0;

function frozen(value) {
  if (typeof value === "object" && value !== null) Object.values(value).forEach(frozen);
  return Object.freeze(value);
}

function copied(value) {
  try {
    return { value: structuredClone(value) };
  } catch {
    return null;
  }
}

function keyId(recipient) {
  if (typeof recipient !== "string") throw new TypeError("a recipient is a string");
  return `sha256:${createHash("sha256").update(Buffer.from(recipient, "utf8")).digest("hex")}`;
}

function keySetFits(set) {
  if (problems(KEY_SET_SCHEMA, set).length) return false;
  const ids = new Set(set.keys.map((k) => k.id));
  const recipients = new Set(set.keys.map((k) => k.recipient));
  return (
    ids.size === set.keys.length &&
    recipients.size === set.keys.length &&
    set.keys.filter((k) => k.state === "active").length <= 1 &&
    set.keys.every(
      (k) =>
        k.id === keyId(k.recipient) &&
        (k.state === "retiring") === Object.hasOwn(k, "until") &&
        (k.until === undefined || whole(k.until)),
    )
  );
}

function transferKeySet(value) {
  const copy = copied(value);
  if (copy === null || !keySetFits(copy.value)) {
    throw new TypeError("the transfer key set is not valid");
  }
  return frozen(copy.value);
}

// Copied from cli/src/security/eligibility.mjs.

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const positiveId = (v) => Number.isSafeInteger(v) && v > 0;

function digitsOnly(text) {
  const bare = text.replace(/"(?:[^"\\]|\\.)*"/g, "");
  return (bare.match(/[^\s{}[\]:,]+/g) ?? []).every((t) => /^[1-9][0-9]*$/.test(t));
}

function readPolicy(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return { reason: "settings-invalid" };
  }
  if (!isRecord(doc)) return { reason: "settings-invalid" };
  if ((Object.hasOwn(doc, "version") ? doc.version : undefined) !== 1) {
    return { reason: "unknown-version" };
  }
  if (problems(POLICY_SCHEMA, doc).length || hasRepeatedKey(text) || !digitsOnly(text)) {
    return { reason: "settings-invalid" };
  }
  if (
    doc.delivery === "confidential" &&
    (![doc.source, doc.destination.id, doc.owner, doc.publisher].every(positiveId) ||
      !validOperators(doc.operators) ||
      !validKeySet(doc.transfer_keys))
  ) {
    return { reason: "settings-invalid" };
  }
  return { doc };
}

function validOperators(operators) {
  const accounts = operators.map((op) => op.account);
  return (
    operators.every((op) => positiveId(op.account) && positiveId(op.from)) &&
    new Set(accounts).size === accounts.length
  );
}

function validKeySet(keys) {
  try {
    transferKeySet(keys);
    return true;
  } catch {
    return false;
  }
}

const settingsConflict = (doc) =>
  doc.destination.id === doc.source ||
  doc.publisher === doc.owner ||
  doc.operators.some((op) => op.account === doc.publisher);

// Copied from cli/src/security/audit-gate.mjs.

const POLICY_PATH = ".github/agent-kit/reporting-policy.json";
const PARTS = [".github", ".github/agent-kit", POLICY_PATH];
const FOLDER = "040000";
const FILES = ["100644", "100755"];
const UNREADABLE = Object.freeze({ state: "unreadable" });
const ABSENT = Object.freeze({ state: "absent" });

// A runner that throws is a failed command, never a missing path.
function run(runner, args, opts) {
  try {
    return runner("git", args, opts);
  } catch {
    return { status: null };
  }
}

// `{ mode, type, oid }` of the one entry `path` names, null when Git names
// nothing there, or undefined when the listing is not one entry for it.
function entryAt(runner, root, commit, path) {
  const listed = run(runner, ["-C", root, "ls-tree", "--full-tree", "-z", commit, "--", path]);
  if (listed.status !== 0 || typeof listed.stdout !== "string") return undefined;
  const entries = listed.stdout.split("\0").filter((e) => e !== "");
  if (entries.length === 0) return null;
  if (entries.length !== 1) return undefined;
  const tab = entries[0].indexOf("\t");
  if (tab < 0 || entries[0].slice(tab + 1) !== path) return undefined;
  const [mode, type, oid] = entries[0].slice(0, tab).split(" ");
  return { mode, type, oid };
}

/**
 * The reporting policy at `commit`: `absent` only where Git names nothing at
 * the first missing part of its path; `present` with the text of a regular
 * file that is UTF-8; `unreadable` for anything else, a failed command included.
 * @param {{ runner: Function, root: string, commit: string }} opts
 * @returns {{ state: "absent" } | { state: "present", text: string } | { state: "unreadable" }}
 */
export function readPolicyAt({ runner, root, commit }) {
  let entry;
  for (const path of PARTS) {
    entry = entryAt(runner, root, commit, path);
    if (entry === null) return ABSENT;
    if (entry === undefined) return UNREADABLE;
    if (path === POLICY_PATH) break;
    if (entry.mode !== FOLDER || entry.type !== "tree") return UNREADABLE;
  }
  if (!FILES.includes(entry.mode) || entry.type !== "blob") return UNREADABLE;
  const blob = run(runner, ["-C", root, "cat-file", "blob", entry.oid], { encoding: "buffer" });
  if (blob.status !== 0 || !Buffer.isBuffer(blob.stdout)) return UNREADABLE;
  try {
    // ignoreBOM keeps a byte order mark in the text, so the policy check refuses it.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(blob.stdout);
    return { state: "present", text };
  } catch {
    return UNREADABLE;
  }
}

// Copied from cli/src/security/publisher.mjs, but for its User-Agent.

const ORIGIN = "https://api.github.com";
const USER_AGENT = "agent-kit-security-response";
const API_VERSION = "2022-11-28";
const REQUEST_MS = 30_000;

const apiError = () => new Error("the GitHub API request failed");

/**
 * `api.request` over `fetch`, holding the token only in its closure and
 * sending it only in `Authorization` to the GitHub API. A `3xx` comes back as
 * its status and is never followed.
 * @param {{ token: string, fetch: Function }} options
 */
export function githubApi({ token, fetch }) {
  return Object.freeze({
    async request({ method, path, body } = {}) {
      if (typeof path !== "string" || typeof method !== "string") throw apiError();
      let url;
      try {
        url = new URL(path, ORIGIN);
      } catch {
        throw apiError();
      }
      if (url.origin !== ORIGIN || url.username !== "" || url.password !== "") throw apiError();
      const headers = {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
        "User-Agent": USER_AGENT,
        Authorization: `Bearer ${token}`,
      };
      if (body !== undefined) headers["Content-Type"] = "application/json";
      try {
        const answer = await fetch(url.href, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          redirect: "manual",
          signal: AbortSignal.timeout(REQUEST_MS),
        });
        const named = {};
        answer.headers.forEach((v, k) => {
          named[k.toLowerCase()] = v;
        });
        const text = await answer.text();
        let parsed = null;
        try {
          parsed = text === "" ? null : JSON.parse(text);
        } catch {
          parsed = null;
        }
        return { status: answer.status, headers: named, body: parsed };
      } catch {
        throw apiError();
      }
    },
  });
}

// The script's own rules, from here on.

const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SYMREF = /^ref: refs\/heads\/([^\s]+)\tHEAD$/;
const HEAD_LINE = /^([0-9a-f]{40}|[0-9a-f]{64})\tHEAD$/;
// Larger than any policy, ledger or tag list a repository holds; past it the
// command counts as failed.
const OUTPUT_LIMIT = 64 * 1024 * 1024;

/**
 * A Git runner over `spawn`: no terminal prompt, nothing read from stdin and
 * nothing of stderr kept, so no answer a person did not see is waited for.
 * @param {Function} spawn the process runner main is given
 * @param {object} env
 */
export function gitRunner(spawn, env) {
  const gitEnv = { ...env, GIT_TERMINAL_PROMPT: "0" };
  return (command, args, opts = {}) =>
    spawn(command, args, {
      encoding: "utf8",
      maxBuffer: OUTPUT_LIMIT,
      ...opts,
      env: gitEnv,
      stdio: ["ignore", "pipe", "ignore"],
    });
}

const git = (runner, args, opts) => run(runner, args, opts);

function remoteHead(runner) {
  const listed = git(runner, ["ls-remote", "--symref", "origin", "HEAD"]);
  if (listed.status !== 0 || typeof listed.stdout !== "string") return null;
  // The pattern `HEAD` also matches every ref whose name ends in `/HEAD`, such
  // as a mirror's `refs/remotes/origin/HEAD`, so only lines naming `HEAD` count.
  const lines = listed.stdout.split("\n").filter((l) => l.endsWith("\tHEAD"));
  if (lines.length !== 2) return null;
  const symrefs = lines.map((l) => SYMREF.exec(l)).filter((m) => m !== null);
  const heads = lines.map((l) => HEAD_LINE.exec(l)).filter((m) => m !== null);
  if (symrefs.length !== 1 || heads.length !== 1) return null;
  return { branch: symrefs[0][1], commit: heads[0][1] };
}

function trackedCommit(runner, branch) {
  const parsed = git(runner, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${branch}^{commit}`,
  ]);
  if (parsed.status !== 0 || typeof parsed.stdout !== "string") return null;
  const commit = parsed.stdout.endsWith("\n") ? parsed.stdout.slice(0, -1) : parsed.stdout;
  return COMMIT.test(commit) ? commit : null;
}

// The remote's default branch and its commit, or null. A second fetch covers
// a push that lands between the fetch and `ls-remote`; `origin/HEAD` is never
// read, because a clone keeps it as it was when cloned.
function defaultCommit(runner) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (git(runner, ["fetch", "--quiet", "origin"]).status !== 0) return null;
    const head = remoteHead(runner);
    if (head === null) return null;
    const tracked = trackedCommit(runner, head.branch);
    if (tracked === null) return null;
    if (tracked === head.commit) return head;
  }
  return null;
}

/**
 * What a policy read by readPolicyAt answers: `unreadable`, `absent`,
 * `private` or `confidential`, and only `confidential` carries `settings`.
 * @param {{ state: string, text?: string }} policy
 */
export function policyAnswer(policy) {
  if (policy.state === "absent") return { answer: "absent" };
  if (policy.state !== "present") return { answer: "unreadable" };
  const { doc } = readPolicy(policy.text);
  if (doc === undefined) return { answer: "unreadable" };
  if (doc.delivery === "private") return { answer: "private" };
  if (settingsConflict(doc)) return { answer: "unreadable" };
  const settings = {
    destination: doc.destination.id,
    owner: doc.owner,
    source: doc.source,
    publisher: doc.publisher,
    operators: doc.operators.map((op) => ({ account: op.account, from: op.from })),
  };
  return { answer: "confidential", settings };
}

/**
 * Rule 2: the reporting policy at the remote's default branch, as
 * policyAnswer gives it, with the branch and its commit; `git` when Git cannot
 * name them.
 * @param {Function} runner
 */
export function trustedPolicy(runner) {
  const head = defaultCommit(runner);
  if (head === null) return { answer: "git" };
  const answer = policyAnswer(readPolicyAt({ runner, root: ".", commit: head.commit }));
  return answer.answer === "unreadable" ? answer : { ...answer, ...head };
}

// Whether the clone lacks history: null when Git cannot say.
function shallow(runner) {
  const said = git(runner, ["rev-parse", "--is-shallow-repository"]);
  if (said.status !== 0) return null;
  if (said.stdout === "true\n") return true;
  if (said.stdout === "false\n") return false;
  return null;
}

/**
 * The person's own `gh` login, or null. `GH_TOKEN` and `GITHUB_TOKEN` are
 * removed, as `agent-kit factory dashboard` runs `gh`, so a token exported for
 * something else never stands in for the person.
 * @param {Function} spawn
 * @param {object} env
 */
export function loginToken(spawn, env) {
  const ghEnv = { ...env };
  delete ghEnv.GH_TOKEN;
  delete ghEnv.GITHUB_TOKEN;
  let answer;
  try {
    answer = spawn("gh", ["auth", "token", "--hostname", "github.com"], {
      encoding: "utf8",
      env: ghEnv,
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
  if (answer?.status !== 0 || typeof answer.stdout !== "string") return null;
  const token = answer.stdout.endsWith("\n") ? answer.stdout.slice(0, -1) : answer.stdout;
  return token === "" ? null : token;
}

const PULL = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})#([1-9][0-9]{0,15})$/;

/**
 * The four questions `rebuild` asks, over Git after rule 2's fetch and over
 * `api`. Anything but a clear yes or no is `unavailable`.
 * @param {{ runner: Function, api: { request: Function }, commit: string }} options
 */
export function gitSources({ runner, api, commit }) {
  const ancestor = (older, newer) => {
    if (typeof older !== "string" || typeof newer !== "string") return "unavailable";
    if (!COMMIT.test(older) || !COMMIT.test(newer)) return "unavailable";
    const asked = git(runner, ["merge-base", "--is-ancestor", older, newer]);
    return asked.status === 0 ? "yes" : asked.status === 1 ? "no" : "unavailable";
  };
  let tags = null;
  return {
    onDefaultBranch: (sha) => ancestor(sha, commit),
    descends: (head, sha) => ancestor(sha, head),
    tagContains(tag, sha) {
      if (typeof tag !== "string" || typeof sha !== "string" || !COMMIT.test(sha)) {
        return "unavailable";
      }
      tags ??= git(runner, ["fetch", "--quiet", "--tags", "origin"]).status === 0;
      if (!tags) return "unavailable";
      const listed = git(runner, ["tag", "--contains", sha]);
      if (listed.status !== 0 || typeof listed.stdout !== "string") return "unavailable";
      return listed.stdout.split("\n").includes(tag) ? "yes" : "no";
    },
    async pullRequest(ref) {
      const m = typeof ref === "string" ? PULL.exec(ref) : null;
      if (m === null || m[2] === "." || m[2] === "..") return "unavailable";
      const number = Number(m[3]);
      if (!Number.isSafeInteger(number)) return "unavailable";
      try {
        const got = await api.request({
          method: "GET",
          path: `/repos/${m[1]}/${m[2]}/pulls/${number}`,
        });
        if (got.status === 200 && got.body?.number === number) return "yes";
        return got.status === 404 ? "no" : "unavailable";
      } catch {
        return "unavailable";
      }
    },
  };
}

// The ledger's path: relative, with no empty, `.` or `..` part.
const ledgerPath = (path) =>
  typeof path === "string" &&
  path !== "" &&
  !path.includes("\0") &&
  path.split("/").every((p) => p !== "" && p !== "." && p !== "..");

/**
 * The findings ledger at `commit`, read as the policy is: its text, `""` when
 * Git names nothing at the first missing part, or null when it is not a
 * regular UTF-8 file or a command fails.
 * @param {Function} runner
 * @param {string} commit
 * @param {string} path
 */
export function readLedgerAt(runner, commit, path) {
  const parts = path.split("/");
  let entry;
  for (let i = 1; i <= parts.length; i++) {
    entry = entryAt(runner, ".", commit, parts.slice(0, i).join("/"));
    if (entry === null) return "";
    if (entry === undefined) return null;
    if (i < parts.length && (entry.mode !== FOLDER || entry.type !== "tree")) return null;
  }
  if (!FILES.includes(entry.mode) || entry.type !== "blob") return null;
  const blob = git(runner, ["cat-file", "blob", entry.oid], { encoding: "buffer" });
  if (blob.status !== 0 || !Buffer.isBuffer(blob.stdout)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(blob.stdout);
  } catch {
    return null;
  }
}

const SEPARATOR = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?$/;

/**
 * The concept ids of a ledger: the first cell of each row of its table, with
 * any backticks removed. A table's header row is not one.
 * @param {string} text
 * @returns {Set<string>}
 */
export function ledgerIds(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const ids = new Set();
  lines.forEach((l, i) => {
    if (!l.startsWith("|") || SEPARATOR.test(l)) return;
    if (SEPARATOR.test(lines[i + 1] ?? "")) return;
    const cell = l.slice(1).split("|", 1)[0].replaceAll("`", "").trim();
    if (cell !== "") ids.add(cell);
  });
  return ids;
}

/**
 * Rule 6's opening: whether the rebuild gives a row that is not final, or a
 * final row whose ledger line is missing. A row whose concept id is in the
 * ledger has its line, and so does a `duplicate` of a concept id there.
 * @param {{ rows: object[] }} result
 * @param {Set<string>} ids
 */
export function respondTo(result, ids) {
  return result.rows.some((row) => {
    if (!row.final) return true;
    if (ids.has(row.concept)) return false;
    const duplicate = row.decisions.close?.values.disposition === "duplicate";
    return !(duplicate && ids.has(row.decisions.evidence?.values.of));
  });
}

const USAGE = [
  "usage: response-source.mjs policy --run <run folder>",
  "       response-source.mjs probe --ledger <path>",
].join("\n");

const OPTIONS = { policy: ["--run"], probe: ["--ledger"] };

function parse(argv) {
  if (!Array.isArray(argv) || argv.length === 0 || !Object.hasOwn(OPTIONS, argv[0])) return null;
  const [command, ...rest] = argv;
  const given = {};
  for (let i = 0; i < rest.length; i += 2) {
    const [name, value] = [rest[i], rest[i + 1]];
    if (!OPTIONS[command].includes(name) || Object.hasOwn(given, name)) return null;
    if (typeof value !== "string" || value === "" || value.startsWith("--")) return null;
    given[name] = value;
  }
  if (!OPTIONS[command].every((name) => Object.hasOwn(given, name))) return null;
  if (command === "probe" && !ledgerPath(given["--ledger"])) return null;
  return { command, given };
}

const said = (code, ...lines) => ({
  code,
  stdout: lines.map((l) => `${l}\n`).join(""),
  stderr: "",
});
const notChecked = (source) => said(3, `not checked: ${source}`);

const POLICY_STOPS = {
  git: "git unavailable",
  unreadable: "reporting policy unavailable",
};

async function commandOf({ argv, env, spawn, fetch }) {
  const parsed = parse(argv);
  if (parsed === null) return { code: 2, stdout: "", stderr: `${USAGE}\n` };
  const runner = gitRunner(spawn, env);
  const policy = trustedPolicy(runner);
  if (Object.hasOwn(POLICY_STOPS, policy.answer)) return notChecked(POLICY_STOPS[policy.answer]);
  if (parsed.command === "policy" || policy.answer !== "confidential") {
    return said(0, `policy: ${policy.answer}`);
  }

  const isShallow = shallow(runner);
  if (isShallow === null) return notChecked("git unavailable");
  if (isShallow) return said(3, "not checked: git history shallow");
  const token = loginToken(spawn, env);
  if (token === null) return notChecked("login unavailable");
  const api = githubApi({ token, fetch });
  const { settings } = policy;
  let result;
  try {
    const destination = await readDestination({ api, settings });
    const sources = gitSources({ runner, api, commit: policy.commit });
    result = await rebuild({ settings, destination, sources, board: null });
  } catch {
    return notChecked("Reporting destination unavailable");
  }
  const ledger = readLedgerAt(runner, policy.commit, parsed.given["--ledger"]);
  if (ledger === null) return notChecked("findings ledger unavailable");
  return said(0, `respond: ${respondTo(result, ledgerIds(ledger)) ? "yes" : "no"}`);
}

/**
 * The script: each command's lines and exit code, from what it is given. It
 * catches every throw and answers one fixed line for it.
 * @param {{ argv: string[], env: object, spawn: Function, fetch: Function, now?: () => number }} options
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export async function main({ argv, env, spawn, fetch } = {}) {
  try {
    return await commandOf({ argv, env, spawn, fetch });
  } catch {
    return { code: 1, stdout: "", stderr: "response-source: failed\n" };
  }
}

// Run directly: only here does the script take the real process, `spawnSync` and `fetch`.
const direct = () => {
  try {
    return realpathSync(process.argv[1]) === realpathSync(new URL(import.meta.url));
  } catch {
    return false;
  }
};
if (direct()) {
  const answer = await main({
    argv: process.argv.slice(2),
    env: process.env,
    spawn: spawnSync,
    fetch,
    now: Date.now,
  });
  process.stdout.write(answer.stdout);
  process.stderr.write(answer.stderr);
  process.exitCode = answer.code;
}
