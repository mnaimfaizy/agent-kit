// Rows 3 to 5 of `check`: the approval alone, with each key and each value
// changed on its own.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { serialise } from "./candidate-manifest.mjs";
import {
  SKIP,
  VERSION,
  copyOf,
  expectPass,
  passes,
  expectRefusal,
  makeClone,
  refused,
  runTool,
  setOf,
  sha256,
  writeSet,
} from "./release-approval-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clone = SKIP ? null : makeClone();
const good = SKIP ? null : setOf(clone);
const OTHER = "1".repeat(64);

const THREE = "approval-invalid: approval.json: signature, expires, use";
const SIGNED = {
  signature: `${"A".repeat(266)}==`,
  expires: "2000-01-02T00:00:00Z",
  use: "test",
};

test("approval-invalid: a wrong form or a mixture of the three signed keys", () => {
  for (const key of ["signature", "expires", "use"]) {
    for (const value of ["", "tests", false, 0, {}, []]) {
      refused(clone, THREE, { approval: (a) => Object.assign(a, SIGNED, { [key]: value }) });
    }
    refused(clone, THREE, { approval: (a) => (a[key] = SIGNED[key]) });
    refused(clone, THREE, { approval: (a) => Object.assign(a, SIGNED, { [key]: null }) });
  }
});

test("a signed approval passes, also when it ended long ago", () => {
  for (const use of ["test", "general"]) {
    passes(clone, { approval: (a) => Object.assign(a, SIGNED, { use }) });
  }
});

test("approval-invalid: not UTF-8, not JSON, no object, or not the canonical bytes", () => {
  const text = good["approval.json"].toString("utf8");
  const bytes = (line, value) =>
    refused(clone, `approval-invalid: approval.json: ${line}`, {
      files: { "approval.json": Buffer.from(value) },
    });
  bytes("JSON", Buffer.concat([Buffer.from('{"'), Buffer.from([0xff]), Buffer.from('":1}')]));
  for (const value of ["{", "null", "[]", "1", `\uFEFF${text}`]) bytes("JSON", value);
  for (const value of [
    `${text}\n`,
    ` ${text}`,
    text.replace('"version":1}', '"version":1.0}'),
    text.replace('"state":', '"state":"withdrawn","state":'),
    JSON.stringify(JSON.parse(text), null, 2),
    JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(text)).reverse())),
  ]) {
    assert.notEqual(value, text);
    bytes("canonical bytes", value);
  }
});

// Each key, by the object that holds it.
const PLACES = {
  "": Object.keys(JSON.parse(good?.["approval.json"] ?? "{}")),
  product: ["name", "version"],
  verifier: ["commit", "files"],
  "verifier.files[0]": ["path", "sha256"],
};
const holder = (approval, place) =>
  ({
    "": approval,
    product: approval.product,
    verifier: approval.verifier,
    "verifier.files[0]": approval.verifier.files[0],
  })[place];

test("approval-invalid: each key missing, and one more key at each level", () => {
  for (const [place, keys] of Object.entries(PLACES)) {
    const where = `approval-invalid: approval.json: ${place === "" ? "the file" : place}`;
    for (const key of keys) {
      refused(clone, `${where}: the ${key} key is missing`, {
        approval: (a) => delete holder(a, place)[key],
      });
    }
    refused(clone, `${where}: unknown key "note"`, {
      approval: (a) => (holder(a, place).note = null),
    });
  }
  refused(clone, 'approval-invalid: approval.json: the file: unknown key "a\\u{2028}b"', {
    approval: (a) => (a["a\u2028b"] = null),
  });
});

test("approval-invalid: each value that the schema does not allow", () => {
  const FORMS = {
    version: [2, "1", null],
    kind: ["candidate-admission", null],
    product: ["", null],
    release_commit: ["main", "abc1234", "A".repeat(40), "a".repeat(41), null],
    expected_sha256: ["a".repeat(63), "A".repeat(64), null],
    publication_record_sha256: ["a".repeat(63), null],
    verifier: [null, []],
    approver: ["a".repeat(40), null],
    state: ["admitted", "Approved", "", true, null],
  };
  for (const [key, values] of Object.entries(FORMS)) {
    for (const value of values) {
      const run = runTool(clone, [
        "check",
        writeSet(clone.root, setOf(clone, { approval: (a) => (a[key] = value) })),
      ]);
      assert.ok(run.stderr.startsWith(`refused: approval-invalid: approval.json: ${key}: `), key);
      assert.equal(run.status, 1);
    }
  }
  const nested = (line, approval) =>
    refused(clone, `approval-invalid: approval.json: ${line}`, { approval });
  const commit = "must match ^(?:[0-9a-f]{40}|[0-9a-f]{64})$";
  nested(`verifier.commit: ${commit}`, (a) => (a.verifier.commit = "main"));
  const digest = "must match ^[0-9a-f]{64}$";
  nested(`verifier.files[1].sha256: ${digest}`, (a) => (a.verifier.files[1].sha256 = "x"));
  nested("product.name: must be of type string", (a) => (a.product.name = 1));
});

test("approval-invalid: what the schema cannot say", () => {
  const invalid = (key, approval) =>
    refused(clone, `approval-invalid: approval.json: ${key}`, { approval });
  for (const login of ["", "-a", "a b", "a_b", "@a", "a\n"]) {
    invalid("approver", (a) => (a.approver = login));
  }
  for (const name of ["agent-kit", "@another/agent-kit", ""]) {
    invalid("product.name", (a) => (a.product.name = name));
  }
  for (const version of [`v${VERSION}`, "7.1", "7.1.0-beta", "7.1.0+a", "latest", "../x", ""]) {
    invalid("product.version", (a) => (a.product.version = version));
  }
  const files = (change) => invalid("verifier.files", (a) => change(a.verifier.files));
  files((list) => list.pop());
  files((list) => list.splice(0));
  files((list) => list.reverse());
  files((list) => list.push(list[4]));
  files((list) => (list[1] = list[0]));
  files((list) => (list[4].path = "scripts/verify-cli-package.mjs/"));
  files((list) => list.push({ path: "scripts/zz.mjs", sha256: OTHER }));
});

test("withdrawn: a set whose one word a person changed, in bytes that stay canonical", () => {
  const text = good["approval.json"].toString("utf8");
  const changed = Buffer.from(text.replace('"state":"approved"', '"state":"withdrawn"'));
  assert.ok(serialise(JSON.parse(changed)).equals(changed));
  refused(clone, "withdrawn: approval.json: state", { files: { "approval.json": changed } });
});

test("withdrawn: the page's own command, and a line break that an editor adds", () => {
  const page = readFileSync(new URL("../docs/design/release-approval.md", import.meta.url), "utf8");
  const commands = [...page.matchAll(/^sed -i (.*)$/gm)].map((match) => match[0]);
  assert.equal(commands.length, 1);
  const own = copyOf(clone);
  const folder = writeSet(own.root, good, join(own.repo, "release-approvals", VERSION));
  const command = commands[0].replace("<version>", VERSION);
  const run = spawnSync("sh", ["-c", command], { cwd: own.repo, encoding: "utf8" });
  assert.deepEqual([run.status, run.stderr], [0, ""]);
  expectRefusal(own, "withdrawn: approval.json: state", ["check", folder]);
  const where = `release-approvals/${VERSION}`;
  assert.equal(expectPass(own, ["check-all"])[0], `${where}: withdrawn`);
  appendFileSync(join(folder, "approval.json"), "\n");
  const line = `approval-invalid: ${where}: approval.json: canonical bytes`;
  expectRefusal(own, line, ["check-all"]);
});
