// `agent-kit stage --usage <file>` (#515, dr25): the Launcher writes what the
// Factory's trusted step reads: `tokens` and `stopped` ("turns", "tokens",
// "minutes" or null), and for a run the proxy counted, a Token split. Mode 0600,
// from the model proxy's count and the Launcher's own clocks, never from the
// agent's output, and written even under the public-log rule (GITHUB_ACTIONS=true).
// The same count goes to the log of every run as one `Tokens counted:` line.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parseUsage, renderReleaseComment } from "../cli/src/factory/claims/release.mjs";
import {
  fakeModelApi,
  fakeTimers,
  fireOn,
  isAgentStep,
  MINUTE,
  REAL_KEY,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, OAUTH_TOKEN, OPENAI_KEY, runStage, stageHost } from "./cli-stage-fixtures.mjs";
import { factoryScenarios, readFactoryScenario } from "./dashboard-demo/factory.mjs";

const usageFile = () => join(mkdtempSync(join(tmpdir(), "usage-")), "usage.json");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const assertOwnerOnly = (t, file) => {
  if (process.platform === "win32") {
    return t.skip("Windows keeps no POSIX permission bits: a writable file reads as 0666");
  }
  assert.equal(statSync(file).mode & 0o777, 0o600);
};

describe("agent-kit stage --usage", () => {
  it("writes the proxy's token count and no stop for a completed run", async (t) => {
    const file = usageFile();
    const res = await runStage(auditRepo(), ["--usage", file]);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(read(file), { tokens: 0, stopped: null });
    assertOwnerOnly(t, file);
    assert.deepEqual(Object.keys(read(file)).sort(), ["stopped", "tokens"]);
  });

  it("names the wall clock `minutes`", async () => {
    const file = usageFile();
    const timers = fakeTimers();
    const host = stageHost({ extra: { "~set -eu": { hang: true } } });
    const res = await runStage(auditRepo(), ["--scan-minutes", "7", "--usage", file], {
      host,
      timers,
      onSpawn: fireOn(timers, 7 * MINUTE, (cmd, args) => isAgentStep(args)),
    });
    assert.equal(res.code, 3, res.text);
    assert.deepEqual(read(file), { tokens: 0, stopped: "minutes" });
  });

  it("names a turn limit `turns`", async () => {
    const file = usageFile();
    const marker = "agent-kit-deep-scan: Claude Code reached its turn limit\n";
    const host = stageHost({ extra: { "~set -eu": { status: 1, stdout: marker } } });
    const res = await runStage(auditRepo(), ["--max-turns", "9", "--usage", file], { host });
    assert.equal(res.code, 3, res.text);
    assert.deepEqual(read(file), { tokens: 0, stopped: "turns" });
  });

  it("names the token cap `tokens`, with the count the proxy made", async () => {
    const file = usageFile();
    const api = await fakeModelApi();
    try {
      const host = stageHost({ extra: { "~set -eu": { model: 3 } } });
      const res = await runStage(auditRepo(), ["--max-tokens", "1", "--usage", file], {
        host,
        modelApi: api.url,
      });
      assert.equal(res.code, 3, res.text);
      const usage = read(file);
      assert.equal(usage.stopped, "tokens");
      assert.ok(Number.isSafeInteger(usage.tokens) && usage.tokens >= 1, JSON.stringify(usage));
    } finally {
      await api.close();
    }
  });

  it("is written under the public-log rule", async () => {
    const file = usageFile();
    const res = await runStage(auditRepo(), ["--usage", file], {
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GITHUB_ACTIONS: "true" },
    });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /Model proxy: closed \(the Public-log rule/);
    assert.deepEqual(read(file), { tokens: 0, stopped: null });
  });

  it("refuses a file that already exists", async () => {
    const file = usageFile();
    const first = await runStage(auditRepo(), ["--usage", file]);
    assert.equal(first.code, 0, first.text);
    const again = await runStage(auditRepo(), ["--usage", file]);
    assert.equal(again.code, 2, again.text);
    assert.match(again.err, /--usage .* already exists/);
  });

  it("is not taken by the verify run, which starts no agent", async () => {
    const commands = join(mkdtempSync(join(tmpdir(), "verify-")), "commands.txt");
    writeFileSync(commands, "npm test\n");
    const res = await runStage(
      auditRepo(),
      ["--verify-commands", commands, "--usage", usageFile()],
      {
        command: ["stage", "implement"],
        paths: false,
        provingRun: false,
        env: { PATH: "/usr/bin" },
      },
    );
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /takes no --usage/);
  });
});

describe("agent-kit stage: the Tokens counted line (#820)", () => {
  const CI = { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GITHUB_ACTIONS: "true" };
  const USAGE = {
    input_tokens: 3,
    cache_creation_input_tokens: 7,
    cache_read_input_tokens: 11,
    output_tokens: 5,
  };
  const MODEL = "claude-canary-model";

  /** A run whose agent asks the fake model API `requests` times. */
  async function runCounting(requests, args, env) {
    const api = await fakeModelApi({ model: MODEL, usage: USAGE });
    try {
      const host = stageHost({ extra: { "~set -eu": { model: requests } } });
      return await runStage(auditRepo(), args, { host, modelApi: api.url, ...(env && { env }) });
    } finally {
      await api.close();
    }
  }

  const counted = (res) => res.text.split(/\r?\n/).filter((l) => l.includes("Tokens counted:"));

  /** The public log holds nothing else the proxy's summary would have said. */
  const assertWithheld = (res) => {
    assert.match(res.out, /^Model proxy: closed \(the Public-log rule/m);
    assert.doesNotMatch(res.text, new RegExp(`${MODEL}|forwarded \\d+ request|answered with`));
  };

  it("is printed once under the public-log rule, with the total and its split", async () => {
    const res = await runCounting(1, [], CI);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(counted(res), [
      "Tokens counted: 26 of the 5000000-token cap (input 3, cache write 7, cache read 11, output 5).",
    ]);
    assertWithheld(res);
  });

  it("is printed on a run the cap stopped", async () => {
    const res = await runCounting(3, ["--max-tokens", "1"], CI);
    assert.equal(res.code, 3, res.text);
    assert.match(res.err, /^Stopped: tokens/m);
    assert.deepEqual(counted(res), [
      "Tokens counted: 26 of the 1-token cap (input 3, cache write 7, cache read 11, output 5).",
    ]);
    assertWithheld(res);
  });

  it("is printed in a private log too", async () => {
    const res = await runCounting(1, []);
    assert.equal(res.code, 0, res.text);
    assert.equal(counted(res).length, 1, res.text);
  });
});

describe("agent-kit stage --usage: the Token split (a run whose proxy counted an answer)", () => {
  const USAGE = {
    input_tokens: 3,
    cache_creation_input_tokens: 7,
    cache_read_input_tokens: 11,
    output_tokens: 5,
  };
  const MODEL = "claude-canary-model";

  async function runCounting({ usage = USAGE, requests = 2, env, model = MODEL } = {}) {
    const file = usageFile();
    const api = await fakeModelApi({ model, usage });
    try {
      const host = stageHost({ extra: { "~set -eu": { model: requests } } });
      const res = await runStage(auditRepo(), ["--usage", file], {
        host,
        modelApi: api.url,
        ...(env && { env }),
      });
      return { res, file };
    } finally {
      await api.close();
    }
  }

  it("writes the four kinds, the model and the credential kind, and they add up to the total", async (t) => {
    const { res, file } = await runCounting({ requests: 1 });
    assert.equal(res.code, 0, res.text);
    const usage = read(file);
    assert.deepEqual(usage, {
      tokens: 26,
      stopped: null,
      split: { input: 3, cache_write: 7, cache_read: 11, output: 5 },
      model: MODEL,
      credential: "api-key",
    });
    assert.equal(
      Object.values(usage.split).reduce((a, b) => a + b, 0),
      usage.tokens,
    );
    assertOwnerOnly(t, file);
  });

  it("adds up across requests, and under the public-log rule", async () => {
    const { res, file } = await runCounting({
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GITHUB_ACTIONS: "true" },
    });
    assert.equal(res.code, 0, res.text);
    const usage = read(file);
    assert.equal(usage.tokens, 52);
    assert.deepEqual(usage.split, { input: 6, cache_write: 14, cache_read: 22, output: 10 });
  });

  it("attributes the Token split to each answering model across requests", async () => {
    const { res, file } = await runCounting({
      requests: 3,
      model: (index) => ["claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5-5"][index],
    });
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(read(file), {
      tokens: 78,
      stopped: null,
      credential: "api-key",
      models: [
        {
          model: "claude-opus-5-5",
          split: { input: 6, cache_write: 14, cache_read: 22, output: 10 },
        },
        {
          model: "claude-sonnet-5-5",
          split: { input: 3, cache_write: 7, cache_read: 11, output: 5 },
        },
      ],
    });

    const fixture = factoryScenarios().find(({ scenario }) => scenario === "busy");
    const release = fixture.tracker.readReleases.find(({ issue }) => issue === 90);
    const usage = parseUsage(readFileSync(file, "utf8"));
    release.body = renderReleaseComment({
      claim: "x90",
      stage: "plan",
      attempt: 1,
      outcome: "done",
      tokens: usage.tokens,
      usage,
    });
    const ledger = () =>
      readFactoryScenario(fixture).state.model.repos[fixture.repo].panels.budget.engines.find(
        ({ engine }) => engine === "workflow",
      );
    const engine = ledger();
    const row = engine.runs.find(({ issue }) => issue === 90);
    assert.equal(row.model, "claude-opus-5-5, claude-sonnet-5-5");
    assert.deepEqual(row.split, { input: 9, cacheWrite: 21, cacheRead: 33, output: 15 });
    assert.equal(row.total, 78);
    assert.ok(Math.abs(row.cost.usd - 0.000373) < 1e-12);
    assert.equal(engine.estimate.usd, row.cost.usd);

    fixture.tracker.readFile.json.prices = { "claude-sonnet-5-5": { output: 12 } };
    assert.ok(Math.abs(ledger().estimate.usd - 0.000383) < 1e-12);
    delete fixture.tracker.readFile.json.prices;

    const original = release.body;
    release.body = release.body.replace("claude-sonnet-5-5", "unknown-model");
    const noPrice = ledger();
    assert.deepEqual(noPrice.runs.find(({ issue }) => issue === 90).cost, {
      kind: "no-price",
      why: "model",
    });
    assert.equal(noPrice.estimate.priced, 0);
    assert.equal(noPrice.spent, engine.spent);

    release.body = original.replace("tokens=78", "tokens=79");
    const mismatched = ledger().runs.find(({ issue }) => issue === 90);
    assert.equal(mismatched.total, 79);
    assert.equal(mismatched.cost, null);
    assert.equal(mismatched.note, "unreliable");
  });

  it("keeps the raw total when one of the answers lacks model attribution", async () => {
    const { res, file } = await runCounting({
      model: (index) => (index === 0 ? MODEL : undefined),
    });
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(read(file), { tokens: 52, stopped: null });
  });

  it("never writes the credential, only its kind", async () => {
    const { file } = await runCounting({ requests: 1 });
    assert.doesNotMatch(readFileSync(file, "utf8"), new RegExp(REAL_KEY));
  });

  it("writes no split for a run whose proxy counted no answer", async () => {
    const file = usageFile();
    const res = await runStage(auditRepo(), ["--usage", file]);
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(Object.keys(read(file)).sort(), ["stopped", "tokens"]);
  });

  it("names a subscription run's credential kind, never the token", async () => {
    const { res, file } = await runCounting({
      requests: 1,
      env: { PATH: "/usr/bin", CLAUDE_CODE_OAUTH_TOKEN: OAUTH_TOKEN },
    });
    assert.equal(res.code, 0, res.text);
    assert.equal(read(file).credential, "subscription");
    assert.doesNotMatch(readFileSync(file, "utf8"), new RegExp(OAUTH_TOKEN));
  });

  it("carries input and output alone for an OpenAI run", async () => {
    const file = usageFile();
    const api = await fakeModelApi({
      model: "gpt-canary",
      usage: { input_tokens: 4, output_tokens: 6, input_tokens_details: { cached_tokens: 2 } },
    });
    try {
      const host = stageHost({ extra: { "~set -eu": { model: true } } });
      const res = await runStage(auditRepo(), ["--harness", "codex", "--usage", file], {
        host,
        modelApi: api.url,
        env: { PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY },
      });
      assert.equal(res.code, 0, res.text);
      assert.deepEqual(read(file), {
        tokens: 10,
        stopped: null,
        split: { input: 4, output: 6 },
        model: "gpt-canary",
        credential: "api-key",
      });
    } finally {
      await api.close();
    }
  });
});
