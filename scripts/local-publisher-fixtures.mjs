// What the suites of `security publish-local` share: one made-up computer in a
// temporary folder, where the test's own account is the publisher's and the
// spool is shown as another account's. Every id, key and name is made up.

import assert, { AssertionError } from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs, {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { identityOf } from "../cli/src/factory/run/confidential-record.mjs";
import { STARTER_VAR } from "../cli/src/host-starter.mjs";
import { deliveryIdentity } from "../cli/src/security/audit-delivery.mjs";
import {
  createLocalPublisher,
  PUBLISH_LOCAL_OPTIONS,
} from "../cli/src/security/local-publisher.mjs";
import { passed, resultOf, standInTool } from "./host-check-fixtures.mjs";
import {
  ACTIVE_KEY,
  DESTINATION,
  OWNER,
  policyText,
  PREVIEW,
  PUBLISHER,
  SOURCE,
} from "./reporting-eligibility-fixtures.mjs";

export const NOW = 1_800_000_000_000;
export const MINUTE = 60_000;
export const ME = process.getuid();
export const ENGINE = ME + 1;
const APP = 7340011;
const INSTALLATION = 7340012;
const PROCESS = fileURLToPath(new URL("local-publisher-process.mjs", import.meta.url));

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const json = (path) => JSON.parse(readFileSync(path, "utf8"));
export const modeOf = (path) => (statSync(path).mode & 0o7777).toString(8);

/** Shows the spool, and whatever is in it, as the engine's. `over` changes how single paths look. */
export const lookIn =
  (root, over = {}) =>
  (path, info) => ({
    uid: path.startsWith(join(root, "spool")) ? ENGINE : info.uid,
    gid: info.gid,
    mode: info.mode,
    ...over[path],
  });

let made;
/** The App's key pair, made once in each process that asks for it. */
function appKey() {
  made ??= generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { pem: made.privateKey, pub: made.publicKey };
}
/** A text in the form of an age identity, which opens nothing. */
const newIdentity = () =>
  `AGE-SECRET-KEY-PQ-1${randomBytes(29).toString("hex").toUpperCase().replaceAll("1", "Q").replaceAll("B", "Z")}`;

// Beside the computer's folder, so that two looks at it can be compared.
const toolFolder = (root) => `${root}-tool`;

/** The host's package tool is made up: it passes every check unless a test gives it another plan. */
export const toolOf = (host, plan = [passed()]) => standInTool(toolFolder(host.root), plan);

/** What the private note says of the package after calls that the made-up tool passed. */
export const checked = (after = "passed") => ({ archive: resultOf().archive.sha256, after });

/** A new computer with valid settings, safe folders and the engine's policy. */
export function makeHost(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "publish-local-")));
  const endings = [];
  t.after(async () => {
    const failed = [];
    for (const end of endings) {
      try {
        await end();
      } catch (error) {
        failed.push(error);
      }
    }
    rmSync(root, { recursive: true, force: true });
    rmSync(toolFolder(root), { recursive: true, force: true });
    assert.deepEqual(failed, []);
  });
  const at = (...names) => join(root, ...names);
  for (const [name, mode] of [
    ["spool", 0o2750],
    ["receipts", 0o2750],
    ["checkpoints", 0o700],
    ["working", 0o700],
  ]) {
    mkdirSync(at(name));
    chmodSync(at(name), mode);
  }
  mkdirSync(toolFolder(root));
  standInTool(toolFolder(root), [passed()]);
  const identity = newIdentity();
  writeFileSync(at("app-key"), appKey().pem, { mode: 0o600 });
  writeFileSync(at("app-key.pub"), appKey().pub);
  writeFileSync(at("identities"), JSON.stringify({ [ACTIVE_KEY.id]: identity }), { mode: 0o600 });
  writeFileSync(at("spool", "policy.json"), policyText("orchestrate"), { mode: 0o640 });
  const host = {
    root,
    at,
    /** Runs at the end of the test, also of one that failed, before what was given earlier and the folder's end. */
    atEnd: (end) => endings.unshift(end),
    /** Texts that may stand in their own files alone, and in the publisher's environment. */
    canaries: [...appKey().pem.split("\n").slice(1, -2), identity],
    settings(over = {}) {
      const all = {
        version: 1,
        source: SOURCE,
        destination: DESTINATION,
        owner: OWNER,
        publisher: PUBLISHER,
        app: APP,
        installation: INSTALLATION,
        engine_account: ENGINE,
        key: at("app-key"),
        identities: at("identities"),
        age: at("age"),
        spool: at("spool"),
        receipts: at("receipts"),
        checkpoints: at("checkpoints"),
        working: at("working"),
        ...over,
      };
      writeFileSync(at("settings.json"), JSON.stringify(all), { mode: 0o600 });
    },
  };
  host.settings();
  return host;
}

export const executionOf = (claim, over = {}) => ({
  version: 1,
  source: SOURCE,
  mode: "pr",
  head: "a".repeat(40),
  base: "b".repeat(40),
  execution: `orchestrate:${SOURCE}:${claim}`,
  ...over,
});
export const nameOf = (claim) => sha256(executionOf(claim).execution);

/**
 * Leaves a request in the spool, as the engine does. `sealed` is its ciphertext,
 * or null for none. `facts` and `request` change those files before the digests
 * are taken, and `name` the folder's.
 * @returns {string} the folder's name
 */
export function addRequest(host, claim, given = {}) {
  const { sealed = `sealed ${claim}`, facts = {}, request = {}, name = nameOf(claim) } = given;
  const files = {
    "facts.json": JSON.stringify({
      version: 1,
      execution: executionOf(claim),
      destination: DESTINATION,
      key: ACTIVE_KEY.id,
      run: { id: `orc-${claim}`, attempt: 1 },
      harness: "claude-code",
      kit: "1.2.3",
      usage: { state: "unknown" },
      handover:
        sealed === null
          ? { state: "none" }
          : { state: "transfer", size: sealed.length, sha256: sha256(sealed) },
      ...facts,
    }),
    ...(sealed === null ? {} : { "transfer.age": sealed }),
  };
  const folder = host.at("spool", name);
  mkdirSync(folder);
  for (const [file, text] of Object.entries(files)) writeFileSync(join(folder, file), text);
  writeFileSync(
    join(folder, "request.json"),
    JSON.stringify({
      version: 1,
      not_after: NOW + 60 * MINUTE,
      files: Object.fromEntries(Object.entries(files).map(([file, text]) => [file, sha256(text)])),
      ...request,
    }),
  );
  return name;
}

export const receiptOf = (claim, over = {}) => ({
  version: 1,
  delivery: deliveryIdentity(executionOf(claim), DESTINATION),
  execution: executionOf(claim),
  destination: DESTINATION,
  confirmed: NOW,
  ...over,
});

/** Writes a file into the receipts folder as the publisher's account does. */
export function putReceipt(host, name, value, mode = 0o640) {
  const path = host.at("receipts", name);
  writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value));
  chmodSync(path, mode);
  return path;
}

export const noteOf = (over = {}) => ({
  version: 1,
  calls: 0,
  last: null,
  waiting: false,
  package: null,
  ...over,
});
export const putNote = (host, name, value) =>
  writeFileSync(
    host.at("working", `${name}.json`),
    typeof value === "string" ? value : JSON.stringify(value),
  );

/** What `cli/src/cli.mjs` gives the command for these arguments. */
export function parse(args) {
  try {
    return parseArgs({
      args,
      options: PUBLISH_LOCAL_OPTIONS,
      allowPositionals: true,
      strict: true,
    });
  } catch {
    return null;
  }
}

const deskPath = (host) => host.at("desk.jsonl");
/** What the token's side of the stand-in for GitHub was asked, in order. */
export const deskOf = (host) =>
  existsSync(deskPath(host))
    ? readFileSync(deskPath(host), "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
export const tokensOf = (host) => deskOf(host).flatMap(({ token }) => token ?? []);

/** The claims of the App's proof when it is signed and dated right, or a fault. */
function proofOf(host, authorization, now) {
  const [, header, claims, signature] = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization);
  const said = Buffer.from(`${header}.${claims}`);
  const pub = readFileSync(host.at("app-key.pub"));
  assert.ok(verify("sha256", said, pub, Buffer.from(signature, "base64url")), "signed by the App");
  const read = (part) => JSON.parse(Buffer.from(part, "base64url"));
  assert.deepEqual(read(header), { alg: "RS256", typ: "JWT" });
  const at = Math.floor(now / 1000);
  assert.deepEqual(read(claims), { iat: at - 60, exp: at + 540, iss: APP });
}

/**
 * A `fetch` that gives and ends tokens as GitHub does, and fails on any other
 * address. `behave` may answer a request in its own way, with `real` for the honest answer.
 */
export function deskFetch(host, { now = () => NOW, behave, onSend = () => {} } = {}) {
  const note = (value) => appendFileSync(deskPath(host), `${JSON.stringify(value)}\n`);
  const reply = (status, body = null) =>
    new Response(body === null ? null : JSON.stringify(body), { status });
  return async (href, init) => {
    const asked = `${init.method} ${href}`;
    onSend(asked);
    assert.equal(init.redirect, "manual");
    const real = () => {
      if (asked === `POST https://api.github.com/app/installations/${INSTALLATION}/access_tokens`) {
        proofOf(host, init.headers.Authorization, now());
        const token = `ghs_${randomBytes(20).toString("hex")}`;
        note({ asked: "token", token, body: JSON.parse(init.body) });
        return reply(201, { token, expires_at: new Date(now() + 60 * MINUTE).toISOString() });
      }
      if (asked === "DELETE https://api.github.com/installation/token") {
        note({ asked: "revoke", revoked: init.headers.Authorization.replace("Bearer ", "") });
        return reply(204);
      }
      note({ asked: "unexpected", address: asked });
      throw new Error("no such address");
    };
    return behave ? behave(asked, real, { note, reply, init }) : real();
  };
}

export const PENDING = { text: "security publish: pending\n", exit: 3 };
/** Stands in for the publisher's process: it says `text`, or its parts, and ends with `exit`. */
export function fakePublisher({ text, exit }) {
  const child = Object.assign(new EventEmitter(), { pid: 2 ** 30, stdout: new EventEmitter() });
  setImmediate(() => {
    for (const part of [text].flat()) child.stdout.emit("data", Buffer.from(part));
    child.emit("close", exit, null);
  });
  return child;
}

/** What the publisher was started with, by the names that the suites use. */
function copyIn(args) {
  const given = {};
  assert.equal(args.length % 2, 0);
  for (let i = 0; i < args.length; i += 2) given[args[i].slice(2)] = args[i + 1];
  return {
    name: basename(dirname(given["execution-file"])),
    policy: given["policy-file"],
    facts: given["execution-file"],
    ...(given.transfer === undefined ? {} : { transfer: given.transfer }),
    notAfter: Number(given["not-after"]),
    receipt: given.receipt,
    tool: given.tool,
    checkpoints: given.checkpoints,
  };
}

/**
 * One call in this process, at a stage that lets it go on. Unless `start` gives
 * a process, `deliver` stands in for the publisher: it gets the copy, and may
 * give an answer in place of `pending`.
 * @returns {Promise<{ exit: number, lines: string[], tried: object[] }>} `tried` holds what each
 *   publisher was started with
 */
export async function call(host, over = {}) {
  const {
    args = ["publish-local", "--settings", host.at("settings.json")],
    request,
    stage = PREVIEW,
    env = {},
    now = () => NOW,
    deliver = () => {},
    start,
    behave,
    onSend,
    limit,
    signal,
    look = {},
    accounts = {},
  } = over;
  const lines = [];
  const tried = [];
  const failed = [];
  const publisher = createLocalPublisher({
    stage,
    // What the tool sets for a command that it starts.
    env: { [STARTER_VAR]: String(process.ppid), ...env },
    now,
    limit,
    fetch: deskFetch(host, { now, behave, onSend }),
    start(given) {
      tried.push(copyIn(given.args));
      if (start !== undefined) return start(given);
      try {
        return fakePublisher(deliver(tried.at(-1), given) ?? PENDING);
      } catch (error) {
        // The command keeps every error of a request to itself, a suite's assertion too.
        if (error instanceof AssertionError) failed.push(error);
        throw error;
      }
    },
    accounts: {
      look: lookIn(host.root, look),
      socket: host.at("docker.sock"),
      hostTool: join(toolFolder(host.root), "tool.mjs"),
      ...accounts,
    },
  });
  const options = parse(request === undefined ? args : [...args, "--request", request]);
  const exit = await publisher.run(options, { stdout: (line) => lines.push(line), signal });
  if (failed.length > 0) throw failed[0];
  assert.deepEqual(
    deskOf(host).filter(({ asked }) => asked === "unexpected"),
    [],
  );
  return { exit, lines, tried };
}

/** Every path below the host with its mode and content, so that two looks can be compared. */
export function treeOf(host) {
  return readdirSync(host.root, { recursive: true })
    .sort()
    .map((name) => {
      const info = lstatSync(host.at(name));
      const text = info.isFile() ? sha256(readFileSync(host.at(name))) : "";
      return `${name} ${(info.mode & 0o7777).toString(8)} ${text}`;
    });
}

/** Records each call of node:fs in this process that names a path below `root`. */
export async function recorded(root, run) {
  const calls = [];
  const real = {};
  for (const [name, fn] of Object.entries(fs)) {
    const takesPath =
      name.endsWith("Sync") || ["open", "readFile", "createReadStream"].includes(name);
    if (typeof fn !== "function" || !takesPath) continue;
    real[name] = fn;
    fs[name] = Object.assign((...args) => {
      const path = args.find((arg) => typeof arg === "string" && arg.startsWith(root));
      if (path !== undefined) calls.push(`${name} ${path.slice(root.length + 1)}`);
      return fn(...args);
    }, fn);
  }
  syncBuiltinESMExports();
  try {
    return { answer: await run(), calls };
  } finally {
    Object.assign(fs, real);
    syncBuiltinESMExports();
  }
}

/** Lets `fn` of node:fs, which reads, fail with `code` on each path that ends with `end`. */
export async function withFault({ fn, end, code, onFault = () => {} }, run) {
  const real = fs[fn];
  let isMet = false;
  const pathOf = (to) =>
    typeof to === "number"
      ? readlinkSync(`/proc/self/fd/${to}`)
      : to.replace(/^\/proc\/self\/fd\/\d+/, (open) => readlinkSync(open));
  fs[fn] = (to, ...rest) => {
    // The code opens for reading by a number, and a stand-in that writes by a word.
    if (typeof rest[0] !== "string" && pathOf(to).endsWith(end)) {
      isMet = true;
      onFault();
      throw Object.assign(new Error(code), { code });
    }
    return real(to, ...rest);
  };
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    fs[fn] = real;
    syncBuiltinESMExports();
    assert.ok(isMet, `${fn} was called on ${end}`);
  }
}

/** A lock's text for a process that ran on this boot and is gone. */
export async function goneProcess() {
  const child = spawn("/bin/sleep", ["60"], { stdio: "ignore", detached: true });
  const ended = once(child, "exit");
  try {
    await once(child, "spawn");
    return identityOf(child.pid);
  } finally {
    child.kill("SIGKILL");
    await ended;
  }
}

/** Ends the very process that `identity` names, and none that has its number by now. */
export async function endProcess(identity) {
  const isThere = () => {
    try {
      return isDeepStrictEqual(identityOf(identity.pid), identity);
    } catch {
      return false;
    }
  };
  if (!isThere()) return;
  process.kill(identity.pid, "SIGKILL");
  await until(() => !isThere(), "the process is gone");
}

export async function until(test, what) {
  const end = Date.now() + 20_000;
  while (!test()) {
    assert.ok(Date.now() < end, `waited too long for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * One call in a process of its own. It stops at each point named in `stops`,
 * `deliver` among them, until `go` lets it on.
 */
export function callProcess(host, name, { stops = [], ...rest } = {}) {
  const given = { root: host.root, name, stops, ...rest };
  const child = fork(PROCESS, [JSON.stringify(given)], {
    env: {},
    execArgv: [],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  const lines = [];
  let errors = "";
  child.on("message", (line) => lines.push(line));
  child.stderr.on("data", (text) => (errors += text));
  const ended = once(child, "close").then(([exit, signal]) => ({ exit, signal, lines, errors }));
  host.atEnd(() => {
    child.kill("SIGKILL");
    return ended;
  });
  const isOver = () => child.exitCode !== null || child.signalCode !== null;
  const flag = (stop, end) => host.at(`${name}.${stop}.${end}`);
  return {
    pid: child.pid,
    ended,
    kill: (signal = "SIGKILL") => child.kill(signal),
    isOver,
    hasReached: (stop) => existsSync(flag(stop, "reached")),
    async reached(stop) {
      const isThere = () => existsSync(flag(stop, "reached"));
      await until(() => isThere() || isOver(), `${name} at ${stop}`);
      assert.ok(isThere(), `${name} ended before ${stop}: ${lines} ${errors}`);
    },
    go: (stop) => writeFileSync(flag(stop, "go"), ""),
  };
}
