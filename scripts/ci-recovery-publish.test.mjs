import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  patchFacts,
  rangeRefusal,
  riskRefusal,
  treeRefusal,
} from "../cli/src/ci-recovery/publish-checks.mjs";
import { claimKey, isClaim, publishCorrection } from "../cli/src/ci-recovery/publish.mjs";
import { createGit, isBranchName } from "../cli/src/ci-recovery/publish-git.mjs";

const edit = (path = "src/a.js", extra = "") =>
  `diff --git a/${path} b/${path}\n${extra}--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`;

describe("patchFacts", () => {
  it("reads a plain edit", () => {
    const { facts } = patchFacts(edit());
    assert.deepEqual(facts.paths, ["src/a.js"]);
    assert.equal(facts.lines, 2);
  });

  const refused = {
    "a mode change": edit("src/a.js", "old mode 100644\nnew mode 100755\n"),
    "a rename": "diff --git a/a b/b\nsimilarity index 90%\nrename from a\nrename to b\n",
    "a copy": "diff --git a/a b/b\ncopy from a\ncopy to b\n",
    "a new file":
      "diff --git a/n b/n\nnew file mode 100644\n--- /dev/null\n+++ b/n\n@@ -0,0 +1 @@\n+x\n",
    "a deleted file":
      "diff --git a/n b/n\ndeleted file mode 100644\n--- a/n\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n",
    "a symlink":
      "diff --git a/l b/l\nindex 1111111..2222222 120000\n--- a/l\n+++ b/l\n@@ -1 +1 @@\n-a\n+b\n",
    "a submodule":
      "diff --git a/m b/m\nindex 1111111..2222222 160000\n--- a/m\n+++ b/m\n@@ -1 +1 @@\n-Subproject commit 1\n+Subproject commit 2\n",
    "a binary hunk":
      "diff --git a/i.png b/i.png\nindex 1111111..2222222 100644\nGIT binary patch\nliteral 1\nIc${NcA}\n",
    "a binary notice": "diff --git a/i.png b/i.png\nBinary files a/i.png and b/i.png differ\n",
  };
  for (const [name, patch] of Object.entries(refused)) {
    it(`refuses ${name}`, () => assert.equal(patchFacts(patch).code, "not-a-plain-edit"));
  }

  it("treats a body line that spells a header as content", () => {
    const patch = `diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-x\n+rename to y\n`;
    assert.ok(patchFacts(patch).facts);
  });

  it("refuses an empty patch, a NUL, no header, a repeated file and a path that escapes", () => {
    assert.equal(patchFacts("").code, "empty-patch");
    assert.equal(patchFacts(edit().replace("-a", "-\0")).code, "unreviewable-patch");
    assert.equal(patchFacts("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n").code, "unreadable-patch");
    assert.equal(patchFacts(edit() + edit()).code, "unreadable-patch");
    assert.equal(patchFacts(edit("../x")).code, "unsafe-path");
    assert.equal(patchFacts(edit(".git/config")).code, "unsafe-path");
    assert.equal(patchFacts(edit(".github/workflows/ci.yml")).code, "unsafe-path");
  });
});

describe("treeRefusal", () => {
  const facts = { files: [{ path: "src/a.js", added: 1, removed: 1 }] };
  const entry = {
    path: "src/a.js",
    status: "M",
    oldMode: "100644",
    newMode: "100644",
    added: 1,
    removed: 1,
  };
  it("accepts exactly the patch's change", () =>
    assert.equal(treeRefusal({ entries: [entry] }, facts), null));
  it("refuses an extra path, a moved mode, a symlink, another status and other counts", () => {
    const bad = [
      [entry, { ...entry, path: "src/b.js" }],
      [{ ...entry, newMode: "100755" }],
      [{ ...entry, oldMode: "120000", newMode: "120000" }],
      [{ ...entry, status: "A" }],
      [{ ...entry, added: 5 }],
      [],
    ];
    for (const entries of bad) assert.equal(treeRefusal({ entries }, facts), "tree-differs");
  });
});

describe("rangeRefusal", () => {
  const scope = { allowedPaths: ["src/**"] };
  const sha = (c) => c.repeat(40);
  const commit = (paths, extra = {}) => ({ sha: sha("a"), merge: false, paths, ...extra });
  it("judges every commit unless the evidence names it as a person's", () => {
    assert.equal(rangeRefusal([commit(["src/a.js"])], scope), null);
    assert.equal(rangeRefusal([commit(["README.md"])], scope), "range-out-of-scope");
    assert.equal(rangeRefusal([commit(["AGENTS.md"])], scope), "range-protected");
    const people = new Set([sha("a")]);
    assert.equal(rangeRefusal([commit([".github/workflows/x.yml"])], { ...scope, people }), null);
    assert.equal(
      rangeRefusal([commit(["README.md"], { sha: sha("b") })], { ...scope, people }),
      "range-out-of-scope",
    );
  });
  it("refuses a merge no evidence attributes", () => {
    assert.equal(rangeRefusal([commit([], { merge: true })], scope), "unattributed-merge-commit");
  });
  it("adds a consumer's protected paths to the mandatory ones", () => {
    assert.equal(
      rangeRefusal([commit(["src/secret/a.js"])], { ...scope, protectedPaths: ["src/secret/**"] }),
      "range-protected",
    );
  });
});

describe("riskRefusal", () => {
  const rules = JSON.stringify({
    rules: [{ id: "auth", tier: "high", when: { paths: ["**/auth/**"] } }],
  });
  it("passes a correction that keeps the tier and refuses one that raises it", () => {
    assert.equal(
      riskRefusal({ tier: "low", rulesText: rules, paths: ["src/a.js"], lines: 3 }),
      null,
    );
    assert.equal(
      riskRefusal({ tier: "low", rulesText: rules, paths: ["src/auth/a.js"], lines: 3 }),
      "risk-floor",
    );
    assert.equal(
      riskRefusal({ tier: "high", rulesText: rules, paths: ["src/auth/a.js"], lines: 3 }),
      null,
    );
  });
  it("treats unreadable rules, paths or tier as the highest tier", () => {
    assert.equal(
      riskRefusal({ tier: "low", rulesText: null, paths: ["src/a.js"], lines: 1 }),
      "risk-floor",
    );
    assert.equal(
      riskRefusal({ tier: "low", rulesText: rules, paths: null, lines: 1 }),
      "risk-unreadable",
    );
    assert.equal(
      riskRefusal({ tier: "weird", rulesText: rules, paths: [], lines: 1 }),
      "risk-unreadable",
    );
  });
});

describe("the claim record", () => {
  const claim = {
    version: 2,
    kind: "ci-publication",
    id: "prop-1",
    target: { kind: "pull-request", pr: 7 },
    branch: "b",
    head: "a".repeat(40),
    commit: "b".repeat(40),
    dateMs: 1,
    holder: "h",
    state: "claimed",
    claimedMs: 1,
    refreshed: false,
    ci: false,
    revision: 1,
  };
  it("accepts what the module writes and refuses a damaged value", () => {
    assert.ok(isClaim(claim));
    for (const bad of [
      null,
      [],
      {},
      { ...claim, state: "done" },
      { ...claim, commit: "x" },
      { ...claim, ci: "no" },
      { ...claim, revision: 0 },
    ])
      assert.equal(isClaim(bad), false);
  });
  it("keeps the claim under its own key, never the proposal's", () =>
    assert.equal(claimKey("prop-1"), "prop-1-publication"));
});

describe("publishCorrection input", () => {
  it("refuses a malformed call before touching anything", async () => {
    const out = await publishCorrection({
      storage: { secure: true, conditional: true },
      id: "x",
      target: { kind: "pull-request", pr: 1 },
      branch: "b",
    });
    assert.equal(out.status, "refused");
    assert.equal((await publishCorrection({})).code, "no-secure-storage");
  });
  it("accepts only safe branch names", () => {
    for (const ok of ["feature", "agent/issue-9", "a.b-c"]) assert.ok(isBranchName(ok));
    for (const bad of ["", "-x", "a..b", "a b", "x.lock", "a//b", "a/", "$(x)", "a;b", null])
      assert.equal(isBranchName(bad), false);
  });
});

describe("what a failed push tells", () => {
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  const pushWith = (result) =>
    createGit({ runner: () => result, cwd: "." }).push({ branch: "fix/x", commit: B, expect: A });

  it("reads a pushed commit", () => {
    assert.equal(pushWith({ status: 0, stdout: "" }), "pushed");
  });

  for (const line of [
    "!\trefs/heads/fix/x:refs/heads/fix/x\t[rejected] (stale info)",
    "!\trefs/heads/fix/x:refs/heads/fix/x\t[remote rejected] (protected branch hook declined)",
  ]) {
    it(`reads the remote's refusal: ${line.split("\t")[2]}`, () => {
      assert.equal(pushWith({ status: 1, stdout: `To origin\n${line}\nDone\n` }), "rejected");
    });
  }

  it("does not read a failure with no word from the remote as a refusal", () => {
    assert.equal(pushWith({ status: 128, stdout: "" }), "unknown");
    assert.equal(pushWith({ status: 1, stdout: "To origin\n" }), "unknown");
    assert.equal(pushWith({ status: null, stdout: "" }), "unknown");
  });

  for (const summary of [
    "[remote failure] (remote failed to report status)",
    "[unexpected] (something new)",
    "",
  ]) {
    it(`does not read "${summary}" as a refusal`, () => {
      const line = `!\trefs/heads/fix/x:refs/heads/fix/x\t${summary}`;
      assert.equal(pushWith({ status: 1, stdout: `${line}\n` }), "unknown");
    });
  }

  it("does not take another ref's refusal for this push's", () => {
    const other = "!\trefs/heads/other:refs/heads/other\t[rejected] (stale info)";
    assert.equal(pushWith({ status: 1, stdout: `${other}\n` }), "unknown");
  });
});
