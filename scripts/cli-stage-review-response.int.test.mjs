// Contract for `agent-kit stage review-response` (cli/): the Review response
// Stage through the Launcher (ADRs 0024 to 0026). It is implement's shape: the
// agent commits in a one-commit git repository, and two things come out: the
// Stage result (replies and Verdicts as JSON) and a git bundle of the commits.
// The refusals, the environment allowlist and the limits it shares with the
// other Stages are held by cli-stage-audit.int.test.mjs; the one-commit repository
// by cli-stage-implement.int.test.mjs; validating and pushing by
// review-response-publish.int.test.mjs.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  invalid,
  MAX_FINDINGS,
  MAX_RESULT_BYTES,
  RESULT_PATH,
} from "../cli/src/stage/review-response.mjs";
import { parseResponse } from "../.github/agent-review-response/review-response.mjs";
import {
  briefOf,
  copiedIn,
  fakeTimers,
  fireOn,
  isAgentStep,
  lifecycle,
  MINUTE,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, OPENAI_KEY, runStage, stageHost } from "./cli-stage-fixtures.mjs";

const SHA = "a".repeat(40);
const RESULT = JSON.stringify({
  findings: [
    { thread_id: "T1", verdict: "fixed", commit: SHA, reply: "Fixed it." },
    { thread_id: "T2", verdict: "addressed", reply: "Already handled." },
    { thread_id: "T3", verdict: "declined", reply: "Out of scope." },
  ],
});
const BUNDLE = "# v2 git bundle\nBUNDLE-MARKER\n";
const CODEX = { PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY };

const host = ({ result = RESULT, bundle = BUNDLE, extra = {} } = {}) =>
  stageHost({ report: result, resultName: "review-response.json", bundle, extra });

/** Run `agent-kit stage review-response` (default: a valid result and bundle). */
const respond = (args = [], options = {}) =>
  runStage(auditRepo(), args, {
    command: ["stage", "review-response"],
    host: host(),
    provingRun: false,
    bundle: true,
    ...options,
  });

describe("agent-kit stage review-response: completion", () => {
  for (const [harness, env] of [
    ["claude-code", undefined],
    ["codex", CODEX],
    ["gemini", { PATH: "/usr/bin", GEMINI_API_KEY: "AIza-TEST-not-a-key-000000000000" }],
    ["antigravity", { PATH: "/usr/bin", GEMINI_API_KEY: "AIza-TEST-not-a-key-000000000000" }],
  ]) {
    it(`runs on ${harness} and writes the result and the bundle`, async () => {
      const res = await respond(["--harness", harness], env ? { env } : {});
      assert.equal(res.code, 0, res.text);
      assert.equal(res.result.toString("utf8"), RESULT);
      assert.equal(res.bundle.toString("utf8"), BUNDLE);
      assert.match(res.out, /Support Level: (?:documented|tried|verified); Proving run: no/);
      assert.ok(lifecycle(res).some(isAgentStep));
    });
  }

  it("takes AGENT_KIT_REVIEW_RESPONSE_HARNESS for the harness", async () => {
    const res = await respond([], {
      env: {
        PATH: "/usr/bin",
        OPENAI_API_KEY: OPENAI_KEY,
        AGENT_KIT_REVIEW_RESPONSE_HARNESS: "codex",
      },
    });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /^Harness: codex;/m);
  });

  it("needs --bundle", async () => {
    const res = await respond([], { bundle: false });
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /--bundle <file>/);
  });

  it("takes no --input: the Work list is in the brief", async () => {
    const res = await respond(["--input", "work-list.json"]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /takes no --input/);
  });

  for (const [why, result, message] of [
    ["no result", null, /no file at \/agent-kit\/out\/review-response\.json/],
    ["one that is not JSON", "done\n", /not JSON/],
    ["one over the size cap", `${RESULT}${" ".repeat(MAX_RESULT_BYTES)}`, /over the size cap/],
    ["one with another key", '{"findings":[],"branch":"main"}', /schema/],
    ["no findings array", "{}", /schema/],
    [
      "a verdict that is none",
      '{"findings":[{"thread_id":"T1","verdict":"maybe","reply":"r"}]}',
      /schema/,
    ],
    [
      "a fixed verdict with no commit",
      '{"findings":[{"thread_id":"T1","verdict":"fixed","reply":"r"}]}',
      /schema/,
    ],
    [
      "a commit on a declined verdict",
      `{"findings":[{"thread_id":"T1","verdict":"declined","reply":"r","commit":"${SHA}"}]}`,
      /schema/,
    ],
    [
      "the same thread twice",
      '{"findings":[{"thread_id":"T1","verdict":"declined","reply":"r"},{"thread_id":"T1","verdict":"declined","reply":"r"}]}',
      /schema/,
    ],
    [
      "too many findings",
      JSON.stringify({
        findings: Array.from({ length: MAX_FINDINGS + 1 }, (_, i) => ({
          thread_id: `T${i}`,
          verdict: "declined",
          reply: "r",
        })),
      }),
      /schema/,
    ],
  ]) {
    it(`fails and writes nothing when the harness leaves ${why}`, async () => {
      const res = await respond([], { host: host({ result }) });
      assert.equal(res.code, 1, res.text);
      assert.equal(res.result, null);
      assert.equal(res.bundle, null);
      assert.match(res.err, /^FAILED {2}no valid Stage result: /m);
      assert.match(res.err, message);
    });
  }

  for (const [why, bundle, message] of [
    ["no bundle", null, /no bundle/],
    ["a file that is no git bundle", "PK\u0003\u0004", /not a git bundle/],
  ]) {
    it(`fails and writes nothing when the run leaves ${why}`, async () => {
      const res = await respond([], { host: host({ bundle }) });
      assert.equal(res.code, 1, res.text);
      assert.equal(res.result, null);
      assert.equal(res.bundle, null);
      assert.match(res.err, message);
    });
  }

  it("passes a round that made no commit: the result alone, no bundle", async () => {
    const res = await respond([], {
      host: host({ extra: { "~bundle create": { status: 4 } } }),
    });
    assert.equal(res.code, 0, res.text);
    assert.equal(res.result.toString("utf8"), RESULT);
    assert.equal(res.bundle, null);
    assert.match(res.out, /no commit, so there is no bundle/);
  });

  it("names no text of the agent's when it refuses a result", () => {
    const why = invalid(Buffer.from('{"findings":[{"thread_id":"AGENT-TEXT","::error::x":1}]}'));
    assert.ok(why);
    assert.doesNotMatch(why, /AGENT-TEXT|::error/);
  });

  it("writes no result for a run a limit stopped", async () => {
    const timers = fakeTimers();
    const res = await respond(["--scan-minutes", "7"], {
      host: host({ extra: { "~set -eu": { hang: true } } }),
      timers,
      onSpawn: fireOn(timers, 7 * MINUTE, (cmd, args) => isAgentStep(args)),
    });
    assert.equal(res.code, 3, res.text);
    assert.match(res.out, /^Stopped: wall clock/m);
    assert.equal(res.bundle, null);
    assert.equal(res.result, null);
  });

  it("seeds a git repository in the sandbox and makes the bundle after the agent", async () => {
    const res = await respond();
    const packed = copiedIn(res).find((e) => e.name === "agent-kit/git/base.pack");
    assert.ok(packed, "the head commit's objects are copied in");
    const calls = lifecycle(res).map((a) => a.at(-1));
    const agent = calls.findIndex((c) => c.startsWith("set -eu"));
    const seed = calls.findIndex((c) => c.includes("index-pack"));
    const bundled = calls.findIndex((c) => c.includes("bundle create"));
    assert.ok(seed !== -1 && seed < agent, "seeded before the agent");
    assert.ok(bundled > agent, "bundled after the agent");
    const brief = briefOf(res);
    assert.ok(brief.includes(RESULT_PATH), "the brief names the result path");
    assert.match(brief, /no GitHub credential/);
  });
});

describe("the result schema and the trusted parser", () => {
  // The trusted step's parseResponse and the Launcher's invalid() accept the
  // same files: a result the Launcher passes must not fail the trusted step on
  // its shape, and the reverse.
  const sha64 = "b".repeat(64);
  const cases = [
    RESULT,
    '{"findings":[]}',
    `{"findings":[{"thread_id":"T","verdict":"fixed","commit":"${sha64}","reply":"r"}]}`,
    "{}",
    "[]",
    '{"findings":[{"thread_id":"T","verdict":"fixed","commit":"abc","reply":"r"}]}',
    '{"findings":[{"thread_id":"T","verdict":"fixed","commit":"A","reply":"r"}]}',
    '{"findings":[{"thread_id":"T","verdict":"declined","reply":" "}]}',
    '{"findings":[{"thread_id":"T","verdict":"declined","reply":"r","x":1}]}',
    '{"findings":[],"extra":1}',
    '{"findings":[{"thread_id":"T","verdict":"declined","reply":"r"},{"thread_id":"T","verdict":"addressed","reply":"r"}]}',
  ];
  for (const [i, text] of cases.entries()) {
    it(`agree on case ${i}`, () => {
      let trusted = true;
      try {
        parseResponse(text);
      } catch {
        trusted = false;
      }
      assert.equal(invalid(Buffer.from(text)) === null, trusted, text);
    });
  }
});
