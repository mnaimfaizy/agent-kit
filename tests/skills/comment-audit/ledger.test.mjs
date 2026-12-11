// Contract for the ledger commands: what `add` records, and what `prune` drops.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, it } from "node:test";

import { fingerprint } from "../../../skills/comment-audit/detect.mjs";
import { makeRepo } from "./make-repo.mjs";

const CONFIG = "ledger: kept.json\nrules:\n  references:\n    severity: fail\n";
const SOURCE = "const a = 1;\n// Required by #9.\nconst b = 2;\n";
const entries = (repo, path = "kept.json") => JSON.parse(repo.read(path)).entries;
const repoWith = (files = {}) =>
  makeRepo({ "comment-audit.config.yml": CONFIG, "src/a.mjs": SOURCE, ...files });
const add = (repo, at, ...more) => repo.run("ledger.mjs", "add", at, "--reason", "Law.", ...more);

describe("add", () => {
  it("records path, fingerprint, reason, who and when", () => {
    const repo = repoWith();
    const { code, output } = add(repo, "src/a.mjs:2");
    assert.equal(code, 0, output);
    const [entry] = entries(repo);
    assert.match(entry.at, /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(entry, {
      path: "src/a.mjs",
      fingerprint: fingerprint("Required by #9."),
      reason: "Law.",
      by: "Test Person",
      at: entry.at,
    });
  });

  it("takes the name from --by", () => {
    const repo = repoWith();
    add(repo, "src/a.mjs:2", "--by", "Sam");
    assert.equal(entries(repo)[0].by, "Sam");
  });

  it("silences the gate for that comment", () => {
    const repo = repoWith();
    assert.equal(repo.run("gate.mjs", "--staged").code, 1);
    add(repo, "src/a.mjs:2");
    repo.git("add", "kept.json");
    const { code, output } = repo.run("gate.mjs", "--staged");
    assert.equal(code, 0, output);
  });

  it("keeps matching after the comment moves within its file", () => {
    const repo = repoWith();
    add(repo, "src/a.mjs:2");
    repo.git("add", "kept.json");
    repo.write(
      "src/a.mjs",
      "const a = 1;\nconst b = 2;\nfunction f() {\n  //   Required by #9.\n}\n",
    );
    const gate = repo.run("gate.mjs", "--staged");
    assert.equal(gate.code, 0, gate.output);
    repo.run("ledger.mjs", "prune");
    assert.equal(entries(repo).length, 1);
  });

  it("replaces the entry of a comment it already holds", () => {
    const repo = repoWith();
    add(repo, "src/a.mjs:2");
    repo.run("ledger.mjs", "add", "src/a.mjs:2", "--reason", "Still law.");
    assert.deepEqual(
      entries(repo).map((entry) => entry.reason),
      ["Still law."],
    );
  });

  it("keeps entries written without a name or date", () => {
    const old = { path: "src/b.mjs", fingerprint: "0".repeat(16), reason: "old" };
    const repo = repoWith({ "kept.json": JSON.stringify({ entries: [old] }) });
    add(repo, "src/a.mjs:2");
    assert.deepEqual(entries(repo)[0], old);
    assert.equal(entries(repo).length, 2);
  });

  it("writes comment-audit.ledger.json when the config names no ledger", () => {
    const repo = makeRepo({ "src/a.mjs": SOURCE });
    const { code, output } = add(repo, "src/a.mjs:2");
    assert.equal(code, 0, output);
    assert.equal(entries(repo, "comment-audit.ledger.json").length, 1);
  });

  it("exits 2, writing nothing, when it cannot tell what to keep", () => {
    const repo = repoWith();
    for (const args of [
      ["add", "src/a.mjs:1", "--reason", "x"],
      ["add", "src/gone.mjs:1", "--reason", "x"],
      ["add", "src/a.mjs", "--reason", "x"],
      ["add", "src/a.mjs:2"],
      ["forget"],
    ]) {
      const { code, output } = repo.run("ledger.mjs", ...args);
      assert.equal(code, 2, `${args.join(" ")}: ${output}`);
    }
    assert.equal(existsSync(join(repo.dir, "kept.json")), false);
  });

  it("refuses a ledger outside the repository", () => {
    const repo = makeRepo({ "comment-audit.config.yml": "ledger: ../out.json\n", "a.mjs": SOURCE });
    const { code, output } = add(repo, "a.mjs:2");
    assert.equal(code, 2, output);
    assert.match(output, /outside the repository/);
  });

  it("reads a ledger path written with ./ the way the gate does", () => {
    const repo = repoWith({
      "comment-audit.config.yml": CONFIG.replace("kept.json", "./kept.json"),
    });
    add(repo, "src/a.mjs:2");
    repo.git("add", "kept.json");
    const { code, output } = repo.run("gate.mjs", "--staged");
    assert.equal(code, 0, output);
  });

  it("stores the path git knows, however it was typed", () => {
    for (const typed of ["./src/a.mjs", "src/../src/a.mjs", "src//a.mjs"]) {
      const repo = repoWith();
      const { code, output } = add(repo, `${typed}:2`);
      assert.equal(code, 0, `${typed}: ${output}`);
      assert.equal(entries(repo)[0].path, "src/a.mjs");
    }
  });

  it("refuses a file the gate would never match", () => {
    const repo = repoWith();
    writeFileSync(join(repo.dir, "..", `${basename(repo.dir)}.mjs`), SOURCE);
    for (const typed of ["SRC/A.mjs", `../${basename(repo.dir)}.mjs`]) {
      const { code, output } = add(repo, `${typed}:2`);
      assert.equal(code, 2, `${typed}: ${output}`);
    }
    rmSync(join(repo.dir, "..", `${basename(repo.dir)}.mjs`));
  });

  it("takes a new file that is not staged yet", () => {
    const repo = repoWith();
    writeFileSync(join(repo.dir, "new.mjs"), SOURCE);
    assert.equal(add(repo, "new.mjs:2").code, 0);
  });

  it("refuses an absolute ledger path", () => {
    const repo = repoWith({ "comment-audit.config.yml": "ledger: /tmp/kept.json\n" });
    const { code, output } = add(repo, "src/a.mjs:2");
    assert.equal(code, 2, output);
    assert.match(output, /outside the repository|inside the repository/);
  });

  it("does not write through a folder that links out of the repository", () => {
    const outside = mkdtempSync(join(tmpdir(), "comment-audit-out-"));
    const repo = repoWith({ "comment-audit.config.yml": "ledger: link/kept.json\n" });
    symlinkSync(outside, join(repo.dir, "link"), "junction");
    const { code, output } = add(repo, "src/a.mjs:2");
    assert.equal(code, 2, output);
    assert.equal(existsSync(join(outside, "kept.json")), false);
    rmSync(outside, { recursive: true, force: true });
  });

  it("does not overwrite a ledger it cannot read", () => {
    const repo = repoWith({ "kept.json": "{" });
    assert.equal(add(repo, "src/a.mjs:2").code, 2);
    assert.equal(repo.read("kept.json"), "{");
  });
});

describe("prune", () => {
  const stale = { path: "src/a.mjs", fingerprint: "0".repeat(16), reason: "edited since" };
  const kept = { path: "src/a.mjs", fingerprint: fingerprint("Required by #9."), reason: "Law." };

  it("drops entries whose comment is no longer in its file", () => {
    const gone = { ...kept, path: "src/gone.mjs" };
    const repo = repoWith({ "kept.json": JSON.stringify({ entries: [stale, kept, gone] }) });
    const { code, output } = repo.run("ledger.mjs", "prune");
    assert.equal(code, 0, output);
    assert.deepEqual(entries(repo), [kept]);
    assert.match(output, /src\/gone\.mjs/);
    assert.match(output, /dropped 2, kept 1/);
  });

  it("drops the entry of a deleted file", () => {
    const repo = repoWith({ "kept.json": JSON.stringify({ entries: [kept] }) });
    rmSync(join(repo.dir, "src/a.mjs"));
    repo.run("ledger.mjs", "prune");
    assert.deepEqual(entries(repo), []);
  });

  it("leaves the file as it is when nothing is stale", () => {
    const text = JSON.stringify({ entries: [kept] });
    const repo = repoWith({ "kept.json": text });
    const { code, output } = repo.run("ledger.mjs", "prune");
    assert.equal(code, 0, output);
    assert.equal(repo.read("kept.json"), text);
  });

  it("creates no ledger when there is none", () => {
    const repo = repoWith();
    assert.equal(repo.run("ledger.mjs", "prune").code, 0);
    assert.equal(existsSync(join(repo.dir, "kept.json")), false);
  });
});
