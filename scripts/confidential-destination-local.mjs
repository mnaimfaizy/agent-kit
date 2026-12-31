// What the suites of the local publisher over the real publisher share: a
// made-up computer with one sealed request, calls that are real processes, and
// what must be there after the last one.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { SUBJECT } from "./audit-delivery-fakes.mjs";
import { padded, recordFor } from "./audit-transfer-fakes.mjs";
import {
  addRequest,
  callProcess,
  deskOf,
  endProcess,
  executionOf,
  json,
  makeHost,
  MINUTE,
  nameOf,
  NOW,
  sha256,
  tokensOf,
  until,
} from "./local-publisher-fixtures.mjs";
import { ACTIVE_KEY, DESTINATION, SOURCE } from "./reporting-eligibility-fixtures.mjs";

const PUBLISHER = fileURLToPath(new URL("confidential-destination-process.mjs", import.meta.url));
export const CLAIM = "claim-1";
export const NAME = nameOf(CLAIM);
/** Another run's request, which the engine has removed. */
export const OLD = nameOf("claim-2");

/**
 * A computer whose one request holds a report that its publisher's stand-in for
 * age opens, or with `isOpen` false a report that it does not.
 */
export function reportingHost(t, { isOpen = true } = {}) {
  const host = makeHost(t);
  host.atEnd(async () => {
    for (const identity of linesOf(host.at("started.jsonl"))) await endProcess(identity);
  });
  const subject = structuredClone(SUBJECT["pr-introduced"]);
  subject.envelope.source.id = SOURCE;
  const { head, base } = subject.envelope;
  const execution = executionOf(CLAIM, { head, base });
  const record = {
    ...recordFor(subject, { key: ACTIVE_KEY.id, execution, expires: NOW + 60 * MINUTE }),
    destination: DESTINATION,
  };
  const [identity] = Object.values(json(host.at("identities")));
  const text = padded(record, subject).toString("utf8").trimEnd();
  addRequest(host, CLAIM, {
    sealed: `${sha256(isOpen ? identity : "")}\n${text}`,
    facts: { execution },
  });
  return host;
}

/** The points that a call reached, each as `[label, place in the source, places that led to it]`. */
export const traceOf = (host, name) =>
  readFileSync(host.at(`${name}.trace`), "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));

/** One call over the real publisher, `minutes` after the first, which may end itself at a point. */
export function callAt(host, name, { minutes = 0, killAt, stops, request } = {}) {
  const now = NOW + minutes * MINUTE;
  writeFileSync(host.at("clock"), String(now));
  return callProcess(host, name, {
    now,
    stops,
    request,
    publisher: PUBLISHER,
    points: {
      under: [host.at("working"), host.at("receipts")],
      names: { [`${host.root}/`]: "", [NAME]: "REQUEST", [OLD]: "OLD" },
      trace: host.at(`${name}.trace`),
      ...(killAt === undefined ? {} : { killAt }),
    },
  });
}

const linesOf = (path) =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
/** The publishers that calls started, each with its exit once it ended. */
export function publishersOf(host) {
  const noted = linesOf(host.at("publishers.jsonl"));
  assert.deepEqual(
    noted.filter(({ unexpected }) => unexpected !== undefined),
    [],
  );
  return noted
    .filter(({ args }) => args !== undefined)
    .map(({ pid, env }) => ({
      pid,
      env,
      exit: noted.find((line) => line.pid === pid && line.exit !== undefined)?.exit,
    }));
}
export const publishersEnded = (host) =>
  until(() => publishersOf(host).every(({ exit }) => exit !== undefined), "each publisher ended");

/** Where a delivery stands on the made-up computer. */
export function standing(host, githubOf) {
  const files = readdirSync(host.at("receipts")).filter((name) => !name.startsWith("."));
  if (files.includes(`${NAME}.done`)) return "done";
  if (files.includes(NAME)) return "receipt";
  if (githubOf(host.root).issues.length > 0) return "delivered";
  const note = host.at("working", `${NAME}.json`);
  if (!existsSync(note)) return "nothing";
  return json(note).waiting ? "waiting" : "counted";
}

/** One delivery, one receipt, one `done`, no second write, and nothing left over. */
export function assertDelivered(host, githubOf, { unended = 0, beside = [] } = {}) {
  const github = githubOf(host.root);
  assert.equal(github.issues.length, 1, "one issue");
  assert.deepEqual(github.forbidden, []);
  const writes = github.log.map((asked) => asked.split(" ")[0]).filter((verb) => verb !== "GET");
  assert.deepEqual(writes.sort(), ["POST", "PUT"], "one write of each");
  assert.deepEqual(
    readdirSync(host.at("receipts")).sort(),
    [NAME, `${NAME}.done`, `${NAME}.package`, ...beside].sort(),
  );
  assert.deepEqual(readdirSync(host.at("working")), []);
  assertTokens(host, unended);
}

/** A request that waits for a person: its note, no `done`, nothing delivered and nothing left over. */
export function assertWaits(host, githubOf, { unended = 0, receipts = [] } = {}) {
  assert.deepEqual(githubOf(host.root).issues, []);
  assert.deepEqual(readdirSync(host.at("receipts")), receipts);
  assert.deepEqual(readdirSync(host.at("working")), [`${NAME}.json`]);
  assert.equal(json(host.at("working", `${NAME}.json`)).waiting, true);
  assertTokens(host, unended);
}

/** The publishers got two variables each, and all tokens but `unended` were ended, once. */
function assertTokens(host, unended) {
  for (const { env } of publishersOf(host)) {
    assert.deepEqual(env, ["AGENT_KIT_REPORTING_TOKEN", "AGENT_KIT_TRANSFER_IDENTITIES"]);
  }
  const ended = deskOf(host).flatMap(({ revoked }) => revoked ?? []);
  assert.equal(new Set(ended).size, ended.length, "no token was ended twice");
  assert.equal(tokensOf(host).length - ended.length, unended, "tokens that only time ends");
}
