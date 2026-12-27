// The publisher's step 13 table: one row per answer of `openTransfer`, each
// final row ending in one `transfer-refused` entry with no receipt, and each
// row that is not final writing nothing, with no checkpoint and in `writing`,
// and giving the entry it would have given at first once its cause is gone.
// A stand-in age opens the transfer. Integration: it writes a temporary workspace.

import assert from "node:assert/strict";
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parseArgs } from "node:util";

import {
  checkpointKey,
  deliveryDigest,
  deliveryIdentity,
  noResultSubject,
} from "../cli/src/security/audit-delivery.mjs";
import {
  checkpointStore,
  createPublisher,
  PUBLISH_OPTIONS,
} from "../cli/src/security/publisher.mjs";
import { SUBJECT } from "./audit-delivery-fakes.mjs";
import { fakeIdentity, recordFor } from "./audit-transfer-fakes.mjs";
import { fakeApi } from "./confidential-destination-fakes.mjs";
import {
  IDENTITIES_VAR,
  KEY,
  NOT_AFTER,
  PREVIEW,
  START,
  argvOf,
  assertOneLine,
  capture,
  fetchOver,
  recordingEnv,
  workspace,
} from "./confidential-publisher-fakes.mjs";
import {
  ANOTHER_KIT,
  BOTH,
  FINAL,
  LIMIT,
  OTHER,
  OTHER_IDENTITY,
  RETIRING,
  SUBJ,
  policyWith,
  revoked,
  sealAs,
  sealedToOther,
} from "./confidential-publisher-endings.mjs";

const parse = (argv) =>
  parseArgs({ args: argv, options: PUBLISH_OPTIONS, allowPositionals: true, strict: true });

/** One workspace and fake API; each call runs the publisher once over them. */
function world(t, subject = SUBJ, ws = workspace(t, subject)) {
  const api = fakeApi();
  let n = 0;
  const call = async ({ over = {}, secrets = {}, now = () => START, seams, fullTmp } = {}) => {
    const { env } = recordingEnv({}, secrets);
    const { fetch, seen } = fetchOver(api);
    const out = capture();
    const receipt = `${ws.receipt}.${++n}`;
    const publisher = createPublisher({
      stage: PREVIEW,
      fetch,
      env,
      now,
      seams: seams?.(ws) ?? ws.age.seams(),
    });
    const tmp = process.env.TMPDIR;
    // A temporary folder that cannot be made in: TMPDIR names a regular file.
    if (fullTmp) process.env.TMPDIR = ws.policy;
    let got;
    try {
      got = await publisher.run(parse(argvOf(ws, { receipt, ...over })), out);
    } finally {
      if (tmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = tmp;
    }
    let wrote = true;
    try {
      lstatSync(receipt);
    } catch {
      wrote = false;
    }
    return { got, out, seen, wrote, receipt };
  };
  return { ws, api, call };
}

const entries = (api) =>
  [...api.files().values()].map((f) => ({
    ...JSON.parse(f.bytes).entry,
    commits: f.commits.length,
  }));

function oneRefusedEntry(w, r) {
  assert.equal(r.got.status, "pending");
  assert.equal(r.got.exit, 3);
  assertOneLine(r.out, "security publish: pending");
  assert.equal(r.wrote, false, "no receipt");
  const [entry, ...more] = entries(w.api);
  assert.deepEqual(more, [], "one entry");
  assert.deepEqual(entry.result, { state: "no-valid-result", reason: "transfer-refused" });
  assert.ok(!Object.hasOwn(entry, "completion"));
  assert.equal(entry.commits, 1);
  assert.equal(w.api.issues.length, 0, "no Report issue");
}

for (const [name, row] of Object.entries(FINAL)) {
  test(`final: ${name} leaves one transfer-refused entry and no receipt`, async (t) => {
    const w = world(t);
    row.prepare(w.ws);
    const r = await w.call(row);
    oneRefusedEntry(w, r);
    // A repeat answers the same and writes nothing.
    const writes = w.api.writes().length;
    const again = await w.call(row);
    assertOneLine(again.out, "security publish: pending");
    assert.equal(again.wrote, false);
    assert.equal(w.api.writes().length, writes, "a repeat writes nothing");
    // With the Checkpoint folder lost, the entry is found and the delivery suspended.
    for (const name of readdirSync(w.ws.checkpoints)) {
      rmSync(join(w.ws.checkpoints, name), { recursive: true });
    }
    const lost = await w.call(row);
    assert.equal(lost.got.status, "suspended");
    assertOneLine(lost.out, "security publish: suspended");
    assert.equal(lost.wrote, false, "no receipt");
    assert.equal(w.api.writes().length, writes, "nothing written once the folder is lost");
  });
}

// Each row that is not final: its cause, how it is removed, and the reason it prints.
const WAITING = {
  "tool-unapproved at the open": {
    reason: "tool-unapproved",
    seams: (ws) => {
      let n = 0;
      return { ...ws.age.seams(), qualify: () => ({ ok: ++n === 1 }) };
    },
  },
  "wrong-key: the facts name a key the set lacks": {
    reason: "wrong-key",
    prepare: (ws) => ws.facts({ key: `sha256:${"0".repeat(64)}` }),
    fix: (ws) => ws.facts({}),
  },
  "wrong-key: the facts' key has no identity held": {
    reason: "wrong-key",
    secrets: { [IDENTITIES_VAR]: JSON.stringify({ [OTHER.id]: OTHER_IDENTITY }) },
  },
  "expired: --not-after passed": { reason: "expired", over: { "not-after": String(START) } },
  "expired: --not-after passed, with a revoked key": {
    reason: "expired",
    prepare: (ws) => policyWith(ws, revoked),
    over: { "not-after": String(START) },
    fix: (ws) => policyWith(ws, KEY),
  },
  "expired: a retiring key past its until": {
    reason: "expired",
    prepare: (ws) => policyWith(ws, { ...KEY, state: "retiring", until: START }),
    fix: (ws) => policyWith(ws, KEY),
  },
  "expired: the transfer's own expires_at, after opening": {
    reason: "expired",
    prepare: (ws) => sealAs(ws, { expires_at: START + 1 }),
    now: () => START + 2,
  },
  "binding-mismatch on expires_at": {
    reason: "binding-mismatch",
    over: { "not-after": String(NOT_AFTER - 1) },
  },
  "changed: the file is not the one recorded": {
    reason: "changed",
    prepare: (ws) => ws.facts({ handover: { state: "transfer", size: 3, sha256: "0".repeat(64) } }),
    fix: (ws) => ws.facts({}),
  },
  "unopenable: checkTransferKey refuses the held identity": {
    reason: "unopenable",
    secrets: { [IDENTITIES_VAR]: JSON.stringify({ [KEY.id]: fakeIdentity(5) }) },
  },
  "unopenable: one failed age run, the second open succeeds": {
    reason: "unopenable",
    prepare: (ws) => ws.age.failOpens(1),
    // Rule 4 needs the second open to fail too; this one opened, so the
    // call is refused and the next one delivers.
    fix: () => {},
  },
  "unopenable: two failed opens, the check for another held key opens it": {
    reason: "unopenable",
    prepare: (ws) => ws.age.failOpens(2),
    fix: () => {},
  },
  "unopenable: checkTransferKey throws, as over a full temporary folder": {
    reason: "unopenable",
    prepare: (ws) => ws.age.failOpens(1),
    fullTmp: true,
    fix: () => {},
  },
  "unopenable: the facts name the wrong key, another held key opens it": {
    reason: "unopenable",
    prepare: (ws) => {
      policyWith(ws, KEY, RETIRING);
      sealedToOther(ws);
    },
    secrets: { [IDENTITIES_VAR]: BOTH },
    fix: (ws) => ws.facts({ key: OTHER.id }),
  },
  "key-revoked: the facts name a revoked key, another held key opens it": {
    reason: "key-revoked",
    prepare: (ws) => {
      policyWith(ws, revoked, OTHER);
      sealedToOther(ws);
    },
    secrets: { [IDENTITIES_VAR]: BOTH },
    fix: (ws) => ws.facts({ key: OTHER.id }),
  },
  "key-revoked: the open without the key opens it, and its record names the revoked key": {
    reason: "key-revoked",
    prepare: (ws) => {
      policyWith(ws, revoked, OTHER);
      sealedToOtherNamingKey(ws);
    },
    secrets: { [IDENTITIES_VAR]: BOTH },
  },
  "unopenable: the open without the key opens it, and its record names the facts' key": {
    reason: "unopenable",
    prepare: (ws) => {
      policyWith(ws, KEY, RETIRING);
      sealedToOtherNamingKey(ws);
    },
    secrets: { [IDENTITIES_VAR]: BOTH },
  },
  "binding-mismatch on key: another key's secret held under the facts' key": {
    reason: "binding-mismatch",
    prepare: (ws) => {
      policyWith(ws, KEY, RETIRING);
      sealedToOther(ws);
    },
    secrets: {
      [IDENTITIES_VAR]: JSON.stringify({ [KEY.id]: OTHER_IDENTITY, [OTHER.id]: OTHER_IDENTITY }),
    },
    fix: (ws) => ws.facts({ key: OTHER.id }),
  },
  "binding-mismatch on key: checkTransferKey throws, as over a full temporary folder": {
    reason: "binding-mismatch",
    prepare: (ws) => sealAs(ws, { key: OTHER.id }),
    fullTmp: true,
  },
  "unopenable: the file changed between the two opens": {
    reason: "changed",
    prepare: (ws) => ws.age.failOpens(1),
    seams: (ws) => changesAtProbe(ws, () => writeFileSync(ws.transfer, "swapped")),
  },
  "unopenable: the file removed between the two opens": {
    reason: "changed",
    prepare: (ws) => ws.age.failOpens(1),
    seams: (ws) => changesAtProbe(ws, () => rmSync(ws.transfer)),
  },
  ...Object.fromEntries(
    [
      [
        "oversized",
        (ws) => {
          writeFileSync(ws.transfer, Buffer.alloc(LIMIT + 1, 0x61));
          ws.facts({ kit: ANOTHER_KIT });
        },
      ],
      [
        "malformed",
        (ws) => {
          ws.age.seal(ws.transfer, {}, {});
          ws.facts({ kit: ANOTHER_KIT });
        },
      ],
      [
        "digest-mismatch",
        (ws) => {
          ws.age.seal(
            ws.transfer,
            recordFor(SUBJECT["full-clean"], { key: KEY.id, execution: ws.identity }),
            SUBJ,
          );
          ws.facts({ kit: ANOTHER_KIT });
        },
      ],
    ].map(([reason, prepare]) => [`${reason}, kit is another version`, { reason, prepare }]),
  ),
};

// Sealed to the other key, with a record that names the suite's key.
function sealedToOtherNamingKey(ws) {
  ws.age.pair(OTHER, OTHER_IDENTITY);
  sealAs(ws, {}, SUBJ, OTHER_IDENTITY);
}

// Runs `change` when checkTransferKey seals its probe, between the two opens.
function changesAtProbe(ws, change) {
  const seams = ws.age.seams();
  return {
    ...seams,
    spawnAsync: (cmd, args, opts) => {
      if (args[0] === "-e") change();
      return seams.spawnAsync(cmd, args, opts);
    },
  };
}

for (const [name, row] of Object.entries(WAITING)) {
  test(`not final: ${name} writes nothing, and only looks after a write`, async (t) => {
    const w = world(t);
    row.prepare?.(w.ws);
    const r = await w.call(row);
    assert.equal(r.got.status, "refused");
    assert.equal(r.got.exit, 1);
    assertOneLine(r.out, `security publish: refused transfer ${row.reason}`);
    assert.deepEqual(r.seen, [], "no request");
    assert.deepEqual(entries(w.api), []);
    assert.equal(r.wrote, false);

    // In `writing`, with the entry's answer lost: the same cause only looks.
    const v = world(t);
    let broken = false;
    v.api.behave.request = (req, real) => {
      if (broken) return { status: 500, headers: {}, body: {} };
      if (req.method !== "PUT") return real();
      broken = true;
      real();
      return { status: 502, headers: {}, body: {} };
    };
    const lost = await v.call();
    v.api.behave.request = undefined;
    assert.equal(lost.got.status, "pending", "the create's answer was lost");
    const bytes = [...v.api.files().values()].map((f) => f.bytes.toString("base64"));
    row.prepare?.(v.ws);
    const look = await v.call(row);
    assertOneLine(look.out, "security publish: pending");
    assert.equal(look.wrote, false, "no receipt");
    assert.deepEqual(
      v.api.writes().filter((l) => l.startsWith("PUT")).length,
      1,
      "never sent twice",
    );
    assert.deepEqual(
      [...v.api.files().values()].map((f) => f.bytes.toString("base64")),
      bytes,
    );

    // Once the cause is gone, the next call gives the entry it would have given at first.
    if (row.fix === undefined && row.prepare !== undefined) return;
    const u = world(t);
    row.prepare?.(u.ws);
    await u.call(row);
    row.fix?.(u.ws);
    // A row whose cause is removed by its fix keeps the identities it held.
    const later = await u.call({ secrets: row.fix && row.secrets ? row.secrets : {} });
    assert.equal(later.got.status, "delivered", "the cause removed, it delivers");
    assert.equal(later.wrote, true);
    const [entry, ...more] = entries(u.api);
    assert.deepEqual(more, []);
    assert.deepEqual(entry.result, { state: "report-expected" });
  });
}

test("a revoked key marked by mistake: restored before any write, the next call delivers", async (t) => {
  const w = world(t);
  const unreadable = (req, real) =>
    req.path.includes("/collaborators") ? { status: 500, headers: {}, body: {} } : real();
  w.api.behave.request = unreadable;
  policyWith(w.ws, revoked);
  const first = await w.call();
  assertOneLine(first.out, "security publish: pending");
  assert.deepEqual(entries(w.api), [], "the destination could not be read");
  w.api.behave.request = undefined;
  policyWith(w.ws, KEY);
  const next = await w.call();
  assert.equal(next.got.status, "delivered");
  assert.equal(next.wrote, true);
  assert.deepEqual(
    entries(w.api).map((e) => e.result),
    [{ state: "report-expected" }],
  );
});

test("a key revoked after the run opened, with the destination unreadable: one transfer-refused entry", async (t) => {
  const w = world(t);
  w.api.behave.request = (req, real) =>
    req.path.includes("/collaborators") ? { status: 500, headers: {}, body: {} } : real();
  const first = await w.call();
  assertOneLine(first.out, "security publish: pending");
  w.api.behave.request = undefined;
  policyWith(w.ws, revoked);
  oneRefusedEntry(w, await w.call());
});

test("three failed opens with the destination unreadable, then the transfer opens: the entry and receipt it would have given at first", async (t) => {
  const w = world(t);
  w.api.behave.request = (req, real) =>
    req.path.includes("/collaborators") ? { status: 500, headers: {}, body: {} } : real();
  w.ws.age.failOpens(3);
  const first = await w.call();
  assertOneLine(first.out, "security publish: pending");
  assert.equal(first.wrote, false);
  assert.deepEqual(entries(w.api), [], "the destination could not be read");
  const { destination, run, harness, kit, usage } = JSON.parse(
    readFileSync(w.ws.execution, "utf8"),
  );
  const key = checkpointKey(deliveryIdentity(w.ws.identity, destination));
  const stored = await checkpointStore(w.ws.checkpoints).get(key);
  const refused = deliveryDigest({ run, harness, kit, usage }, noResultSubject("transfer-refused"));
  assert.equal(stored.digest.sha256, refused.sha256, "the first call judged it refused for good");
  w.api.behave.request = undefined;
  const later = await w.call();
  assert.equal(later.got.status, "delivered");
  assert.equal(later.wrote, true);

  // The same inputs delivered at first, to a fresh destination and Checkpoint folder.
  const fresh = world(t, SUBJ, w.ws);
  const checkpoints = join(w.ws.root, "fresh-checkpoints");
  mkdirSync(checkpoints, { mode: 0o700 });
  const receipt = join(w.ws.root, "fresh-receipt.json");
  const atFirst = await fresh.call({ over: { checkpoints, receipt } });
  assert.equal(atFirst.got.status, "delivered");
  const { confirmed, ...replaced } = JSON.parse(readFileSync(later.receipt, "utf8"));
  const { confirmed: then, ...given } = JSON.parse(readFileSync(receipt, "utf8"));
  assert.ok(Number.isInteger(confirmed) && Number.isInteger(then));
  assert.deepEqual(replaced, given, "the receipt it would have given, but for its time");
  const bytes = (api) => [...api.files().values()].map((f) => f.bytes.toString("base64"));
  assert.deepEqual(bytes(w.api), bytes(fresh.api), "the entry it would have given");
  assert.deepEqual(entries(w.api), entries(fresh.api));
  assert.deepEqual(
    entries(w.api).map((e) => e.result),
    [{ state: "report-expected" }],
  );
});
