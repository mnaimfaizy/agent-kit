// Contract for `agent-kit deep-scan` on opencode: the provider the model
// picks, its refusals, its credential, its launch and the model proxy's route
// through each of the three profiles. The adapter's launch plan is held by
// cli-harness-opencode.int.test.mjs. Fixtures and the fakes behind every run:
// scripts/cli-deep-scan-fixtures.mjs.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import { opencode } from "../cli/src/harness/opencode.mjs";
import {
  VALID,
  run,
  recipeRepo,
  recipe,
  gvisorWith,
  lifecycle,
  isAgentStep,
  briefOf,
  fakeTimers,
} from "./cli-deep-scan-fixtures.mjs";

/** Each provider, with a fake key and the request its client makes. */
const PROVIDERS = [
  {
    model: "anthropic/claude-sonnet-5-5",
    env: "ANTHROPIC_API_KEY",
    key: "sk-ant-api03-fake-anthropic-key-for-tests-only",
    path: "/v1/messages",
    body: '{"model":"claude-sonnet-5-5","max_tokens":16,"messages":[]}',
    send: (held) => ({ "x-api-key": held }),
    upstream: (key) => ["x-api-key", key],
  },
  {
    model: "openai/gpt-6.2-sol",
    env: "OPENAI_API_KEY",
    key: "sk-proj-fake-openai-key-for-tests-only-0123456789",
    path: "/v1/responses",
    body: '{"model":"gpt-6.2-sol","input":[],"store":false,"stream":true}',
    send: (held) => ({ authorization: `Bearer ${held}` }),
    upstream: (key) => ["authorization", `Bearer ${key}`],
  },
  {
    model: "google/gemini-3.1-pro-preview",
    env: "GEMINI_API_KEY",
    key: "AIza-fake-gemini-key-for-tests-only-0123456789",
    path: "/v1beta/models/gemini-3.1-pro-preview:generateContent",
    body: '{"contents":[]}',
    send: (held) => ({ "x-goog-api-key": held }),
    upstream: (key) => ["x-goog-api-key", key],
  },
];

const envOf = ({ env, key }) => ({ PATH: "/usr/bin", [env]: key });
/** A run on opencode and `provider`'s model, a Proving run. */
const scan = (provider, args = [], opts = {}) =>
  run(
    recipeRepo(opts.recipe ?? VALID),
    ["--harness", "opencode", "--model", provider.model, ...args],
    { env: envOf(provider), ...opts },
  );

describe("a Deep scan on opencode", () => {
  it("runs the pinned opencode image, with the checkout's config removed", async () => {
    const [anthropic] = PROVIDERS;
    const res = await scan(anthropic, [], { recipe: recipe({ drop: ["image"] }) });
    assert.equal(res.code, 0, res.text);
    const calls = lifecycle(res);
    assert.ok(
      calls.some((a) => a[0] === "pull" && a[1] === opencode().installLayer.image),
      "pulled by digest",
    );
    assert.match(
      res.out,
      /^Agent step: opencode 2\.4\.3 \(a placeholder key, web tools off, the checkout's opencode config removed, no turn limit; requested model: anthropic\/claude-sonnet-5-5, effort: opencode's default\), handed /m,
    );
    assert.match(res.out, /opencode has no turn limit|no turn limit/);
    const script = calls.find(isAgentStep).at(-1);
    assert.match(
      script,
      /^rm -rf -- \.\/\.opencode \.\/opencode\.json \.\/opencode\.jsonc \.\/\.agents\/skills \.\/\.env$/m,
    );
    assert.match(script, /opencode run --standalone --auto --format json/);
    assert.match(briefOf(res), /opencode's web search, web fetch, image and video tools are off\./);
  });

  for (const provider of PROVIDERS) {
    it(`keeps the ${provider.env} in the proxy, which writes it on the profile's route`, async () => {
      const seen = [];
      const api = createServer((req, res) => {
        seen.push({ url: req.url, headers: req.headers });
        req.resume();
        req.on("end", () => res.writeHead(401).end("{}"));
      });
      await new Promise((r) => api.listen(0, "127.0.0.1", r));
      const timers = fakeTimers();
      let status;
      // The agent step hangs while its one model call is made here, as the
      // sandboxed CLI would make it, and then the scan's wall clock ends it.
      const call = async (args) => {
        const held = (name) => args.find((a) => a.startsWith(`${name}=`)).slice(name.length + 1);
        assert.match(held(provider.env), /^agent-kit-deep-scan-placeholder-[0-9a-f]{48}$/);
        const base = new URL(held("AGENT_KIT_MODEL_PROXY_URL"));
        base.hostname = "127.0.0.1";
        const answer = await fetch(`${base.origin}${provider.path}`, {
          method: "POST",
          headers: { ...provider.send(held(provider.env)), "content-type": "application/json" },
          body: provider.body,
        });
        status = answer.status;
        await answer.arrayBuffer();
        timers.fire(60 * 60_000);
      };
      try {
        const res = await scan(provider, [], {
          host: gvisorWith({ "~set -eu": { hang: true } }),
          modelApi: `http://127.0.0.1:${api.address().port}`,
          timers,
          onSpawn: (cmd, args) => {
            if (cmd === "docker" && isAgentStep(args)) setImmediate(() => call(args));
          },
        });
        assert.equal(status, 401, res.text);
        const [header, value] = provider.upstream(provider.key);
        assert.equal(seen[0].headers[header], value);
        // Only the Gemini API refuses a key with a 400 too.
        const statuses =
          provider.env === "GEMINI_API_KEY"
            ? "401, 403 or, for a key the Gemini API does not know, 400"
            : "401 or 403";
        assert.match(
          res.err,
          new RegExp(
            `every answer was ${statuses}, so the API key from ${provider.env} was not accepted`,
          ),
          res.text,
        );
        assert.doesNotMatch(
          JSON.stringify([res.shims, res.envs]) + res.text,
          new RegExp(provider.key),
        );
      } finally {
        await new Promise((r) => api.close(r));
      }
    });
  }

  it("runs the default model, on Anthropic, when none is named", async () => {
    const [anthropic] = PROVIDERS;
    const res = await run(recipeRepo(VALID), ["--harness", "opencode"], { env: envOf(anthropic) });
    assert.equal(res.code, 0, res.text);
    assert.match(lifecycle(res).find(isAgentStep).at(-1), /"anthropic\/claude-opus-5-5"/);
  });

  for (const [model, why] of [
    ["openrouter/some-model", /no model proxy profile/],
    ["claude-opus-5-5", /names no provider/],
  ]) {
    it(`refuses the model ${model} before anything runs`, async () => {
      const [anthropic] = PROVIDERS;
      const res = await scan({ ...anthropic, model });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, why);
      assert.match(res.err, /^REFUSED /m);
      assert.match(res.err, /docs\/harnesses\.md/);
      assert.deepEqual(res.calls, []);
    });
  }

  it("takes the key of the model's provider alone", async () => {
    const [anthropic, openai] = PROVIDERS;
    const none = await scan(openai, [], { env: envOf(anthropic) });
    assert.equal(none.code, 1, none.text);
    assert.match(none.err, /OPENAI_API_KEY is not set\..*the OpenAI API key its openai\/ model/);
    const subscription = await scan(anthropic, ["--credential", "subscription"]);
    assert.equal(subscription.code, 2, subscription.text);
    assert.match(subscription.err, /--credential subscription is not one opencode takes/);
  });

  it("says opencode has no effort setting", async () => {
    const res = await scan(PROVIDERS[0], ["--effort", "high"]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /^opencode has no effort setting: leave --effort out\.$/m);
  });
});
