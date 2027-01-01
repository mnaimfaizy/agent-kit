// The closed forms of the two signed files, the order of their reading, and the
// time pattern. No suite here needs a signature: the build holds no key, so a
// file that passes every step before the signature gives `signature`.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { canonicalBytes } from "../cli/src/security/delivery-identity.mjs";
import { createReportingEligibility } from "../cli/src/security/eligibility.mjs";
import {
  TIME_PATTERN,
  readApproval,
  readApprovalToSign,
  readApprovalUnproven,
  readSession,
  readSessionToSign,
  readSessionUnproven,
} from "../cli/src/security/signed-files.mjs";
import { serialise } from "./candidate-manifest.mjs";
import { NOW, PREVIEW, admitting, fakeVerifier, input } from "./reporting-eligibility-fixtures.mjs";
import {
  COMMIT,
  DIGEST,
  FACTS,
  OTHER_COMMIT,
  SET,
  approval,
  bytes,
  session,
} from "./signed-files-fixtures.mjs";

const SIGNATURE = `${"A".repeat(272)}`;
const signedSession = (over) => session({ signature: SIGNATURE, ...over });
/** The status and place of a session's reading, without the rest. */
const verdict = (read) => (file) => {
  const { status, place } = read(Buffer.isBuffer(file) ? file : bytes(file));
  return place === undefined ? status : `${status} ${place}`;
};
const ofSession = verdict(readSession);
const ofApproval = verdict(readApproval);
const toSignSession = verdict(readSessionToSign);
const toSignApproval = verdict(readApprovalToSign);
const FORMED = "signature";

describe("a session's form", () => {
  const release = { kind: "release", version: "9.8.7", sha256: DIGEST };
  const local = {
    path: "local",
    candidate: { sha256: DIGEST },
    shown: FACTS.local,
  };
  const fixed = { subject: { kind: "fixed-report", case: "findings" } };

  it("takes every allowed combination", () => {
    for (const over of [
      {},
      { path: "standalone" },
      local,
      { package: release, candidate: null },
      { package: release, candidate: null, path: "local", shown: FACTS.local },
      fixed,
      { ...fixed, shown: [], under_test: FACTS.workflow },
      { ...fixed, shown: FACTS.workflow.slice(1), under_test: FACTS.workflow.slice(0, 1) },
      { subject: { kind: "fixed-report", case: "clean" } },
      { subject: { kind: "fixed-report", case: "incomplete" } },
      { commit: "d4".repeat(32) },
      { runs: 1, source: Number.MAX_SAFE_INTEGER },
    ]) {
      assert.equal(ofSession(signedSession(over)), FORMED, JSON.stringify(over));
    }
  });

  for (const [name, place, over] of [
    ["another version", "version", { version: 2 }],
    ["another kind", "kind", { kind: "release-approval" }],
    ["another package kind", "package.kind", { package: { ...release, kind: "tarball" } }],
    ["a tag for a version", "package.version", { package: { ...release, version: "v9.8.7" } }],
    [
      "a version with a second line",
      "package.version",
      { package: { ...release, version: "9.8.7\n" } },
    ],
    [
      "a prefixed digest",
      "package.sha256",
      { package: { ...release, sha256: `sha256:${DIGEST}` } },
    ],
    ["a short commit", "commit", { commit: COMMIT.slice(1) }],
    ["a long commit", "commit", { commit: `${COMMIT}a` }],
    ["a commit with a second line", "commit", { commit: `${COMMIT}\n` }],
    ["a candidate with no candidate", "candidate", { candidate: null }],
    ["a release with a candidate", "candidate", { package: release }],
    ["a manifest digest that is none", "candidate", { candidate: { sha256: "x" } }],
    [
      "a workflow without a copy commit",
      "candidate.copy_commit",
      { candidate: { sha256: DIGEST } },
    ],
    [
      "a standalone path without a copy commit",
      "candidate.copy_commit",
      { path: "standalone", candidate: { sha256: DIGEST } },
    ],
    [
      "a local path with a copy commit",
      "candidate.copy_commit",
      { ...local, candidate: { sha256: DIGEST, copy_commit: OTHER_COMMIT } },
    ],
    [
      "a copy commit that is the commit",
      "candidate.copy_commit",
      { candidate: { sha256: DIGEST, copy_commit: COMMIT } },
    ],
    ["another path", "path", { path: "orchestrate" }],
    ["source and destination alike", "destination", { destination: 7340001 }],
    ["another subject", "subject", { subject: { kind: "shell" } }],
    ["a model with a case", "subject", { subject: { kind: "model", case: "clean" } }],
    ["a fixed report without a case", "subject", { subject: { kind: "fixed-report" } }],
    ["another case", "subject", { subject: { kind: "fixed-report", case: "empty" } }],
    [
      "a model with a fact under test",
      "under_test",
      { shown: FACTS.workflow.slice(1), under_test: FACTS.workflow.slice(0, 1) },
    ],
    ["shown out of order", "shown", { shown: [...FACTS.workflow].reverse() }],
    ["a repeat in shown", "shown", { shown: [FACTS.workflow[0], ...FACTS.workflow] }],
    [
      "under_test out of order",
      "under_test",
      { ...fixed, shown: [], under_test: [...FACTS.workflow].reverse() },
    ],
    [
      "a repeat in under_test",
      "under_test",
      { ...fixed, shown: [], under_test: [FACTS.workflow[0], ...FACTS.workflow] },
    ],
    [
      "a fact in both lists",
      "shown, under_test",
      { ...fixed, under_test: FACTS.workflow.slice(0, 1) },
    ],
    ["a missing fact", "shown, under_test", { shown: FACTS.workflow.slice(1) }],
    ["the other path's facts", "shown, under_test", { shown: FACTS.local }],
    [
      "a fact no run demonstrates",
      "shown[0]",
      { shown: ["destination-private", ...FACTS.workflow] },
    ],
    [
      "such a fact under test",
      "under_test[0]",
      { ...fixed, shown: [], under_test: ["protection", ...FACTS.workflow] },
    ],
    ["an end at the start", "end", { end: "2027-03-01T00:00:00Z" }],
    ["an end before the start", "end", { end: "2027-02-28T23:59:59Z" }],
    ["a window one second too long", "end", { end: "2027-03-15T00:00:01Z" }],
    ["a start that is no day", "start", { start: "2027-02-30T00:00:00Z" }],
    ["an end that is no day", "end", { end: "2027-02-29T00:00:00Z" }],
    ["no runs", "runs", { runs: 0 }],
    ["an approver that is no login", "approver", { approver: "-x" }],
  ]) {
    it(`refuses ${name}`, () => {
      assert.equal(ofSession(signedSession(over)), `form ${place}`);
    });
  }

  it("takes a window of exactly 14 days", () => {
    assert.equal(ofSession(signedSession({ end: "2027-03-15T00:00:00Z" })), FORMED);
  });

  it("takes ids and runs only as whole safe numbers from 1", () => {
    for (const key of ["source", "destination", "runs"]) {
      for (const value of [0, -1, 1.5, 2 ** 53, "7", null, true]) {
        const got = ofSession(signedSession({ [key]: value }));
        assert.equal(got, `form ${key}`, `${key} ${JSON.stringify(value)}`);
      }
      const huge = String(bytes(signedSession({ [key]: 5 }))).replace(
        `"${key}":5`,
        `"${key}":1e999`,
      );
      assert.equal(ofSession(Buffer.from(huge)), `form ${key}`);
      for (const spelled of ["1e3", "1000.0"]) {
        const file = String(bytes(signedSession({ [key]: 1000 }))).replace(
          `"${key}":1000`,
          `"${key}":${spelled}`,
        );
        assert.equal(ofSession(Buffer.from(file)), "not-canonical", `${key} ${spelled}`);
      }
    }
  });

  it("refuses a missing key, at each level", () => {
    for (const key of Object.keys(signedSession())) {
      const file = signedSession();
      delete file[key];
      assert.equal(ofSession(file), "form the file", key);
    }
    for (const [key, value] of [
      ["package", { kind: "release", version: "9.8.7" }],
      ["candidate", { copy_commit: OTHER_COMMIT }],
      ["subject", {}],
    ]) {
      assert.equal(ofSession(signedSession({ [key]: value })), `form ${key}`);
    }
  });

  it("takes only text, an object or a list where one belongs", () => {
    const pack = signedSession().package;
    for (const [place, over] of [
      ["package", { package: "candidate" }],
      ["package.version", { package: { ...pack, version: 5 } }],
      ["package.sha256", { package: { ...pack, sha256: 5 } }],
      ["commit", { commit: 5 }],
      ["candidate", { ...local, candidate: DIGEST }],
      ["candidate", { candidate: { sha256: 5, copy_commit: OTHER_COMMIT } }],
      ["candidate", { candidate: { sha256: DIGEST, copy_commit: 5 } }],
      ["candidate", { candidate: { sha256: DIGEST, copy_commit: "main" } }],
      ["subject", { subject: "model" }],
      ["subject", { subject: { ...fixed.subject, more: 1 } }],
      ["shown", { shown: "" }],
      ["under_test", { under_test: "" }],
      ["start", { start: 5 }],
      ["end", { end: 5 }],
      // `Date.parse` would read this number as a year, a week after the start.
      ["end", { start: "2027-12-25T00:00:00Z", end: 2028 }],
      ["approver", { approver: 5 }],
    ]) {
      assert.equal(ofSession(signedSession(over)), `form ${place}`, JSON.stringify(over));
    }
  });

  it("takes a signature only of the length the format gives", () => {
    for (const signature of [SIGNATURE.slice(1), `${SIGNATURE}A`, SET.signature, "", 5]) {
      assert.equal(ofSession(signedSession({ signature })), "form signature", String(signature));
    }
  });

  it("requires the facts Reporting eligibility requires of the same path", () => {
    for (const [path, profile] of [
      ["workflow", "workflow"],
      ["standalone", "workflow"],
      ["local", "orchestrate"],
    ]) {
      const { reportingEligibility } = createReportingEligibility({
        stage: PREVIEW,
        verifier: fakeVerifier(admitting(profile)),
        now: () => NOW,
      });
      const result = reportingEligibility(input(profile));
      assert.equal(result.outcome, "admitted", path);
      const required = Object.keys(result.facts.demonstrated).sort();
      const over = path === "local" ? local : { path };
      assert.equal(ofSession(signedSession({ ...over, shown: required })), FORMED, path);
      for (const id of required) {
        const shown = required.filter((other) => other !== id);
        assert.equal(ofSession(signedSession({ ...over, shown })), "form shown, under_test", id);
      }
    }
  });
});

describe("an approval's form", () => {
  const withFiles = (change) => {
    const { verifier } = approval();
    return approval({ verifier: { ...verifier, files: change([...verifier.files]) } });
  };

  it("takes three null, and a use, an end and a signature for tests or general use", () => {
    assert.equal(ofApproval(approval()), "unsigned");
    assert.equal(ofApproval(approval(SET)), FORMED);
    assert.equal(ofApproval(approval({ ...SET, use: "general" })), FORMED);
    assert.equal(ofApproval(approval({ ...SET, expires: "2000-01-01T00:00:00Z" })), FORMED);
  });

  it("refuses a missing key, at each level", () => {
    const { product, verifier } = approval();
    for (const key of Object.keys(approval())) {
      const file = approval();
      delete file[key];
      assert.equal(ofApproval(file), "form the file", key);
    }
    for (const [place, over] of [
      ["product", { product: { name: product.name } }],
      ["verifier", { verifier: { commit: verifier.commit } }],
      ["verifier.files[0]", withFiles(([, ...rest]) => [{ path: "x" }, ...rest])],
    ]) {
      assert.equal(ofApproval(approval(over)), `form ${place}`);
    }
  });

  it("takes a digest only as 64 lowercase hex characters", () => {
    for (const bad of ["a".repeat(63), "A".repeat(64), "g".repeat(64)]) {
      assert.equal(
        ofApproval(approval({ publication_record_sha256: bad })),
        "form publication_record_sha256",
      );
      const over = withFiles(([first, ...rest]) => [{ ...first, sha256: bad }, ...rest]);
      assert.equal(ofApproval(approval(over)), "form verifier.files[0].sha256");
    }
  });

  it("takes only text where text belongs", () => {
    for (const [place, over] of [
      ["release_commit", { release_commit: 5 }],
      ["expected_sha256", { expected_sha256: 5 }],
      ["approver", { approver: 5 }],
    ]) {
      assert.equal(ofApproval(approval(over)), `form ${place}`);
    }
  });

  it("refuses each of the six mixtures of null and values", () => {
    const keys = ["signature", "expires", "use"];
    for (let mask = 1; mask < 7; mask += 1) {
      const over = Object.fromEntries(
        keys.filter((_, i) => mask & (1 << i)).map((k) => [k, SET[k]]),
      );
      assert.equal(ofApproval(approval(over)), "form signature, expires, use", `mixture ${mask}`);
    }
  });

  for (const [name, place, file] of [
    ["another use", "use", approval({ ...SET, use: "production" })],
    ["a day that is none", "expires", approval({ ...SET, expires: "2027-02-30T00:00:00Z" })],
    ["an offset", "expires", approval({ ...SET, expires: "2027-06-01T00:00:00+00:00" })],
    ["parts of a second", "expires", approval({ ...SET, expires: "2027-06-01T00:00:00.0Z" })],
    [
      "a signature with a line break",
      "signature",
      approval({ ...SET, signature: `${"A".repeat(70)}\n${"A".repeat(196)}==` }),
    ],
    ["one character less", "signature", approval({ ...SET, signature: `${"A".repeat(265)}==` })],
    ["one character more", "signature", approval({ ...SET, signature: `${"A".repeat(267)}==` })],
    [
      "another last character",
      "signature",
      approval({ ...SET, signature: `${"A".repeat(265)}B==` }),
    ],
    ["another product", "product.name", approval({ product: { name: "x", version: "9.8.7" } })],
    ["another version", "version", approval({ version: 2 })],
    ["another kind", "kind", approval({ kind: "qualification-session" })],
    ["another state", "state", approval({ state: "revoked" })],
    ["the last verifier file missing", "verifier.files", withFiles((files) => files.slice(0, -1))],
    [
      "a tag for a version",
      "product.version",
      approval({ product: { name: "@mnaimfaizy/agent-kit", version: "v9.8.7" } }),
    ],
    ["a short release commit", "release_commit", approval({ release_commit: COMMIT.slice(1) })],
    [
      "a verifier commit that is none",
      "verifier.commit",
      approval({ verifier: { ...approval().verifier, commit: "main" } }),
    ],
    ["an approver that is no login", "approver", approval({ approver: "-x" })],
    ["six verifier files", "verifier.files", withFiles((files) => [...files, files[4]])],
    ["the files in another order", "verifier.files", withFiles((files) => files.reverse())],
    [
      "two paths in one",
      "verifier.files",
      withFiles(([first, second, ...rest]) => [
        { ...first, path: `${first.path}\n${second.path}` },
        ...rest,
      ]),
    ],
    [
      "the release's commit as the verifier's",
      "verifier.commit",
      approval({ release_commit: OTHER_COMMIT }),
    ],
    ["a digest that is none", "expected_sha256", approval({ expected_sha256: `${DIGEST}0` })],
  ]) {
    it(`refuses ${name}`, () => {
      assert.equal(ofApproval(file), `form ${place}`);
    });
  }

  it("takes a signature that ends in any of the four characters", () => {
    for (const last of "AQgw") {
      const signature = `${"A".repeat(265)}${last}==`;
      assert.equal(ofApproval(approval({ ...SET, signature })), FORMED, last);
    }
  });

  it("is withdrawn with and without a signature, and gives no value", () => {
    for (const over of [{ state: "withdrawn" }, { ...SET, state: "withdrawn" }]) {
      const read = readApproval(bytes(approval(over)));
      assert.deepEqual(Object.keys(read).sort(), ["sha256", "status"]);
      assert.equal(read.status, "withdrawn");
    }
    const mixed = approval({ state: "withdrawn", use: "test" });
    assert.equal(ofApproval(mixed), "form signature, expires, use");
  });
});

describe("the order of a reading", () => {
  const valid = String(bytes(signedSession()));

  it("judges the size first, and takes 64 KiB", () => {
    const padded = (length) => Buffer.from(valid.padEnd(length, " "));
    assert.equal(ofSession(padded(64 * 1024)), "not-canonical");
    assert.equal(ofSession(padded(64 * 1024 + 1)), "too-large");
    assert.equal(ofSession(Buffer.alloc(64 * 1024 + 1, 0xff)), "too-large");
    assert.equal(ofApproval(Buffer.alloc(64 * 1024 + 1, 0xff)), "too-large");
  });

  it("then UTF-8", () => {
    const file = Buffer.from(valid.replace("synthetic-approver", "synthetic-\u00ff"), "latin1");
    assert.equal(ofSession(file), "not-utf-8");
  });

  it("then JSON, with a byte order mark as none", () => {
    assert.equal(ofSession(Buffer.from(`\ufeff${valid}`)), "not-json");
    assert.equal(ofSession(Buffer.from(`${valid},`)), "not-json");
    assert.equal(ofSession(Buffer.alloc(0)), "not-json");
  });

  it("then the form, before the bytes are compared", () => {
    const wrong = String(bytes(signedSession({ runs: 0 })));
    assert.equal(ofSession(Buffer.from(`${wrong}\n`)), "form runs");
    for (const text of ["null", "[]", '"x"', "5", `${"[".repeat(3e4)}${"]".repeat(3e4)}`]) {
      assert.equal(ofSession(Buffer.from(text)), "form the file");
      assert.equal(ofApproval(Buffer.from(text)), "form the file");
    }
  });

  it("then the canonical bytes, before the signature or a withdrawal", () => {
    for (const file of [
      `${valid}\n`,
      ` ${valid}`,
      valid.replace('"version":1}', '"version":1.0}'),
      JSON.stringify(signedSession()),
    ]) {
      assert.equal(ofSession(Buffer.from(file)), "not-canonical");
    }
    const withdrawn = `${String(bytes(approval({ state: "withdrawn" })))}\n`;
    assert.equal(ofApproval(Buffer.from(withdrawn)), "not-canonical");
  });

  it("refuses a repeated key by the bytes, and by the form when its last value breaks it", () => {
    const twice = valid.replace('"runs":3', '"runs":3,"runs":3');
    assert.equal(ofSession(Buffer.from(twice)), "not-canonical");
    const broken = valid.replace('"runs":3', '"runs":3,"runs":0');
    assert.equal(ofSession(Buffer.from(broken)), "form runs");
  });
});

describe("a refusal", () => {
  const MARKER = "planted-marker-9f3a";
  /** Each object of `values`, with its place. */
  function* objects(values, place = "") {
    if (Array.isArray(values)) {
      for (const [i, item] of values.entries()) yield* objects(item, `${place}[${i}]`);
    } else if (typeof values === "object" && values !== null) {
      yield [place, values];
      for (const [key, item] of Object.entries(values)) {
        yield* objects(item, place === "" ? key : `${place}.${key}`);
      }
    }
  }
  for (const [name, read, values] of [
    ["a session", readSession, signedSession()],
    ["an approval", readApproval, approval(SET)],
  ]) {
    it(`of ${name} holds no value and no unknown key's name, at any level`, () => {
      const places = [...objects(values)];
      assert.ok(places.length >= 3);
      for (const [place] of places) {
        for (const key of [MARKER, "__proto__", "constructor"]) {
          const text = String(bytes(values));
          const parsed = JSON.parse(text);
          const [, target] = [...objects(parsed)].find(([p]) => p === place);
          Object.defineProperty(target, key, { value: MARKER, enumerable: true });
          const got = read(Buffer.from(JSON.stringify(parsed)));
          assert.equal(got.status, "form", `${place} ${key}`);
          assert.ok(!JSON.stringify(got).includes(MARKER), `${place} ${key}`);
          assert.ok(!got.place.includes(key), `${place} ${key}`);
        }
      }
      for (const [place, object] of places) {
        for (const key of Object.keys(object)) {
          const parsed = JSON.parse(String(bytes(values)));
          const [, target] = [...objects(parsed)].find(([p]) => p === place);
          target[key] = MARKER;
          const got = read(bytes(parsed));
          assert.ok(!JSON.stringify({ ...got, values: undefined }).includes(MARKER), key);
        }
      }
    });
  }

  it("of a fact list holds no name from the file", () => {
    const got = readSession(bytes(signedSession({ shown: [MARKER] })));
    assert.deepEqual(got, { status: "form", place: "shown[0]" });
  });
});

describe("the values of a file", () => {
  const formed = [
    [readSession, signedSession(), "signature"],
    [readSession, session(), "signature"],
    [readApproval, approval(SET), "signature"],
    [readApproval, approval(), "unsigned"],
    [readApproval, approval({ state: "withdrawn" }), "withdrawn"],
  ];
  const refused = [
    [Buffer.alloc(64 * 1024 + 1), "too-large"],
    [Buffer.from([0xff]), "not-utf-8"],
    [Buffer.from("{"), "not-json"],
    [Buffer.from("{}"), "form"],
  ];

  it("come with no status but signed", () => {
    for (const [read, values, status] of formed) {
      const got = read(bytes(values));
      assert.equal(got.status, status);
      assert.ok(!Object.hasOwn(got, "values"), status);
    }
    for (const read of [readSession, readApproval]) {
      for (const [file, status] of refused) {
        assert.deepEqual(Object.keys(read(file)).includes("values"), false, status);
        assert.equal(read(file).status, status);
      }
    }
    for (const [read, values] of [
      [readSession, signedSession()],
      [readApproval, approval(SET)],
    ]) {
      const got = read(Buffer.from(`${String(bytes(values))}\n`));
      assert.deepEqual(got, { status: "not-canonical" });
    }
  });

  it("are read unproven by a function of their own, after the same steps", () => {
    for (const [read, values] of [
      [readSessionUnproven, signedSession()],
      [readSessionUnproven, session()],
      [readApprovalUnproven, approval(SET)],
      [readApprovalUnproven, approval()],
    ]) {
      const got = read(bytes(values));
      assert.deepEqual([got.status, got.values], ["unproven", values]);
      assert.equal(read(Buffer.from(`${String(bytes(values))}\n`)).status, "not-canonical");
    }
    const withdrawn = readApprovalUnproven(bytes(approval({ ...SET, state: "withdrawn" })));
    assert.deepEqual(Object.keys(withdrawn).sort(), ["sha256", "status"]);
    assert.equal(readApprovalUnproven(bytes(approval({ use: "test" }))).status, "form");
    assert.equal(readSessionUnproven(bytes(session({ runs: 0 }))).status, "form");
  });
});

describe("a file that is still to be signed", () => {
  const { signature, ...keys } = SET;
  assert.ok(signature);

  it("is read as to-sign, and by the other readings never as signed", () => {
    assert.equal(toSignSession(session()), "to-sign");
    assert.equal(toSignApproval(approval(keys)), "to-sign");
    assert.equal(ofSession(session()), "signature");
    assert.equal(ofApproval(approval(keys)), "form signature, expires, use");
  });

  it("has no signature yet", () => {
    assert.equal(toSignSession(signedSession()), "form signature");
    assert.equal(toSignApproval(approval(SET)), "form signature");
  });

  it("has a use and an end, and is approved", () => {
    assert.equal(toSignApproval(approval()), "form expires");
    assert.equal(toSignApproval(approval({ expires: keys.expires })), "form use");
    assert.equal(toSignApproval(approval({ use: keys.use })), "form expires");
    assert.equal(toSignApproval(approval({ ...keys, state: "withdrawn" })), "form state");
  });

  it("passes the same steps before that", () => {
    assert.equal(toSignSession(session({ runs: 0 })), "form runs");
    assert.equal(toSignSession(Buffer.from(`${String(bytes(session()))}\n`)), "not-canonical");
    assert.equal(toSignApproval(Buffer.alloc(64 * 1024 + 1)), "too-large");
  });
});

describe("the time pattern", () => {
  const pattern = new RegExp(TIME_PATTERN, "u");

  it("is the schema's", () => {
    const schema = JSON.parse(
      readFileSync(new URL("../cli/qualification-session.schema.json", import.meta.url), "utf8"),
    );
    for (const key of ["start", "end"]) assert.equal(schema.properties[key].pattern, TIME_PATTERN);
  });

  it("takes exactly the days of Node's calendar from 2000 to 2099", () => {
    const two = (n) => String(n).padStart(2, "0");
    let days = 0;
    for (let year = 2000; year < 2100; year += 1) {
      for (let month = 1; month <= 12; month += 1) {
        for (let day = 0; day <= 32; day += 1) {
          const real = new Date(Date.UTC(year, month - 1, day));
          const is = real.getUTCMonth() === month - 1 && real.getUTCDate() === day;
          if (is) days += 1;
          const text = `${year}-${two(month)}-${two(day)}T00:00:00Z`;
          assert.equal(pattern.test(text), is, text);
        }
      }
    }
    assert.equal(days, 36525);
  });

  it("ends hours at 23, minutes and seconds at 59, and takes no other spelling", () => {
    for (let n = 0; n < 100; n += 1) {
      const two = String(n).padStart(2, "0");
      assert.equal(pattern.test(`2027-01-01T${two}:00:00Z`), n <= 23, `hour ${n}`);
      assert.equal(pattern.test(`2027-01-01T00:${two}:00Z`), n <= 59, `minute ${n}`);
      assert.equal(pattern.test(`2027-01-01T00:00:${two}Z`), n <= 59, `second ${n}`);
    }
    for (const text of OTHER_SPELLINGS) assert.ok(!pattern.test(text), JSON.stringify(text));
  });
});

const OTHER_SPELLINGS = [
  "1999-12-31T23:59:59Z",
  "2100-01-01T00:00:00Z",
  "2027-00-01T00:00:00Z",
  "2027-13-01T00:00:00Z",
  "2027-01-01T00:00:00",
  "2027-01-01T00:00:00z",
  "2027-01-01 00:00:00Z",
  "2027-01-01T00:00Z",
  "2027-01-01T00:00:00+00:00",
  "2027-01-01T00:00:00.000Z",
  "2027-01-01T00:00:00Z\n",
  "\n2027-01-01T00:00:00Z",
  " 2027-01-01T00:00:00Z",
  "2027-01-01T00:00:00Z ",
  "202\u0667-01-01T00:00:00Z",
];

describe("the signed bytes", () => {
  it("are the same from the CLI's canonicalBytes and from serialise, beyond ASCII too", () => {
    const value = {
      "\u{1f600}": ["é", "\u2028", "\u0000", '"\\'],
      "\uffff": { z: null, a: true, "\u00e9": 1.5 },
      é: -0,
      e: 1e21,
      E: "\ud800",
    };
    assert.ok(canonicalBytes(value).equals(serialise(value)));
    assert.ok(canonicalBytes(session()).equals(serialise(session())));
  });
});
