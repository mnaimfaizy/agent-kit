// Contract for `agent-kit upgrade` on a checkout that has the Factory (spec #500, #520):
// it replaces the bundle and moves the Callers' pins (the `uses:` pins and the CLI pin),
// prints the blueprint diff and runs the file checks; it never touches the config, the
// risk rules, the ruleset JSON, `CODEOWNERS`, the control issue, the App or the secrets.
// git runs for real against local repositories; no `gh` call is made, and a test fails if
// one is.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { main } from "../cli/src/cli.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { rewriteCliPins } from "../cli/src/factory/upgrade/index.mjs";
import { openKitRepo } from "../cli/src/kit-tag.mjs";
import {
  BAD_TAG,
  callerText,
  KIT,
  makeConsumer,
  makeKit,
  OLD_TAG,
  ROOT,
  TAG,
} from "./fixtures/doctor/factory-harness.mjs";

let tmp;
let kitUrl;
const openRepo = (opts) => openKitRepo({ ...opts, remoteUrl: kitUrl });

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-factory-upgrade-"));
  kitUrl = makeKit(tmp);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** What the Consumer owns: each file's bytes must be the same after an upgrade. */
const MINE = {
  ".github/factory/config.json":
    '{ "plan_approval": "none", "budget": { "daily_tokens": 9000000 } }\n',
  // The blueprint's rules and one of the Consumer's own: still valid, and still the Consumer's.
  ".github/factory/risk-rules.json": `${JSON.stringify({
    rules: [
      ...JSON.parse(readFileSync(join(ROOT, "examples/factory/risk-rules.json"), "utf8")).rules,
      { id: "mine", tier: "medium", when: { paths: ["src/**"] } },
    ],
  })}\n`,
  ".github/factory/ruleset.json": '{ "name": "mine" }\n',
  ".github/CODEOWNERS": "/.github/workflows/ @me\n",
  CODEOWNERS: "* @me\n",
  "src/app.mjs": "export const mine = 1;\n",
};

/** upgrade through `main`, over a runner that records every command and refuses `gh`. */
async function upgrade(dir, args = ["--tag", TAG, "--yes"]) {
  const out = [];
  const commands = [];
  const runner = (cmd, argv, opts) => {
    commands.push(cmd);
    assert.notEqual(cmd, "gh", "upgrade writes local files only: it makes no gh call");
    return systemRunner(cmd, argv, opts);
  };
  const code = await main(["upgrade", ...args], {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    runner,
    openRepo,
  });
  return { code, text: out.join("\n"), commands };
}
const read = (dir, p) => readFileSync(join(dir, p), "utf8");
const old = (over = {}) =>
  makeConsumer(tmp, { tag: OLD_TAG, bundle: "// bundle v1\n", files: { ...MINE, ...over } });

describe("upgrade replaces the bundle and the Callers' pins", () => {
  let dir;
  let res;
  before(async () => {
    dir = old();
    res = await upgrade(dir);
  });

  it("exits 0 and says it is done", () => {
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /Result: done\./);
  });

  it("replaces the bundle with the new tag's", () => {
    assert.equal(read(dir, ".github/agent-factory/sweep.mjs"), "// bundle v2\n");
    assert.match(res.text, /\.github\/agent-factory\/ \(1 file\)/);
  });

  it("moves every uses: pin and every CLI pin of every Factory Caller to the new tag", () => {
    for (const name of ["dispatcher", "plan", "build", "review", "qa", "security", "merge"]) {
      const text = read(dir, `.github/workflows/factory-${name}.yml`);
      assert.equal(text, callerText(name, TAG), `factory-${name}.yml is the tag's Caller, pinned`);
      assert.doesNotMatch(text, new RegExp(OLD_TAG.replaceAll(".", "\\.")));
    }
    assert.match(res.text, /Rewrite the CLI pins of the Factory Callers to @1\.0\.0-beta\.15:/);
    assert.match(res.text, /\.github\/workflows\/factory-qa\.yml \(1 pin\)/);
  });

  it("prints the blueprint diff and says the blueprint is the Consumer's", () => {
    assert.match(res.text, /examples\/ changed between v1\.0\.0-beta\.14 and v1\.0\.0-beta\.15/);
    assert.match(res.text, /examples\/factory\/note\.txt/);
    assert.match(res.text, /-old note/);
    assert.match(res.text, /\+new note/);
    assert.match(res.text, /The Factory blueprint .* is yours/);
  });

  it("runs the file checks, the Factory's among them, and they pass", () => {
    assert.match(res.text, /PASS {2}uses: pins agree/);
    for (const title of [
      "Factory config is valid",
      "Per-Stage token caps fit the Daily cap",
      "Auto-merge tiers exclude high",
      "Risk rules make every Guarded path high",
      "Factory Callers are present and pinned",
    ]) {
      assert.match(res.text, new RegExp(`(PASS|FAIL) {2}${title}`), title);
    }
  });

  it("leaves the config, the risk rules, the ruleset JSON, CODEOWNERS and the code as they were", () => {
    for (const [path, text] of Object.entries(MINE)) assert.equal(read(dir, path), text, path);
  });

  it("touches no GitHub: it ran git and no gh, so the control issue, App and secrets are as they were", () => {
    assert.ok(res.commands.length > 0);
    assert.ok(
      res.commands.every((c) => c === "git"),
      [...new Set(res.commands)].join(),
    );
  });
});

describe("upgrade and the Consumer's own files", () => {
  it("fails on a bad config after the upgrade, and still leaves the config as the Consumer wrote it", async () => {
    const dir = old({ ".github/factory/config.json": '{ "plan_approval": "sometimes" }\n' });
    const res = await upgrade(dir);
    assert.equal(res.code, 1);
    assert.match(res.text, /FAIL {2}Factory config is valid/);
    assert.match(res.text, /plan_approval is "sometimes"/);
    assert.equal(read(dir, ".github/factory/config.json"), '{ "plan_approval": "sometimes" }\n');
  });

  it("refuses a tag whose kit-owned-paths.txt lists the Consumer's config, and changes nothing", async () => {
    const dir = old();
    const before = Object.fromEntries(
      [
        ...Object.keys(MINE),
        ".github/agent-factory/sweep.mjs",
        ".github/workflows/factory-plan.yml",
      ].map((p) => [p, read(dir, p)]),
    );
    const res = await upgrade(dir, ["--tag", BAD_TAG, "--yes", "--from", OLD_TAG]);
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /\.github\/factory\//);
    for (const [path, text] of Object.entries(before)) assert.equal(read(dir, path), text, path);
  });

  it("moves a Caller's CLI pin even when its uses: pins already name the tag", async () => {
    const stale = callerText("qa", TAG).replace(
      `agent-kit@${TAG.slice(1)}`,
      "agent-kit@1.0.0-beta.14",
    );
    const dir = makeConsumer(tmp, {
      files: { ...MINE, ".github/workflows/factory-qa.yml": stale },
    });
    const res = await upgrade(dir);
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, ".github/workflows/factory-qa.yml"), callerText("qa", TAG));
    assert.match(res.text, /The uses: pins already name v1\.0\.0-beta\.15/);
    assert.match(res.text, /factory-qa\.yml \(1 pin\)/);
  });

  it("changes no other byte of a Caller than its two kinds of pin", async () => {
    const dir = old();
    const before = read(dir, ".github/workflows/factory-build.yml");
    await upgrade(dir);
    const after = read(dir, ".github/workflows/factory-build.yml");
    const lines = (s) => s.split("\n");
    const changed = lines(before).flatMap((l, i) => (l === lines(after)[i] ? [] : [l]));
    assert.ok(changed.length >= 1);
    assert.ok(
      changed.every((l) => /agent-kit[/@]/.test(l)),
      changed.join("\n"),
    );
    assert.equal(lines(before).length, lines(after).length);
  });
});

describe("a checkout with no Factory", () => {
  it("is upgraded as before: no Factory line, no CLI pin line, no Factory check", async () => {
    const dir = makeConsumer(tmp, {
      tag: OLD_TAG,
      base: {
        ".github/workflows/caller.yml": callerText("plan", OLD_TAG),
        ".github/agent-factory/sweep.mjs": "// bundle v1\n",
      },
    });
    // The bundle is a Kit-owned path every Consumer has: it is not a Factory. No config, no factory-* Caller.
    const res = await upgrade(dir);
    assert.doesNotMatch(
      res.text,
      /Rewrite the CLI pins|The Factory blueprint|Factory config|Factory Callers/,
    );
  });
});

describe("rewriteCliPins", () => {
  it("moves only the version, keeps the line endings, and leaves a pin that already matches", () => {
    const text =
      'run: |\r\n  npm i "@mnaimfaizy/agent-kit@1.0.0-beta.14" x\r\n  npm i @mnaimfaizy/agent-kit@1.0.0-beta.15\r\n';
    const { text: next, count } = rewriteCliPins(text, "1.0.0-beta.15");
    assert.equal(count, 1);
    assert.equal(next, text.replace("beta.14", "beta.15"));
    assert.equal(rewriteCliPins("agent-kit@1.0.0", "1.0.0").count, 0);
    assert.equal(rewriteCliPins("@other/agent-kit@1.0.0", "2.0.0").count, 0);
    assert.equal(KIT, "mnaimfaizy/agent-kit");
  });
});
