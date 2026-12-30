// Good and bad approval sets, each taken through a whole job of the
// confidential audit workflow and through `release-approval.mjs check`: which
// refusal the install and the check after it give, that no secret is read and
// nothing is fetched, and that the tool says the same but for the differences
// each case names.

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { serialise } from "./candidate-manifest.mjs";
import { sampleManifest } from "./candidate-manifest-fixtures.mjs";
import {
  SET_FILES,
  VERIFIER_PATHS,
  runTool,
  sha256,
  writeSet,
} from "./release-approval-fixtures.mjs";
import { parseWorkflow, runStep } from "./security-confidential-fixtures.mjs";
import {
  JOBS,
  SKIP,
  expectPassed,
  expectStopped,
  inSet,
  madeUpRelease,
  place,
  refusalOf,
  runChecked,
} from "./security-confidential-package-fixtures.mjs";

const { clone, archive, setWith } = SKIP ? { clone: { commits: {} } } : madeUpRelease();
const { commits } = clone;
const OTHER = "e".repeat(40);
const DIGEST = "f".repeat(64);
const PINNED_ELSE = "1.0.0-beta.1";

const at = (value, path, change) => {
  const keys = path.split(".");
  const last = keys.pop();
  change(
    keys.reduce((v, k) => v[k], value),
    last,
  );
};
const set = (path, to) => (value) => at(value, path, (on, key) => (on[key] = to));
const drop = (path) => (value) => at(value, path, (on, key) => delete on[key]);
const approvalText = (change) => {
  const text = setWith()["approval.json"].toString();
  const now = change(text);
  assert.notEqual(now, text);
  return { files: { "approval.json": Buffer.from(now) } };
};
/** A set whose approval names the digest of these other bytes of `path`. */
const approvedBytes = (path, bytes) => ({
  approval: (a) => {
    if (path === "expected.json") a.expected_sha256 = sha256(bytes);
    else a.verifier.files.find((f) => `verifier/${f.path}` === path).sha256 = sha256(bytes);
  },
  files: { [path]: bytes },
});

// `word` is what the install says, or null for a set it takes. `tool` is the
// tool's first word where the two say another thing, with the reason in
// `differs`; `check` is what the check says where it differs from the install.
const CASES = [];
const add = (name, word, change, more = {}) => CASES.push({ name, word, change, ...more });
const TOOL = {
  approval: "approval-invalid",
  withdrawn: "withdrawn",
  "verifier-commit": "verifier-commit",
  "expected-identity": "expected-identity",
  "set-files": "set-files",
  digest: "digest",
};
const HISTORY = "only a clone shows the history";
const PIN_ONLY = "only the install knows its pin";

const KEYS = [
  ...["version", "kind", "product", "product.name", "product.version", "release_commit"],
  ...["expected_sha256", "publication_record_sha256", "verifier", "verifier.commit"],
  ...["verifier.files", "verifier.files.0.path", "verifier.files.4.sha256", "approver", "state"],
  ...["signature", "expires", "use"],
];
const LATER = ["signature", "expires", "use"];

if (!SKIP) {
  add("a right set", null, {});
  for (const key of KEYS) {
    add(`the approval without ${key}`, "approval", { approval: drop(key) });
    add(
      `the approval with false as ${key}`,
      "approval",
      { approval: set(key, false) },
      {
        ...(LATER.includes(key) ? { tool: "later-field" } : {}),
      },
    );
  }
  for (const key of LATER) {
    add(
      `the approval with a text as ${key}`,
      "approval",
      { approval: set(key, "x") },
      { tool: "later-field" },
    );
  }
  for (const key of ["more", "product.more", "verifier.more", "verifier.files.2.more"]) {
    add(`the approval with ${key}`, "approval", { approval: set(key, null) });
  }
  for (const [key, to, word] of [
    ["version", 2, "approval"],
    ["kind", "release", "approval"],
    ["product.version", PINNED_ELSE, "expected-identity"],
    ["product.version", "1.0.0-beta", "approval"],
    ["product.version", "v1.0.0", "approval"],
    ["release_commit", commits.candidate, "expected-identity"],
    ["release_commit", OTHER.toUpperCase(), "approval"],
    ["release_commit", OTHER.slice(1), "approval"],
    ["release_commit", `${OTHER}\n`, "approval"],
    ["expected_sha256", DIGEST, "digest: expected.json"],
    ["expected_sha256", DIGEST.toUpperCase(), "approval"],
    ["publication_record_sha256", DIGEST.slice(1), "approval"],
    ["publication_record_sha256", DIGEST, null],
    ["verifier.commit", OTHER.slice(1), "approval"],
    ["verifier.files.1.path", "scripts/other.mjs", "approval"],
    ["verifier.files.3.sha256", `${DIGEST}0`, "approval"],
    ["verifier.files.3.sha256", DIGEST, `digest: verifier/${VERIFIER_PATHS[3]}`],
    ["approver", "someone-else", null],
    ["approver", "-someone", "approval"],
    ["approver", "a".repeat(40), "approval"],
    ["approver", "some one", "approval"],
    ["state", "withdrawn", "withdrawn"],
    ["state", "Approved", "approval"],
  ]) {
    add(`${key} as ${JSON.stringify(to)}`, word, { approval: set(key, to) });
  }
  add(
    "the approval with another product's name",
    "expected-identity",
    { approval: set("product.name", "@made/up") },
    {
      tool: "approval-invalid",
      differs: "the tool knows the one name",
    },
  );
  add("a sixth verifier file", "approval", {
    approval: (a) => a.verifier.files.push(a.verifier.files[4]),
  });
  add("a verifier file too few", "approval", { approval: (a) => a.verifier.files.pop() });
  add("the verifier files in another order", "approval", {
    approval: (a) => a.verifier.files.reverse(),
  });
  add("equal commits", "verifier-commit", { approval: set("verifier.commit", commits.release) });
  add(
    "a verifier commit that is no ancestor",
    null,
    { approval: set("verifier.commit", commits.other) },
    {
      tool: "verifier-commit",
      differs: HISTORY,
    },
  );
  add(
    "a verifier commit of 64 digits",
    null,
    { approval: set("verifier.commit", DIGEST) },
    {
      tool: "verifier-commit",
      differs: HISTORY,
    },
  );

  for (const [name, change] of Object.entries({
    "a line break at its end": (t) => `${t}\n`,
    "a space more": (t) => t.replace(":", ": "),
    "a key given twice": (t) => t.replace('"state":', '"state":"approved","state":'),
    "a key given twice, the first withdrawn": (t) =>
      t.replace('"state":', '"state":"withdrawn","state":'),
    "a second value": (t) => t + t,
    "a letter written as an escape": (t) => t.replace("@mnaim", "\\u0040mnaim"),
    "a number of another form": (t) => t.replace('"version":1', '"version":1.0'),
    "a byte order mark": (t) => `\uFEFF${t}`,
    "its keys in another order": (t) =>
      JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(t)).reverse())),
    "a list around it": (t) => `[${t}]`,
    "half its text": (t) => t.slice(0, t.length / 2),
    "no text": () => "",
    "another kind of value": () => "null",
  })) {
    add(`the approval with ${name}`, "approval", approvalText(change));
  }

  for (const [name, path, to] of [
    ["another tag", "tag", "v1.0.0"],
    ["another commit", "repository.commit", OTHER],
    ["another product's name", "product.name", "@made/up"],
    ["another version", "product.version", PINNED_ELSE],
    ["another kind", "kind", "candidate-manifest"],
  ]) {
    add(`an expected identity with ${name}`, "expected-identity", { identity: set(path, to) });
  }
  const identity = setWith()["expected.json"];
  add("an expected identity given twice", "expected-identity", {
    ...approvedBytes("expected.json", Buffer.concat([identity, identity])),
  });
  add("a candidate's manifest as the expected identity", "expected-identity", {
    ...approvedBytes("expected.json", serialise(sampleManifest())),
  });
  add("an expected identity with one byte changed", "digest: expected.json", {
    files: { "expected.json": Buffer.from(identity.toString().replace("agent-kit", "agent-kid")) },
  });
  add(
    "an expected identity with one more key",
    null,
    { identity: set("more", 1) },
    {
      tool: "expected-identity",
      verifier: true,
      differs: "the approved verifier reads the rest of the identity",
    },
  );

  for (const path of VERIFIER_PATHS.map((p) => `verifier/${p}`)) {
    add(`${path} with one more byte`, `digest: ${path}`, {
      files: { [path]: Buffer.concat([setWith()[path], Buffer.from("\n")]) },
    });
  }
  const large = "verifier/scripts/verify-cli-package.mjs";
  const padded = Buffer.concat([setWith()[large], Buffer.from(`//${"x".repeat(33 << 20)}\n`)]);
  add("a verifier file above the tool's limit", null, approvedBytes(large, padded), {
    tool: "set-files",
    differs: "the region has no limit on a file's size",
  });

  for (const path of SET_FILES) {
    add(`no ${path}`, "set-files", { files: { [path]: null } });
  }
  add("one more file", "set-files", { files: { "more.json": Buffer.from("{}") } });
  add("one more file in a folder of the set", "set-files", {
    files: { "verifier/scripts/more.mjs": Buffer.from("") },
  });
  const linked = (top) => {
    renameSync(join(top, "expected.json"), join(top, "../moved.json"));
    symlinkSync("../moved.json", join(top, "expected.json"));
  };
  add("a link in the place of a file", "set-files", {}, { arrange: linked });
  add(
    "a link in the place of a folder",
    "set-files",
    {},
    {
      arrange: (top) => {
        renameSync(join(top, "verifier"), join(top, "../verifier"));
        symlinkSync("../verifier", join(top, "verifier"));
      },
    },
  );
  add(
    "files with their execute bit",
    null,
    {},
    {
      arrange: (top) => SET_FILES.forEach((path) => chmodSync(join(top, path), 0o755)),
    },
  );

  const both = (path, to, tag) => ({
    approval: set(path, to),
    identity: (e) => {
      set(path, to)(e);
      if (tag) e.tag = tag;
    },
  });
  add("another version, approved", "pin", both("product.version", PINNED_ELSE, `v${PINNED_ELSE}`), {
    check: null,
    tool: null,
    differs: PIN_ONLY,
  });
  add("another product, approved", "pin", both("product.name", "@made/up"), {
    check: null,
    tool: "approval-invalid",
    differs: PIN_ONLY,
  });
  add(
    "a release commit that no clone has",
    null,
    {
      approval: set("release_commit", OTHER),
      identity: set("repository.commit", OTHER),
    },
    { tool: "verifier-commit", differs: HISTORY },
  );
}

/** What the tool says of the same set: null, or the first word of its refusal. */
function toolWord({ change, arrange }) {
  const folder = writeSet(clone.root, setWith(change));
  arrange?.(folder);
  const run = runTool(clone, ["check", folder]);
  if (run.status === 0) return null;
  return /^refused: ([a-z-]+): /.exec(run.stderr)[1];
}

describe("an approval set, by the workflow and by the tool", { skip: SKIP }, () => {
  CASES.forEach((entry, i) => {
    const { name, word, change, arrange, differs, verifier = false } = entry;
    it(`${name}: ${word ?? "taken"}${differs ? `; ${differs}` : ""}`, () => {
      const where = place(setWith(change), { archive, arrange });
      const ran = runChecked(where, JOBS[i % 2]);
      assert.equal(refusalOf(ran.cli), word);
      const checked = "check" in entry ? entry.check : word;
      assert.equal(refusalOf(ran.after), checked);
      assert.equal(where.packs().length, word === null ? 1 : 0);
      if (word === null && !verifier) expectPassed(ran, where);
      else expectStopped(ran);
      if (word !== null) {
        assert.equal(ran.cli.log, `refused: approved-release: ${word}\n`);
        assert.deepEqual(where.calls(), []);
      }

      const said = toolWord(entry);
      const same = word === null ? null : TOOL[word.split(":")[0]];
      if (differs) assert.notEqual(said, "pin");
      assert.equal(said, "tool" in entry ? entry.tool : same);
      if (!differs) assert.equal(said === null, word === null);
    });
  });

  it("the trusted commit without a set, or one that cannot be read", () => {
    for (const [job, change, word] of [
      ["audit", {}, "absent"],
      ["publish", { sha: "0".repeat(40) }, "commit"],
      ["audit", { sha: "" }, "commit"],
      ["publish", { sha: "HEAD^{tree}" }, "commit"],
    ]) {
      const where = { ...place({}, { archive }), ...change };
      const ran = runChecked(where, job);
      expectStopped(ran);
      for (const id of ["cli", "after"]) {
        assert.equal(ran[id].log, `refused: approved-release: ${word}\n`);
      }
      assert.deepEqual(where.calls(), []);
    }
    const bare = place(setWith(), { archive });
    renameSync(join(bare.at.work, ".git"), join(bare.at.root, "moved"));
    const ran = runChecked(bare, "audit");
    expectStopped(ran);
    assert.equal(refusalOf(ran.cli), "commit");
  });

  it("a set that is anywhere but at the trusted commit", () => {
    for (const job of JOBS) {
      const where = place({}, { archive });
      where.commit(inSet(setWith()));
      mkdirSync(join(where.at.temp, "package-verifier"));
      const ran = runChecked(where, job);
      expectStopped(ran);
      assert.equal(refusalOf(ran.cli), "absent");
      assert.equal(refusalOf(ran.after), "absent");
    }
  });

  it("the check before the use alone, over a good install and a bad set", () => {
    const verifier = `verifier/${VERIFIER_PATHS[0]}`;
    const more = (path) => ({
      files: { [path]: Buffer.concat([setWith()[path], Buffer.from("\n")]) },
    });
    for (const job of JOBS) {
      const where = place(setWith(), { archive });
      expectPassed(runChecked(where, job), where);
      const step = parseWorkflow().jobs[job].steps.find((s) => s.id === "before");
      const check = (sha) => runStep(where.at, step, { TRUSTED_SHA: sha });
      assert.equal(check(where.sha).code, 0);
      const calls = where.calls().length;
      const bare = where.git("rev-list", "--max-parents=0", "HEAD");
      for (const [sha, word] of [
        [bare, "absent"],
        [{ approval: set("state", "withdrawn") }, "withdrawn"],
        [more(verifier), `digest: ${verifier}`],
        [more("expected.json"), "digest: expected.json"],
      ]) {
        const run = check(typeof sha === "string" ? sha : where.commit(inSet(setWith(sha))));
        assert.notEqual(run.code, 0, word);
        assert.equal(run.log, `refused: approved-release: ${word}\n`);
        assert.deepEqual(run.outputs, {});
      }
      assert.equal(where.calls().length, calls, "nothing is fetched or installed");
      assert.equal(check(where.sha).code, 0);
    }
  });

  it("another set in the checkout, in its index and at its head", () => {
    JOBS.forEach((job, i) => {
      const where = place(setWith(), { archive });
      const path = join(where.at.work, ".github/agent-kit/approved-release/approval.json");
      const withdrawn = setWith({ approval: set("state", "withdrawn") })["approval.json"];
      const change = () => {
        writeFileSync(path, withdrawn);
        if (i === 0) where.commit({});
      };
      expectPassed(runChecked(where, job, { between: { cli: change, before: () => {} } }), where);
    });
  });

  it("a Git object replaced in the checkout", () => {
    const where = place(setWith({ approval: set("state", "withdrawn") }), { archive });
    const good = place(setWith(), { archive });
    const at = (from) =>
      from.git("rev-parse", "HEAD:.github/agent-kit/approved-release/approval.json");
    writeFileSync(join(where.at.root, "good"), setWith()["approval.json"]);
    const blob = where.git("hash-object", "-w", join(where.at.root, "good"));
    assert.equal(blob, at(good));
    where.git("replace", at(where), blob);
    const ran = runChecked(where, "audit");
    expectStopped(ran);
    assert.equal(refusalOf(ran.cli), "withdrawn");
    assert.equal(refusalOf(ran.after), "withdrawn");
  });
});
