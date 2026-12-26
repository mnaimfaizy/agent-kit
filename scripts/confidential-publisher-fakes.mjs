// What the Confidential publisher suites share: a small temporary workspace
// holding every input the command names, an environment whose two secrets
// are getters that record each read, a stand-in age behind `openTransfer`'s
// seams, a `fetch` over a fake GitHub API, and the check that nothing the
// command printed or threw holds a planted value. Every key is inert and
// every value made up.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CLI_VERSION } from "../cli/src/tags.mjs";
import { SOURCE } from "./audit-payload-fixtures.mjs";
import {
  DESTINATION as REPO_ID,
  assertCarriesNothing,
  executionOf,
  FACTS,
  START,
} from "./audit-delivery-fakes.mjs";
import {
  fakeIdentity,
  fakeKey,
  fakeSpawn,
  keySet,
  padded,
  recordFor,
} from "./audit-transfer-fakes.mjs";
export { REPO_ID, START };
// The fake GitHub API's own owner and publisher account ids, which it holds
// unless a suite names others.
export const OWNER = 7001;
export const PUBLISHER = 7002;

export const TOKEN_VAR = "AGENT_KIT_REPORTING_TOKEN";
export const IDENTITIES_VAR = "AGENT_KIT_TRANSFER_IDENTITIES";
// Recognisable stand-ins, searched for in every captured stream.
export const TOKEN = "ghs_PLANTEDreportingTOKENf00dfeed1234";
export const KEY = fakeKey(1, "active");
export const IDENTITY = fakeIdentity(1);
export const IDENTITIES = JSON.stringify({ [KEY.id]: IDENTITY });
export const NOT_AFTER = START + 60_000;
export const PREVIEW = { kind: "preview", version: "0.0.0-test" };

/** A confidential policy for the fake API's repository. */
export const policyOf = (over = {}) => ({
  version: 1,
  delivery: "confidential",
  destination: { id: REPO_ID },
  source: SOURCE.id,
  owner: OWNER,
  publisher: PUBLISHER,
  operators: [],
  profile: "workflow",
  transfer_keys: keySet(KEY),
  ...over,
});

/**
 * The Execution facts for `execution` and the file at `transfer`, or for
 * handover `none` when `transfer` is null. `kit` is the publisher's own
 * version unless `over` names another.
 */
export function factsOf(execution, transfer, over = {}) {
  let handover = { state: "none" };
  if (transfer !== null) {
    const bytes = readFileSync(transfer);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    handover = { state: "transfer", size: bytes.length, sha256 };
  }
  return {
    version: 1,
    execution,
    destination: REPO_ID,
    key: KEY.id,
    ...FACTS,
    kit: CLI_VERSION,
    handover,
    ...over,
  };
}

/**
 * An environment whose secrets are getters that record each read. `secrets`
 * replaces either value; `undefined` leaves the name out.
 */
export function recordingEnv(other = {}, secrets = {}) {
  const reads = [];
  const values = { [TOKEN_VAR]: TOKEN, [IDENTITIES_VAR]: IDENTITIES, ...secrets };
  const env = { PATH: "/usr/bin", ...other };
  for (const name of [TOKEN_VAR, IDENTITIES_VAR]) {
    if (values[name] === undefined) continue;
    Object.defineProperty(env, name, {
      enumerable: true,
      get() {
        reads.push(name);
        return values[name];
      },
    });
  }
  return { env, reads };
}

/**
 * A temporary workspace with valid inputs for `subject`, removed after `t`.
 * The transfer file holds a random tag that the stand-in age opens. A seal
 * over the workspace's transfer records the new file in the facts, which
 * `ws.facts(over)` rewrites; `ws.facts({ handover: { state: "none" } })` gives none.
 */
export function workspace(t, subject) {
  const root = mkdtempSync(join(tmpdir(), "confidential-publisher-"));
  chmodSync(root, 0o700);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const execution = executionOf(subject);
  const paths = {
    root,
    policy: join(root, "policy.json"),
    execution: join(root, "execution.json"),
    transfer: join(root, "transfer.age"),
    tool: join(root, "age"),
    checkpoints: join(root, "checkpoints"),
    receipt: join(root, "receipt.json"),
  };
  mkdirSync(paths.checkpoints, { mode: 0o700 });
  writeFileSync(paths.policy, JSON.stringify(policyOf()));
  writeFileSync(paths.tool, "not age\n", { mode: 0o755 });
  let given = {};
  const facts = (over = given) => {
    given = over;
    const none = over.handover?.state === "none";
    const value = factsOf(execution, none ? null : paths.transfer, over);
    writeFileSync(paths.execution, JSON.stringify(value));
    return value;
  };
  const age = standInAge();
  const seal = age.seal.bind(age);
  age.seal = (path, ...rest) => {
    seal(path, ...rest);
    if (path === paths.transfer) facts();
  };
  age.seal(paths.transfer, recordFor(subject, { key: KEY.id, execution }), subject);
  return { ...paths, identity: execution, age, facts };
}

/**
 * An inert age key pair made with `keygen`, in memory only: never written,
 * never printed. The suite passes the transfer module's `keyId`, which this
 * file may not import.
 */
export function inertKey(keygen, keyId) {
  const made = spawnSync(keygen, [], { env: { PATH: "" }, encoding: "utf8" });
  assert.equal(made.status, 0, "age-keygen ran");
  const identity = made.stdout.split("\n").find((l) => l.startsWith("AGE-SECRET-KEY-PQ-1"));
  const recipient = /^# public key: (age1pq1\S+)$/m.exec(made.stdout)?.[1];
  assert.ok(identity && recipient, "age-keygen made a post-quantum pair");
  return { identity, recipient, id: keyId(recipient), state: "active" };
}

/**
 * A workspace whose transfer the real `age` sealed to `key` with the suite's
 * `sealTransfer`, and whose policy's key set and tool are that key and that age.
 */
export async function sealedWorkspace(t, subject, { age, key, sealTransfer, record = {} }) {
  const ws = workspace(t, subject);
  const keys = keySet({ id: key.id, recipient: key.recipient, state: "active" });
  writeFileSync(ws.policy, JSON.stringify(policyOf({ transfer_keys: keys })));
  const sealed = await sealTransfer({
    tool: age,
    keys,
    record: { ...recordFor(subject, { key: key.id, execution: ws.identity }), ...record },
    subject,
    now: START,
  });
  assert.ok(sealed.ok, "the real age sealed the transfer");
  writeFileSync(ws.transfer, sealed.ciphertext);
  ws.facts({ key: key.id });
  return { ...ws, tool: age };
}

/** The command's arguments over a workspace, with `over` replacing any. */
export function argvOf(ws, over = {}) {
  const given = {
    "policy-file": ws.policy,
    "execution-file": ws.execution,
    transfer: ws.transfer,
    "not-after": String(NOT_AFTER),
    tool: ws.tool,
    checkpoints: ws.checkpoints,
    receipt: ws.receipt,
    ...over,
  };
  return [
    "publish",
    ...Object.entries(given).flatMap(([k, v]) => (v === undefined ? [] : [`--${k}`, v])),
  ];
}

/**
 * A stand-in age for `openTransfer`'s seams: it opens a transfer file it
 * sealed, and only with the identity it was sealed to; it logs every call.
 * For `checkTransferKey` it seals a probe to a recipient it holds a pair for,
 * and opens it only with that pair's identity. `failOpens(n)` fails the next
 * `n` opens of a transfer, as an age run that fails.
 */
export function standInAge() {
  const sealed = new Map();
  const pairs = new Map([[KEY.recipient, IDENTITY]]);
  let failing = 0;
  let n = 0;
  const { spawnAsync, calls } = fakeSpawn((args, stdin) => {
    if (args[0] === "-e") {
      return { status: 0, stdout: Buffer.from(`probe:${args[2]}:${stdin.toString("hex")}`) };
    }
    if (args[0] !== "-d") return { status: 1 };
    let tag;
    try {
      tag = readFileSync(args[3], "utf8");
    } catch {
      return { status: 1 };
    }
    const probe = /^probe:(\S+?):([0-9a-f]*)$/.exec(tag);
    if (probe) {
      const fits =
        pairs.get(probe[1]) !== undefined && stdin.toString("utf8") === `${pairs.get(probe[1])}\n`;
      return fits ? { status: 0, stdout: Buffer.from(probe[2], "hex") } : { status: 1 };
    }
    if (failing > 0) {
      failing -= 1;
      return { status: 1 };
    }
    const entry = sealed.get(tag);
    if (entry === undefined || stdin.toString("utf8") !== `${entry.identity}\n`) {
      return { status: 1 };
    }
    return { status: 0, stdout: entry.plaintext };
  });
  return {
    calls,
    qualified: [],
    seal(path, record, subject, identity = IDENTITY) {
      const tag = `sealed-${++n}-${Math.random()}`;
      sealed.set(tag, { identity, plaintext: padded(record, subject) });
      writeFileSync(path, tag);
    },
    pair(key, identity) {
      pairs.set(key.recipient, identity);
    },
    failOpens(count) {
      failing = count;
    },
    opens() {
      return calls.filter((c) => c.args[0] === "-d").length;
    },
    seams() {
      return {
        qualify: (tool) => {
          this.qualified.push(tool);
          return { ok: true };
        },
        spawnAsync,
      };
    },
  };
}

/** A `fetch` over `api` that logs each URL and request it was given. */
export function fetchOver(api, { answer } = {}) {
  const seen = [];
  const fetch = async (href, init) => {
    seen.push({ href, init });
    const url = new URL(href);
    const req = {
      method: init.method,
      path: `${url.pathname}${url.search}`,
      ...(init.body === undefined ? {} : { body: JSON.parse(init.body) }),
    };
    const got = answer ? await answer(req, () => api.request(req)) : await api.request(req);
    return new Response(got.body === null ? null : JSON.stringify(got.body), {
      status: got.status,
      headers: got.headers,
    });
  };
  return { fetch, seen };
}

/** One command run's captured stdout lines. */
export function capture() {
  const lines = [];
  return { lines, stdout: (line) => lines.push(line) };
}

const LINE = /^security publish: [a-z-]+(?: [a-z-]+){0,2}$/;

/**
 * Asserts the run printed exactly `expected` as its one line, and that
 * nothing it printed, returned or wrote to the workspace's receipt holds a
 * planted secret, an id or the subject's text.
 */
export function assertOneLine(out, expected) {
  assert.deepEqual(out.lines, [expected]);
  assert.match(out.lines[0], LINE);
  assertNothingPlanted(out.lines);
}

export function assertNothingPlanted(value) {
  const said = typeof value === "string" ? value : JSON.stringify(value);
  for (const planted of [TOKEN, IDENTITY, KEY.id, String(REPO_ID), String(OWNER)]) {
    assert.ok(!said.includes(planted), "holds a planted value");
  }
  assert.ok(!said.includes(String(PUBLISHER)), "holds the publisher id");
  assertCarriesNothing(said);
}
