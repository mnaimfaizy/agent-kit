// The Start proof's rule, each condition broken alone: the token's form, its
// signature and key, each field, the audience and each time. Unit: every key
// list comes from a stub `fetch`, and the real one fails the suite.

import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { describe, it } from "node:test";

import {
  START_REASONS,
  checkStartToken,
  startAudience,
  startSubjectFits,
} from "../cli/src/security/start-proof.mjs";
import {
  COMMIT,
  JOB,
  KEYS_URL,
  REASONS,
  REPOSITORY,
  SUBJECT,
  encode,
  fieldsAt,
  headerOf,
  makeKey,
  serving,
  showsToken,
  signed,
  tokenOf,
  trapRealFetch,
  twice,
  wordOf,
} from "./start-proof-fixtures.mjs";

trapRealFetch();

const AT = 1_900_000_000_000;
const KEY = makeKey();
const OTHER = makeKey();
const FIELDS = Object.freeze(fieldsAt(AT));

const check = (token, opts = {}) =>
  checkStartToken({
    token,
    job: JOB,
    subject: SUBJECT,
    fetch: serving([OTHER.jwk, KEY.jwk]),
    now: () => AT,
    ...opts,
  });
const expect = async (word, token, opts, label) => {
  const answer = await check(token, opts);
  assert.equal(wordOf(answer), word, label);
  if (typeof token === "string" && answer.ok === false) {
    assert.ok(!showsToken([JSON.stringify(answer)], token), `${label}: shows no token value`);
  }
};
const changed = (change) => tokenOf(KEY, { ...FIELDS, ...change });
const without = (name) => {
  const { [name]: _, ...rest } = FIELDS;
  return tokenOf(KEY, rest);
};

describe("a token that holds", () => {
  it("passes, and gives the source, the commit, the repository and the run", async () => {
    const seen = [];
    const answer = await check(tokenOf(KEY, FIELDS), { fetch: serving([KEY.jwk], seen) });
    assert.equal(wordOf(answer), "proven");
    assert.deepEqual(Object.keys(answer.proof), ["source", "commit", "repository", "run"]);
    assert.ok(answer.proof.source === Number(JOB.repositoryId), "the source is the id as a number");
    assert.ok(answer.proof.commit === COMMIT, "the called workflow's commit");
    assert.ok(answer.proof.repository === REPOSITORY, "the repository's name");
    assert.ok(answer.proof.run === JOB.runId, "the run");
    assert.ok(Object.isFrozen(answer) && Object.isFrozen(answer.proof));
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, KEYS_URL);
    assert.equal(seen[0].init.redirect, "error");
    assert.equal(seen[0].init.method, "GET");
    assert.deepEqual(seen[0].init.headers, { Accept: "application/json" });
    assert.ok(!("body" in seen[0].init));
  });

  it("passes with a key that names neither its use nor its algorithm", async () => {
    const { use, alg, ...bare } = KEY.jwk;
    assert.ok(use && alg);
    await expect("proven", tokenOf(KEY, FIELDS), { fetch: serving([bare]) }, "bare key");
  });
});

describe("the audience", () => {
  it("is the digest of the seven lines, each ended by a line feed", () => {
    const { issue, claim, head, base } = SUBJECT;
    const text = `v1\n${JOB.repositoryId}\n${issue}\n${claim}\npr\n${head}\n${base}\n`;
    const digest = createHash("sha256").update(text).digest("hex");
    assert.ok(
      startAudience(JOB.repositoryId, SUBJECT) === `agent-kit-start:v1:sha256:${digest}`,
      "the audience is the documented digest",
    );
  });

  it("refuses a token asked for another repository, issue, Claim, head or base", async () => {
    const other = "ab".repeat(20);
    const audiences = {
      repository: startAudience("700100201", SUBJECT),
      issue: startAudience(JOB.repositoryId, { ...SUBJECT, issue: "4322" }),
      claim: startAudience(JOB.repositoryId, { ...SUBJECT, claim: "another-claim" }),
      head: startAudience(JOB.repositoryId, { ...SUBJECT, head: other }),
      base: startAudience(JOB.repositoryId, { ...SUBJECT, base: other }),
      swapped: startAudience(JOB.repositoryId, {
        ...SUBJECT,
        head: SUBJECT.base,
        base: SUBJECT.head,
      }),
    };
    for (const [name, aud] of Object.entries(audiences)) {
      await expect("audience", changed({ aud }), {}, name);
    }
  });

  it("is made only of parts that have their form", async () => {
    const bad = {
      issue: ["", "0", "01", "1\n", " 1", "1e3", 4321, undefined],
      claim: ["", "a b", "a\n", "a\nb", "a/b", null],
      head: ["", "ab", SUBJECT.head.toUpperCase().replace(/^./, "A"), `${SUBJECT.head}\n`],
      base: ["", `${SUBJECT.base}0`, `${SUBJECT.base}\n`, undefined],
    };
    assert.ok(startSubjectFits(SUBJECT));
    for (const [name, values] of Object.entries(bad)) {
      for (const value of values) {
        const subject = { ...SUBJECT, [name]: value };
        const label = `${name} ${JSON.stringify(value)?.length}`;
        assert.ok(!startSubjectFits(subject), label);
        assert.throws(() => startAudience(JOB.repositoryId, subject), TypeError, label);
        await expect("internal", tokenOf(KEY, FIELDS), { subject }, label);
      }
    }
    for (const id of ["", "0", "1\n", 7, "9007199254740993"]) {
      assert.throws(() => startAudience(id, SUBJECT), TypeError);
    }
  });
});

const REF = FIELDS.ref;
const CALLER = ".github/workflows/factory-security.yml";
const CALLED = "mnaimfaizy/agent-kit/.github/workflows/security-confidential-reusable.yml";
// Each field: the reason it is refused with, and wrong values of its own type.
const ROWS = {
  iss: ["issuer", ["https://example.invalid", `${FIELDS.iss}/`]],
  aud: ["audience", [`${FIELDS.aud}0`, FIELDS.aud.replace("v1", "v2")]],
  repository_id: ["repository", ["700100201", `0${JOB.repositoryId}`]],
  repository: ["repository", ["no-slash", "a/b/c", ""]],
  event_name: ["event", ["push", "schedule", "workflow_call"]],
  ref_type: ["ref", ["tag", ""]],
  ref: ["ref", ["refs/tags/trunk", "refs/heads/other", "trunk"]],
  workflow_ref: [
    "caller",
    [
      `${REPOSITORY}/.github/workflows/other.yml@${REF}`,
      `example-owner/other/${CALLER}@${REF}`,
      `${REPOSITORY}/${CALLER}@refs/tags/trunk`,
      `${REPOSITORY}/${CALLER}@refs/heads/other`,
      `${REPOSITORY}/${CALLER}`,
    ],
  ],
  job_workflow_ref: [
    "workflow",
    [
      `example-owner/agent-kit/.github/workflows/security-confidential-reusable.yml@${COMMIT}`,
      `mnaimfaizy/agent-kit/.github/workflows/security-audit-reusable.yml@${COMMIT}`,
      `${CALLED}.yml@${COMMIT}`,
      `x${CALLED}@${COMMIT}`,
      CALLED,
    ],
  ],
  job_workflow_sha: ["commit", [COMMIT.slice(1), `${COMMIT}0`, "A".repeat(40), `${COMMIT}\n`]],
  run_id: ["run", ["8800900101"]],
  run_attempt: ["attempt", ["2", "01"]],
  nbf: ["time", []],
  iat: ["time", []],
  exp: ["time", []],
};

describe("each field, broken alone", () => {
  for (const [name, [reason, values]] of Object.entries(ROWS)) {
    it(`refuses ${name} when it is missing, of another type, wrong or given twice`, async () => {
      await expect(reason, without(name), {}, "missing");
      const good = FIELDS[name];
      const retyped = typeof good === "number" ? [String(good), good + 0.5] : [Number(good) || 1];
      for (const value of [...retyped, null, true, [good], { value: good }]) {
        await expect(reason, changed({ [name]: value }), {}, `type ${typeof value}`);
      }
      for (const [i, value] of values.entries()) {
        await expect(reason, changed({ [name]: value }), {}, `wrong value ${i}`);
      }
      // JSON.parse keeps the last of two equal keys, here the right one.
      const spelled = `"\\u${name.charCodeAt(0).toString(16).padStart(4, "0")}${name.slice(1)}"`;
      for (const key of [undefined, spelled]) {
        for (const first of ["other", good]) {
          const payload = twice(FIELDS, name, first, key);
          assert.ok(JSON.parse(payload)[name] === good, "the last one is the right one");
          await expect("token-malformed", tokenOf(KEY, FIELDS, { payload }), {}, "given twice");
        }
      }
    });
  }

  it("refuses a repeated attempt, also when the job is that attempt", async () => {
    const job = { ...JOB, runAttempt: "2" };
    await expect("attempt", changed({ run_attempt: "2" }), { job }, "both 2");
    await expect("attempt", tokenOf(KEY, FIELDS), { job }, "the job alone");
  });

  it("refuses a tag named like the default branch, in every field that can say so", async () => {
    const ref = "refs/tags/trunk";
    const workflow_ref = `${REPOSITORY}/${CALLER}@${ref}`;
    await expect("ref", changed({ ref_type: "tag", ref, workflow_ref }), {}, "a tag");
    await expect("ref", changed({ ref, workflow_ref }), {}, "a tag that says branch");
  });

  it("refuses another branch, also when both refs name it", async () => {
    const ref = "refs/heads/other";
    const workflow_ref = `${REPOSITORY}/${CALLER}@${ref}`;
    await expect("ref", changed({ ref, workflow_ref }), {}, "another branch");
  });
});

describe("each time, at its edges", () => {
  const second = AT / 1000;
  for (const name of ["nbf", "iat"]) {
    it(`${name} may be 60 seconds ahead and no more`, async () => {
      await expect("proven", changed({ [name]: second + 60 }), {}, "60 ahead");
      await expect("time", changed({ [name]: second + 61 }), {}, "61 ahead");
      const now = () => AT - 1;
      await expect("time", changed({ [name]: second + 60 }), { now }, "a millisecond more");
    });
  }

  it("now is before exp", async () => {
    const token = changed({ exp: second });
    await expect("time", token, {}, "at exp");
    await expect("proven", token, { now: () => AT - 1 }, "a millisecond before");
  });

  it("only a late start takes an expired token, issued at most 15 minutes ago", async () => {
    const token = changed({ iat: second - 900, exp: second - 600 });
    await expect("time", token, {}, "start-check");
    await expect("proven", token, { lateStart: true }, "15 minutes");
    await expect("time", token, { lateStart: true, now: () => AT + 1 }, "a millisecond more");
    await expect("time", token, { lateStart: "yes" }, "only true counts");
  });

  it("a late start changes nothing else", async () => {
    const late = { lateStart: true };
    await expect("time", changed({ iat: second + 61 }), late, "iat ahead");
    await expect("time", changed({ nbf: second + 61 }), late, "nbf ahead");
    for (const name of ["nbf", "iat", "exp"]) await expect("time", without(name), late, name);
    await expect("run", changed({ run_id: "8800900101" }), late, "another run");
  });

  it("a clock that gives no number, or throws, refuses", async () => {
    const token = tokenOf(KEY, FIELDS);
    for (const lateStart of [false, true]) {
      await expect("time", token, { lateStart, now: () => Number.NaN }, "no number");
    }
    const now = () => {
      throw new Error(token);
    };
    await expect("internal", token, { now }, "a throw");
  });
});

describe("the token's form", () => {
  const token = tokenOf(KEY, FIELDS);
  const parts = token.split(".");
  const join = (at, part) => parts.map((p, i) => (i === at ? part : p)).join(".");

  it("refuses a missing token and a missing job", async () => {
    await expect("token-unreadable", null, {}, "no token");
    await expect("job-unknown", token, { job: null }, "no job");
  });

  it("refuses anything but three parts of canonical base64url", async () => {
    const spare = parts[2].slice(0, -1);
    const last = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    // 256 bytes leave four unused bits in the last character.
    const loose = `${spare}${last[last.indexOf(parts[2].at(-1)) + 1]}`;
    assert.ok(Buffer.from(loose, "base64url").equals(Buffer.from(parts[2], "base64url")));
    const cases = {
      empty: "",
      "one part": parts[0],
      "two parts": `${parts[0]}.${parts[1]}`,
      "four parts": `${token}.${parts[2]}`,
      "a line feed after it": `${token}\n`,
      "a space before it": ` ${token}`,
      "unused bits set": join(2, loose),
      "a padded signature": `${token}==`,
      "too large": join(1, "A".repeat(16_384)),
    };
    for (const at of [0, 1, 2]) {
      cases[`part ${at} empty`] = join(at, "");
      cases[`part ${at} padded`] = join(at, `${parts[at]}=`);
      cases[`part ${at} with a plus`] = join(at, `+${parts[at].slice(1)}`);
      cases[`part ${at} with a space`] = join(at, `${parts[at]} `);
    }
    for (const [label, text] of Object.entries(cases)) {
      await expect("token-malformed", text, {}, label);
    }
    await expect("token-malformed", 7, {}, "not text");
  });

  it("refuses padding also when the signature covers it", async () => {
    const head = JSON.stringify(headerOf(KEY));
    for (const spaces of ["", " ", "  "]) {
      const padded = Buffer.from(`${head}${spaces}`).toString("base64");
      if (!padded.endsWith("=")) continue;
      const text = `${padded.replaceAll("+", "-").replaceAll("/", "_")}.${parts[1]}`;
      await expect("token-malformed", signed(text, KEY), {}, "a signed, padded header");
    }
  });

  it("refuses a header or payload that is not one object of UTF-8 JSON", async () => {
    const bad = ["", "null", "[]", '"x"', "{", "7", `\ufeff{}`, Buffer.from([0x7b, 0xff, 0x7d])];
    for (const [i, value] of bad.entries()) {
      const head = signed(`${encode(value)}.${parts[1]}`, KEY);
      await expect("token-malformed", head, {}, `header ${i}`);
      const payload = signed(`${parts[0]}.${encode(value)}`, KEY);
      await expect("token-malformed", payload, {}, `payload ${i}`);
    }
  });

  it("refuses a header with a key twice, a critical extension or no key id", async () => {
    const header = headerOf(KEY);
    const { kid, ...noKid } = header;
    const cases = [
      twice(header, "alg", "none"),
      twice(header, "alg", "RS256"),
      twice(header, "kid", OTHER.kid),
      { ...header, crit: ["exp"] },
      { ...header, crit: [] },
      noKid,
      { ...header, kid: "" },
      { ...header, kid: 7 },
      { ...header, kid: [kid] },
    ];
    for (const [i, value] of cases.entries()) {
      await expect("token-malformed", tokenOf(KEY, FIELDS, { header: value }), {}, `case ${i}`);
    }
  });
});

describe("the algorithm and the signature", () => {
  const text = `${encode(JSON.stringify(headerOf(KEY)))}.${encode(JSON.stringify(FIELDS))}`;
  const naming = (alg) => {
    const { alg: _, ...rest } = headerOf(KEY);
    const header = alg === undefined ? rest : { ...rest, alg };
    return `${encode(JSON.stringify(header))}.${encode(JSON.stringify(FIELDS))}`;
  };

  it("refuses every algorithm but RS256", async () => {
    const pem = KEY.publicKey.export({ type: "spki", format: "pem" });
    const hmac = (t) => `${t}.${createHmac("sha256", pem).update(t).digest("base64url")}`;
    await expect("algorithm", hmac(naming("HS256")), {}, "HS256 keyed with the public key");
    await expect("algorithm", signed(naming("RS512"), KEY, "RSA-SHA512"), {}, "RS512");
    for (const alg of [
      "none",
      "None",
      "HS256",
      "PS256",
      "ES256",
      "rs256",
      "",
      null,
      7,
      undefined,
    ]) {
      await expect("algorithm", signed(naming(alg), KEY), {}, `${alg} with an RS256 signature`);
    }
    await expect("token-malformed", `${naming("none")}.`, {}, "none without a signature");
  });

  it("refuses a signature of another key, digest, text or length", async () => {
    const good = signed(text, KEY).split(".")[2];
    const bytes = Buffer.from(good, "base64url");
    const flipped = Buffer.from(bytes);
    flipped[100] ^= 1;
    const cases = {
      "another key under the same id": signed(text, OTHER),
      "SHA-512": signed(text, KEY, "RSA-SHA512"),
      "one bit": `${text}.${flipped.toString("base64url")}`,
      "a byte short": `${text}.${bytes.subarray(1).toString("base64url")}`,
      "a byte cut off": `${text}.${bytes.subarray(0, -1).toString("base64url")}`,
      "a byte more": `${text}.${Buffer.concat([bytes, Buffer.alloc(1)]).toString("base64url")}`,
      "a zero byte before": `${text}.${Buffer.concat([Buffer.alloc(1), bytes]).toString("base64url")}`,
      "one byte": `${text}.AA`,
      "another payload": `${changed({ actor: "someone" }).split(".").slice(0, 2).join(".")}.${good}`,
    };
    for (const [label, token] of Object.entries(cases)) {
      await expect("signature", token, {}, label);
    }
  });

  it("reads no field before the signature holds", async () => {
    const payload = twice(FIELDS, "run_id", "other");
    await expect("signature", tokenOf({ ...OTHER, kid: KEY.kid }, FIELDS, { payload }), {}, "both");
  });
});

describe("the list of public keys", () => {
  const token = tokenOf(KEY, FIELDS);
  const answering = (body, init) => async () => new Response(body, init);

  it("refuses a missing, a second and an unreadable key", async () => {
    const { jwk } = KEY;
    const { kid } = jwk;
    const small = makeKey(1024);
    const cases = [
      ["key-missing", []],
      ["key-missing", [OTHER.jwk]],
      ["key-missing", [{ ...jwk, kid: undefined }]],
      ["key-missing", [{ ...jwk, kid: [kid] }]],
      ["key-repeated", [jwk, jwk]],
      ["key-repeated", [jwk, { ...OTHER.jwk, kid }]],
      ["key-repeated", [{ ...OTHER.jwk, kid }, jwk]],
      ["key-repeated", [jwk, { kid }]],
      ["key-unreadable", [{ ...jwk, kty: "EC" }]],
      ["key-unreadable", [{ ...jwk, kty: undefined }]],
      ["key-unreadable", [{ ...jwk, alg: "RS512" }]],
      ["key-unreadable", [{ ...jwk, alg: null }]],
      ["key-unreadable", [{ ...jwk, use: "enc" }]],
      ["key-unreadable", [{ ...jwk, n: undefined }]],
      ["key-unreadable", [{ ...jwk, n: 7 }]],
      ["key-unreadable", [{ ...jwk, e: undefined }]],
      ["signature", [{ ...OTHER.jwk, kid }]],
    ];
    for (const [i, [word, keys]] of cases.entries()) {
      await expect(word, token, { fetch: serving(keys) }, `case ${i}`);
    }
    const weak = tokenOf(small, FIELDS);
    await expect("key-unreadable", weak, { fetch: serving([small.jwk]) }, "a 1024-bit key");
  });

  it("refuses an answer that cannot be read", async () => {
    const good = JSON.stringify({ keys: [KEY.jwk] });
    const cases = {
      "status 201": answering(good, { status: 201 }),
      "status 404": answering(good, { status: 404 }),
      "status 500": answering(good, { status: 500 }),
      "no body": answering(null, { status: 200 }),
      "an empty body": answering(""),
      "not JSON": answering("<html>"),
      "a list": answering(JSON.stringify([KEY.jwk])),
      "no keys": answering("{}"),
      "keys that are no list": answering(JSON.stringify({ keys: { 0: KEY.jwk } })),
      "an entry that is no key": answering(JSON.stringify({ keys: [KEY.jwk, null] })),
      "keys twice": answering(`{"keys":[],${good.slice(1)}`),
      "not UTF-8": answering(
        Buffer.concat([
          Buffer.from(`{"x":"`),
          Buffer.from([0xff]),
          Buffer.from(`",${good.slice(1)}`),
        ]),
      ),
      "a throw": async () => {
        throw new Error(token);
      },
      "no answer": async () => undefined,
    };
    for (const [label, fetch] of Object.entries(cases)) {
      await expect("keys-unreadable", token, { fetch }, label);
    }
  });

  it("follows no redirect", async () => {
    const fetch = async (_, init) => {
      if (init.redirect === "error") throw new TypeError("redirected");
      if (init.redirect === "manual") return new Response(null, { status: 302 });
      return new Response(JSON.stringify({ keys: [KEY.jwk] }));
    };
    await expect("keys-unreadable", token, { fetch }, "a redirect");
  });

  it("reads at most 256 KiB, and stops there", async () => {
    const good = JSON.stringify({ keys: [KEY.jwk] });
    const limit = 262_144;
    await expect("proven", token, { fetch: answering(good.padEnd(limit)) }, "at the limit");
    await expect("keys-unreadable", token, { fetch: answering(good.padEnd(limit + 1)) }, "over it");
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream({
      pull(controller) {
        pulled += 1;
        if (pulled > 100) controller.close();
        else controller.enqueue(Buffer.alloc(65_536, " "));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect("keys-unreadable", token, { fetch: answering(body) }, "endless");
    assert.ok(cancelled && pulled < 10, "the rest is not read");
  });

  it("stops at the time limit, before the answer and inside its body", async (t) => {
    const limits = [];
    let stop;
    t.mock.method(AbortSignal, "timeout", (ms) => {
      limits.push(ms);
      stop = new AbortController();
      return stop.signal;
    });
    const silent = (_, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
        setImmediate(() => stop.abort());
      });
    const stuck = async (_, { signal }) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(Buffer.from("{"));
            signal.addEventListener("abort", () => controller.error(signal.reason));
            setImmediate(() => stop.abort());
          },
        }),
      );
    await expect("keys-unreadable", token, { fetch: silent }, "no answer");
    await expect("keys-unreadable", token, { fetch: stuck }, "a stuck body");
    assert.deepEqual(limits, [10_000, 10_000]);
  });

  it("asks for no key when the token or the job already fails", async () => {
    const seen = [];
    const fetch = serving([KEY.jwk], seen);
    await expect("token-unreadable", null, { fetch }, "no token");
    await expect("job-unknown", token, { fetch, job: null }, "no job");
    await expect("token-malformed", "a.b", { fetch }, "no token form");
    assert.equal(seen.length, 0);
  });
});

describe("what an answer may say", () => {
  it("every reason is on the fixed list", () => {
    assert.deepEqual([...START_REASONS], REASONS);
    assert.ok(Object.isFrozen(START_REASONS));
  });

  it("a failing test shows no value: the fixtures turn any other answer into a fixed word", () => {
    const token = tokenOf(KEY, FIELDS);
    for (const answer of [
      { ok: false, reason: token },
      { ok: false, reason: "run", detail: token },
      { ok: true, proof: {}, token },
      undefined,
    ]) {
      assert.equal(wordOf(answer), "an answer outside the fixed list");
    }
    assert.ok(showsToken([`x ${FIELDS.actor}`], token), "a field is found");
    assert.ok(showsToken([token.split(".")[2]], token), "a part is found");
    assert.ok(!showsToken(["security start-check: refused run"], token));
  });
});
