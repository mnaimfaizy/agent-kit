// The token of `security publish-local`: what is sent for it, which answers and
// which files give none, and that every way out ends it once. Integration: it
// writes made-up computers to the temporary folder, over a stand-in for GitHub.

import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { chmodSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { describe, it } from "node:test";

import {
  addRequest,
  call,
  checked,
  deskOf,
  json,
  makeHost,
  ME,
  nameOf,
  noteOf,
  NOW,
  tokensOf,
} from "./local-publisher-fixtures.mjs";
import { DESTINATION } from "./reporting-eligibility-fixtures.mjs";

const said = (text, claim) => `security publish-local: ${text} ${nameOf(claim).slice(0, 8)}`;
const NOT_REVOKED = "security publish-local: token not revoked";
const newToken = () => `ghs_${randomBytes(20).toString("hex")}`;
const isMint = (asked) => asked.startsWith("POST ");
const askedOf = (host) => deskOf(host).map(({ asked }) => asked);

function hostWith(t, ...claims) {
  const host = makeHost(t);
  for (const claim of claims) addRequest(host, claim);
  return host;
}
/** One call for one request that ends without a token, and leaves it open with its count. */
async function endsWithout(host, over) {
  const { exit, lines, tried } = await call(host, over);
  assert.deepEqual([exit, lines, tried], [3, [said("no-token", "claim-1")], []]);
  const note = json(host.at("working", `${nameOf("claim-1")}.json`));
  assert.deepEqual(note, noteOf({ calls: 1, last: NOW, package: checked() }));
}

describe("the token", () => {
  it("is asked for each request, for the destination alone, and ended after its publisher", async (t) => {
    const host = hostWith(t, "claim-1", "claim-2");
    const order = [];
    const given = [];
    const { exit } = await call(host, {
      onSend: (asked) => order.push(asked.split(" ")[0]),
      deliver(_, { env }) {
        order.push("publisher");
        given.push(env);
      },
    });
    assert.equal(exit, 3);
    assert.deepEqual(order, ["POST", "publisher", "DELETE", "POST", "publisher", "DELETE"]);
    const [first, ended, second, endedToo] = deskOf(host);
    for (const { body } of [first, second]) {
      assert.deepEqual(body, {
        repository_ids: [DESTINATION],
        permissions: {
          administration: "read",
          contents: "write",
          issues: "write",
          metadata: "read",
          repository_hooks: "read",
        },
      });
    }
    assert.notEqual(first.token, second.token);
    assert.deepEqual([ended.revoked, endedToo.revoked], [first.token, second.token]);
    const identities = readFileSync(host.at("identities"), "utf8");
    assert.deepEqual(
      given,
      [first, second].map(({ token }) => ({
        AGENT_KIT_REPORTING_TOKEN: token,
        AGENT_KIT_TRANSFER_IDENTITIES: identities,
      })),
    );
  });

  it("may be longer than today's", async (t) => {
    const host = hostWith(t, "claim-1");
    const token = `ghs_${randomBytes(400).toString("base64url")}.${randomBytes(9).toString("hex")}`;
    let given;
    await call(host, {
      behave: (asked, real, { reply }) => (isMint(asked) ? reply(201, { token }) : real()),
      deliver: (_, { env }) => void (given = env.AGENT_KIT_REPORTING_TOKEN),
    });
    assert.ok(given === token);
    assert.deepEqual(
      deskOf(host).map(({ revoked }) => revoked === token),
      [true],
    );
  });

  const NONE = {
    "an answer without one": ({ reply }) => reply(201, {}),
    "an answer that is null": ({ reply }) => reply(201, null),
    "a token that is no text": ({ reply }) => reply(201, { token: 7 }),
    "a token in a list": ({ reply }) => reply(201, { token: [newToken()] }),
    "a token of another kind": ({ reply }) =>
      reply(201, { token: newToken().replace("ghs_", "ghp_") }),
    "a token with nothing after its prefix": ({ reply }) => reply(201, { token: "ghs_" }),
    "a token with a space": ({ reply }) => reply(201, { token: `${newToken()} ` }),
    "a token with a line break": ({ reply }) => reply(201, { token: `${newToken()}\n` }),
    "a token with a letter outside ASCII": ({ reply }) => reply(201, { token: `${newToken()}é` }),
    "an answer that is no JSON": () => new Response("{", { status: 201 }),
    "a refusal": ({ reply }) => reply(401, { message: "no" }),
    "an error of the server": ({ reply }) => reply(502, {}),
    "a redirect": () =>
      new Response(null, { status: 302, headers: { location: "https://example.invalid/" } }),
    "no connection": () => {
      throw new Error("no connection");
    },
  };
  for (const [what, answer] of Object.entries(NONE)) {
    it(`${what} gives none, and nothing is started or ended`, async (t) => {
      const host = hostWith(t, "claim-1");
      const sent = [];
      await endsWithout(host, {
        onSend: (asked) => sent.push(asked.split(" ")[0]),
        behave: (_, __, tools) => answer(tools),
      });
      assert.deepEqual(sent, ["POST"]);
    });
  }

  for (const status of [200, 202, 403, 500]) {
    it(`that comes with status ${status} is not used, but ended`, async (t) => {
      const host = hostWith(t, "claim-1");
      const token = newToken();
      await endsWithout(host, {
        behave: (asked, real, { reply }) => (isMint(asked) ? reply(status, { token }) : real()),
      });
      assert.deepEqual(deskOf(host), [{ asked: "revoke", revoked: token }]);
    });
  }
});

describe("the end of the token", () => {
  const FAILED = {
    "a refusal": ({ reply }) => reply(401, {}),
    "another success": ({ reply }) => reply(200, {}),
    "no connection": () => {
      throw new Error("no connection");
    },
  };
  for (const [what, answer] of Object.entries(FAILED)) {
    it(`that meets ${what} is said, is not tried again, and changes no result`, async (t) => {
      const host = hostWith(t, "claim-1");
      let ends = 0;
      const { exit, lines } = await call(host, {
        behave(asked, real, tools) {
          if (isMint(asked)) return real();
          ends += 1;
          return answer(tools);
        },
      });
      assert.equal(ends, 1);
      const pending = `security publish: pending ${nameOf("claim-1").slice(0, 8)}`;
      assert.deepEqual([exit, lines], [3, [NOT_REVOKED, pending]]);
    });
  }

  it("comes also when the publisher was not started, or the start threw", async (t) => {
    const host = hostWith(t, "claim-1");
    const { lines } = await call(host, {
      deliver() {
        throw new Error("no process");
      },
    });
    assert.deepEqual(lines, [said("not-started", "claim-1")]);
    assert.deepEqual(askedOf(host), ["token", "revoke"]);
    assert.deepEqual(deskOf(host)[1].revoked, tokensOf(host)[0]);
  });
});

describe("the key", () => {
  const pem = (type, options) =>
    generateKeyPairSync(type, {
      ...options,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
  const KEYS = {
    "an elliptic curve's": () => pem("ec", { namedCurve: "P-256" }).privateKey,
    "an Ed25519 one": () => pem("ed25519", {}).privateKey,
    "an RSA-PSS one": () => pem("rsa-pss", { modulusLength: 2048 }).privateKey,
    "a public one": () => pem("rsa", { modulusLength: 2048 }).publicKey,
    "one behind a password": () =>
      generateKeyPairSync("rsa", {
        modulusLength: 2048,
        publicKeyEncoding: { type: "spki", format: "pem" },
        privateKeyEncoding: {
          type: "pkcs8",
          format: "pem",
          cipher: "aes-256-cbc",
          passphrase: randomBytes(8).toString("hex"),
        },
      }).privateKey,
    "no key": () => "text",
    "an empty file": () => "",
  };
  for (const [what, make] of Object.entries(KEYS)) {
    it(`${what} asks for no token`, async (t) => {
      const host = hostWith(t, "claim-1");
      writeFileSync(host.at("app-key"), make());
      const sent = [];
      await endsWithout(host, { onSend: (asked) => sent.push(asked) });
      assert.deepEqual(sent, []);
    });
  }
});

describe("the two secret files, right before they are used", () => {
  const changes = {
    "is open to its group": (path) => chmodSync(path, 0o640),
    "is open to all": (path) => chmodSync(path, 0o604),
    "is gone": (path) => rmSync(path),
    "is a link": (path) => {
      const bytes = readFileSync(path);
      rmSync(path);
      writeFileSync(`${path}.other`, bytes, { mode: 0o600 });
      symlinkSync(`${path}.other`, path);
    },
    "is too large": (path) =>
      writeFileSync(path, `${readFileSync(path, "utf8")}${" ".repeat(64 * 1024)}`),
    "is another account's": (path, look) => {
      look[path] = { uid: ME + 1 };
    },
  };
  for (const file of ["app-key", "identities"]) {
    for (const [what, change] of Object.entries(changes)) {
      it(`${file} ${what} by now: no token is asked for`, async (t) => {
        const host = hostWith(t, "claim-1", "claim-2");
        const look = {};
        const { exit, lines, tried } = await callWith(host, look, () =>
          change(host.at(file), look),
        );
        assert.equal(exit, 3);
        assert.equal(tried.length, 1);
        assert.match(lines[0], /^security publish: pending /);
        assert.match(lines[1], /^security publish-local: no-token /);
        assert.deepEqual(askedOf(host), ["token", "revoke"]);
      });
    }
  }
  /** The first request's publisher makes the change, and the second request meets it. */
  const callWith = (host, look, change) => call(host, { look, deliver: () => void change() });

  for (const [what, bytes] of Object.entries({
    "a NUL": Buffer.from('{"a":"\0"}'),
    "bytes that are no UTF-8": Buffer.from([0x7b, 0xff, 0x7d]),
  })) {
    it(`identities with ${what} count as not readable`, async (t) => {
      const host = hostWith(t, "claim-1");
      writeFileSync(host.at("identities"), bytes);
      const sent = [];
      await endsWithout(host, { onSend: (asked) => sent.push(asked) });
      assert.deepEqual(sent, []);
    });
  }
});
