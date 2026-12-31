// `approve-check`, the administrator's command: the approval, the clone's
// commit and the history, whoever runs it and whatever the place's owners are.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test as nodeTest } from "node:test";

import { SKIP, makePlace, tool } from "./host-package-fixtures.mjs";
import { statusText } from "./root-rule-fixtures.mjs";
import { realTool } from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

let world;
let restore;
before(() => {
  if (SKIP) return;
  world = makePlace();
  world.candidate();
  restore = world.keep();
});
after(() => world?.remove());

function broken(change, use) {
  try {
    change();
    return use();
  } finally {
    restore();
  }
}

const approveCheck = (options) => tool(world, ["approve-check"], options);
const line = (kind, sha) => `host-package: approval ${kind} ${sha} judged with the history`;

test("a candidate's and a release's approval pass, also as root and without rule 2", () => {
  for (const kind of ["candidate", "release"]) {
    broken(
      () => {},
      () => {
        const sha = world[kind]();
        writeFileSync(join(world.place, "other"), "x");
        const rules = {
          status: statusText({ uid: 0 }),
          change: { [world.place]: { uid: 1000 } },
        };
        const out = approveCheck({ rules });
        assert.equal(out.line, line(kind, sha), out.detail);
        assert.deepEqual(out.seen, [], "the place's owners are not asked");
      },
    );
  }
});

test("it refuses a verifier commit that is no proper ancestor", () => {
  // A commit beside the package's history, which the clone is set to.
  const aside = () => {
    writeFileSync(join(world.clone, "aside"), "x");
    world.run(world.clone, "add", "aside");
    world.run(world.clone, "commit", "-q", "-m", "aside");
    return world.run(world.clone, "rev-parse", "HEAD");
  };
  broken(
    () => {},
    () => {
      const commit = aside();
      world.candidate({ change: { verifier_commit: commit } });
      const out = approveCheck();
      assert.deepEqual([out.reason, out.detail], ["approval", "verifier_commit"], out.line);
      // The check at run time does not ask the history again.
      assert.notEqual(tool(world, ["check"]).detail, "verifier_commit");
    },
  );
  broken(
    () => {},
    () => {
      const commit = aside();
      world.release({ change: (a) => (a.verifier.commit = commit) });
      const out = approveCheck();
      assert.equal(out.reason, "approval", out.line);
      assert.match(out.detail, /^verifier-commit: .*no ancestor$/);
    },
  );
});

test("it judges the approval and the clone's commit", () => {
  broken(
    () => world.candidate({ change: { state: "revoked" } }),
    () => assert.equal(approveCheck().detail, "host-candidate.json: state"),
  );
  broken(
    () => writeFileSync(join(world.clone, "stray"), "x"),
    () => assert.equal(approveCheck().detail, "not clean"),
  );
  broken(
    () => world.run(world.clone, "commit", "-q", "--allow-empty", "-m", "another"),
    () => assert.equal(approveCheck().detail, "verifier_commit"),
  );
});

test("a clone of another account is refused, and git is told of no safe folder", () => {
  const bin = join(world.root, "foreign");
  mkdirSync(bin, { recursive: true });
  const record = join(bin, "calls");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
printf '%s\\n' "$*" >> '${record}'
case "$PWD/" in '${world.clone}'/*) export GIT_TEST_ASSUME_DIFFERENT_OWNER=1 ;; esac
exec '${realTool("git")}' "$@"
`,
    { mode: 0o755 },
  );
  const path = `${bin}:${process.env.PATH}`;
  for (const [kind, reason, detail] of [
    ["candidate", "clone", ".git"],
    ["release", "approval", "history: no clone"],
  ]) {
    broken(
      () => world[kind](),
      () => {
        writeFileSync(record, "");
        const out = approveCheck({ path });
        assert.deepEqual([out.reason, out.detail], [reason, detail], out.line);
        const calls = readFileSync(record, "utf8").split("\n").filter(Boolean);
        assert.ok(calls.length > 0, kind);
        for (const call of calls) assert.doesNotMatch(call, /safe\.directory/);
      },
    );
  }
});
