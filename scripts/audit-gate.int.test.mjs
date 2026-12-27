// The audit gate: the reporting policy read from a commit's Git objects
// (absent, present or unreadable for each case of its path), and the check's
// answer for each kind of path. Integration: it makes small scratch Git
// repositories and runs git.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";

import { runnerFor } from "../cli/src/exec.mjs";
import { checkAuditPath, POLICY_PATH, readPolicyAt } from "../cli/src/security/audit-gate.mjs";
import {
  ACTIVE_KEY,
  DESTINATION,
  OTHER,
  OWNER,
  PRIVATE_TEXT,
  PUBLISHER,
  SOURCE,
  keyOf,
  policyText,
} from "./reporting-eligibility-fixtures.mjs";

const runner = runnerFor("deep-scan");
let tmp;
let count = 0;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-audit-gate-"));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

function git(dir, ...args) {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, `git ${args[0]} failed`);
  return r.stdout.trim();
}

/**
 * A repository whose one commit holds `files` (a string or Buffer is a file,
 * `{ link }` a symbolic link, `{ gitlink }` a submodule entry), then
 * `working` written over it uncommitted. Returns its folder and commit.
 */
function repo(files = {}, working = {}) {
  const dir = join(tmp, `r${count++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "Test");
  git(dir, "config", "user.email", "test@example.invalid");
  writeFileSync(join(dir, "README.md"), "app\n");
  const links = [];
  for (const [path, value] of Object.entries(files)) {
    if (value && typeof value === "object" && "gitlink" in value) {
      links.push([path, value.gitlink]);
      continue;
    }
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    if (value && typeof value === "object" && "link" in value)
      symlinkSync(value.link, join(dir, path));
    else writeFileSync(join(dir, path), value);
  }
  git(dir, "add", "-A");
  for (const [path, oid] of links) {
    git(dir, "update-index", "--add", "--cacheinfo", `160000,${oid},${path}`);
  }
  git(dir, "commit", "-qm", "init");
  for (const [path, value] of Object.entries(working)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), value);
  }
  return { root: dir, commit: git(dir, "rev-parse", "HEAD") };
}

const at = (files, working) => readPolicyAt({ runner, ...repo(files, working) });
const ABSENT = { state: "absent" };
const UNREADABLE = { state: "unreadable" };
const SOME_COMMIT = "c0ffee".padEnd(40, "2");

describe("readPolicyAt: absent only where Git names nothing", () => {
  it("is absent with no .github, no .github/agent-kit, or no policy file", () => {
    assert.deepEqual(at({}), ABSENT);
    assert.deepEqual(at({ ".github/workflows/ci.yml": "on: push\n" }), ABSENT);
    assert.deepEqual(at({ ".github/agent-kit/implementation.json": "{}" }), ABSENT);
  });

  it("reads the commit's objects, never the working tree", () => {
    assert.deepEqual(at({}, { [POLICY_PATH]: policyText() }), ABSENT);
    assert.deepEqual(at({ [POLICY_PATH]: PRIVATE_TEXT }, { [POLICY_PATH]: policyText() }), {
      state: "present",
      text: PRIVATE_TEXT,
    });
  });
});

describe("readPolicyAt: present for a regular file of UTF-8", () => {
  it("gives the text of a file of mode 100644 or 100755", () => {
    assert.deepEqual(at({ [POLICY_PATH]: policyText() }), {
      state: "present",
      text: policyText(),
    });
    const { root, commit } = repo({ [POLICY_PATH]: PRIVATE_TEXT });
    git(root, "update-index", "--chmod=+x", POLICY_PATH);
    git(root, "commit", "-qm", "exec");
    const exec = git(root, "rev-parse", "HEAD");
    assert.notEqual(exec, commit);
    assert.match(git(root, "ls-tree", exec, "--", POLICY_PATH), /^100755 /);
    assert.deepEqual(readPolicyAt({ runner, root, commit: exec }), {
      state: "present",
      text: PRIVATE_TEXT,
    });
  });

  it("keeps a byte order mark and any other text, which the check then judges", () => {
    const text = `\uFEFF${PRIVATE_TEXT}`;
    assert.deepEqual(at({ [POLICY_PATH]: text }), { state: "present", text });
    assert.deepEqual(at({ [POLICY_PATH]: "" }), { state: "present", text: "" });
  });
});

describe("readPolicyAt: unreadable for anything else", () => {
  it("refuses a link or a file in place of either folder", () => {
    for (const files of [
      { ".github": { link: "elsewhere" } },
      { ".github": "a file\n" },
      { "real/agent-kit/reporting-policy.json": PRIVATE_TEXT, ".github": { link: "real" } },
      { ".github/agent-kit": { link: "../real" } },
      { ".github/agent-kit": "a file\n" },
      {
        "real/reporting-policy.json": PRIVATE_TEXT,
        ".github/agent-kit": { link: "../real" },
      },
    ]) {
      assert.deepEqual(at(files), UNREADABLE, Object.keys(files).join(", "));
    }
  });

  it("refuses a link, a folder or a submodule at the file's place", () => {
    for (const files of [
      { "real.json": PRIVATE_TEXT, [POLICY_PATH]: { link: "../../real.json" } },
      { [POLICY_PATH]: { link: "missing.json" } },
      { [`${POLICY_PATH}/inner.json`]: PRIVATE_TEXT },
      { [POLICY_PATH]: { gitlink: SOME_COMMIT } },
    ]) {
      assert.deepEqual(at(files), UNREADABLE);
    }
  });

  it("refuses a submodule in place of either folder", () => {
    assert.deepEqual(at({ ".github": { gitlink: SOME_COMMIT } }), UNREADABLE);
    assert.deepEqual(at({ ".github/agent-kit": { gitlink: SOME_COMMIT } }), UNREADABLE);
  });

  it("refuses bytes that are not UTF-8", () => {
    for (const bytes of [
      Buffer.from([0xff, 0xfe, 0x7b, 0x7d]),
      Buffer.concat([
        Buffer.from(PRIVATE_TEXT.slice(0, -1)),
        Buffer.from([0xc3]),
        Buffer.from("}"),
      ]),
      Buffer.from([0xed, 0xa0, 0x80]),
    ]) {
      assert.deepEqual(at({ [POLICY_PATH]: bytes }), UNREADABLE);
    }
  });

  it("refuses a commit Git cannot read", () => {
    const { root } = repo({ [POLICY_PATH]: PRIVATE_TEXT });
    assert.deepEqual(readPolicyAt({ runner, root, commit: SOME_COMMIT }), UNREADABLE);
    assert.deepEqual(
      readPolicyAt({ runner, root: join(tmp, "none"), commit: SOME_COMMIT }),
      UNREADABLE,
    );
  });

  it("is unreadable, never absent, when any one Git call fails, in any way", () => {
    const { root, commit } = repo({ [POLICY_PATH]: PRIVATE_TEXT });
    const calls = [];
    readPolicyAt({ runner: (c, a, o) => (calls.push(a), runner(c, a, o)), root, commit });
    assert.equal(calls.length, 4, "three listings and one read");
    const failures = [
      () => ({ status: 1, stdout: "", stderr: "fatal" }),
      () => ({ status: 128, stdout: "", stderr: "fatal" }),
      () => ({ status: null, stdout: "", stderr: "" }),
      () => ({ status: 0, stdout: undefined, stderr: "" }),
      () => {
        throw new Error("spawn failed");
      },
    ];
    for (let n = 0; n < calls.length; n++) {
      for (const fail of failures) {
        let i = 0;
        const flaky = (c, a, o) => (i++ === n ? fail() : runner(c, a, o));
        assert.deepEqual(readPolicyAt({ runner: flaky, root, commit }), UNREADABLE, `call ${n}`);
      }
    }
    for (const n of [0, 1, 2]) {
      let i = 0;
      const odd = (c, a, o) => {
        const r = runner(c, a, o);
        if (i++ !== n) return r;
        return { ...r, stdout: `${r.stdout}${r.stdout}` };
      };
      assert.deepEqual(readPolicyAt({ runner: odd, root, commit }), UNREADABLE, `listing ${n}`);
    }
    for (const n of [0, 1, 2]) {
      let i = 0;
      const elsewhere = (c, a, o) => {
        const r = runner(c, a, o);
        if (i++ !== n) return r;
        const [entry] = r.stdout.split("\0");
        return { ...r, stdout: `${entry.slice(0, entry.indexOf("\t"))}\tother/path\0` };
      };
      assert.deepEqual(
        readPolicyAt({ runner: elsewhere, root, commit }),
        UNREADABLE,
        `one entry for another path at listing ${n}`,
      );
    }
    let i = 0;
    const text = (c, a, o) =>
      i++ === 3 ? runner(c, a, { ...o, encoding: "utf8" }) : runner(c, a, o);
    assert.deepEqual(readPolicyAt({ runner: text, root, commit }), UNREADABLE);
  });
});

describe("checkAuditPath", () => {
  const confidential = (profile, extra) => repo({ [POLICY_PATH]: policyText(profile, extra) });
  const check = (where, over = {}) =>
    checkAuditPath({ runner, ...where, deepScan: false, fixPass: false, ...over });

  it("lets every path start with no policy or a valid private one", () => {
    for (const where of [repo(), repo({ [POLICY_PATH]: PRIVATE_TEXT })]) {
      for (const over of [
        {},
        { fixPass: true },
        { deepScan: true },
        { kind: "orchestrate", repositoryId: SOURCE },
        { kind: "orchestrate", repositoryId: OTHER, fixPass: true },
        { kind: "orchestrate" },
      ]) {
        assert.deepEqual(check(where, over), { refused: null });
      }
    }
  });

  it("refuses a cli run of a confidential policy unsupported-profile, whatever it passes", () => {
    for (const profile of ["workflow", "orchestrate"]) {
      const where = confidential(profile);
      for (const over of [
        {},
        { fixPass: true },
        { deepScan: true },
        { repositoryId: OTHER },
        { kind: "cli", repositoryId: SOURCE },
      ]) {
        assert.deepEqual(check(where, over), { refused: "unsupported-profile" });
      }
    }
  });

  it("checks the engine's run against the id it passes", () => {
    const orchestrate = confidential("orchestrate");
    const engine = { kind: "orchestrate", repositoryId: SOURCE };
    assert.deepEqual(check(orchestrate, engine), { refused: "dormant" });
    assert.deepEqual(check(orchestrate, { ...engine, fixPass: true }), {
      refused: "unsupported-combination",
    });
    assert.deepEqual(check(confidential("workflow"), engine), { refused: "unsupported-profile" });
    for (const repositoryId of [OTHER, DESTINATION, undefined]) {
      const reason = repositoryId === undefined ? "input-invalid" : "source-not-permitted";
      assert.deepEqual(check(orchestrate, { ...engine, repositoryId }), { refused: reason });
    }
  });

  it("refuses an engine run whose key set has no active key, and a cli run as before", () => {
    for (const transfer_keys of [
      { version: 1, keys: [] },
      { version: 1, keys: [{ ...ACTIVE_KEY, state: "revoked" }] },
      { version: 1, keys: [keyOf("p", "retiring", 1_000), keyOf("z", "revoked")] },
    ]) {
      const where = confidential("orchestrate", { transfer_keys });
      const engine = { kind: "orchestrate", repositoryId: SOURCE };
      assert.deepEqual(check(where, engine), { refused: "no-active-key" });
      assert.deepEqual(check(where, { ...engine, fixPass: true }), {
        refused: "unsupported-combination",
      });
      assert.deepEqual(check(where), { refused: "unsupported-profile" });
    }
  });

  it("refuses an unreadable, invalid or conflicting policy on every kind", () => {
    const cases = [
      [repo({ [POLICY_PATH]: { link: "x" } }), "trusted-settings-unknown"],
      [repo({ [POLICY_PATH]: "not json" }), "settings-invalid"],
      [
        repo({ [POLICY_PATH]: policyText("workflow", { operators: undefined }) }),
        "settings-invalid",
      ],
      [
        confidential("orchestrate", { operators: [{ account: PUBLISHER, from: 1 }] }),
        "settings-conflict",
      ],
      [confidential("orchestrate", { publisher: OWNER }), "settings-conflict"],
      [confidential("orchestrate", { transfer_keys: undefined }), "settings-invalid"],
      [
        confidential("orchestrate", {
          transfer_keys: { version: 1, keys: [ACTIVE_KEY, ACTIVE_KEY] },
        }),
        "settings-invalid",
      ],
    ];
    for (const [where, reason] of cases) {
      assert.deepEqual(check(where), { refused: reason });
      assert.deepEqual(check(where, { kind: "orchestrate", repositoryId: SOURCE }), {
        refused: reason,
      });
    }
  });

  it("takes no kind but cli and orchestrate", () => {
    const where = repo();
    for (const kind of ["workflow", "CLI", "", null, 1]) {
      assert.throws(() => check(where, { kind }), TypeError);
    }
  });
});
