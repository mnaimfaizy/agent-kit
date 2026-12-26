// The Confidential delivery publisher, `agent-kit security publish`: it checks
// a Sealed transfer and its trusted inputs before it reads any secret, then
// delivers through the existing modules over a Checkpoint folder and the
// GitHub API. Dormant: the build's stage refuses every call. Its rules and
// order are in docs/design/confidential-publisher.md.
// See ADR 0075

import { randomBytes, randomUUID } from "node:crypto";
import {
  closeSync,
  constants as fs,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import { CREDENTIAL_VARS } from "../deep-scan/credential-names.mjs";
import { deliveryPublisher, executionFault } from "./audit-delivery.mjs";
import { openTransfer, qualifyTransferTool, transferKeySet } from "./audit-transfer.mjs";
import {
  confidentialDestination,
  deliveryParts,
  installationRepositories,
} from "./confidential-destination.mjs";
import { BUILD_STAGE, readReportingPolicy } from "./eligibility.mjs";
import { CLI_VERSION } from "../tags.mjs";

/** The command's options, each a string given once: what `cli/src/cli.mjs` parses with. */
export const PUBLISH_OPTIONS = Object.freeze(
  Object.fromEntries(
    [
      "policy-file",
      "execution-file",
      "transfer",
      "not-after",
      "tool",
      "checkpoints",
      "receipt",
    ].map((name) => [name, Object.freeze({ type: "string", multiple: true })]),
  ),
);
const PATH_OPTIONS = Object.keys(PUBLISH_OPTIONS).filter((name) => name !== "not-after");

export const TOKEN_VAR = "AGENT_KIT_REPORTING_TOKEN";
export const IDENTITIES_VAR = "AGENT_KIT_TRANSFER_IDENTITIES";
const FACTORY_NAMES = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "AGENT_KIT_APP_PRIVATE_KEY",
  ...CREDENTIAL_VARS,
]);
const KIT_TOKEN = /^AGENT_KIT_[A-Z0-9_]*_TOKEN$/;
// As `openTransfer` reads an identity.
const IDENTITY = /^AGE-SECRET-KEY-PQ-1[02-9AC-HJ-NP-Z]+$/;
// GitHub's prefix for an App installation token; it does not show which App minted it.
const INSTALLATION_PREFIX = "ghs_";

const ORIGIN = "https://api.github.com";
const USER_AGENT = "agent-kit-confidential-publisher";
const API_VERSION = "2022-11-28";
const REQUEST_MS = 30_000;
// The policy and the Execution identity are small; a larger file is not one.
const INPUT_LIMIT = 1_048_576;

const CHECKPOINT_KEY = /^audit-delivery-[0-9a-f]{64}$/;
const REVISION_FILE = /^([1-9][0-9]*)\.json$/;
const TEMPORARY = ".tmp-";

const EXITS = { delivered: 0, refused: 1, pending: 3, "in-progress": 3, suspended: 4 };

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const result = (status, reason) =>
  Object.freeze(reason === undefined ? { status } : { status, reason });
const refused = (reason) => result("refused", reason);

// A refusal that ends the order at its step; any other throw is `internal`.
class Refusal extends Error {
  constructor(reason) {
    super("refused");
    this.reason = reason;
  }
}
const refuse = (reason) => {
  throw new Refusal(reason);
};

// Every store and API failure leaves through these, with a fixed message and
// no cause, so no path, token or answer travels in an error.
const storeError = () => new Error("the Checkpoint folder could not be used");
const apiError = () => new Error("the GitHub API request failed");

function usageOf(parsed) {
  if (!isRecord(parsed) || !isRecord(parsed.values) || !Array.isArray(parsed.positionals)) {
    refuse("usage");
  }
  const { values, positionals } = parsed;
  if (positionals.length !== 1 || positionals[0] !== "publish") refuse("usage");
  const given = {};
  for (const name of Object.keys(values)) {
    if (!Object.hasOwn(PUBLISH_OPTIONS, name)) refuse("usage");
  }
  for (const name of Object.keys(PUBLISH_OPTIONS)) {
    const list = Object.hasOwn(values, name) ? values[name] : undefined;
    if (!Array.isArray(list) || list.length !== 1) refuse("usage");
    const [value] = list;
    if (typeof value !== "string" || value === "") refuse("usage");
    given[name] = value;
  }
  for (const name of PATH_OPTIONS) if (!isAbsolute(given[name])) refuse("usage");
  if (!/^(?:0|[1-9][0-9]*)$/.test(given["not-after"])) refuse("usage");
  const notAfter = Number(given["not-after"]);
  if (!Number.isSafeInteger(notAfter)) refuse("usage");
  let exists = true;
  try {
    lstatSync(given.receipt);
  } catch (error) {
    if (error?.code !== "ENOENT") refuse("usage");
    exists = false;
  }
  if (exists) refuse("usage");
  return {
    policy: given["policy-file"],
    execution: given["execution-file"],
    transfer: given.transfer,
    notAfter,
    tool: given.tool,
    checkpoints: given.checkpoints,
    receipt: given.receipt,
  };
}

// Names only: a value is never read, so a secret's getter does not run here.
function holdsFactoryCredential(env) {
  return Object.keys(env).some(
    (name) => FACTORY_NAMES.has(name) || (KIT_TOKEN.test(name) && name !== TOKEN_VAR),
  );
}

function readSmall(path, reason) {
  try {
    const info = lstatSync(path);
    if (!info.isFile() || info.size > INPUT_LIMIT) refuse(reason);
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error instanceof Refusal) throw error;
    return refuse(reason);
  }
}

function readJson(path, reason) {
  const text = readSmall(path, reason);
  try {
    return JSON.parse(text);
  } catch {
    return refuse(reason);
  }
}

const me = () => process.getuid();
const ownedBy = (info, uids) => uids.includes(info.uid);

/**
 * Whether `path` may be the Checkpoint folder: a real folder with no link at
 * or above it and no `.git` entry in it or any folder above, owned by the
 * running user and writable by no one else, each folder above owned by that
 * user or root and not writable by others unless sticky.
 * @param {string} path an absolute path
 * @param {(path: string) => object} [stat] `lstatSync`; another only from the suites, to stand in for an owner they cannot make; the publisher passes none
 * @returns {boolean}
 */
export function checkpointFolderSafe(path, stat = lstatSync) {
  try {
    if (typeof path !== "string" || !isAbsolute(path) || realpathSync(path) !== path) return false;
    const own = stat(path);
    if (!own.isDirectory() || !ownedBy(own, [me()]) || (own.mode & 0o022) !== 0) return false;
    for (let at = path; ; at = dirname(at)) {
      if (at !== path) {
        const info = stat(at);
        if (!info.isDirectory() || !ownedBy(info, [me(), 0])) return false;
        if ((info.mode & 0o002) !== 0 && (info.mode & 0o1000) === 0) return false;
      }
      if (hasEntry(join(at, ".git"))) return false;
      if (dirname(at) === at) return true;
    }
  } catch {
    return false;
  }
}

function hasEntry(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function keyFolder(root, key) {
  if (typeof key !== "string" || !CHECKPOINT_KEY.test(key)) throw storeError();
  return join(root, key);
}

// The key's folder, or null when it is not there; anything but a real folder
// of the running user's, writable by no one else, is an error.
function existingFolder(folder) {
  let info;
  try {
    info = lstatSync(folder);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw storeError();
  }
  if (!info.isDirectory() || !ownedBy(info, [me()]) || (info.mode & 0o022) !== 0) {
    throw storeError();
  }
  return folder;
}

function revisionsIn(folder) {
  const held = new Set();
  for (const name of readdirSync(folder)) {
    const m = REVISION_FILE.exec(name);
    if (m) held.add(Number(m[1]));
  }
  return held;
}

function readRevision(folder, n) {
  const fd = openSync(join(folder, `${n}.json`), fs.O_RDONLY | fs.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || !ownedBy(info, [me()]) || (info.mode & 0o022) !== 0) throw storeError();
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally {
    closeSync(fd);
  }
}

function flushFolder(folder) {
  const fd = openSync(folder, fs.O_RDONLY | fs.O_DIRECTORY);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * The `store` `deliveryPublisher` takes, over a Checkpoint folder that
 * `checkpointFolderSafe` accepted: revision `n` of a key is `<key>/<n>.json`,
 * linked once and never changed.
 * @param {string} root
 * @returns {{ get: (key: string) => Promise<object | undefined>, put: (key: string, value: object, opts: { expect: number | null }) => Promise<boolean> }}
 */
export function checkpointStore(root) {
  return {
    async get(key) {
      try {
        const folder = existingFolder(keyFolder(root, key));
        if (folder === null) return undefined;
        const held = revisionsIn(folder);
        let n = 0;
        while (held.has(n + 1)) n += 1;
        if (n === 0) return undefined;
        const value = readRevision(folder, n);
        if (!isRecord(value) || value.revision !== n) throw storeError();
        return value;
      } catch {
        throw storeError();
      }
    },
    async put(key, value, { expect } = {}) {
      try {
        return putRevision(root, key, value, expect);
      } catch {
        throw storeError();
      }
    },
  };
}

function putRevision(root, key, value, expect) {
  if (!(expect === null || (Number.isSafeInteger(expect) && expect >= 1))) throw storeError();
  if (!isRecord(value) || value.revision !== (expect ?? 0) + 1) throw storeError();
  const folder = keyFolder(root, key);
  if (expect === null) {
    try {
      mkdirSync(folder, { mode: 0o700 });
      flushFolder(root);
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
    }
  }
  if (existingFolder(folder) === null) return false;
  if (expect !== null && !hasEntry(join(folder, `${expect}.json`))) return false;
  const temporary = join(folder, `${TEMPORARY}${randomBytes(16).toString("hex")}`);
  const fd = openSync(temporary, fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL | fs.O_NOFOLLOW, 0o600);
  try {
    try {
      // On a descriptor `writeFileSync` writes until every byte is written, so a
      // short write is never flushed and linked as a revision.
      writeFileSync(fd, JSON.stringify(value));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, join(folder, `${value.revision}.json`));
    } catch (error) {
      if (error?.code === "EEXIST") return false;
      throw error;
    }
  } finally {
    try {
      unlinkSync(temporary);
    } catch {
      // A temporary name is never read, so one left behind is harmless.
    }
  }
  flushFolder(folder);
  return true;
}

/**
 * `api.request` for the destination, over `fetch`, holding the token only in
 * its closure and sending it only in `Authorization` to the GitHub API.
 * @param {{ token: string, fetch: typeof globalThis.fetch }} options
 * @returns {{ request: (req: { method: string, path: string, body?: object }) => Promise<{ status: number, headers: Record<string, string>, body: unknown }> }}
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

function identitiesOf(text) {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return refuse("credential-missing");
  }
  if (!isRecord(value) || Object.getPrototypeOf(value) !== Object.prototype) {
    refuse("credential-missing");
  }
  for (const identity of Object.values(value)) {
    if (typeof identity !== "string" || !IDENTITY.test(identity)) refuse("credential-missing");
  }
  return value;
}

// Steps 1 to 15: the inputs `deliver` takes, or a Refusal.
async function prepare(parsed, deps) {
  const { stage, env, now, seams } = deps;
  const args = usageOf(parsed);
  if (holdsFactoryCredential(env)) refuse("factory-credential");
  if (stage.kind === "dormant") refuse("dormant");
  const read = readReportingPolicy(readSmall(args.policy, "policy-invalid"));
  if (read.reason) refuse("policy-invalid");
  const policy = read.doc;
  if (policy.delivery === "private") refuse("not-confidential");
  if (policy.destination.id === policy.source || policy.publisher === policy.owner) {
    refuse("settings-conflict");
  }
  const keys = transferKeySet(policy.transfer_keys);
  const execution = readJson(args.execution, "input-invalid");
  if (executionFault(execution) !== null) refuse("input-invalid");
  if (execution.source !== policy.source) refuse("source-mismatch");
  const qualify = seams?.qualify ?? qualifyTransferTool;
  if (!qualify(args.tool).ok) refuse("tool-unapproved");
  if (!checkpointFolderSafe(args.checkpoints)) refuse("checkpoints-unsafe");

  const token = env[TOKEN_VAR];
  const identityText = env[IDENTITIES_VAR];
  if (typeof token !== "string" || token === "") refuse("credential-missing");
  if (typeof identityText !== "string" || identityText === "") refuse("credential-missing");
  const identities = identitiesOf(identityText);
  if (!token.startsWith(INSTALLATION_PREFIX)) refuse("credential-kind");
  const destination = policy.destination.id;
  const opened = await openTransfer(
    {
      tool: args.tool,
      keys,
      identities,
      expected: { execution, destination, not_after: args.notAfter },
      ciphertext: args.transfer,
      now: now(),
    },
    seams,
  );
  if (!opened.ok) throw new Refusal(`transfer ${opened.reason}`);
  const api = githubApi({ token, fetch: deps.fetch });
  let listed;
  try {
    listed = await installationRepositories(api);
  } catch {
    refuse("reach-unreadable");
  }
  if (listed.length !== 1 || listed[0]?.id !== destination) refuse("reach-mismatch");
  return { args, policy, execution, destination, subject: opened.subject, api };
}

// Every throw before `deliver` is called is `refused`; one from it, or after
// it, is `pending`, since a create may have been sent.
async function publish(parsed, deps) {
  let ready;
  let publisher;
  let request;
  try {
    ready = await prepare(parsed, deps);
    const { args, policy, execution, destination, subject, api } = ready;
    publisher = deliveryPublisher({
      store: checkpointStore(args.checkpoints),
      destination: confidentialDestination({
        api,
        boundary: { destination, owner: policy.owner, publisher: policy.publisher },
      }),
      clock: deps.now,
      holder: randomUUID,
    });
    // The stage is dormant and no host stores Execution facts yet, so these are
    // fixed, and name only the Execution identity's own run.
    const facts = {
      run: { id: execution.execution, attempt: 1 },
      harness: "claude-code",
      kit: CLI_VERSION,
      usage: { state: "unknown" },
    };
    const parts = deliveryParts(subject);
    request = { execution, destination, subject, facts, parts, cause: "delivery" };
  } catch (error) {
    return refused(error instanceof Refusal ? error.reason : "internal");
  }
  let answer;
  try {
    answer = await publisher.deliver(request);
  } catch {
    return result("pending", "internal");
  }
  if (answer?.status !== "delivered") {
    return Object.hasOwn(EXITS, answer?.status) ? answer : result("pending", "internal");
  }
  try {
    writeFileSync(ready.args.receipt, `${JSON.stringify(answer.receipt, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
  } catch {
    return result("pending", "receipt-unwritten");
  }
  return answer;
}

const exitOf = ({ status, reason }) =>
  status === "refused" && reason === "usage" ? 2 : (EXITS[status] ?? 3);

const lineOf = ({ status, reason }) =>
  `security publish: ${status}${status !== "delivered" && reason ? ` ${reason}` : ""}`;

function checkStage(stage) {
  const kind = isRecord(stage) ? stage.kind : undefined;
  if (kind === "dormant") return Object.freeze({ kind });
  if (kind === "preview" && typeof stage.version === "string" && stage.version) {
    return Object.freeze({ kind, version: stage.version });
  }
  throw new TypeError('the stage must be { kind: "dormant" } or { kind: "preview", version }');
}

function bind({ stage, fetch, env, now, seams }) {
  const deps = { stage: checkStage(stage), fetch, env, now, seams };
  return async (parsed, { stdout }) => {
    const outcome = await publish(parsed, deps);
    // A failing stdout changes neither the receipt nor the exit.
    try {
      stdout(lineOf(outcome));
    } catch {}
    return Object.freeze({ ...outcome, exit: exitOf(outcome) });
  };
}

/**
 * Test only: the publisher at another stage, with another `fetch`,
 * environment and clock, and `seams` passed to `openTransfer`. Only suites
 * under scripts/ may call it; a static test fails on any other caller.
 * @param {{ stage: { kind: "dormant" } | { kind: "preview", version: string }, fetch: typeof globalThis.fetch, env: Record<string, string | undefined>, now?: () => number, seams?: object }} options
 * @returns {{ run: (parsed: object | null, io: { stdout: (line: string) => void }) => Promise<{ status: string, reason?: string, exit: number }> }}
 */
export function createPublisher({ stage, fetch, env, now = Date.now, seams } = {}) {
  return Object.freeze({ run: bind({ stage, fetch, env, now, seams }) });
}

/**
 * `agent-kit security publish`, at the build's stage: one result line on
 * stdout, and its exit code.
 * @param {object | null} parsed `parseArgs` over `PUBLISH_OPTIONS`, or null when it threw
 * @param {{ env: Record<string, string | undefined>, stdout: (line: string) => void }} io
 * @returns {Promise<number>}
 */
export async function runSecurityPublish(parsed, { env, stdout }) {
  const run = bind({ stage: BUILD_STAGE, fetch: globalThis.fetch, env, now: Date.now });
  return (await run(parsed, { stdout })).exit;
}
