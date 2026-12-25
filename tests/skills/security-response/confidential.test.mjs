// Unit: nothing confidential leaves the scripts. Every error and answer the
// scripts give in these runs is searched for each planted value, and a
// console spy sees no output. A failure names the kind of value, never the value.

import assert from "node:assert/strict";
import { test } from "node:test";

import { readDestination } from "../../../skills/security-response/response-destination.mjs";
import { rebuild } from "../../../skills/security-response/response-rebuild.mjs";
import {
  readSettings,
  recordBody,
  sha256,
} from "../../../skills/security-response/response-records.mjs";
import { submitRecord } from "../../../skills/security-response/response-submit.mjs";
import {
  COMMENT_BASE,
  DESTINATION,
  ISSUE_BASE,
  OTHER,
  PLANTED_TEXT,
  SOURCE,
  delivery,
  scenario,
  settings,
  sourcesOf,
} from "./fakes.mjs";

const PLANTED = {
  "a Delivery identity": "c0ffee",
  "a subject digest": "d1e5e1",
  "a destination id": String(DESTINATION),
  "an issue number": String(ISSUE_BASE).slice(0, 5),
  "a comment number": String(COMMENT_BASE).slice(0, 6),
  "finding text": PLANTED_TEXT,
  "a concept id": "zqconcept",
};
const SEVERITY = /\b(?:critical|high|medium|low)\b/i;

function setUp() {
  const s = scenario();
  s.report(1, ["zqconcept-a"], 1);
  s.report(2, ["zqconcept-a"], 2);
  s.record(
    1,
    "severity",
    "zqconcept-a",
    [[1, 1]],
    { severity: "critical", rationale: PLANTED_TEXT },
    { minute: 3 },
  );
  return s;
}
const RECORD = {
  kind: "evidence",
  scope: {
    source: SOURCE,
    concept: "zqconcept-a",
    occurrences: [{ delivery: delivery(1), finding: 1 }],
  },
  replaces: null,
  values: { outcome: "confirmed", rationale: PLANTED_TEXT },
};

const messages = [];
const outcomes = new Set();
const FIXED = new Set([
  "the Reporting destination could not be read",
  "the settings are not ones the response scripts take",
  "the record is not one the response scripts write",
  "the sources are not ones the rebuild takes",
  "the board is not one the rebuild gave",
  "the destination is not one readDestination gave",
  "the submission is not one the response scripts take",
  "the scripts need an api with a request function",
]);

async function captured() {
  const strings = [];
  const keep = (e) => {
    messages.push(e.message);
    strings.push(String(e), e.message, JSON.stringify(e));
    for (const k of Object.keys(e)) strings.push(k, String(e[k]), "property");
    if (e.cause !== undefined) strings.push("cause");
  };
  const tryIt = async (fn) => {
    try {
      const out = await fn();
      if (out && typeof out === "object" && Object.hasOwn(out, "outcome")) {
        outcomes.add(out.outcome);
        strings.push(JSON.stringify(out));
      }
    } catch (e) {
      keep(e);
    }
  };
  const breaks = [
    (req, real) =>
      req.path.includes("/issues?")
        ? { status: 500, headers: {}, body: { message: delivery(1) } }
        : real(),
    (req) => {
      throw new Error(`${PLANTED_TEXT} ${delivery(1)} ${DESTINATION}`);
    },
    (req, real) =>
      req.path.includes("/comments")
        ? { status: 200, headers: {}, body: [{ id: "x", body: PLANTED_TEXT }] }
        : real(),
    async (req, real) =>
      req.path.includes("/contents/")
        ? { ...(await real()), body: { ...(await real()).body, url: 5 } }
        : real(),
    (req, real) =>
      req.path.includes("/contents/")
        ? { status: 200, headers: {}, body: { type: "dir", path: delivery(1) } }
        : real(),
  ];
  for (const behave of breaks) {
    const { api } = setUp();
    api.behave.request = behave;
    await tryIt(() => readDestination({ api, settings: settings() }));
    await tryIt(() =>
      submitRecord({
        api,
        settings: settings(),
        issue: ISSUE_BASE + 1,
        record: RECORD,
        approved: sha256(recordBody(RECORD)),
      }),
    );
  }
  for (const login of [7001, OTHER]) {
    const { api } = setUp();
    api.login = login;
    await tryIt(() =>
      submitRecord({
        api,
        settings: settings(),
        issue: ISSUE_BASE + 1,
        record: RECORD,
        approved: sha256(recordBody(RECORD)),
      }),
    );
  }
  {
    const { api } = setUp();
    api.behave.request = async (req, real) => {
      if (req.method === "POST") throw new Error(delivery(1));
      return real();
    };
    await tryIt(() =>
      submitRecord({
        api,
        settings: settings(),
        issue: ISSUE_BASE + 1,
        record: RECORD,
        approved: sha256(recordBody(RECORD)),
      }),
    );
  }
  const { api } = setUp();
  const destination = await readDestination({ api, settings: settings() });
  await tryIt(() =>
    rebuild({
      settings: settings(),
      destination,
      sources: { ...sourcesOf(), [PLANTED_TEXT]: 1 },
      board: null,
    }),
  );
  await tryIt(() =>
    rebuild({
      settings: settings(),
      destination,
      sources: sourcesOf(),
      board: { version: 1, rows: [{ concept: "zqconcept" }] },
    }),
  );
  await tryIt(() =>
    rebuild({
      settings: settings(),
      destination: { ...destination, version: delivery(1) },
      sources: sourcesOf(),
      board: null,
    }),
  );
  await tryIt(() =>
    rebuild({
      settings: settings(),
      destination,
      sources: sourcesOf({
        descends: () => {
          throw new Error(PLANTED_TEXT);
        },
      }),
      board: null,
    }),
  );
  await tryIt(() => readSettings({ ...settings(), [delivery(1)]: DESTINATION }));
  await tryIt(() => readSettings({ ...settings(), destination: -DESTINATION }));
  await tryIt(() => recordBody({ ...RECORD, values: { outcome: PLANTED_TEXT, rationale: "" } }));
  await tryIt(() =>
    recordBody({ ...RECORD, scope: { ...RECORD.scope, concept: `${PLANTED_TEXT}` } }),
  );
  await tryIt(() =>
    submitRecord({
      api,
      settings: settings(),
      issue: -ISSUE_BASE,
      record: RECORD,
      approved: delivery(1),
    }),
  );
  return strings;
}

test("no error or answer holds a planted value, a severity, a count or a cause, and nothing reaches the console", async () => {
  const seen = [];
  const methods = ["log", "info", "warn", "error", "debug", "trace", "dir", "table"];
  const saved = methods.map((m) => console[m]);
  for (const m of methods) console[m] = (...args) => seen.push(m, args.length);
  let strings;
  try {
    strings = await captured();
  } finally {
    methods.forEach((m, i) => (console[m] = saved[i]));
  }
  assert.equal(seen.length, 0, "the scripts wrote to the console");
  assert.ok(
    messages.every((m) => FIXED.has(m)),
    "every error has one of the fixed messages",
  );
  assert.ok(strings.length >= 20, "the runs gave errors and answers to search");
  assert.deepEqual(
    [...outcomes].sort(),
    ["recorded", "refused", "unconfirmed"],
    "each answer of submitRecord is searched",
  );
  for (const s of strings) {
    for (const [what, value] of Object.entries(PLANTED))
      assert.ok(!s.includes(value), `an error or answer holds ${what}`);
    assert.ok(!SEVERITY.test(s), "an error or answer holds a severity");
    assert.ok(!/[0-9]/.test(s), "an error or answer holds a number");
    assert.ok(s !== "cause", "an error carries a cause");
    assert.ok(s !== "property", "an error carries a property of its own");
  }
});
