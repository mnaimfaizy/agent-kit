// A SIGKILL at every point where `security publish-local` writes, links,
// renames, removes, sends or starts, and the next call after it, over the real
// publisher: one delivery, one receipt, one `done` and nothing left over. A
// kill keeps what the kernel holds, so a loss of power is not shown.
// Integration: real processes, over stand-ins for GitHub and age.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { ROOT } from "./audit-payload-fixtures.mjs";
import {
  assertDelivered,
  callAt,
  NAME,
  publishersEnded,
  publishersOf,
  reportingHost,
  standing,
  traceOf,
} from "./confidential-destination-local.mjs";
import { githubOf } from "./confidential-destination-process.mjs";
import { killAtEach } from "./confidential-kill-fixtures.mjs";
import { deskOf, json, tokensOf, until } from "./local-publisher-fixtures.mjs";

const COMMAND = "cli/src/security/local-publisher.mjs";
const visited = new Set();

const own = (path, left) => [
  [`open ${path}`, left],
  [`chmod ${path}`, left],
  [`write ${path}`, left],
  [`flush ${path}`, left],
];
const shared = (name, before, after) => [
  [`rm receipts/.${name}`, before],
  ...own(`receipts/.${name}`, before),
  [`link receipts/.${name} receipts/${name}`, before],
  [`rm receipts/.${name}`, after],
  ["flush receipts", after],
];
const lockFile = (left) => [
  ["rm working/.lock-ID", left],
  ...own("working/.lock-ID", left),
  ["link working/.lock-ID working/lock", left],
];
const lockTaken = (left) => [
  ["rm working/.lock-ID", left],
  ["flush working", left],
];
/** From the first request's policy to the end, with what a kill before each point leaves. */
const delivery = (before, counted) => [
  ["rm working/call-ID", before],
  ["mkdir working/call-ID", before],
  ...own("working/call-ID/policy.json", before),
  ["rm working/.note-ID", before],
  ...own("working/.note-ID", before),
  ["rename working/.note-ID working/REQUEST.json", before],
  ["flush working", counted],
  ["mkdir working/call-ID/REQUEST", counted],
  ["mkdir working/call-ID/REQUEST/receipt", counted],
  ...own("working/call-ID/REQUEST/facts.json", counted),
  ...own("working/call-ID/REQUEST/transfer.age", counted),
  ["send POST /app/installations/7340012/access_tokens", counted],
  ["start publisher", counted],
  ["send DELETE /installation/token", "delivered"],
  ...shared("REQUEST", "delivered", "receipt"),
  ["rm working/call-ID/REQUEST", "receipt"],
  ...shared("REQUEST.done", "receipt", "done"),
  ["rm working/REQUEST.json", "done"],
  ["rm working/call-ID", "done"],
  ["rm working/lock", "done"],
];
const FIRST = [...lockFile("nothing"), ...lockTaken("nothing"), ...delivery("nothing", "counted")];

/** After a call that was killed once its publisher had delivered: the lock and its files are there. */
const SECOND = [
  ...lockFile("delivered"),
  ["rm working/.taken-ID", "delivered"],
  ["rename working/lock working/.taken-ID", "delivered"],
  ["rm working/.taken-ID", "delivered"],
  ["link working/.lock-ID working/lock", "delivered"],
  ...lockTaken("delivered"),
  ["rm working/call-DEAD", "delivered"],
  ...delivery("delivered", "delivered"),
];

/** After a call that was killed between its receipt and `done`. */
const FINISH = [
  ...lockFile("receipt"),
  ["rm working/.taken-ID", "receipt"],
  ["rename working/lock working/.taken-ID", "receipt"],
  ["rm working/.taken-ID", "receipt"],
  ["link working/.lock-ID working/lock", "receipt"],
  ...lockTaken("receipt"),
  ["rm working/call-DEAD", "receipt"],
  ...shared("REQUEST.done", "receipt", "done"),
  ["rm working/REQUEST.json", "done"],
  ["rm working/lock", "done"],
];

const pointOf = (rows, label) => rows.findIndex(([name]) => name === label) + 1;
/** A kill leaves the token of its call alone between these two points. */
const unendedAt = (rows, at) =>
  at >= pointOf(rows, "start publisher") && at <= pointOf(rows, "send DELETE /installation/token")
    ? 1
    : 0;

/** The points, with the dead call's folder by one name. */
const reachedBy = (host, name) =>
  traceOf(host, name).map(([label, place]) => {
    visited.add(place);
    return [label.replace(/call-[0-9a-f-]{36}\.\d+\.\d+/, "call-DEAD"), place];
  });

async function ends(running) {
  const { exit, signal, errors } = await running.ended;
  assert.equal(errors, "");
  assert.deepEqual([exit, signal], [0, null]);
}
async function isKilled(running) {
  const { signal, errors } = await running.ended;
  assert.deepEqual([signal, errors], ["SIGKILL", ""]);
}

/** Kills the call after `before` at each point of `rows`, and lets another one finish. */
async function killEach(t, rows, before) {
  const whole = reportingHost(t);
  const earlier = before === undefined ? 0 : unendedAt(FIRST, before);
  const prepared = async (host) => {
    if (before !== undefined) await isKilled(callAt(t, host, "before", { killAt: before }));
  };
  await prepared(whole);
  await ends(callAt(t, whole, "whole", { minutes: 15 }));
  assertDelivered(whole, githubOf, { unended: earlier });
  await killAtEach(reachedBy(whole, "whole"), rows, async ({ at, left }) => {
    const host = reportingHost(t);
    await prepared(host);
    await isKilled(callAt(t, host, "killed", { minutes: 15, killAt: at }));
    await publishersEnded(host);
    assert.equal(standing(host, githubOf), left);
    await ends(callAt(t, host, "after", { minutes: 30 }));
    assertDelivered(host, githubOf, { unended: earlier + unendedAt(rows, at) });
    await ends(callAt(t, host, "again", { minutes: 45 }));
    assertDelivered(host, githubOf, { unended: earlier + unendedAt(rows, at) });
  });
}

describe("a kill during a call, and the next one", () => {
  it("at each point of a first delivery", (t) => killEach(t, FIRST));

  it("at each point of the call after one that was killed right after its delivery", (t) =>
    killEach(t, SECOND, pointOf(FIRST, "send DELETE /installation/token")));

  it("at each point of a call that only finishes a stored receipt", (t) =>
    killEach(t, FINISH, pointOf(FIRST, "rm working/call-ID/REQUEST")));

  it("no write, link, rename, removal, send or start of the source is without a row", () => {
    const calls =
      /\b(?:mkdirSync|chmodSync|fchmodSync|writeFileSync|fsyncSync|linkSync|renameSync|rmSync|start)\(|openSync\(\w+, "wx"/;
    const missed = readFileSync(join(ROOT, COMMAND), "utf8")
      .split("\n")
      .filter((line, i) => calls.test(line) && !visited.has(`${COMMAND}:${i + 1}`))
      .filter((line) => !/^\s*(?:\/\/|\*)/.test(line))
      .map((line) => line.trim());
    assert.deepEqual(missed, []);
  });
});

describe("a kill of the call alone", () => {
  it("while its publisher goes on beside the next call's gives one delivery, one receipt and one `done`", async (t) => {
    const host = reportingHost(t);
    writeFileSync(host.at("hold"), "");
    const killed = callAt(t, host, "killed");
    await until(() => existsSync(host.at("held")), "the publisher is at its first write");
    killed.kill();
    await isKilled(killed);
    const [first] = publishersOf(host);
    assert.equal(first.exit, undefined, "it goes on");
    const deadFolder = readdirSync(host.at("working")).find((name) => name.startsWith("call-"));

    // The next call removes the dead one's files, and its own publisher meets the first one's Checkpoint.
    const next = await callAt(t, host, "next", { minutes: 15 }).ended;
    assert.deepEqual([next.exit, next.errors], [3, ""]);
    assert.match(next.lines.join(), /^security publish: (?:in-progress|pending)[a-z -]* \w{8}$/);
    assert.ok(!existsSync(host.at("working", deadFolder)));
    assert.deepEqual(json(host.at("working", `${NAME}.json`)).calls, 2);
    assert.equal(publishersOf(host).find(({ pid }) => pid === first.pid).exit, undefined);

    writeFileSync(host.at("go"), "");
    await publishersEnded(host);
    assert.ok(!existsSync(host.at("working", deadFolder)), "it does not make its folder again");
    await ends(callAt(t, host, "last", { minutes: 45 }));
    assertDelivered(host, githubOf, { unended: 1 });
    assert.equal(publishersOf(host).length, 3);
    assert.equal(tokensOf(host).length, 3);
    assert.ok(!deskOf(host).some(({ revoked }) => revoked === tokensOf(host)[0]));
  });

  it("and its publisher ends while the next call runs: the same", async (t) => {
    const host = reportingHost(t);
    writeFileSync(host.at("hold"), "");
    const killed = callAt(t, host, "killed");
    await until(() => existsSync(host.at("held")), "the publisher is at its first write");
    killed.kill();
    await isKilled(killed);
    const next = callAt(t, host, "next", { minutes: 15 });
    writeFileSync(host.at("go"), "");
    await next.ended;
    await publishersEnded(host);
    await ends(callAt(t, host, "last", { minutes: 45 }));
    assertDelivered(host, githubOf, { unended: 1 });
  });
});
