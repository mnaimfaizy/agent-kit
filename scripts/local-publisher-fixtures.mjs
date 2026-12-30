// What the suites of `security publish-local` share: one made-up computer in a
// temporary folder, where the test's own account is the publisher's and the
// spool is shown as another account's. Every id, key and name is made up.

import assert, { AssertionError } from "node:assert/strict";
import { fork, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { identityOf } from "../cli/src/factory/run/confidential-record.mjs";
import { deliveryIdentity } from "../cli/src/security/audit-delivery.mjs";
import {
  createLocalPublisher,
  PUBLISH_LOCAL_OPTIONS,
} from "../cli/src/security/local-publisher.mjs";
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

/** A new computer with valid settings, safe folders and the engine's policy. */
export function makeHost(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "publish-local-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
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
  const canaries = [randomBytes(24).toString("hex"), randomBytes(24).toString("hex")];
  writeFileSync(at("app-key"), canaries[0], { mode: 0o600 });
  writeFileSync(at("identities"), canaries[1], { mode: 0o600 });
  writeFileSync(at("spool", "policy.json"), policyText("orchestrate"), { mode: 0o640 });
  const host = {
    root,
    at,
    canaries,
    settings(over = {}) {
      const all = {
        version: 1,
        source: SOURCE,
        destination: DESTINATION,
        owner: OWNER,
        publisher: PUBLISHER,
        app: 7340011,
        installation: 7340012,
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

/**
 * One call in this process, at a stage that lets it go on.
 * @returns {Promise<{ exit: number, lines: string[], tried: object[] }>} `tried` is what reached
 *   the step after the copy
 */
export async function call(host, over = {}) {
  const {
    args = ["publish-local", "--settings", host.at("settings.json")],
    request,
    stage = PREVIEW,
    env = {},
    now = () => NOW,
    deliver = () => {},
    look = {},
    accounts = {},
  } = over;
  const lines = [];
  const tried = [];
  const failed = [];
  const publisher = createLocalPublisher({
    stage,
    env,
    now,
    deliver: async (copy) => {
      tried.push(copy);
      try {
        await deliver(copy);
      } catch (error) {
        // The command keeps every error of a request to itself, a suite's assertion too.
        if (error instanceof AssertionError) failed.push(error);
        throw error;
      }
    },
    accounts: { look: lookIn(host.root, look), socket: host.at("docker.sock"), ...accounts },
  });
  const options = parse(request === undefined ? args : [...args, "--request", request]);
  const exit = await publisher.run(options, { stdout: (line) => lines.push(line) });
  if (failed.length > 0) throw failed[0];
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
export function callProcess(t, host, name, { stops = [], request } = {}) {
  const given = { root: host.root, name, stops, request };
  const child = fork(PROCESS, [JSON.stringify(given)], {
    env: {},
    execArgv: [],
    stdio: ["ignore", "ignore", "pipe", "ipc"],
  });
  t.after(() => child.kill("SIGKILL"));
  const lines = [];
  let errors = "";
  child.on("message", (line) => lines.push(line));
  child.stderr.on("data", (text) => (errors += text));
  const ended = once(child, "close").then(([exit, signal]) => ({ exit, signal, lines, errors }));
  const isOver = () => child.exitCode !== null || child.signalCode !== null;
  const flag = (stop, end) => host.at(`${name}.${stop}.${end}`);
  return {
    pid: child.pid,
    ended,
    kill: () => child.kill("SIGKILL"),
    async reached(stop) {
      const isThere = () => existsSync(flag(stop, "reached"));
      await until(() => isThere() || isOver(), `${name} at ${stop}`);
      assert.ok(isThere(), `${name} ended before ${stop}: ${lines} ${errors}`);
    },
    go: (stop) => writeFileSync(flag(stop, "go"), ""),
  };
}
