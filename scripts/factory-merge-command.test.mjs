// The merge gate's two trusted steps (#513): `merge-run` merges at the exact head with
// the configured method and nothing else, `merge-record` writes "merged at <sha>" in the
// engine's gate comment. Over a fake `gh`: nothing reaches GitHub.
import assert from "node:assert/strict";
import { test } from "node:test";

import { renderGateComment, renderMergedComment } from "../cli/src/factory/gate/comment.mjs";
import { PR_BODY_CAP, PR_TITLE_CAP } from "../cli/src/factory/build/pull-request.mjs";
import { runMergeRecord, runMergeRun } from "../cli/src/factory/merge/command.mjs";

const BOT = "github-actions[bot]";
const H = "a".repeat(40);
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const pullJson = (state, head = H, merged = false, o = {}) =>
  JSON.stringify({
    number: 9,
    state,
    merged,
    head: { sha: head, ref: o.ref ?? "factory/7/attempt-1" },
    title: o.title ?? "Fix the thing",
    body: o.body ?? "Closes #7",
    merged_by: merged ? { login: o.by ?? "app[bot]", type: o.type ?? "Bot" } : null,
  });

function fakeGh({ pull = pullJson("open"), merge = ok(), comments = null, edit = ok() } = {}) {
  comments ??= [{ id: 6, user: { login: BOT }, body: pending(), created_at: "x" }];
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const cmd = args.join(" ");
    if (args[0] === "pr") return merge;
    if (/PATCH/.test(cmd)) return edit;
    if (/issues\/9\/comments/.test(cmd)) return ok(JSON.stringify([comments]));
    if (/pulls\/9$/.test(cmd)) return ok(pull);
    return { status: 1, stdout: "", stderr: `unexpected ${cmd}` };
  };
  return { gh, calls };
}
const io = () => {
  const out = [];
  const err = [];
  return { out, err, o: (l) => out.push(l), e: (l) => err.push(l) };
};
const args = (extra = []) => [
  "--issue",
  "7",
  "--pull",
  "9",
  "--head",
  H,
  "--method",
  "squash",
  ...extra,
];
const run = (fn, g, a = args(), env = { GITHUB_REPOSITORY: "o/r" }) => {
  const sink = io();
  const code = fn({ gh: g.gh, env, args: a, out: sink.o, err: sink.e });
  return { code, ...sink };
};

test("merge-run merges at the exact head with the configured method, and nothing else", () => {
  const g = fakeGh();
  const r = run(runMergeRun, g);
  assert.equal(r.code, 0);
  assert.deepEqual(g.calls.at(-1), [
    "pr",
    "merge",
    "9",
    "--repo",
    "o/r",
    "--match-head-commit",
    H,
    "--squash",
    "--subject",
    "Fix the thing (#9)",
    "--body",
    "Closes #7",
  ]);
  for (const call of g.calls) {
    assert.ok(!call.includes("--admin") && !call.includes("--auto"), call.join(" "));
  }
});

test("merge-run passes merge and rebase through as the method flag", () => {
  for (const method of ["merge", "rebase"]) {
    const g = fakeGh();
    run(runMergeRun, g, ["--issue", "7", "--pull", "9", "--head", H, "--method", method]);
    assert.equal(g.calls.at(-1).at(-1), `--${method}`);
    assert.ok(!g.calls.at(-1).includes("--subject") && !g.calls.at(-1).includes("--body"));
  }
});

test("merge-run cuts a squash title and body to the renderer's caps", () => {
  const g = fakeGh({
    pull: pullJson("open", H, false, { title: "t".repeat(500), body: "b".repeat(30_000) }),
  });
  assert.equal(run(runMergeRun, g).code, 0);
  const call = g.calls.at(-1);
  assert.equal(call[call.indexOf("--subject") + 1], `${"t".repeat(PR_TITLE_CAP)} (#9)`);
  assert.equal(call[call.indexOf("--body") + 1], "b".repeat(PR_BODY_CAP));
});

test("merge-run refuses a squash message whose trailer block has a forbidden trailer, quoting none of it", () => {
  for (const body of [
    "Summary\n\nCo-authored-by: A <a@b.c>",
    "x\n\nSIGNED-OFF-BY: A <a@b.c>\r\n",
    "x\n\nCloses #7\nco-authored-by : A <a@b.c>",
  ]) {
    const g = fakeGh({ pull: pullJson("open", H, false, { body }) });
    const r = run(runMergeRun, g);
    assert.equal(r.code, 1);
    assert.ok(!g.calls.some((c) => c[0] === "pr"), "no gh pr merge call");
    assert.ok(!r.err.join("\n").includes("a@b.c"));
  }
});

test("merge-run lets prose that starts a line with a trailer key through when it is not the last paragraph", () => {
  const body = "Signed-off-by: is checked by the gate.\nCo-authored-by: too.\n\nCloses #7";
  const g = fakeGh({ pull: pullJson("open", H, false, { body }) });
  assert.equal(run(runMergeRun, g).code, 0);
  assert.equal(g.calls.at(-1).at(-1), body);
});

test("merge-run folds a title's line breaks, so a title cannot start a trailer line", () => {
  const g = fakeGh({ pull: pullJson("open", H, false, { title: "x\nSigned-off-by: A" }) });
  assert.equal(run(runMergeRun, g).code, 0);
  const call = g.calls.at(-1);
  assert.equal(call[call.indexOf("--subject") + 1], "x Signed-off-by: A (#9)");
});

test("merge-run does not read trailers on merge and rebase", () => {
  const g = fakeGh({ pull: pullJson("open", H, false, { body: "Co-authored-by: A <a@b.c>" }) });
  assert.equal(
    run(runMergeRun, g, ["--issue", "7", "--pull", "9", "--head", H, "--method", "rebase"]).code,
    0,
  );
});

test("merge-run refuses a head that moved, and does not call gh pr merge", () => {
  const g = fakeGh({ pull: pullJson("open", "b".repeat(40)) });
  const r = run(runMergeRun, g);
  assert.equal(r.code, 1);
  assert.match(r.err[0], /refused/);
  assert.equal(
    g.calls.some((c) => c[0] === "pr"),
    false,
  );
});

test("merge-run refuses a pull request that is closed", () => {
  const g = fakeGh({ pull: pullJson("closed") });
  assert.equal(run(runMergeRun, g).code, 1);
  assert.equal(
    g.calls.some((c) => c[0] === "pr"),
    false,
  );
});

test("merge-run finds a pull request already merged at that head and leaves it alone", () => {
  const g = fakeGh({ pull: pullJson("closed", H, true) });
  const r = run(runMergeRun, g);
  assert.equal(r.code, 0);
  assert.match(r.out[0], /already merged/);
  assert.equal(
    g.calls.some((c) => c[0] === "pr"),
    false,
  );
});

test("merge-run fails when GitHub refuses the merge (the head moved between read and merge)", () => {
  const g = fakeGh({ merge: { status: 1, stdout: "", stderr: "Head branch was modified" } });
  const r = run(runMergeRun, g);
  assert.equal(r.code, 1);
  assert.match(r.err[0], /Head branch was modified/);
});

test("both steps refuse bad input before calling gh", () => {
  for (const fn of [runMergeRun, runMergeRecord]) {
    for (const bad of [
      ["--issue", "7", "--pull", "x", "--head", H, "--method", "squash"],
      ["--pull", "9", "--head", H, "--method", "squash"],
      ["--issue", "7", "--pull", "9", "--head", "abc123", "--method", "squash"],
      ["--issue", "7", "--pull", "9", "--head", `${H}; rm -rf /`, "--method", "squash"],
      ["stray"],
    ]) {
      const g = fakeGh();
      assert.equal(run(fn, g, bad).code, 2, JSON.stringify(bad));
      assert.equal(g.calls.length, 0);
    }
  }
  const g = fakeGh();
  assert.equal(
    run(runMergeRun, g, ["--issue", "7", "--pull", "9", "--head", H, "--method", "ff"]).code,
    2,
  );
  assert.equal(run(runMergeRun, g, args(), {}).code, 2, "no repository");
});

function pending(head = H) {
  return pendingBody(head);
}
const pendingBody = (head = H) =>
  renderGateComment({
    mode: "on",
    head,
    decision: { decision: "merge", head, tier: "low", tierReasons: [], mode: "on" },
  });

test("merge-record rewrites the engine's gate comment to `merged at <sha>`", () => {
  const g = fakeGh({
    pull: pullJson("closed", H, true),
    comments: [
      { id: 5, user: { login: "someone" }, body: pending(), created_at: "x" },
      { id: 6, user: { login: BOT }, body: pending(), created_at: "x" },
    ],
  });
  const r = run(runMergeRecord, g);
  assert.equal(r.code, 0, r.err.join());
  const patch = g.calls.find((c) => c.join(" ").includes("PATCH"));
  assert.ok(patch.join(" ").includes("issues/comments/6"));
});

test("merge-record writes nothing when the pull request is not merged at that head", () => {
  const g = fakeGh({ pull: pullJson("open"), comments: [] });
  const r = run(runMergeRecord, g);
  assert.equal(r.code, 1);
  assert.equal(
    g.calls.some((c) => c.join(" ").includes("PATCH")),
    false,
  );
});

test("merge-record writes nothing when no engine comment judges that head", () => {
  const g = fakeGh({
    pull: pullJson("closed", H, true),
    comments: [{ id: 5, user: { login: "someone" }, body: pending(), created_at: "x" }],
  });
  assert.equal(run(runMergeRecord, g).code, 1);
  assert.equal(
    g.calls.some((c) => c.join(" ").includes("PATCH")),
    false,
  );
});

test("merge-record on a comment that already says merged changes nothing", () => {
  const merged = renderMergedComment(pending(), H);
  const g = fakeGh({
    pull: pullJson("closed", H, true),
    comments: [{ id: 6, user: { login: BOT }, body: merged, created_at: "x" }],
  });
  assert.equal(run(runMergeRecord, g).code, 0);
  assert.equal(
    g.calls.some((c) => c.join(" ").includes("PATCH")),
    false,
  );
});

test("merge-run refuses a pull request that is not the task's own build branch", () => {
  const g = fakeGh({ pull: pullJson("open", H, false, { ref: "feature/x" }) });
  const r = run(runMergeRun, g);
  assert.equal(r.code, 1);
  assert.match(r.err[0], /not a build branch of #7/);
  assert.equal(
    g.calls.some((c) => c[0] === "pr"),
    false,
  );
});

test("merge-run refuses unless the engine's gate comment says it merges that head", () => {
  const shadow = renderGateComment({
    mode: "shadow",
    head: H,
    decision: { decision: "merge", head: H, tier: "low", tierReasons: [], mode: "shadow" },
  });
  for (const comments of [
    [],
    [{ id: 6, user: { login: "someone" }, body: pending(), created_at: "x" }],
    [{ id: 6, user: { login: BOT }, body: shadow, created_at: "x" }],
    [{ id: 6, user: { login: BOT }, body: pending("b".repeat(40)), created_at: "x" }],
  ]) {
    const g = fakeGh({ comments });
    assert.equal(run(runMergeRun, g).code, 1);
    assert.equal(
      g.calls.some((c) => c[0] === "pr"),
      false,
    );
  }
});

test("merge-record leaves a person's merge a person's", () => {
  const g = fakeGh({ pull: pullJson("closed", H, true, { by: "maintainer", type: "User" }) });
  const r = run(runMergeRecord, g);
  assert.equal(r.code, 1);
  assert.match(r.err[0], /not merged by the App/);
  assert.equal(
    g.calls.some((c) => c.join(" ").includes("PATCH")),
    false,
  );
});
