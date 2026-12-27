// The publisher's order: each row of its refusal table reached with every
// earlier row passing, the two secrets read only from step 11, no request
// before step 14 and no write before step 15, and a throw on either side of
// `deliver`. Each step's faults run three times: with a transfer the stand-in
// age opens, with handover `none`, and with a final refusal. Integration: it
// writes a temporary workspace.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs } from "node:util";

import { CREDENTIAL_VARS } from "../cli/src/deep-scan/credential-names.mjs";
import {
  createPublisher,
  PUBLISH_OPTIONS,
  runSecurityPublish,
} from "../cli/src/security/publisher.mjs";
import { SUBJECT } from "./audit-delivery-fakes.mjs";
import { ROOT, SOURCE } from "./audit-payload-fixtures.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import {
  IDENTITIES_VAR,
  KEY,
  NOT_AFTER,
  OWNER,
  PREVIEW,
  PUBLISHER,
  START,
  TOKEN,
  TOKEN_VAR,
  argvOf,
  assertOneLine,
  capture,
  fetchOver,
  policyOf,
  recordingEnv,
  workspace,
} from "./confidential-publisher-fakes.mjs";

const DORMANT = { kind: "dormant" };
const writes = (path, value) => (ws) =>
  writeFileSync(ws[path], typeof value === "string" ? value : JSON.stringify(value));
// The mode's own policy with `over` replacing any field.
const policyWith = (over) => (ws) => writeFileSync(ws.policy, JSON.stringify(ws.policyOf(over)));
const SUBJ = SUBJECT["full-medium"];
// A link to a valid file, and a valid file padded past 1 MiB with whitespace
// JSON allows: each is refused for what it is, not for what it holds.
const linked = (name) => (ws) => {
  renameSync(ws[name], `${ws[name]}.target`);
  symlinkSync(`${ws[name]}.target`, ws[name]);
};
const oversized = (name) => (ws) => appendFileSync(ws[name], " ".repeat(1_048_576));

// With `none` or a final refusal every other step stays required, in the same
// order, and its fault is refused before anything is written.
const MODES = {
  transfer: { facts: {}, policy: {}, over: {} },
  none: { facts: { handover: { state: "none" } }, policy: {}, over: { transfer: undefined } },
  final: {
    facts: {},
    policy: { transfer_keys: { version: 1, keys: [{ ...KEY, state: "revoked" }] } },
    over: {},
  },
};
// Where a fault cannot occur in a mode. With `none` there is no transfer to
// refuse and nothing reads the clock before `deliver`. A final refusal is a
// key revoked in a valid policy, so a policy that is unreadable, invalid or
// private cannot hold one. Of step 13's refusals only `changed` and `expired`
// could still occur with a revoked key, and the refusal suite holds them.
const LEFT_OUT = {
  none: ["step 13", "a throw before deliver"],
  final: ["step 4", "step 5", "step 13"],
};

/** A test whose body runs once in each mode its step can occur in. */
function stepTest(name, body) {
  test(name, async (t) => {
    for (const [mode, m] of Object.entries(MODES)) {
      if (LEFT_OUT[mode]?.some((prefix) => name.startsWith(`${prefix}:`))) continue;
      await body(t, { ...m, name: mode });
    }
  });
}

function parse(argv) {
  try {
    return parseArgs({
      args: argv,
      options: PUBLISH_OPTIONS,
      allowPositionals: true,
      strict: true,
    });
  } catch {
    return null;
  }
}

/** One run over a workspace; every input can be replaced. */
async function run(
  t,
  {
    stage = PREVIEW,
    argv,
    over = {},
    other = {},
    secrets = {},
    api = fakeApi(),
    answer,
    now = () => START,
    prepare,
    seams,
    subject = SUBJ,
    mode = MODES.transfer,
  } = {},
) {
  const ws = workspace(t, subject);
  const facts = ws.facts;
  ws.facts = (more = {}) => facts({ ...mode.facts, ...more });
  ws.policyOf = (more = {}) => policyOf({ ...mode.policy, ...more });
  ws.argv = (more = {}) => argvOf(ws, { ...mode.over, ...more });
  ws.facts();
  writeFileSync(ws.policy, JSON.stringify(ws.policyOf()));
  prepare?.(ws);
  const { env, reads } = recordingEnv(other, secrets);
  const { fetch, seen } = fetchOver(api, { answer });
  const out = capture();
  const publisher = createPublisher({
    stage,
    fetch,
    env,
    now,
    seams: seams?.(ws) ?? ws.age.seams(),
  });
  const parsed = argv === undefined ? parse(ws.argv(over)) : argv(ws);
  const got = await publisher.run(parsed, out);
  return { ws, got, out, reads, seen, api };
}

function refusedAt(r, reason, exit = 1) {
  assert.equal(r.got.status, "refused");
  assert.equal(r.got.exit, exit);
  assertOneLine(r.out, `security publish: refused ${reason}`);
}

// Nothing before step 11 reads a secret, and nothing before step 14 sends a request.
function readNothing(r) {
  assert.deepEqual(r.reads, []);
  assert.deepEqual(r.seen, []);
  wroteNothing(r);
}

// A refusal sends no write and stores no checkpoint.
function wroteNothing(r) {
  assert.deepEqual(r.api.writes(), []);
  // Step 10's own fault puts a `.git` folder there.
  const stored = existsSync(r.ws.checkpoints) ? readdirSync(r.ws.checkpoints) : [];
  assert.deepEqual(
    stored.filter((name) => name !== ".git"),
    [],
  );
}

stepTest("each mode with no fault: delivered, or one entry with no valid result", async (t, m) => {
  const r = await run(t, { mode: m });
  assert.equal(r.got.status, m.name === "transfer" ? "delivered" : "pending", m.name);
  assert.equal(r.api.files().size, 1, m.name);
});

stepTest("step 1: usage, before every other row", async (t, m) => {
  const cases = [
    { argv: () => null },
    { argv: () => parse(["publish", "--policy-file"]) },
    { argv: (ws) => parse(ws.argv().slice(1)) },
    { argv: (ws) => parse(["other", ...ws.argv().slice(1)]) },
    { argv: (ws) => parse([...ws.argv(), "extra"]) },
    { argv: (ws) => parse([...ws.argv(), "--tool", ws.tool]) },
    { argv: (ws) => ({ ...parse(ws.argv()), values: { ...parse(ws.argv()).values, x: ["1"] } }) },
    { argv: () => ({ values: {}, positionals: ["publish"] }) },
    { argv: () => "publish" },
    // `--transfer` alone may be left out: with handover `none` there is none.
    ...Object.keys(PUBLISH_OPTIONS).flatMap((name) => [
      ...(name === "transfer" ? [] : [{ over: { [name]: undefined } }]),
      { over: { [name]: "" } },
    ]),
    ...Object.keys(PUBLISH_OPTIONS)
      .filter((name) => name !== "not-after")
      .map((name) => ({ over: { [name]: "relative/path" } })),
    ...["-1", "1.5", "1e3", "01", " 5", "9007199254740992", "x"].map((v) => ({
      over: { "not-after": v },
    })),
    { prepare: (ws) => writeFileSync(ws.receipt, "") },
    { prepare: (ws) => mkdirSync(ws.receipt) },
    { prepare: (ws) => symlinkSync(join(ws.root, "nowhere"), ws.receipt) },
  ];
  for (const c of cases) {
    const r = await run(t, { ...c, mode: m, stage: DORMANT, other: { GH_TOKEN: "" } });
    refusedAt(r, "usage", 2);
    readNothing(r);
  }
});

// Every Factory credential name today's tree holds: the fixed names, the
// model credentials, and each AGENT_KIT_..._TOKEN anywhere in the tracked tree.
function factoryNames() {
  const found = spawnSync("git", ["grep", "-I", "-ohE", "\\bAGENT_KIT_[A-Z0-9_]*_TOKEN\\b"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  assert.equal(found.status, 0, "git grep ran");
  const kit = new Set(found.stdout.split("\n").filter(Boolean));
  kit.delete(TOKEN_VAR);
  assert.ok(kit.has("AGENT_KIT_DEEP_SCAN_CLAUDE_CODE_OAUTH_TOKEN"));
  return [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "AGENT_KIT_APP_PRIVATE_KEY",
    ...CREDENTIAL_VARS,
    ...[...kit].sort(),
  ];
}

stepTest("step 2: each Factory credential name, set empty, before the stage", async (t, m) => {
  const names = factoryNames();
  assert.ok(names.length > 15);
  for (const name of names) {
    const r = await run(t, { mode: m, stage: DORMANT, other: { [name]: "" } });
    refusedAt(r, "factory-credential");
    readNothing(r);
  }
  const unlisted = await run(t, {
    mode: m,
    stage: DORMANT,
    other: { AGENT_KIT_FUTURE_THING_TOKEN: "x" },
  });
  refusedAt(unlisted, "factory-credential");
});

stepTest(
  "step 2: a budget and the reporting token itself are not Factory credentials",
  async (t, m) => {
    const r = await run(t, {
      mode: m,
      stage: DORMANT,
      other: { AGENT_KIT_FACTORY_DAILY_TOKENS: "500000" },
    });
    refusedAt(r, "dormant");
    readNothing(r);
  },
);

stepTest(
  "step 3: the dormant stage refuses with every option valid, and before the policy",
  async (t, m) => {
    for (const prepare of [undefined, (ws) => rmSync(ws.policy)]) {
      const r = await run(t, { mode: m, stage: DORMANT, prepare });
      refusedAt(r, "dormant");
      readNothing(r);
    }
  },
);

stepTest("step 4: an unreadable or invalid policy", async (t, m) => {
  const { owner, ...noOwner } = policyOf();
  assert.equal(owner, OWNER);
  for (const prepare of [
    (ws) => rmSync(ws.policy),
    (ws) => {
      rmSync(ws.policy);
      mkdirSync(ws.policy);
    },
    writes("policy", "{"),
    writes("policy", noOwner),
    writes("policy", policyOf({ publisher: 0 })),
    writes("policy", { version: 2, delivery: "private" }),
    writes("policy", { version: 1, delivery: "private", owner: OWNER }),
    linked("policy"),
    oversized("policy"),
  ]) {
    const r = await run(t, { mode: m, prepare });
    refusedAt(r, "policy-invalid");
    readNothing(r);
  }
});

stepTest("step 4: a confidential policy without its operators", async (t, m) => {
  const { operators, ...noOperators } = policyOf();
  assert.deepEqual(operators, []);
  const r = await run(t, { mode: m, prepare: writes("policy", noOperators) });
  refusedAt(r, "policy-invalid");
  readNothing(r);
});

stepTest("step 4: a confidential policy whose key set is missing or refused", async (t, m) => {
  const { transfer_keys, ...noKeys } = policyOf();
  assert.deepEqual(transfer_keys.keys, [KEY]);
  for (const keys of [
    "not a key set",
    { version: 2, keys: [KEY] },
    { version: 1, keys: [{ ...KEY, id: `sha256:${"0".repeat(64)}` }] },
    { version: 1, keys: [KEY, { ...KEY }] },
    { version: 1, keys: [{ ...KEY, state: "retiring" }] },
  ]) {
    const r = await run(t, {
      mode: m,
      prepare: writes("policy", policyOf({ transfer_keys: keys })),
    });
    refusedAt(r, "policy-invalid");
    readNothing(r);
  }
  for (const policy of [noKeys, { version: 1, delivery: "private", transfer_keys }]) {
    const r = await run(t, { mode: m, prepare: writes("policy", policy) });
    refusedAt(r, "policy-invalid");
    readNothing(r);
  }
});

stepTest("step 5: a private policy", async (t, m) => {
  const r = await run(t, {
    mode: m,
    prepare: writes("policy", { version: 1, delivery: "private" }),
  });
  refusedAt(r, "not-confidential");
  readNothing(r);
});

stepTest("step 6: the destination is the source, or the publisher the owner", async (t, m) => {
  for (const policy of [
    { destination: { id: SOURCE.id } },
    { publisher: OWNER },
    { owner: PUBLISHER },
  ]) {
    const r = await run(t, { mode: m, prepare: policyWith(policy) });
    refusedAt(r, "settings-conflict");
    readNothing(r);
  }
});

stepTest("step 7: an unreadable or invalid Execution facts file", async (t, m) => {
  for (const prepare of [
    (ws) => rmSync(ws.execution),
    writes("execution", "["),
    writes("execution", { version: 1 }),
    (ws) => writes("execution", ws.identity)(ws),
    (ws) => ws.facts({ execution: { ...ws.identity, version: 2 } }),
    (ws) => ws.facts({ execution: { ...ws.identity, base: ws.identity.head } }),
    linked("execution"),
    (ws) => {
      rmSync(ws.execution);
      mkdirSync(ws.execution);
    },
    oversized("execution"),
  ]) {
    const r = await run(t, { mode: m, prepare });
    refusedAt(r, "input-invalid");
    readNothing(r);
  }
});

stepTest("step 8: the Execution identity's source is not the policy's", async (t, m) => {
  const r = await run(t, {
    mode: m,
    prepare: (ws) => ws.facts({ execution: { ...ws.identity, source: SOURCE.id + 1 } }),
  });
  refusedAt(r, "source-mismatch");
  readNothing(r);
});

stepTest("step 8: then, the facts' destination is not the policy's", async (t, m) => {
  for (const prepare of [
    (ws) => ws.facts({ destination: 9002 }),
    policyWith({ destination: { id: 9002 } }),
  ]) {
    const r = await run(t, { mode: m, prepare });
    refusedAt(r, "destination-mismatch");
    readNothing(r);
  }
  const both = await run(t, {
    mode: m,
    prepare: (ws) =>
      ws.facts({ destination: 9002, execution: { ...ws.identity, source: SOURCE.id + 1 } }),
  });
  refusedAt(both, "source-mismatch");
});

stepTest("step 9: a tool that is not the pinned age", async (t, m) => {
  // Without the seam, the real check reads the workspace's stand-in file.
  for (const seams of [
    () => ({}),
    (ws) => ({ ...ws.age.seams(), qualify: () => ({ ok: false }) }),
  ]) {
    const r = await run(t, { mode: m, seams });
    refusedAt(r, "tool-unapproved");
    readNothing(r);
  }
});

stepTest("step 10: an unsafe Checkpoint folder", async (t, m) => {
  for (const prepare of [
    (ws) => rmSync(ws.checkpoints, { recursive: true }),
    (ws) => mkdirSync(join(ws.checkpoints, ".git")),
    (ws) => mkdirSync(join(ws.root, ".git")),
  ]) {
    const r = await run(t, { mode: m, prepare });
    refusedAt(r, "checkpoints-unsafe");
    readNothing(r);
  }
});

stepTest("step 11: a missing, empty or malformed secret, each read once", async (t, m) => {
  for (const secrets of [
    { [TOKEN_VAR]: undefined },
    { [TOKEN_VAR]: "" },
    { [IDENTITIES_VAR]: undefined },
    { [IDENTITIES_VAR]: "" },
    { [IDENTITIES_VAR]: "not json" },
    { [IDENTITIES_VAR]: "[]" },
    { [IDENTITIES_VAR]: "null" },
    { [IDENTITIES_VAR]: JSON.stringify({ [KEY.id]: "AGE-SECRET-KEY-1ABC" }) },
    { [IDENTITIES_VAR]: JSON.stringify({ [KEY.id]: 7 }) },
  ]) {
    const r = await run(t, { mode: m, secrets });
    refusedAt(r, "credential-missing");
    for (const name of [TOKEN_VAR, IDENTITIES_VAR]) {
      if (Object.hasOwn(secrets, name) && secrets[name] === undefined) continue;
      assert.equal(r.reads.filter((n) => n === name).length, 1, name);
    }
    assert.deepEqual(r.seen, []);
    wroteNothing(r);
  }
});

stepTest("step 12: a token that is not an App installation token", async (t, m) => {
  for (const token of ["ghp_PLANTEDreportingTOKENf00dfeed1234", "github_pat_x", "GHS_x"]) {
    const r = await run(t, { mode: m, secrets: { [TOKEN_VAR]: token } });
    refusedAt(r, "credential-kind");
    assert.deepEqual(r.reads, [TOKEN_VAR, IDENTITIES_VAR]);
    assert.deepEqual(r.seen, []);
    assert.ok(!r.out.lines.join("").includes(token));
    wroteNothing(r);
  }
});

// A refusal that is not final, with no checkpoint: refused with its reason.
// The final ones, which go on to an entry, are the table suite's.
stepTest("step 13: openTransfer refuses, against the facts and --not-after", async (t, m) => {
  const cases = [
    ["expired", { over: { "not-after": String(START) } }],
    ["binding-mismatch", { over: { "not-after": String(NOT_AFTER - 1) } }],
    ["wrong-key", { prepare: (ws) => ws.facts({ key: `sha256:${"0".repeat(64)}` }) }],
    ["changed", { prepare: (ws) => appendFileSync(ws.transfer, "x") }],
  ];
  for (const [reason, c] of cases) {
    const r = await run(t, { ...c, mode: m });
    refusedAt(r, `transfer ${reason}`);
    assert.deepEqual(r.seen, [], "no request");
  }
});

stepTest("step 13: the key set is the policy's, with or without an active key", async (t, m) => {
  const retiring = await run(t, {
    mode: m,
    prepare: writes(
      "policy",
      policyOf({
        transfer_keys: { version: 1, keys: [{ ...KEY, state: "retiring", until: NOT_AFTER }] },
      }),
    ),
  });
  assert.equal(retiring.got.status, "delivered", "a retiring key still opens the transfer");
  const revoked = await run(t, {
    mode: m,
    prepare: writes(
      "policy",
      policyOf({ transfer_keys: { version: 1, keys: [{ ...KEY, state: "revoked" }] } }),
    ),
  });
  // The facts name the key, so a revoked one is `key-revoked`; no other key
  // opens it, so the refusal is final, and only the other-key check runs.
  assert.equal(revoked.got.status, "pending", "a final refusal goes on to its entry");
  assert.equal(revoked.ws.age.opens(), 0, "a revoked key is never tried");
});

stepTest("step 14: the installation's listing cannot be read", async (t, m) => {
  for (const answer of [
    () => ({ status: 500, headers: {}, body: {} }),
    () => {
      throw new Error(TOKEN);
    },
    () => ({ status: 301, headers: { location: "https://example.invalid/" }, body: {} }),
  ]) {
    const r = await run(t, { mode: m, answer });
    refusedAt(r, "reach-unreadable");
    assert.ok(r.seen.every(({ init }) => init.method === "GET"));
    wroteNothing(r);
  }
});

stepTest("step 15: the listing is not exactly the policy's destination", async (t, m) => {
  const second = fakeApi();
  second.installed.push({ id: 9002, full_name: "owner/other" });
  const other = fakeApi({ id: 9002 });
  for (const api of [second, other]) {
    const r = await run(t, { mode: m, api });
    refusedAt(r, "reach-mismatch");
    assert.ok(r.seen.every(({ init }) => init.method === "GET"));
    wroteNothing(r);
  }
});

stepTest("a throw before deliver: refused internal; its message is never printed", async (t, m) => {
  const r = await run(t, {
    mode: m,
    now: () => {
      throw new Error(TOKEN);
    },
  });
  refusedAt(r, "internal");
  assert.deepEqual(r.seen, []);
  wroteNothing(r);
});

test("a throw from deliver is pending internal, exit 3; its message is never printed", async (t) => {
  let calls = 0;
  const r = await run(t, {
    now: () => {
      if (++calls > 1) throw new Error(TOKEN);
      return START;
    },
  });
  assert.equal(r.got.status, "pending");
  assert.equal(r.got.exit, 3);
  assert.equal(r.got.reason, "internal");
  assertOneLine(r.out, "security publish: pending");
});

test("the publisher's own checks pass for a valid input: it delivers", async (t) => {
  const r = await run(t);
  assert.equal(r.got.status, "delivered");
  assert.equal(r.got.exit, 0);
  assertOneLine(r.out, "security publish: delivered");
  assert.equal(r.seen[0].href.split("?")[0], `https://api.github.com/installation/repositories`);
  assert.ok(r.api.writes().length >= 1);
});

test("runSecurityPublish ignores a stage, seams, fetch or clock its caller adds", async (t) => {
  const ws = workspace(t, SUBJECT["full-clean"]);
  const { env, reads } = recordingEnv();
  const { fetch, seen } = fetchOver(fakeApi());
  const lines = [];
  const parsed = parseArgs({
    args: argvOf(ws),
    options: PUBLISH_OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  const exit = await runSecurityPublish(parsed, {
    env,
    stdout: (line) => lines.push(line),
    stage: PREVIEW,
    seams: ws.age.seams(),
    fetch,
    now: () => START,
  });
  assert.equal(exit, 1);
  assert.deepEqual(lines, ["security publish: refused dormant"]);
  assert.deepEqual(reads, []);
  assert.deepEqual(seen, []);
});
