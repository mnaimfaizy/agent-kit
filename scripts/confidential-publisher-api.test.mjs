// The publisher's GitHub API client: the one origin, the headers, the token
// only in `Authorization`, no redirect followed, and errors that hold no
// token, query or answer text. Unit: every request goes to a stub `fetch`.

import assert from "node:assert/strict";
import { test } from "node:test";

import { githubApi } from "../cli/src/security/publisher.mjs";
import { confidentialDestination } from "../cli/src/security/confidential-destination.mjs";
import { TOKEN } from "./confidential-publisher-fakes.mjs";

function stub(answer = () => new Response("{}", { status: 200 })) {
  const seen = [];
  const fetch = async (href, init) => {
    seen.push({ href, init });
    return answer(href, init);
  };
  return { api: githubApi({ token: TOKEN, fetch }), seen };
}

const assertNoSecret = (error) => {
  assert.equal(error.message, "the GitHub API request failed");
  assert.equal(error.cause, undefined);
  assert.ok(!String(error.stack).includes(TOKEN));
  return true;
};

test("a request goes to the GitHub API with the fixed headers, the token only in Authorization", async () => {
  const { api, seen } = stub(
    () => new Response(JSON.stringify({ ok: 1 }), { status: 201, headers: { "X-Thing": "Yes" } }),
  );
  const got = await api.request({ method: "POST", path: "/repos/o/r/issues?a=1", body: { b: 2 } });
  assert.deepEqual(got, {
    status: 201,
    headers: { "content-type": "text/plain;charset=UTF-8", "x-thing": "Yes" },
    body: { ok: 1 },
  });
  const [{ href, init }] = seen;
  assert.equal(href, "https://api.github.com/repos/o/r/issues?a=1");
  assert.deepEqual(init.headers, {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "agent-kit-confidential-publisher",
    Authorization: `Bearer ${TOKEN}`,
    "Content-Type": "application/json",
  });
  assert.equal(init.redirect, "manual");
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.body, JSON.stringify({ b: 2 }));
  assert.ok(!href.includes(TOKEN) && !init.body.includes(TOKEN));
});

test("a path that leaves the origin is refused before any request", async () => {
  for (const path of [
    "//example.invalid/x",
    "https://example.invalid/repos",
    "http://api.github.com/x",
    "https://api.github.com:444/x",
    "https://user@api.github.com/x",
    "\\\\example.invalid\\x",
  ]) {
    const { api, seen } = stub();
    const origin = new URL(path, "https://api.github.com").origin;
    if (origin === "https://api.github.com" && !path.includes("@")) continue;
    await assert.rejects(api.request({ method: "GET", path }), assertNoSecret);
    assert.deepEqual(seen, [], path);
  }
});

test("an answer that redirects is returned as its status, which the destination reads as failed", async () => {
  const { api, seen } = stub(
    () => new Response(null, { status: 301, headers: { location: "https://example.invalid/" } }),
  );
  const got = await api.request({ method: "GET", path: "/installation/repositories" });
  assert.equal(got.status, 301);
  assert.equal(got.body, null);
  const dest = confidentialDestination({
    api,
    boundary: { destination: 1, owner: 2, publisher: 3 },
  });
  await assert.rejects(dest.check(), { message: "the Reporting destination could not be read" });
  assert.ok(seen.every(({ href }) => href.startsWith("https://api.github.com/")));
});

test("a failed fetch, an unreadable body, or a body that is not JSON", async () => {
  const thrown = stub(() => {
    throw new Error(`fetch failed for ${TOKEN}?q=secret`);
  });
  await assert.rejects(thrown.api.request({ method: "GET", path: "/x?q=1" }), assertNoSecret);
  const text = stub(() => new Response("not json", { status: 200 }));
  assert.equal((await text.api.request({ method: "GET", path: "/x" })).body, null);
  const empty = stub(() => new Response(null, { status: 204 }));
  assert.equal((await empty.api.request({ method: "GET", path: "/x" })).body, null);
  for (const bad of [{ method: "GET" }, { path: "/x" }, { method: "GET", path: 7 }]) {
    await assert.rejects(stub().api.request(bad), assertNoSecret);
  }
});
