// Contract for `agent-kit deep-scan` (cli/): the harness it runs on (ADR
// 0022), and a Deep scan on Codex CLI: its refusals, its credential, its
// launch, and the model proxy's `openai` route. The adapter's launch plan is
// held by cli-harness-codex.test.mjs. Fixtures and the fakes behind every run:
// scripts/cli-deep-scan-fixtures.mjs.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { codex } from "../cli/src/harness/codex.mjs";
import { gemini } from "../cli/src/harness/gemini.mjs";
import {
  VALID,
  tmp,
  nextId,
  REAL_KEY,
  run,
  recipeRepo,
  recipe,
  gvisorWith,
  lifecycle,
  isAgentStep,
  isCopyIn,
  briefOf,
  fakeTimers,
} from "./cli-deep-scan-fixtures.mjs";

const OPENAI_KEY = "sk-proj-fake-openai-key-for-tests-only-0123456789";
const HARNESS = ["--harness", "codex"];
const codexEnv = (extra = {}) => ({ PATH: "/usr/bin", OPENAI_API_KEY: OPENAI_KEY, ...extra });
/** A run on Codex CLI, a Proving run unless a test says otherwise. */
const scan = (args = [], opts = {}) =>
  run(recipeRepo(VALID), [...HARNESS, ...args], { env: codexEnv(), ...opts });

/** A fake OpenAI API on loopback, answering every request with one usage. */
async function fakeOpenai(status = 200) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, headers: req.headers });
    req.resume();
    req.on("end", () =>
      res
        .writeHead(status, { "content-type": "application/json" })
        .end('{"model":"gpt-fake","usage":{"input_tokens":7,"output_tokens":3}}'),
    );
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    seen,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

/** A gVisor host whose agent step calls the model route. */
const playingHost = () => gvisorWith({ "~set -eu": { status: 0, model: true } });

describe("which harness a Deep scan runs on", () => {
  it("names the default harness and its level, in the log and the run summary", async () => {
    const summary = join(tmp, `summary-${nextId()}`);
    const res = await run(recipeRepo(VALID), [], {
      env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY, GITHUB_STEP_SUMMARY: summary },
    });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /^Harness: claude-code; Support Level: tried; Proving run: yes$/m);
    assert.match(readFileSync(summary, "utf8"), /^Harness: `claude-code` · Support Level: `tried`/);
  });

  for (const [from, args, env] of [
    ["--harness", HARNESS, {}],
    ["AGENT_KIT_DEEP_SCAN_HARNESS", [], { AGENT_KIT_DEEP_SCAN_HARNESS: "codex" }],
    ["AGENT_KIT_HARNESS", [], { AGENT_KIT_HARNESS: "codex" }],
  ]) {
    it(`takes it from ${from}, naming it and its level in the run summary`, async () => {
      const summary = join(tmp, `summary-${nextId()}`);
      const res = await run(recipeRepo(VALID), args, {
        env: codexEnv({ ...env, GITHUB_STEP_SUMMARY: summary }),
      });
      assert.equal(res.code, 0, res.text);
      assert.match(res.out, /^Harness: codex; Support Level: documented; Proving run: yes$/m);
      assert.match(
        readFileSync(summary, "utf8"),
        /^Harness: `codex` · Support Level: `documented` · Proving run: yes$/m,
      );
      assert.match(res.err, /Warning: Codex CLI on the deep-scan Stage is at Support Level/);
    });
  }

  it("refuses Codex CLI below tried without --proving-run, before anything runs", async () => {
    const res = await scan([], { provingRun: false });
    assert.equal(res.code, 1, res.text);
    assert.match(
      res.err,
      /^REFUSED {2}Codex CLI on the deep-scan Stage is at Support Level documented/m,
    );
    assert.deepEqual(res.calls, [], "no git and no runtime command");
  });

  it("refuses an unknown --harness as a usage error, with the accepted names", async () => {
    const res = await run(recipeRepo(VALID), ["--harness", "claude --x"]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /--harness names no known harness: it is one of claude-code, codex,/);
    assert.doesNotMatch(res.text, /claude --x/);
    assert.deepEqual(res.calls, []);
  });

  for (const [what, value, line] of [
    ["an unknown harness", "codx", /names no known harness/],
    ["Cursor CLI, which the proxy cannot front", "cursor", /model proxy cannot front/],
    ["a harness with no adapter yet", "custom:mine", /no adapter in this version/],
  ]) {
    it(`refuses ${what}, set in a variable, before anything runs`, async () => {
      const res = await run(recipeRepo(VALID), [], {
        env: codexEnv({ AGENT_KIT_DEEP_SCAN_HARNESS: value }),
      });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /^REFUSED {2}AGENT_KIT_DEEP_SCAN_HARNESS names /m);
      assert.match(res.err, line);
      assert.match(res.err, /docs\/harnesses\.md/);
      assert.deepEqual(res.calls, []);
    });
  }
});

describe("a Deep scan on Codex CLI", () => {
  it("runs the pinned Codex image, with the key in the proxy alone", async () => {
    const api = await fakeOpenai();
    const host = playingHost();
    try {
      const res = await run(recipeRepo(recipe({ drop: ["image"] })), HARNESS, {
        env: codexEnv(),
        host,
        modelApi: api.url,
      });
      assert.equal(res.code, 0, res.text);
      const calls = lifecycle(res);
      assert.ok(
        calls.some((a) => a[0] === "pull" && a[1] === codex().installLayer.image),
        "pulled by digest",
      );
      assert.match(res.out, /^Model credential: an API key from OPENAI_API_KEY;/m);
      assert.match(
        res.out,
        /^Agent step: Codex CLI 0\.172\.0 \(a placeholder key, web search off, the checkout's Codex config removed and no AGENTS\.md loaded, no turn limit; requested model: Codex CLI's default, effort: Codex CLI's default\), handed /m,
      );
      const step = calls.find(isAgentStep);
      const script = step.at(-1);
      assert.match(script, /^rm -rf -- \.\/\.codex \.\/\.agents\/plugins \.\/\.agents\/skills$/m);
      assert.match(script, /codex exec --json --strict-config /);
      assert.match(script, /web_search = "disabled"/);
      assert.match(script, /check_for_update_on_startup = false/);
      const held = step.find((a) => a.startsWith("OPENAI_API_KEY="));
      assert.match(held, /^OPENAI_API_KEY=sk-agent-kit-deep-scan-placeholder-[0-9a-f]{48}$/);
      // The one request went out with the real key, to the Responses API.
      assert.deepEqual(
        api.seen.map((s) => [s.method, s.url, s.headers.authorization]),
        [["POST", "/v1/responses", `Bearer ${OPENAI_KEY}`]],
      );
      assert.match(res.out, /^Model proxy: forwarded 1 request\(s\).*counted 10 of the/m);
      assert.doesNotMatch(JSON.stringify([res.shims, res.envs]) + res.text, new RegExp(OPENAI_KEY));
    } finally {
      await api.close();
    }
  });

  it("tells the agent what was removed, and that web search is off", async () => {
    const res = await scan();
    assert.equal(res.code, 0, res.text);
    const brief = briefOf(res);
    assert.match(brief, /Codex CLI's web search is off\./);
    assert.match(brief, /removed from `\/workspace`.*`\.codex`, `\.agents\/plugins`/);
    assert.doesNotMatch(brief, /WebFetch/);
    assert.ok(lifecycle(res).some(isCopyIn));
  });

  it("has no turn limit, and says so when --max-turns is given", async () => {
    const plain = await scan();
    assert.match(
      plain.out,
      /^Limits: setup 20 min, scan 60 min, 5000000 tokens \(raise them with --setup-minutes, --scan-minutes, --max-tokens\)\.$/m,
    );
    assert.doesNotMatch(plain.out, /--max-turns is ignored/);
    const given = await scan(["--max-turns", "5"]);
    assert.equal(given.code, 0, given.text);
    assert.match(given.out, /^Codex CLI has no turn limit, so --max-turns is ignored:/m);
    assert.doesNotMatch(lifecycle(given).find(isAgentStep).at(-1), /max-turns|grep -q/);
  });

  it("passes the model and Codex's own effort levels through", async () => {
    const res = await scan(["--model", "gpt-x", "--effort", "ultra"]);
    assert.equal(res.code, 0, res.text);
    const script = lifecycle(res).find(isAgentStep).at(-1);
    assert.match(script, /--model gpt-x --config 'model_reasoning_effort="ultra"' -/);
    const bad = await scan(["--effort", "minimal"]);
    assert.equal(bad.code, 2, bad.text);
    assert.match(bad.err, /--effort must be one of low, medium, high, xhigh, max or ultra/);
    const claude = await run(recipeRepo(VALID), ["--effort", "ultra"]);
    assert.equal(claude.code, 2, claude.text);
  });

  it("takes an OpenAI API key alone", async () => {
    const subscription = await scan(["--credential", "subscription"]);
    assert.equal(subscription.code, 2, subscription.text);
    assert.match(subscription.err, /--credential subscription is not one Codex CLI takes/);
    assert.deepEqual(subscription.calls, []);
    const none = await scan([], { env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY } });
    assert.equal(none.code, 1, none.text);
    assert.match(
      none.err,
      /No model credential: OPENAI_API_KEY is not set\..*needs an OpenAI API key/,
    );
    assert.match(none.err, /deep-scan --harness codex/);
    const anthropic = await scan([], { env: codexEnv({ OPENAI_API_KEY: REAL_KEY }) });
    assert.equal(anthropic.code, 1, anthropic.text);
    assert.match(anthropic.err, /OPENAI_API_KEY holds an Anthropic credential/);
    assert.doesNotMatch(anthropic.text, new RegExp(REAL_KEY));
  });

  it("strips every harness's credential from the commands it runs", async () => {
    const res = await scan([], {
      env: codexEnv({ ANTHROPIC_API_KEY: REAL_KEY, CODEX_API_KEY: OPENAI_KEY }),
    });
    assert.equal(res.code, 0, res.text);
    for (const env of res.envs) {
      for (const name of ["OPENAI_API_KEY", "CODEX_API_KEY", "ANTHROPIC_API_KEY"]) {
        assert.equal(env[name], undefined, name);
      }
    }
  });

  it("says the OpenAI API refused the key when it answers 401", async () => {
    const api = await fakeOpenai(401);
    try {
      const res = await scan([], { host: playingHost(), modelApi: api.url });
      assert.match(res.err, /the API key from OPENAI_API_KEY was not accepted.*OpenAI project/);
    } finally {
      await api.close();
    }
  });

  it("holds no file of the scan outside the report", async () => {
    const res = await scan();
    assert.ok(existsSync(join(res.reportDir, "report.md")), res.text);
  });
});

const GEMINI_KEY = "AIza-fake-gemini-key-for-tests-only-0123456789";
const geminiEnv = (extra = {}) => ({ PATH: "/usr/bin", GEMINI_API_KEY: GEMINI_KEY, ...extra });
/** A run on Gemini CLI, a Proving run unless a test says otherwise. */
const geminiScan = (args = [], opts = {}) =>
  run(recipeRepo(VALID), ["--harness", "gemini", ...args], { env: geminiEnv(), ...opts });

describe("a Deep scan on Antigravity CLI", () => {
  const scan = (args = []) =>
    run(recipeRepo(VALID), ["--harness", "antigravity", ...args], { env: geminiEnv() });

  it("refuses --credential subscription with the reason, before anything runs", async () => {
    const res = await scan(["--credential", "subscription"]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /--credential subscription is not one Antigravity CLI takes/);
    assert.match(res.err, /Google sign-in cannot stay outside the sandbox.*terms bar access/);
    assert.deepEqual(res.shims, []);
  });
});

describe("a Deep scan on Gemini CLI", () => {
  it("runs the pinned Gemini image, with a placeholder key in the sandbox", async () => {
    const res = await run(recipeRepo(recipe({ drop: ["image"] })), ["--harness", "gemini"], {
      env: geminiEnv(),
    });
    assert.equal(res.code, 0, res.text);
    const calls = lifecycle(res);
    assert.ok(
      calls.some((a) => a[0] === "pull" && a[1] === gemini().installLayer.image),
      "pulled by digest",
    );
    assert.match(res.out, /^Model credential: an API key from GEMINI_API_KEY;/m);
    assert.match(
      res.out,
      /^Agent step: Gemini CLI 0\.71\.1 \(a placeholder key, web tools off, the checkout's Gemini config removed, at most 200 turns; requested model: Gemini CLI's default, effort: Gemini CLI's default\), handed /m,
    );
    const step = calls.find(isAgentStep);
    const script = step.at(-1);
    assert.match(script, /^rm -rf -- \.\/\.gemini \.\/\.agents\/skills \.\/\.env$/m);
    assert.match(script, /gemini --approval-mode yolo /);
    assert.match(script, /"maxSessionTurns": 200/);
    const held = step.find((a) => a.startsWith("GEMINI_API_KEY="));
    assert.match(held, /^GEMINI_API_KEY=agent-kit-deep-scan-placeholder-[0-9a-f]{48}$/);
    assert.doesNotMatch(JSON.stringify([res.shims, res.envs]) + res.text, new RegExp(GEMINI_KEY));
  });

  it("tells the agent what was removed, and that the web tools are off", async () => {
    const res = await geminiScan();
    assert.equal(res.code, 0, res.text);
    const brief = briefOf(res);
    assert.match(brief, /Gemini CLI's web search and web fetch tools are off\./);
    assert.match(brief, /removed from `\/workspace`.*`\.gemini`, `\.agents\/skills`, `\.env`/);
    assert.doesNotMatch(brief, /WebFetch/);
  });

  it("takes a Gemini API key alone", async () => {
    const subscription = await geminiScan(["--credential", "subscription"]);
    assert.equal(subscription.code, 2, subscription.text);
    assert.match(subscription.err, /--credential subscription is not one Gemini CLI takes/);
    const none = await geminiScan([], { env: { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY } });
    assert.equal(none.code, 1, none.text);
    assert.match(none.err, /GEMINI_API_KEY is not set\..*needs a Gemini API key/);
    const anthropic = await geminiScan([], { env: geminiEnv({ GEMINI_API_KEY: REAL_KEY }) });
    assert.equal(anthropic.code, 1, anthropic.text);
    assert.match(anthropic.err, /GEMINI_API_KEY holds an Anthropic credential/);
  });

  it("says Gemini CLI has no effort setting", async () => {
    const res = await geminiScan(["--effort", "high"]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /^Gemini CLI has no effort setting: leave --effort out\.$/m);
    assert.doesNotMatch(res.err, /undefined/);
  });

  it("says the Gemini API refused a key it answers with 400 API_KEY_INVALID", async () => {
    const details = [{ reason: "API_KEY_INVALID" }];
    const api = createServer((req, res) => {
      req.resume();
      req.on("end", () =>
        res
          .writeHead(400, { "content-type": "application/json" })
          .end(JSON.stringify({ error: { code: 400, status: "INVALID_ARGUMENT", details } })),
      );
    });
    await new Promise((r) => api.listen(0, "127.0.0.1", r));
    const timers = fakeTimers();
    // The agent step hangs while its one model call is made here, as the
    // sandboxed CLI would make it, and then the scan's wall clock ends it.
    const call = async (args) => {
      const held = (name) => args.find((a) => a.startsWith(`${name}=`)).slice(name.length + 1);
      const base = new URL(held("GOOGLE_GEMINI_BASE_URL"));
      base.hostname = "127.0.0.1";
      const answer = await fetch(`${base.origin}/v1beta/models/gemini-x:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": held("GEMINI_API_KEY"), "content-type": "application/json" },
        body: '{"contents":[]}',
      });
      await answer.arrayBuffer();
      timers.fire(60 * 60_000);
    };
    try {
      const res = await geminiScan([], {
        host: gvisorWith({ "~set -eu": { hang: true } }),
        modelApi: `http://127.0.0.1:${api.address().port}`,
        timers,
        onSpawn: (cmd, args) => {
          if (cmd === "docker" && isAgentStep(args)) setImmediate(() => call(args));
        },
      });
      assert.match(
        res.err,
        /^The model API refused the credential: every answer was 401, 403 or, for a key it does not know, 400, so the API key from GEMINI_API_KEY was not accepted \(its value is not shown\)\. Check that the key is current/m,
        res.text,
      );
    } finally {
      await new Promise((r) => api.close(r));
    }
  });

  it("refuses a Google API key committed in the Scan recipe", async () => {
    // Put together here, so no file holds a key's shape.
    const token = ["AI", "za", "x".repeat(35)].join("");
    const res = await run(
      recipeRepo(
        recipe({ drop: ["fixtures"], add: `fixtures:\n  - user: bot\n    token: ${token}` }),
      ),
      ["--harness", "gemini"],
      { env: geminiEnv() },
    );
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /a Google API key/);
    assert.ok(!res.text.includes(token), "the value is not repeated");
  });
});
