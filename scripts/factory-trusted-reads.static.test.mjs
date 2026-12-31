// The policy and the approval at a commit over GitHub's API: what is asked,
// what each answer means, and what is read again. Static: it starts nothing.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createTrustedReads } from "../cli/src/factory/security/trusted-reads.mjs";
import { POLICY_PATH } from "../cli/src/security/policy-at.mjs";
import { DESTINATION, PRIVATE_TEXT, policyText } from "./reporting-eligibility-fixtures.mjs";
import {
  APPROVAL_AT,
  approvalBytes,
  BROKEN,
  fileAnswer,
  NOT_FOUND,
  POLICY_AT,
} from "./trusted-reads-fixtures.mjs";

const AT = "22".repeat(20);
const RELEASE = "55".repeat(20);
const FOLDER = "repos/o/r/contents/.github/agent-kit";
const READ = ["api", "--method", "GET", "-H", "X-GitHub-Api-Version: 2022-11-28"];

/** The reads over `files` at `AT`; `onCall` may answer a target first. */
function over(files, onCall) {
  const asked = [];
  const waits = [];
  const gh = (args) => {
    assert.deepEqual(args.slice(0, -1), READ);
    const target = args.at(-1);
    asked.push(target);
    return onCall?.(target, asked) ?? fileAnswer({ [AT]: files }, target);
  };
  const reads = createTrustedReads({ gh, wait: (tried) => waits.push(tried) }, "o/r");
  return { ...reads, asked, waits };
}
const listing = (entries) => () => ({ status: 0, stdout: JSON.stringify(entries), stderr: "" });
const confidential = { state: "confidential", destination: DESTINATION };

test("the module reads the policy at the path that the Git reader reads", () => {
  assert.equal(POLICY_AT, POLICY_PATH);
  const reads = over({ [POLICY_PATH]: policyText() });
  assert.deepEqual(reads.policyAt(AT), confidential);
  assert.equal(reads.asked[0], `${FOLDER}?ref=${AT}`);
  assert.match(reads.asked[1], /^repos\/o\/r\/git\/blobs\/[0-9a-f]{40}$/);
  assert.equal(reads.asked.length, 2);
  assert.ok(!reads.asked.some((target) => target.includes("reporting-policy.json")));
});

test("without a ref the request has none, so that no tag can answer for the default branch", () => {
  const asked = [];
  const answers = (target) => fileAnswer({ main: { [POLICY_AT]: policyText() } }, target);
  const gh = (args) => {
    asked.push(args.at(-1));
    return answers(args.at(-1));
  };
  const reads = createTrustedReads({ gh, wait: () => {} }, "o/r");
  assert.deepEqual(reads.policyAt(), confidential);
  assert.equal(reads.approvalAt(), null);
  assert.ok(!asked.some((target) => target.includes("ref=")), asked.join());
  assert.equal(asked[0], FOLDER);
  // Kept as the default branch's, apart from any ref.
  reads.policyAt();
  assert.equal(asked.filter((target) => target === FOLDER).length, 1);
});

test("a branch's name goes into the request encoded", () => {
  const reads = over({}, () => NOT_FOUND);
  reads.policyAt("release/a b&c");
  assert.deepEqual(reads.asked, [`${FOLDER}?ref=release%2Fa%20b%26c`]);
});

test("each policy gives its state, and an approval its release commit", () => {
  for (const [text, expected] of [
    [PRIVATE_TEXT, { state: "private" }],
    [policyText(), confidential],
    ["{}", { state: "unreadable" }],
    [`${policyText()}x`, { state: "unreadable" }],
    [`\uFEFF${PRIVATE_TEXT}`, { state: "unreadable" }],
    [Buffer.from([0xff, 0xfe]), { state: "unreadable" }],
  ]) {
    assert.deepEqual(over({ [POLICY_AT]: text }).policyAt(AT), expected, String(text));
  }
  assert.equal(over({ [APPROVAL_AT]: approvalBytes(RELEASE) }).approvalAt(AT), RELEASE);
});

test("no folder and no file are no policy and no approval", () => {
  for (const files of [{}, { ".github/agent-kit/other.json": "{}" }]) {
    const reads = over(files);
    assert.deepEqual(reads.policyAt(AT), { state: "absent" });
    assert.equal(reads.approvalAt(AT), null);
  }
});

test("an answer that is no plain file of a whole folder is unreadable, and asked for once", () => {
  const entry = (over) => ({
    name: "reporting-policy.json",
    type: "file",
    sha: "ab".repeat(20),
    ...over,
  });
  const many = Array.from({ length: 1000 }, (_, i) => ({ name: `f${i}`, type: "file" }));
  for (const [label, answer] of Object.entries({
    "a folder that is a link": { name: "agent-kit", type: "symlink" },
    "a link": [entry({ type: "symlink" })],
    "a submodule": [entry({ type: "submodule" })],
    "a folder": [entry({ type: "dir" })],
    "an id that is none": [entry({ sha: "../x" })],
    "a full folder without the name": many,
  })) {
    const reads = over({}, listing(answer));
    assert.deepEqual(reads.policyAt(AT), { state: "unreadable" }, label);
    assert.equal(reads.asked.length, 1, label);
  }
  assert.deepEqual(over({}, listing(many.slice(1))).policyAt(AT), { state: "absent" });
  const found = over({ [POLICY_AT]: policyText() }, (target, asked) =>
    asked.length === 1
      ? listing([
          ...many,
          ...JSON.parse(fileAnswer({ [AT]: { [POLICY_AT]: policyText() } }, target).stdout),
        ])()
      : undefined,
  );
  assert.deepEqual(found.policyAt(AT), confidential);
});

test("a read that fails three times is `unread`, and is asked for again", () => {
  const files = { [POLICY_AT]: policyText(), [APPROVAL_AT]: approvalBytes(RELEASE) };
  for (const [label, fails, answer] of [
    ["the folder", (target) => target.includes("/contents/"), BROKEN],
    ["the blob", (target) => target.includes("/git/blobs/"), BROKEN],
    ["a blob that is not there", (target) => target.includes("/git/blobs/"), NOT_FOUND],
    [
      "an answer that is no JSON",
      (target) => target.includes("/contents/"),
      { status: 0, stdout: "x" },
    ],
    [
      "a blob in another encoding",
      (target) => target.includes("/git/blobs/"),
      { status: 0, stdout: '{"encoding":"utf-8","content":""}' },
    ],
  ]) {
    let down = true;
    const reads = over(files, (target) => (down && fails(target) ? answer : undefined));
    assert.deepEqual(reads.policyAt(AT), { state: "unread" }, label);
    assert.equal(reads.approvalAt(AT), "unread", label);
    // A 404 is an answer and is not asked again, as the run reader takes it.
    assert.deepEqual(reads.waits, answer === NOT_FOUND ? [] : [1, 2, 1, 2], label);
    down = false;
    assert.deepEqual(reads.policyAt(AT), confidential, label);
    assert.equal(reads.approvalAt(AT), RELEASE, label);
  }
});

test("a runner that throws is a read that failed", () => {
  const reads = over({}, () => {
    throw new Error("no gh");
  });
  assert.deepEqual(reads.policyAt(AT), { state: "unread" });
});

test("two tries that fail and a third that answers give the answer", () => {
  const reads = over({ [POLICY_AT]: policyText() }, (_, asked) =>
    asked.length < 3 ? BROKEN : undefined,
  );
  assert.deepEqual(reads.policyAt(AT), confidential);
});

test("each commit is read once, for what is there and for what is not", () => {
  const other = "33".repeat(20);
  const reads = over({ [APPROVAL_AT]: approvalBytes(RELEASE) });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(reads.approvalAt(AT), RELEASE);
    assert.equal(reads.approvalAt(other), null);
    assert.deepEqual(reads.policyAt(AT), { state: "absent" });
  }
  assert.equal(reads.asked.length, 4);
});

test("an approval over the size limit does not count", () => {
  const long = approvalBytes(RELEASE, (v) => (v.approver = "a".repeat(70_000)));
  assert.equal(over({ [APPROVAL_AT]: long }).approvalAt(AT), null);
});

test("the module reads with GET only, and sends no credential and no destination", () => {
  const source = readFileSync(
    new URL("../cli/src/factory/security/trusted-reads.mjs", import.meta.url),
    "utf8",
  );
  assert.equal(source.match(/\bgh\(/g).length, 1);
  assert.equal(source.match(/"--method",\s+"GET"/g).length, 1);
  assert.doesNotMatch(source, /POST|PATCH|PUT|DELETE|"-f"|"-F"|token|secret|process\.env/i);
});
