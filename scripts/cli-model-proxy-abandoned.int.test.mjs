// Contract for the model proxy's token cap on answers that are not read to
// their end by whoever asked, or that report no usage
// (cli/src/model-proxy/core.mjs, ADR 0023), through each provider profile in
// front of a local fake upstream.

import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { MAX_IN_FLIGHT, startProxy } from "../cli/src/model-proxy/core.mjs";
import { anthropic } from "../cli/src/model-proxy/profiles/anthropic.mjs";
import { openai } from "../cli/src/model-proxy/profiles/openai.mjs";

const event = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;

/** More than the sockets between the proxy and a caller that stopped reading can hold. */
const FILLER = Array.from({ length: 160 }, () =>
  event({ type: "filler", text: "x".repeat(64 * 1024) }),
);

const PROVIDERS = [
  {
    name: "anthropic",
    profile: anthropic,
    path: "/v1/messages",
    request: { model: "m", max_tokens: 1000, messages: [] },
    first: event({ type: "message_start", message: { usage: { input_tokens: 10 } } }),
    last: event({ type: "message_delta", usage: { output_tokens: 90 } }),
    total: 100,
  },
  {
    name: "openai",
    profile: openai,
    path: "/v1/responses",
    request: { model: "m", store: false, max_output_tokens: 1000, input: [] },
    first: event({ type: "response.created", response: { usage: null } }),
    last: event({
      type: "response.completed",
      response: { usage: { input_tokens: 10, output_tokens: 90 } },
    }),
    total: 100,
  },
];

/** Until `check` holds, or fail naming `what`. */
async function until(check, what) {
  for (let i = 0; i < 400; i += 1) {
    if (check()) return;
    await sleep(10);
  }
  assert.fail(`not seen: ${what}`);
}

/**
 * Run `body` behind a proxy for `provider`, its upstream answering each
 * request with `answer(res, n)`.
 */
async function withProxy(provider, answer, body, opts = {}) {
  const asked = [];
  const api = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      asked.push(res);
      answer(res, asked.length);
    });
  });
  await new Promise((r) => api.listen(0, "127.0.0.1", r));
  const proxy = await startProxy(provider.profile, {
    credential: "k",
    kind: "api-key",
    bind: "127.0.0.1",
    upstream: `http://127.0.0.1:${api.address().port}`,
    ...opts,
  });
  const text = JSON.stringify(provider.request);
  /** A request, and a way to give up on it. */
  const ask = () => {
    const req = httpRequest({
      host: "127.0.0.1",
      port: proxy.port,
      method: "POST",
      path: provider.path,
    });
    req.on("error", () => {});
    const answered = new Promise((resolve) => req.on("response", resolve));
    req.end(text);
    return { req, answered };
  };
  const reservation =
    provider.profile.inputEstimate(Buffer.from(text)) +
    provider.profile.declaredLimit(provider.request);
  try {
    await body({ proxy, asked, ask, reservation, api });
  } finally {
    await proxy.close();
    api.closeAllConnections();
    await new Promise((r) => api.close(r));
  }
}

const stream = (res) => res.writeHead(200, { "content-type": "text/event-stream" });

for (const provider of PROVIDERS) {
  describe(`the ${provider.name} cap counts an answer its caller abandons`, () => {
    /** The first event, then, once released, a long answer closing with its usage. */
    const held = () => {
      const waiting = [];
      return {
        answer: (res) => {
          stream(res).write(provider.first);
          waiting.push(res);
        },
        release: () => {
          for (const res of waiting.splice(0)) {
            for (const chunk of FILLER) res.write(chunk);
            res.end(provider.last);
          }
        },
      };
    };

    it("when the caller closes partway through the stream", async () => {
      const upstream = held();
      await withProxy(provider, upstream.answer, async ({ proxy, ask }) => {
        const { req, answered } = ask();
        (await answered).once("data", () => req.destroy());
        await until(() => req.destroyed, "the caller gone");
        await sleep(50);
        upstream.release();
        await until(() => proxy.tokens() === provider.total, `${proxy.tokens()} counted`);
      });
    });

    it("when the caller closes before the answer arrives", async () => {
      const upstream = held();
      const waiting = [];
      await withProxy(
        provider,
        (res) => waiting.push(res),
        async ({ proxy, ask, asked }) => {
          const { req } = ask();
          await until(() => asked.length === 1, "the request upstream");
          req.destroy();
          await sleep(50);
          upstream.answer(waiting[0]);
          upstream.release();
          await until(() => proxy.tokens() === provider.total, `${proxy.tokens()} counted`);
        },
      );
    });

    it("and frees its place in flight once the answer has ended", async () => {
      const upstream = held();
      await withProxy(provider, upstream.answer, async ({ proxy, ask }) => {
        for (let i = 0; i < MAX_IN_FLIGHT; i += 1) {
          const { req, answered } = ask();
          (await answered).once("data", () => req.destroy());
          await until(() => req.destroyed, "the caller gone");
        }
        await sleep(50);
        upstream.release();
        await until(
          () => proxy.tokens() === MAX_IN_FLIGHT * provider.total,
          `${proxy.tokens()} counted`,
        );
        const next = ask();
        upstream.release();
        assert.equal((await next.answered).statusCode, 200);
        next.req.destroy();
        upstream.release();
      });
    });

    it("by its reservation when the answer ends with no usage", () =>
      withProxy(
        provider,
        (res) => stream(res).end(event({ type: "filler" })),
        async ({ proxy, ask, reservation }) => {
          (await ask().answered).resume();
          await until(() => proxy.tokens() === reservation, `${proxy.tokens()} counted`);
        },
      ));

    it("by its reservation when the upstream drops the answer before its usage", () =>
      withProxy(
        provider,
        (res) => {
          stream(res).write(event({ type: "filler" }));
          setTimeout(() => res.destroy(), 20);
        },
        async ({ proxy, ask, reservation }) => {
          (await ask().answered).on("error", () => {}).resume();
          await until(() => proxy.tokens() === reservation, `${proxy.tokens()} counted`);
        },
      ));

    it("counts nothing for an answer the API refused", () =>
      withProxy(
        provider,
        (res) => res.writeHead(429, { "content-type": "application/json" }).end("{}"),
        async ({ proxy, ask }) => {
          const res = await ask().answered;
          res.resume();
          await new Promise((r) => res.on("end", r));
          await sleep(50);
          assert.equal(proxy.tokens(), 0);
        },
      ));

    it("stops reading the upstream when the proxy closes, and counts what it held", async () => {
      const upstream = held();
      let dropped = false;
      await withProxy(
        provider,
        (res) => {
          res.on("close", () => (dropped = true));
          upstream.answer(res);
        },
        async ({ proxy, ask, reservation }) => {
          const { req, answered } = ask();
          (await answered).once("data", () => req.destroy());
          await until(() => req.destroyed, "the caller gone");
          await proxy.close();
          // Anthropic's first event already reported the input.
          const counted = provider.name === "anthropic" ? 10 : reservation;
          assert.equal(proxy.tokens(), counted);
          await until(() => dropped, "the upstream connection closed");
        },
      );
    });
  });
}
