import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";

import { MAX_RECORD_BYTES, patchTextIn, RefStoreError } from "../cli/src/ci-recovery/ref-store.mjs";
import { makeStoreWorld, T0 } from "./fixtures/ci-recovery/store/world.mjs";

const NOTE = {
  note: {
    parse: (v) => {
      if (typeof v?.n !== "number") throw new Error("bad note");
    },
    removable: (v, { now }) => now >= (v.until ?? Infinity),
  },
};

const codeOf = (fn) => {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof RefStoreError, `${error}`);
    return error.code;
  }
  return null;
};

let world;
beforeEach(() => {
  world = makeStoreWorld(NOTE);
});
afterEach(() => world.cleanup());

describe("compare-and-set by a leased, non-force push", () => {
  it("of two writers that read an absent record, one creates it", () => {
    const a = world.writer().refs;
    const b = world.writer().refs;
    assert.equal(a.read("note", "x").found, false);
    assert.equal(b.read("note", "x").found, false);
    assert.equal(a.write("note", "x", { n: 1 }).won, true);
    assert.equal(b.write("note", "x", { n: 2 }).won, false);
    assert.equal(b.read("note", "x").value.n, 1);
  });

  it("of two writers that read the same revision, one updates it", () => {
    const a = world.writer().refs;
    const b = world.writer().refs;
    a.write("note", "x", { n: 1 });
    const seenA = a.read("note", "x");
    const seenB = b.read("note", "x");
    assert.equal(seenA.sha, seenB.sha);
    assert.equal(a.write("note", "x", { n: 2 }, { expectSha: seenA.sha }).won, true);
    assert.equal(b.write("note", "x", { n: 3 }, { expectSha: seenB.sha }).won, false);
    assert.equal(a.read("note", "x").value.n, 2);
  });

  it("a write that lands between another's read and push decides it, in either order", () => {
    for (const first of ["a", "b"]) {
      const w = makeStoreWorld(NOTE);
      try {
        const slow = w.writer({
          hooks: {
            before(args) {
              if (args[0] !== "push" || !slow.armed) return null;
              slow.armed = false;
              assert.equal(fast.refs.write("note", "x", { n: 2 }).won, true);
              return null;
            },
          },
        });
        const fast = w.writer();
        slow.armed = first === "a";
        const mine = slow.refs.write("note", "x", { n: 1 });
        assert.equal(mine.won, first === "b");
        assert.equal(w.tip("note", "x") !== null, true);
        assert.equal(w.refs().length, 1);
      } finally {
        w.cleanup();
      }
    }
  });

  it("two writers of the very same record do not both win", () => {
    const same = { nonce: () => "same" };
    const a = world.writer({ options: same }).refs;
    const b = world.writer({ options: same }).refs;
    a.write("note", "x", { n: 1 });
    const seenA = a.read("note", "x");
    const seenB = b.read("note", "x");
    const wins = [
      a.write("note", "x", { n: 2 }, { expectSha: seenA.sha }).won,
      b.write("note", "x", { n: 2 }, { expectSha: seenB.sha }).won,
    ];
    assert.deepEqual(wins.sort(), [false, true]);
  });

  it("every write is a distinct commit even for an equal value", () => {
    const a = world.writer().refs;
    const first = a.write("note", "x", { n: 1 });
    const second = a.write("note", "x", { n: 1 }, { expectSha: first.sha });
    assert.notEqual(first.sha, second.sha);
  });

  it("a writer that read a record before it was removed cannot create it again", () => {
    const a = world.writer().refs;
    const b = world.writer().refs;
    a.write("note", "x", { n: 1, until: T0 });
    const seen = b.read("note", "x");
    assert.equal(a.expire({ now: T0 + 1 }).removed.length, 1);
    assert.equal(world.tip("note", "x"), null);
    assert.equal(b.write("note", "x", { n: 9 }, { expectSha: seen.sha }).won, false);
    assert.equal(world.tip("note", "x"), null);
  });

  it("never forces: no command carries --force, -f or a plus refspec", () => {
    const w = world.writer();
    const first = w.refs.write("note", "x", { n: 1 });
    w.refs.write("note", "x", { n: 2 }, { expectSha: first.sha });
    w.refs.expire({ now: T0 });
    const pushes = w.calls.filter((c) => c.args[0] === "push");
    assert.ok(pushes.length >= 2);
    for (const { args } of pushes) {
      assert.ok(args.some((a) => a.startsWith("--force-with-lease=refs/agent-kit/ci-recovery/")));
      assert.ok(!args.includes("--force") && !args.includes("-f"));
      assert.ok(!args.some((a) => a.startsWith("+")));
    }
    const source = readFileSync(
      new URL("../cli/src/ci-recovery/ref-store.mjs", import.meta.url),
      "utf8",
    ).replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
    assert.doesNotMatch(source, /["'`]--force["'`]|["'`]-f["'`]|["'`]\+\$\{/);
  });
});

describe("a push whose result is unknown", () => {
  it("a push that landed is read back and called a win", () => {
    const w = world.writer({
      hooks: {
        after: (args, out) => (args[0] === "push" ? { ...out, status: 128, stdout: "" } : out),
      },
    });
    assert.equal(w.refs.write("note", "x", { n: 1 }).won, true);
    assert.equal(w.refs.read("note", "x").value.n, 1);
  });

  it("a push that did not land and left no ref proves nothing, so it is an error", () => {
    const w = world.writer({
      hooks: { before: (args) => (args[0] === "push" ? { status: 128, stdout: "" } : null) },
    });
    assert.equal(
      codeOf(() => w.refs.write("note", "x", { n: 1 })),
      "write-unconfirmed",
    );
    assert.equal(world.tip("note", "x"), null);
  });

  it("a push that landed and was built on before the read-back is still a win", () => {
    const rival = world.writer().refs;
    const w = world.writer({
      hooks: {
        after(args, out) {
          if (args[0] !== "push") return out;
          const seen = rival.read("note", "x");
          assert.equal(rival.write("note", "x", { n: 2 }, { expectSha: seen.sha }).won, true);
          return { ...out, status: 128, stdout: "" };
        },
      },
    });
    assert.equal(w.refs.write("note", "x", { n: 1 }).won, true);
    assert.equal(rival.read("note", "x").value.n, 2);
  });

  it("an unknown delete: gone is a win, unchanged is a loss, anything else is unproven", () => {
    const seed = world.writer().refs;
    const first = seed.write("note", "x", { n: 1, until: T0 });
    const lostReport = (args, out) =>
      args[0] === "push" ? { ...out, status: 128, stdout: "" } : out;
    // The delete landed, the report was lost.
    const landed = world.writer({ hooks: { after: lostReport } });
    assert.equal(landed.refs.remove("note", "x", { expectSha: first.sha }), true);
    assert.equal(world.tip("note", "x"), null);
    // It landed and another writer created the record again: not proven either way.
    const second = seed.write("note", "x", { n: 1, until: T0 });
    const recreated = world.writer({
      hooks: {
        after(args, out) {
          if (args[0] !== "push") return out;
          world.git(["update-ref", "-d", world.refOf("note", "x")]);
          seed.write("note", "x", { n: 5 });
          return { ...out, status: 128, stdout: "" };
        },
      },
    });
    assert.equal(
      codeOf(() => recreated.refs.remove("note", "x", { expectSha: second.sha })),
      "write-unconfirmed",
    );
    // The delete never happened and the ref is as it was.
    const tip = world.tip("note", "x");
    const never = world.writer({
      hooks: { before: (args) => (args[0] === "push" ? { status: 128, stdout: "" } : null) },
    });
    assert.equal(never.refs.remove("note", "x", { expectSha: tip }), false);
  });

  it("a loser whose push is lost is not mistaken for the winner", () => {
    const rival = world.writer().refs;
    const w = world.writer({
      hooks: {
        before(args) {
          if (args[0] !== "push") return null;
          rival.write("note", "x", { n: 2 });
          return { status: 128, stdout: "" };
        },
      },
    });
    assert.equal(w.refs.write("note", "x", { n: 1 }).won, false);
    assert.equal(rival.read("note", "x").value.n, 2);
  });

  it("an answer that cannot be confirmed is an error, never a win", () => {
    const w = world.writer({
      hooks: {
        before: (args) =>
          args[0] === "push" || args[0] === "ls-remote" ? { status: 128, stdout: "" } : null,
      },
    });
    assert.equal(
      codeOf(() => w.refs.write("note", "x", { n: 1 })),
      "write-unconfirmed",
    );
  });

  // Overlapping pushes pass the lease and the server's ref lock decides, which git reports as
  // "[remote rejected]", the same row a ruleset gives; only the ref afterwards tells them apart.
  const serverRow = () => ({
    status: 1,
    stdout: `!\tabc:${world.refOf("note", "x")}\t[remote rejected] (reason)\n`,
  });

  it("a server rejection while another writer won is a lost race, on create, update and delete", () => {
    const rival = world.writer().refs;
    const rivalWins = (act) => {
      let armed = true;
      return world.writer({
        hooks: {
          before(args) {
            if (args[0] !== "push" || !armed) return null;
            armed = false;
            act();
            return serverRow();
          },
        },
      });
    };
    const create = rivalWins(() => rival.write("note", "x", { n: 2 }));
    assert.equal(create.refs.write("note", "x", { n: 1 }).won, false);

    const seen = rival.read("note", "x");
    const update = rivalWins(() => rival.write("note", "x", { n: 3 }, { expectSha: seen.sha }));
    assert.equal(update.refs.write("note", "x", { n: 4 }, { expectSha: seen.sha }).won, false);

    const latest = rival.read("note", "x");
    const del = rivalWins(() => rival.write("note", "x", { n: 5 }, { expectSha: latest.sha }));
    assert.equal(del.refs.remove("note", "x", { expectSha: latest.sha }), false);
    assert.equal(rival.read("note", "x").value.n, 5);
  });

  it("a server rejection with the ref unchanged is a refusal, on create, update and delete", () => {
    const refusing = world.writer({
      hooks: { before: (args) => (args[0] === "push" ? serverRow() : null) },
    });
    assert.equal(
      codeOf(() => refusing.refs.write("note", "x", { n: 1 })),
      "push-refused",
    );
    assert.equal(world.tip("note", "x"), null);
    const first = world.writer().refs.write("note", "x", { n: 1, until: T0 });
    assert.equal(
      codeOf(() => refusing.refs.write("note", "x", { n: 2 }, { expectSha: first.sha })),
      "push-refused",
    );
    assert.equal(
      codeOf(() => refusing.refs.remove("note", "x", { expectSha: first.sha })),
      "push-refused",
    );
    assert.equal(world.tip("note", "x"), first.sha);
  });

  it("a server rejection whose ref cannot be read back is unconfirmed", () => {
    const w = world.writer({
      hooks: {
        before: (args) =>
          args[0] === "ls-remote"
            ? { status: 128, stdout: "" }
            : args[0] === "push"
              ? serverRow()
              : null,
      },
    });
    assert.equal(
      codeOf(() => w.refs.write("note", "x", { n: 1 })),
      "write-unconfirmed",
    );
  });

  it("a value just under the bound writes and reads back", () => {
    const w = world.writer().refs;
    const fill = (n) => Array.from({ length: n }, (_, i) => i * 1000003);
    let n = 20000;
    while (Buffer.byteLength(JSON.stringify({ n: 1, many: fill(n + 1) })) < MAX_RECORD_BYTES - 512)
      n += 1;
    const value = { n: 1, many: fill(n) };
    assert.equal(w.write("note", "x", value).won, true);
    assert.deepEqual(w.read("note", "x").value, value);
  });

  it("git's own text never reaches an error", () => {
    const w = world.writer({
      hooks: {
        before: () => ({
          status: 128,
          stdout: "",
          stderr: "fatal: could not read from https://user:TOKEN123@example.com/r.git",
        }),
      },
    });
    for (const call of [
      () => w.refs.read("note", "x"),
      () => w.refs.write("note", "x", { n: 1 }),
      () => w.refs.list("note"),
    ])
      try {
        call();
        assert.fail("expected an error");
      } catch (error) {
        assert.ok(error instanceof RefStoreError);
        assert.doesNotMatch(`${error.message} ${error.stack}`, /TOKEN123|example\.com/);
      }
  });

  it("the token reaches the push alone", () => {
    const w = world.writer({ options: { pushEnv: { GIT_ASKPASS: "TOKEN-ONLY-HERE" } } });
    const first = w.refs.write("note", "x", { n: 1 });
    w.refs.read("note", "x");
    w.refs.list("note");
    w.refs.expire({ now: T0 });
    w.refs.remove("note", "x", { expectSha: first.sha });
    for (const { args, env } of w.calls) {
      const has = "GIT_ASKPASS" in env;
      assert.equal(has, args[0] === "push", args.join(" "));
    }
  });
});

describe("what a record may be", () => {
  const refuse = (value, code) => {
    const w = world.writer();
    assert.equal(
      codeOf(() => w.refs.write("note", "x", value)),
      code,
    );
    assert.deepEqual(world.refs(), []);
  };

  it("validates the name before it goes into a ref", () => {
    const w = world.writer();
    for (const name of [
      "",
      "a b",
      "../x",
      "a/b",
      "x.lock",
      ".x",
      "a:b",
      "-x",
      "x".repeat(97),
      "é",
      "a\nb",
    ])
      assert.equal(
        codeOf(() => w.refs.write("note", name, { n: 1 })),
        "bad-name",
        JSON.stringify(name),
      );
    assert.equal(
      codeOf(() => w.refs.read("other", "x")),
      "bad-kind",
    );
    assert.equal(
      codeOf(() => w.refs.read("note", 7)),
      "bad-name",
    );
    assert.deepEqual(world.refs(), []);
  });

  it("refuses a value its parser refuses", () => refuse({ n: "one" }, "bad-record"));

  it("refuses patch text wherever it sits", () => {
    const diff = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n";
    refuse({ n: 1, patch: diff }, "patch-text");
    refuse({ n: 1, patch: "anything" }, "patch-text");
    refuse({ n: 1, nested: { deeper: [diff] } }, "patch-text");
    refuse({ n: 1, note: `intro\n${diff}` }, "patch-text");
    refuse({ n: 1, note: "@@ -1,2 +1,2 @@" }, "patch-text");
    refuse({ n: 1, note: "GIT binary patch\nliteral 4" }, "patch-text");
    refuse({ n: 1, [diff]: 1 }, "patch-text");
  });

  it("keeps a reference and a digest", () => {
    const w = world.writer().refs;
    const ok = { n: 1, patch: null, patchRef: "artifact:123/p", patchDigest: "a".repeat(64) };
    assert.equal(w.write("note", "x", ok).won, true);
    assert.deepEqual(w.read("note", "x").value, ok);
    assert.equal(patchTextIn(ok), null);
  });

  it("bounds a record and a string in it", () => {
    refuse({ n: 1, big: "x".repeat(5000) }, "long-string");
    refuse(
      { n: 1, many: Array.from({ length: MAX_RECORD_BYTES / 8 }, (_, i) => i * 1000003) },
      "record-too-large",
    );
  });

  it("a damaged record is refused, never repaired or called missing", () => {
    const w = world.writer();
    const put = (envelope, { file = "record.json" } = {}) => {
      const dir = w.cwd;
      const blob = execBlob(
        dir,
        typeof envelope === "string" ? envelope : JSON.stringify(envelope),
      );
      const tree = treeOf(dir, [[file, blob]]);
      const commit = commitOf(dir, tree);
      pushRaw(dir, commit, world.refOf("note", "x"));
    };
    const good = { format: 1, kind: "note", name: "x", writtenMs: T0, value: { n: 1 } };
    for (const [label, envelope, options] of [
      ["not json", "{", {}],
      ["another name", { ...good, name: "y" }, {}],
      ["another kind", { ...good, kind: "other" }, {}],
      ["no format", { ...good, format: 2 }, {}],
      ["no value", { format: 1, kind: "note", name: "x", writtenMs: T0 }, {}],
      ["fails its parser", { ...good, value: { n: "1" } }, {}],
      ["patch text", { ...good, value: { n: 1, patch: "x" } }, {}],
      ["wrong file", good, { file: "other.json" }],
    ]) {
      world.git(["update-ref", "-d", world.refOf("note", "x")]);
      put(envelope, options);
      assert.equal(
        codeOf(() => w.refs.read("note", "x")),
        "record-damaged",
        label,
      );
      assert.deepEqual(w.refs.expire({ now: T0 + 1e12 }).damaged, [
        { kind: "note", name: "x", code: "record-damaged" },
      ]);
      assert.ok(world.tip("note", "x"), "never removed or repaired");
    }
  });
});

function execBlob(dir, content) {
  writeFileSync(join(dir, "blob.tmp"), content);
  return execFileSync("git", ["hash-object", "-w", "blob.tmp"], {
    cwd: dir,
    encoding: "utf8",
  }).trim();
}
function treeOf(dir, entries) {
  const index = join(dir, "tmp-index");
  const env = { ...process.env, GIT_INDEX_FILE: index };
  for (const [file, blob] of entries)
    execFileSync("git", ["update-index", "--add", "--cacheinfo", `100644,${blob},${file}`], {
      cwd: dir,
      env,
    });
  const tree = execFileSync("git", ["write-tree"], { cwd: dir, env, encoding: "utf8" }).trim();
  execFileSync("rm", ["-f", index]);
  return tree;
}
function commitOf(dir, tree) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  return execFileSync("git", ["commit-tree", tree, "-m", `raw ${Math.random()}`], {
    cwd: dir,
    env,
    encoding: "utf8",
  }).trim();
}
function pushRaw(dir, commit, ref) {
  execFileSync("git", ["push", "--quiet", "origin", `${commit}:${ref}`], { cwd: dir });
}

describe("list and expire", () => {
  it("lists records by kind", () => {
    const w = world.writer().refs;
    for (const name of ["b", "a", "c"]) w.write("note", name, { n: 1 });
    assert.deepEqual(w.list("note"), ["a", "b", "c"]);
  });

  it("removes what is past its life and keeps what is not", () => {
    const w = world.writer().refs;
    w.write("note", "old", { n: 1, until: T0 + 10 });
    w.write("note", "live", { n: 1, until: T0 + 1000 });
    w.write("note", "forever", { n: 1 });
    const report = w.expire({ now: T0 + 500 });
    assert.deepEqual(report.removed, [{ kind: "note", name: "old" }]);
    assert.equal(report.kept, 2);
    assert.deepEqual(w.list("note"), ["forever", "live"]);
  });

  it("keeps a record that was written again after expiry read it", () => {
    const rival = world.writer().refs;
    const w = world.writer({
      hooks: {
        before(args) {
          if (
            args[0] === "push" &&
            args.some((a) => a.endsWith(":")) === false &&
            args.at(-1).startsWith(":")
          ) {
            const seen = rival.read("note", "x");
            rival.write("note", "x", { n: 2, until: T0 + 1e9 }, { expectSha: seen.sha });
          }
          return null;
        },
      },
    });
    w.refs.write("note", "x", { n: 1, until: T0 });
    const report = w.refs.expire({ now: T0 + 5 });
    assert.deepEqual(report.removed, []);
    assert.equal(w.refs.read("note", "x").value.n, 2);
  });

  describe("a record whose delete or read fails does not stop the sweep", () => {
    const isDelete = (args, name) =>
      args[0] === "push" && args.at(-1) === `:${world.refOf("note", name)}`;
    const seed = () => {
      const plain = world.writer().refs;
      plain.write("note", "a", { n: 1, until: T0 });
      plain.write("note", "b", { n: 1, until: T0 });
      return plain;
    };

    it("a delete the server refuses is reported, and the later expired record still goes", () => {
      seed();
      const w = world.writer({
        hooks: {
          before: (args) =>
            isDelete(args, "a")
              ? {
                  status: 1,
                  stdout: `!\tabc:${world.refOf("note", "a")}\t[remote rejected] (reason)\n`,
                }
              : null,
        },
      });
      const report = w.refs.expire({ now: T0 + 5 });
      assert.deepEqual(report.removed, [{ kind: "note", name: "b" }]);
      assert.deepEqual(report.failed, [{ kind: "note", name: "a", code: "push-refused" }]);
      assert.deepEqual(report.damaged, []);
      assert.ok(world.tip("note", "a"), "the stuck record is left as it is");
      assert.equal(world.tip("note", "b"), null);
    });

    it("a delete whose outcome cannot be read back is reported as unconfirmed", () => {
      seed();
      let sent = false;
      const w = world.writer({
        hooks: {
          before(args) {
            if (isDelete(args, "a")) {
              sent = true;
              return { status: 128, stdout: "" };
            }
            if (sent && args[0] === "ls-remote" && args.at(-1) === world.refOf("note", "a"))
              return { status: 128, stdout: "" };
            return null;
          },
        },
      });
      const report = w.refs.expire({ now: T0 + 5 });
      assert.deepEqual(report.failed, [{ kind: "note", name: "a", code: "write-unconfirmed" }]);
      assert.deepEqual(report.removed, [{ kind: "note", name: "b" }]);
    });

    it("a record that cannot be fetched is reported as failed, not damaged, and the sweep goes on", () => {
      seed();
      const w = world.writer({
        hooks: {
          before: (args) =>
            args[0] === "ls-remote" && args.at(-1) === world.refOf("note", "a")
              ? { status: 128, stdout: "" }
              : null,
        },
      });
      const report = w.refs.expire({ now: T0 + 5 });
      assert.deepEqual(report.failed, [{ kind: "note", name: "a", code: "remote-unreadable" }]);
      assert.deepEqual(report.damaged, []);
      assert.deepEqual(report.removed, [{ kind: "note", name: "b" }]);
    });

    it("a failure that is not the store's own still throws", () => {
      seed();
      const w = world.writer({
        hooks: {
          before(args) {
            if (isDelete(args, "a")) throw new TypeError("bug");
            return null;
          },
        },
      });
      assert.throws(() => w.refs.expire({ now: T0 + 5 }), TypeError);
    });
  });

  it("a record over the size bound is damaged, not a failure", () => {
    const w = world.writer();
    const dir = w.cwd;
    const big = JSON.stringify({
      format: 1,
      kind: "note",
      name: "x",
      writtenMs: T0,
      value: { n: 1, pad: "x".repeat(MAX_RECORD_BYTES) },
    });
    pushRaw(
      dir,
      commitOf(dir, treeOf(dir, [["record.json", execBlob(dir, big)]])),
      world.refOf("note", "x"),
    );
    const report = w.refs.expire({ now: T0 + 1e12 });
    assert.deepEqual(report.damaged, [{ kind: "note", name: "x", code: "record-too-large" }]);
    assert.deepEqual(report.failed, []);
    assert.ok(world.tip("note", "x"));
  });

  it("an unreadable remote is an error, not an empty list", () => {
    const w = world.writer({ hooks: { before: () => ({ status: 128, stdout: "" }) } });
    assert.equal(
      codeOf(() => w.refs.list("note")),
      "remote-unreadable",
    );
    assert.equal(
      codeOf(() => w.refs.expire({ now: T0 })),
      "remote-unreadable",
    );
  });
});
