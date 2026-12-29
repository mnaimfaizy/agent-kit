// What the four response scripts are given, and the one script of the skill
// that reaches Git, the person's own `gh` login or the network: `settings` from
// the reporting policy at the remote's default branch, `api` over that login,
// and `sources` from Git and the API, with the files of a run under its
// `confidential/` folder. Every mode of the skill runs it, as RUN.md says.
// What it feeds is in docs/design/response-records.md.
// See ADR 0077

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";

import { FINDING_LABELS, deliveryMarkerFits, readDestination } from "./response-destination.mjs";
import { boardKeys, rebuild } from "./response-rebuild.mjs";
import {
  HEX64,
  KEBAB,
  MARKER_PREFIX,
  MARKER_SUFFIX,
  blocksOf,
  canonical,
  checkThroughC4,
  field,
  firstLine,
  isObject,
  normalised,
  positive,
  readRecord,
  readSettings,
  recordBody,
  restOf,
  sha256,
} from "./response-records.mjs";
import { submitRecord } from "./response-submit.mjs";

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

// Copied from eligibility.mjs in cli/src/security/.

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
  return (command, args, opts = {}) => {
    const result = spawn(command, args, {
      encoding: "utf8",
      maxBuffer: OUTPUT_LIMIT,
      ...opts,
      env: gitEnv,
      stdio: ["ignore", "pipe", "ignore"],
    });
    // Past the limit Node sets `error` and may keep `status` 0 with the output
    // cut short, so any error is a failed command, as the CLI's runner has it.
    if (result?.error) {
      return { status: null, stdout: opts.encoding === "buffer" ? Buffer.alloc(0) : "" };
    }
    return result;
  };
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
  if (answer?.error || answer?.status !== 0 || typeof answer.stdout !== "string") return null;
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
 * The concept ids of a ledger: the first cell of each row of its first table,
 * with any backticks removed. That table is its header, its separator line,
 * then rows until the first line that is no row, so a later table, such as a
 * legend, names no id. No table names none.
 * @param {string} text
 * @returns {Set<string>}
 */
export function ledgerIds(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const ids = new Set();
  const header = lines.findIndex(
    (l, i) => l.startsWith("|") && !SEPARATOR.test(l) && SEPARATOR.test(lines[i + 1] ?? ""),
  );
  if (header === -1) return ids;
  for (const l of lines.slice(header + 2)) {
    if (!l.startsWith("|")) break;
    const cell = l.slice(1).split("|", 1)[0].replaceAll("`", "").trim();
    if (cell !== "") ids.add(cell);
  }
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

// The run folder: every file the script writes, and every file it reads but
// its two schemas, is under it. Each name below is built from a value checked
// where it is built, so nothing read from a report or the destination chooses
// a path. No call here follows a link at a file's place.

const { O_RDONLY, O_WRONLY, O_RDWR, O_CREAT, O_EXCL, O_APPEND, O_NOFOLLOW, O_NONBLOCK } = constants;
// Where Node has no O_NOFOLLOW, as on Windows, a file's mode has group and
// other bits set whatever `mkdir` asked for, so no mode there can be refused.
const MODES_KEPT = O_NOFOLLOW !== undefined;
const DRAFT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const LOCK_NAME = /^([0-9a-f]{64})\.([1-9][0-9]{0,8})\.sending$/;
const CONFIDENTIAL_FOLDERS = ["findings", "drafts", "pending"];

const folderError = () => new Error("the run folder cannot be used");
const isConcept = (v) => typeof v === "string" && v.length <= 200 && KEBAB.test(v);
const isDigest = (v) => typeof v === "string" && HEX64.test(v);
const isOrdinal = (v) => Number.isSafeInteger(v) && v >= 1 && v < 1e9;
const missing = (e) => e?.code === "ENOENT";

// Absolute or relative, with no empty, `.` or `..` part.
const runPath = (path) =>
  typeof path === "string" &&
  path !== "" &&
  !path.includes("\0") &&
  (path.startsWith("/") ? path.slice(1) : path)
    .split("/")
    .every((p) => p !== "" && p !== "." && p !== "..");

/**
 * The files of the run folder `run`, each name checked where it is built.
 * @param {string} run
 */
export function placesOf(run) {
  const confidential = `${run}/confidential`;
  const named = (ok, path) => {
    if (!ok) throw folderError();
    return path;
  };
  return Object.freeze({
    run,
    activity: `${run}/activity.md`,
    confidential,
    folders: CONFIDENTIAL_FOLDERS.map((f) => `${confidential}/${f}`),
    pendingFolder: `${confidential}/pending`,
    rebuild: `${confidential}/rebuild.json`,
    finding: (concept) => named(isConcept(concept), `${confidential}/findings/${concept}.md`),
    draft: (name) => named(DRAFT_NAME.test(name), `${confidential}/drafts/${name}`),
    pending: (digest) => named(isDigest(digest), `${confidential}/pending/${digest}.json`),
    lock: (digest, n) =>
      named(isDigest(digest) && isOrdinal(n), `${confidential}/pending/${digest}.${n}.sending`),
  });
}

// The run folder must be a folder, never a link to one, and so must
// `confidential/` and its folders where they are, none of which others may
// open. Checked before any file under them is read.
export function checkFolders(places, modesKept = MODES_KEPT) {
  if (!lstatSync(places.run, { throwIfNoEntry: false })?.isDirectory()) throw folderError();
  for (const path of [places.confidential, ...places.folders]) {
    const st = lstatSync(path, { throwIfNoEntry: false });
    if (st === undefined) continue;
    if (!st.isDirectory() || (modesKept && (st.mode & 0o077) !== 0)) throw folderError();
  }
}

// `confidential/` and its folders, made `0700` where they are missing.
function confidentialFolders(places) {
  checkFolders(places);
  for (const path of [places.confidential, ...places.folders]) {
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (e) {
      if (e?.code !== "EEXIST") throw folderError();
    }
  }
  checkFolders(places);
}

// A regular file's UTF-8 text, or null when nothing is there; anything else throws.
function readText(path) {
  let fd;
  try {
    fd = openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  } catch (e) {
    if (missing(e)) return null;
    throw folderError();
  }
  try {
    if (!fstatSync(fd).isFile()) throw folderError();
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(fd));
  } catch {
    throw folderError();
  } finally {
    closeSync(fd);
  }
}

function writeAll(fd, text) {
  const bytes = Buffer.from(text, "utf8");
  for (let at = 0; at < bytes.length;) at += writeSync(fd, bytes, at);
}

// Written beside the old file and renamed over it, so a reader sees the old
// file or the new one; a rename replaces a link at the place, never its target.
function writeBeside(path, text) {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  try {
    const fd = openSync(temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
    try {
      writeAll(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, path);
  } catch {
    try {
      unlinkSync(temporary);
    } catch {}
    throw folderError();
  }
}

function removeFile(path) {
  try {
    unlinkSync(path);
  } catch (e) {
    if (!missing(e)) throw folderError();
  }
}

// A last line with no line feed, written by hand or cut short by a crash,
// gets one first, so the appended line stands alone and both still count.
function appendLine(path, line) {
  let fd;
  try {
    fd = openSync(path, O_RDWR | O_APPEND | O_CREAT | O_NOFOLLOW | O_NONBLOCK, 0o600);
  } catch {
    throw folderError();
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw folderError();
    const last = Buffer.alloc(1);
    const open = st.size > 0 && readSync(fd, last, 0, 1, st.size - 1) === 1 && last[0] !== 0x0a;
    writeAll(fd, `${open ? "\n" : ""}${line}\n`);
    fsyncSync(fd);
  } catch {
    throw folderError();
  } finally {
    closeSync(fd);
  }
}

// A folder's new entries, on disk, where the platform lets a folder be opened;
// where it does not, as on Windows, nothing more can be done.
function syncFolder(path) {
  let fd;
  try {
    fd = openSync(path, O_RDONLY | O_NOFOLLOW | (constants.O_DIRECTORY ?? 0));
  } catch {
    return;
  }
  try {
    fsyncSync(fd);
  } catch {
  } finally {
    closeSync(fd);
  }
}

// True when this call made the lock, false when something is already there.
// The lock and its folder are on disk before it answers, so a crash after a
// write cannot lose the lock that stops a second one.
function takeLock(path, folder) {
  let fd;
  try {
    fd = openSync(path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  } catch (e) {
    if (e?.code === "EEXIST") return false;
    throw folderError();
  }
  try {
    fsyncSync(fd);
  } catch {
    throw folderError();
  } finally {
    closeSync(fd);
  }
  syncFolder(folder);
  return true;
}

function lockNames(places) {
  try {
    return readdirSync(places.pendingFolder);
  } catch (e) {
    if (missing(e)) return [];
    throw folderError();
  }
}

// End of the run folder.

// `activity.md`, read strictly: only whole lines of these forms count, so a
// line the agent or the person wrote for something else that holds a digest
// counts for nothing.
const TIME = "[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z";
const DIGEST = "([0-9a-f]{64})";
const ORDINAL = "([1-9][0-9]{0,8})";
const FORMS = {
  approve: new RegExp(`^${TIME} human: approve record ${DIGEST}$`),
  sending: new RegExp(`^${TIME} agent: sending ${DIGEST} ${ORDINAL}$`),
  result: new RegExp(`^${TIME} agent: result ${DIGEST} ${ORDINAL}: (.+)$`),
  drop: new RegExp(`^${TIME} human: drop record ${DIGEST} ${ORDINAL}$`),
};
const SOURCE_STOPS = [
  "git unavailable",
  "git history shallow",
  "reporting policy unavailable",
  "login unavailable",
  "Reporting destination unavailable",
];
const NOT_SENT = [...SOURCE_STOPS, "approve again"];
const OUTCOMES = [
  "recorded",
  "refused",
  "unconfirmed",
  "written by another account",
  "approved again",
  "dropped",
  ...NOT_SENT.map((r) => `not sent: ${r}`),
];
const SETTLE_AGAIN = ["dropped", "approved again"];

const timeOf = (now) => new Date(now()).toISOString().replace(/\.\d{3}Z$/, "Z");
const slotOf = (digest, n) => `${digest} ${n}`;

/**
 * The approvals, sending lines, results and drops `activity.md` holds.
 * @param {string | null} text
 */
export function activityOf(text) {
  const log = { approvals: new Map(), sending: new Set(), results: new Map(), drops: new Set() };
  for (const line of (text ?? "").split("\n")) {
    let m;
    if ((m = FORMS.approve.exec(line)) !== null) {
      log.approvals.set(m[1], (log.approvals.get(m[1]) ?? 0) + 1);
    } else if ((m = FORMS.sending.exec(line)) !== null) {
      log.sending.add(slotOf(m[1], Number(m[2])));
    } else if ((m = FORMS.result.exec(line)) !== null && OUTCOMES.includes(m[3])) {
      const k = slotOf(m[1], Number(m[2]));
      log.results.set(k, [...(log.results.get(k) ?? []), m[3]]);
    } else if ((m = FORMS.drop.exec(line)) !== null) {
      log.drops.add(slotOf(m[1], Number(m[2])));
    }
  }
  return log;
}

const resultLine = (now, digest, n, outcome) =>
  `${timeOf(now)} agent: result ${digest} ${n}: ${outcome}`;

// What `preview` stored for a digest: the record, its issue and the settings
// it was previewed under, or null when the file is not one preview wrote for
// this digest.
function storedOf(places, digest) {
  let stored;
  try {
    const text = readText(places.pending(digest));
    stored = text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(stored) || stored.version !== 1 || !positive(stored.issue)) return null;
  let body;
  try {
    readSettings(stored.settings);
    body = recordBody(stored.record);
  } catch {
    return null;
  }
  if (sha256(body) !== digest) return null;
  return { ...stored, id: readRecord(body).marker.id };
}

// Results C1 to C4 give a comment that does not count as a record written.
const NOT_WRITTEN = ["malformed", "not-approved-account", "not-yet-approved", "edited"];

/**
 * Whether the fresh rebuild holds the stored record as written: `recorded`
 * when the login's account wrote it on the record's issue, `written by another
 * account` when another approved account did, or null.
 * @param {{ rows: object[] }} result
 * @param {{ id: string, issue: number, record: object }} stored
 * @param {number} account the id `GET /user` answered
 */
export function writtenAs(result, stored, account) {
  if (stored === null) return null;
  const row = result.rows.find((r) => r.concept === stored.record.scope.concept);
  const copies = (row?.records ?? []).filter(
    (r) => r.record === stored.id && !NOT_WRITTEN.includes(r.result),
  );
  if (copies.some((r) => r.author === account && r.issue === stored.issue)) return "recorded";
  if (copies.some((r) => r.author !== account)) return "written by another account";
  return null;
}

/**
 * Whether the fresh rebuild holds the record of `digest` as written, when no
 * stored preview says which issue it was asked onto: found by the digest of a
 * comment's body. The issue is then not known, so it is not asked, and no
 * answer says that a write that landed did not.
 * @param {{ rows: object[] }} result
 * @param {{ comments: object[] }} destination
 * @param {string} digest
 * @param {number} account
 */
export function writtenByDigest(result, destination, digest, account) {
  const comments = new Set(
    destination.comments.filter((c) => sha256(c.body) === digest).map((c) => c.id),
  );
  const copies = result.rows
    .flatMap((r) => r.records)
    .filter((r) => comments.has(r.comment) && !NOT_WRITTEN.includes(r.result));
  if (copies.some((r) => r.author === account)) return "recorded";
  if (copies.length > 0) return "written by another account";
  return null;
}

/**
 * Whether the fresh destination and rebuild hold the record of `digest` as
 * written. A comment with the exact body, by the login's account, on the
 * stored issue when it is known, that passes C1 to C4 is looked for first:
 * a repeat is left out of the rows, and it may be the login's own copy.
 * @param {{ result: object, destination: object, settings: object, digest: string, account: number, stored: object | null }} options
 */
export function writtenOf({ result, destination, settings, digest, account, stored }) {
  const checked = readSettings(settings);
  const own = destination.comments.some(
    (c) =>
      sha256(c.body) === digest &&
      c.author === account &&
      (stored === null || c.issue === stored.issue) &&
      checkThroughC4(c, checked).result === null,
  );
  if (own) return "recorded";
  return stored === null
    ? writtenByDigest(result, destination, digest, account)
    : writtenAs(result, stored, account);
}

/**
 * Rule 5's pending check, on the fresh rebuild: the result lines to append,
 * and whether an approval is still pending.
 * @param {{ result: object, destination: object, account: number, places: object, log: object, now: Function }} options
 */
export function settle({ result, destination, settings, account, places, log, now }) {
  const written = (digest) =>
    writtenOf({
      result,
      destination,
      settings,
      digest,
      account,
      stored: storedOf(places, digest),
    });
  const lines = [];
  let pending = false;
  const laterResult = (digest, n) =>
    [...log.results.keys()].some((k) => {
      const [d, m] = k.split(" ");
      return d === digest && Number(m) > n;
    });
  for (const name of lockNames(places).sort()) {
    const m = LOCK_NAME.exec(name);
    if (m === null) continue;
    const [digest, n] = [m[1], Number(m[2])];
    if (log.results.has(slotOf(digest, n))) continue;
    let outcome = written(digest);
    if (outcome === null && laterResult(digest, n)) outcome = "approved again";
    if (outcome === null && log.drops.has(slotOf(digest, n))) outcome = "dropped";
    if (outcome === null) pending = true;
    else lines.push(resultLine(now, digest, n, outcome));
  }
  // Any drop or later approval, whatever came after it, unless one says recorded.
  for (const [k, outcomes] of [...log.results.entries()].sort()) {
    if (!outcomes.some((o) => SETTLE_AGAIN.includes(o)) || outcomes.includes("recorded")) continue;
    const [digest, n] = k.split(" ");
    if (written(digest) === "recorded") {
      lines.push(resultLine(now, digest, Number(n), "recorded"));
    }
  }
  return { lines, pending };
}

// The finding text: the body `readDestination` was given for each issue,
// kept by the `api` it was handed, so no second request is made for it.
const LISTING =
  /^\/repos\/[^/?]+\/[^/?]+\/issues\?state=all&sort=created&direction=asc&per_page=[0-9]+&page=[0-9]+$/;

/**
 * `api` that keeps the body of each issue an issue listing answers: `bodies`
 * maps its number to the body, or to false when two answers differ.
 * @param {{ request: Function }} api
 */
export function keeping(api) {
  const bodies = new Map();
  const request = async (req) => {
    const answer = await api.request(req);
    const listing =
      isObject(req) &&
      req.method === "GET" &&
      typeof req.path === "string" &&
      LISTING.test(req.path);
    if (listing && isObject(answer) && answer.status === 200 && Array.isArray(answer.body)) {
      for (const issue of answer.body) {
        if (!isObject(issue) || !positive(issue.number)) continue;
        const body = typeof issue.body === "string" ? issue.body : null;
        const before = bodies.get(issue.number);
        bodies.set(issue.number, before === undefined || before === body ? body : false);
      }
    }
    return answer;
  };
  return { api: Object.freeze({ request }), bodies };
}

const CONCEPT_LABEL = "Concept id (provisional)";

/**
 * Finding `n`'s fields, as `{ label, value }` under FINDING_LABELS, from a
 * Report issue's body whose first line is the delivery marker of `delivery`
 * and whose `content` fits the text after it; null for any other body.
 * @param {unknown} body
 * @param {string} delivery
 * @param {number} n
 */
export function findingOf(body, delivery, n) {
  if (typeof body !== "string") return null;
  const line = firstLine(body);
  if (!line.startsWith(MARKER_PREFIX) || !line.endsWith(MARKER_SUFFIX)) return null;
  let marker;
  try {
    marker = JSON.parse(line.slice(MARKER_PREFIX.length, -MARKER_SUFFIX.length));
  } catch {
    return null;
  }
  if (!deliveryMarkerFits(marker) || marker.part !== "report" || marker.delivery !== delivery) {
    return null;
  }
  if (`${MARKER_PREFIX}${canonical(marker)}${MARKER_SUFFIX}` !== line) return null;
  const rest = restOf(body);
  if (rest === null || sha256(normalised(rest)) !== marker.content) return null;
  const blocks = blocksOf(normalised(rest));
  if (blocks === null) return null;
  const at = blocks.findIndex((b) => Object.hasOwn(b, "heading") && b.heading === `Finding ${n}`);
  if (at === -1) return null;
  const fields = [];
  let next = 0;
  for (const b of blocks.slice(at + 1)) {
    if (!Object.hasOwn(b, "label")) return null;
    if (b.label === CONCEPT_LABEL) return fields;
    const k = FINDING_LABELS.indexOf(b.label, next);
    if (k === -1) return null;
    next = k + 1;
    fields.push({ label: b.label, value: b.value });
  }
  return null;
}

const dateOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Each row's `findings/<concept-id>.md` text, or null for a row one of whose
 * reports cannot be read: its Next reads `held: report unreadable`.
 * @param {{ rows: object[] }} result
 * @param {{ issues: object[] }} destination
 * @param {Map<number, string | null | false>} bodies
 */
export function findingTexts(result, destination, bodies) {
  return result.rows.map((row) => {
    const parts = row.occurrences.map((o) => {
      const issue = destination.issues.find((i) => i.number === o.issue && i.result === "report");
      const fields =
        issue === undefined ? null : findingOf(bodies.get(o.issue), issue.delivery, o.finding);
      return fields === null
        ? null
        : [
            `## report ${dateOf(o.time)} F${o.finding}`,
            ...fields.map((f) => field(f.label, f.value)),
          ];
    });
    const text = parts.includes(null)
      ? null
      : `${[`# ${row.concept}`, ...parts.flat()].join("\n\n")}\n`;
    return { concept: row.concept, text };
  });
}

/**
 * The approval the record being previewed would need: `{ record, issue,
 * replaced }` for a draft `{ concept, kind, values }` on the fresh rebuild, or
 * null when the concept has no row there.
 * @param {{ concept: string, kind: string, values: object }} draft
 * @param {{ rows: object[] }} result
 * @param {{ source: number }} settings
 */
export function recordFor(draft, result, settings) {
  const row = result.rows.find((r) => r.concept === draft.concept);
  if (row === undefined) return null;
  const occurrences = row.occurrences
    .map((o) => ({ delivery: o.delivery, finding: o.finding }))
    .sort((a, b) =>
      a.delivery < b.delivery ? -1 : a.delivery > b.delivery ? 1 : a.finding - b.finding,
    );
  const first = [...row.occurrences].sort((a, b) => a.time - b.time || a.issue - b.issue)[0];
  const replaced = replacedOf(row, draft.kind);
  return {
    record: {
      kind: draft.kind,
      scope: { source: settings.source, concept: draft.concept, occurrences },
      replaces: replaced?.record ?? null,
      values: draft.values,
    },
    issue: first.issue,
    replaced,
  };
}

// Rebuild orders a row's records as it judges them, so the last applied one
// of a kind is the current one; for a close, the latest is the last that was
// applied, unverifiable or incomplete.
const LATEST_CLOSE = ["applied", "unverifiable", "incomplete"];
function replacedOf(row, kind) {
  const counted = kind === "close" ? LATEST_CLOSE : ["applied"];
  return row.records.filter((r) => r.kind === kind && counted.includes(r.result)).at(-1) ?? null;
}

const DRAFT_KEYS = ["concept", "kind", "values"];
function draftOf(text) {
  let draft;
  try {
    draft = JSON.parse(text);
  } catch {
    return null;
  }
  const fitsDraft =
    isObject(draft) &&
    Object.keys(draft).length === DRAFT_KEYS.length &&
    DRAFT_KEYS.every((k) => Object.hasOwn(draft, k)) &&
    isConcept(draft.concept) &&
    typeof draft.kind === "string" &&
    isObject(draft.values);
  return fitsDraft ? draft : null;
}

const USAGE = [
  "usage: response-source.mjs policy --run <run folder>",
  "       response-source.mjs probe --ledger <path>",
  "       response-source.mjs rebuild --run <run folder>",
  "       response-source.mjs preview --run <run folder> --draft <file>",
  "       response-source.mjs submit --run <run folder> --approved <digest>",
].join("\n");

const OPTIONS = {
  policy: { "--run": runPath },
  probe: { "--ledger": ledgerPath },
  rebuild: { "--run": runPath },
  preview: { "--run": runPath, "--draft": (v) => DRAFT_NAME.test(v) },
  submit: { "--run": runPath, "--approved": isDigest },
};

function parse(argv) {
  if (!Array.isArray(argv) || argv.length === 0 || !Object.hasOwn(OPTIONS, argv[0])) return null;
  const [command, ...rest] = argv;
  const wanted = OPTIONS[command];
  const given = {};
  for (let i = 0; i < rest.length; i += 2) {
    const [name, value] = [rest[i], rest[i + 1]];
    if (!Object.hasOwn(wanted, name) || Object.hasOwn(given, name)) return null;
    if (typeof value !== "string" || value === "" || value.startsWith("--")) return null;
    if (!wanted[name](value)) return null;
    given[name] = value;
  }
  if (!Object.keys(wanted).every((name) => Object.hasOwn(given, name))) return null;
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

async function accountOf(api) {
  try {
    const answer = await api.request({ method: "GET", path: "/user" });
    return answer.status === 200 && positive(answer.body?.id) ? answer.body.id : null;
  } catch {
    return null;
  }
}

/**
 * Rule 2, then, with a confidential policy, the clone's depth, the login,
 * `readDestination` and `rebuild`: `{ stop }` with the source that could not
 * be read, `{ answer }` for a policy that is not confidential, or everything
 * read. `account` adds the id `GET /user` answers.
 */
async function readSources({ runner, spawn, env, fetch }, { board = null, account = false } = {}) {
  const policy = trustedPolicy(runner);
  if (Object.hasOwn(POLICY_STOPS, policy.answer)) return { stop: POLICY_STOPS[policy.answer] };
  if (policy.answer !== "confidential") return { answer: policy.answer };
  const isShallow = shallow(runner);
  if (isShallow === null) return { stop: "git unavailable" };
  if (isShallow) return { stop: "git history shallow" };
  const token = loginToken(spawn, env);
  if (token === null) return { stop: "login unavailable" };
  const kept = keeping(githubApi({ token, fetch }));
  const { api } = kept;
  let id = null;
  if (account) {
    id = await accountOf(api);
    if (id === null) return { stop: "login unavailable" };
  }
  const { settings } = policy;
  try {
    const destination = await readDestination({ api, settings });
    const sources = gitSources({ runner, api, commit: policy.commit });
    const result = await rebuild({ settings, destination, sources, board });
    return { policy, settings, api, bodies: kept.bodies, account: id, destination, result };
  } catch {
    return { stop: "Reporting destination unavailable" };
  }
}

async function probeCommand(ctx) {
  const read = await readSources(ctx);
  if (read.stop !== undefined) return notChecked(read.stop);
  if (read.answer !== undefined) return said(0, `policy: ${read.answer}`);
  const ledger = readLedgerAt(ctx.runner, read.policy.commit, ctx.parsed.given["--ledger"]);
  if (ledger === null) return notChecked("findings ledger unavailable");
  return said(0, `respond: ${respondTo(read.result, ledgerIds(ledger)) ? "yes" : "no"}`);
}

async function policyCommand(ctx) {
  const policy = trustedPolicy(ctx.runner);
  if (Object.hasOwn(POLICY_STOPS, policy.answer)) return notChecked(POLICY_STOPS[policy.answer]);
  return said(0, `policy: ${policy.answer}`);
}

async function rebuildCommand(ctx) {
  const places = placesOf(ctx.parsed.given["--run"]);
  checkFolders(places);
  const before = readText(places.rebuild);
  const board = before === null ? null : JSON.parse(before);
  // A file that is no board stops here, before any source names itself the
  // cause; `null` is how boardKeys reads a missing file, never a file's text.
  if (before !== null && board === null) throw folderError();
  boardKeys(board);
  const read = await readSources(ctx, { board, account: true });
  if (read.stop !== undefined) return notChecked(read.stop);
  if (read.answer !== undefined) return said(0, `policy: ${read.answer}`);
  const log = activityOf(readText(places.activity));
  confidentialFolders(places);
  for (const { concept, text } of findingTexts(read.result, read.destination, read.bodies)) {
    if (text === null) removeFile(places.finding(concept));
    else writeBeside(places.finding(concept), text);
  }
  writeBeside(places.rebuild, `${JSON.stringify(read.result)}\n`);
  const { lines, pending } = settle({
    result: read.result,
    destination: read.destination,
    settings: read.settings,
    account: read.account,
    places,
    log,
    now: ctx.now,
  });
  for (const line of lines) appendLine(places.activity, line);
  return said(0, "Reporting destination: checked", `pending approval: ${pending ? "yes" : "no"}`);
}

async function previewCommand(ctx) {
  const refused = (reason) => said(4, `refused: ${reason}`);
  const places = placesOf(ctx.parsed.given["--run"]);
  checkFolders(places);
  const text = readText(places.draft(ctx.parsed.given["--draft"]));
  const draft = text === null ? null : draftOf(text);
  if (draft === null) return refused("draft not valid");
  const read = await readSources(ctx);
  if (read.stop !== undefined) return refused(read.stop);
  if (read.answer !== undefined) return refused("outside the reporting policy");
  const built = recordFor(draft, read.result, read.settings);
  if (built === null) return refused("concept not on the board");
  let body;
  try {
    body = recordBody(built.record);
  } catch {
    return refused("draft not valid");
  }
  const replacedBody =
    built.replaced === null
      ? null
      : read.destination.comments.find((c) => c.id === built.replaced.comment)?.body;
  if (replacedBody === undefined) return refused("Reporting destination unavailable");
  const digest = sha256(body);
  const stored = { version: 1, issue: built.issue, record: built.record, settings: read.settings };
  confidentialFolders(places);
  writeBeside(places.pending(digest), `${JSON.stringify(stored)}\n`);
  const covers = read.result.rows
    .find((r) => r.concept === draft.concept)
    .occurrences.map((o) => `covers: report ${dateOf(o.time)} F${o.finding}, issue ${o.issue}`);
  return {
    code: 0,
    stdout: [
      body,
      ...covers,
      `replaces: ${replacedBody === null ? "nothing" : replacedBody}`,
      `digest: ${digest}`,
    ]
      .map((l) => `${l}\n`)
      .join(""),
    stderr: "",
  };
}

const SUBMITTED = { recorded: 0, refused: 5, unconfirmed: 6 };

// The checks `submit` makes holding the lock, and the one call: the outcome to
// log, `not sent: <reason>` included.
async function sendOnce(ctx, { places, digest, n, stored, state }) {
  const read = await readSources(ctx, { account: true });
  if (read.stop !== undefined) return `not sent: ${read.stop}`;
  if (read.answer !== undefined) return "not sent: approve again";
  const written = writtenOf({
    result: read.result,
    destination: read.destination,
    settings: read.settings,
    digest,
    account: read.account,
    stored,
  });
  if (written === "recorded") return "recorded";
  const fresh = recordFor(
    {
      concept: stored.record.scope.concept,
      kind: stored.record.kind,
      values: stored.record.values,
    },
    read.result,
    read.settings,
  );
  const outOfDate =
    fresh === null ||
    canonical(read.settings) !== canonical(stored.settings) ||
    canonical(fresh.record.scope) !== canonical(stored.record.scope) ||
    fresh.record.replaces !== stored.record.replaces;
  if (outOfDate) return "not sent: approve again";
  // The sources took time: a drop or a result may have come in meanwhile.
  const now = activityOf(readText(places.activity));
  const k = slotOf(digest, n);
  // A rebuild meanwhile may have found the record written: that stands.
  if (now.results.get(k)?.includes("recorded")) return "recorded";
  if (now.drops.has(k) || now.results.has(k)) return "not sent: approve again";
  appendLine(places.activity, `${timeOf(ctx.now)} agent: sending ${digest} ${n}`);
  state.sent = true;
  const answer = await submitRecord({
    api: read.api,
    settings: read.settings,
    issue: stored.issue,
    record: stored.record,
    approved: digest,
  });
  return answer.outcome;
}

async function submitCommand(ctx) {
  const notSent = (reason) => said(3, `not sent: ${reason}`);
  const places = placesOf(ctx.parsed.given["--run"]);
  const digest = ctx.parsed.given["--approved"];
  checkFolders(places);
  const log = activityOf(readText(places.activity));
  const n = log.approvals.get(digest) ?? 0;
  const k = slotOf(digest, n);
  // A dropped approval is never spent, even before anything was sent for it.
  const spent = log.sending.has(k) || log.results.has(k) || log.drops.has(k);
  if (n === 0 || spent) return notSent("no approval");
  const stored = storedOf(places, digest);
  if (stored === null) return notSent("no approval");
  if (!takeLock(places.lock(digest, n), places.pendingFolder)) return notSent("already sending");
  const state = { sent: false };
  let outcome;
  try {
    outcome = await sendOnce(ctx, { places, digest, n, stored, state });
  } catch {
    // Before the sending line is on disk nothing is sent, so the approval
    // is spent and another is needed; after it, whether a write landed is not known.
    outcome = state.sent ? "unconfirmed" : "not sent: approve again";
  }
  appendLine(places.activity, resultLine(ctx.now, digest, n, outcome));
  if (Object.hasOwn(SUBMITTED, outcome)) return said(SUBMITTED[outcome], outcome);
  return said(3, outcome);
}

const COMMANDS = {
  policy: policyCommand,
  probe: probeCommand,
  rebuild: rebuildCommand,
  preview: previewCommand,
  submit: submitCommand,
};

async function commandOf({ argv, env, spawn, fetch, now }) {
  const parsed = parse(argv);
  if (parsed === null) return { code: 2, stdout: "", stderr: `${USAGE}\n` };
  const runner = gitRunner(spawn, env);
  return COMMANDS[parsed.command]({ parsed, runner, spawn, env, fetch, now });
}

/**
 * The script: each command's lines and exit code, from what it is given. It
 * catches every throw and answers one fixed line for it.
 * @param {{ argv: string[], env: object, spawn: Function, fetch: Function, now: () => number }} options
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export async function main({ argv, env, spawn, fetch, now } = {}) {
  try {
    return await commandOf({ argv, env, spawn, fetch, now });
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
