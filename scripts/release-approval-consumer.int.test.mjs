// What a Consumer sees of the approval sets, of the workflow that reads one
// and of the check that compares one: nothing. `init`, `doctor` and `upgrade`
// run on a made-up kit that publishes a set, on a repository that has taken
// one in, and on one that has added the check itself.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { main } from "../cli/src/cli.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { openKitRepo, openKitTag } from "../cli/src/kit-tag.mjs";
import { pageCaller } from "./release-approval-compare-fixtures.mjs";
import {
  SKIP,
  contentsOf,
  git,
  makeClone,
  scratchFolder,
  setOf,
  writeSet,
} from "./release-approval-fixtures.mjs";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const FROM = "v1.0.0-alpha.41";
const TO = "v1.0.0-alpha.42";
const TAKEN_IN = ".github/agent-kit/approved-release";
const NAMES = /release-approval|approved-release/;
const WORKFLOW = ".github/workflows/security-confidential-reusable.yml";
const CHECK = ".github/workflows/release-approval-check-reusable.yml";
const READS =
  /security-confidential|package-check|package_checked|before the audit|after the audit/;

/** A kit with two tags, each with a published set and one more Kit-owned file. */
function makeKit(root, set, workflows = [WORKFLOW, CHECK]) {
  const kit = { root, repo: join(root, "kit") };
  writeSet(root, set, join(kit.repo, "release-approvals/7.1.0-beta.1"));
  const copy = (path) => ({ [path]: readFileSync(join(REPO, path)) });
  writeSet(
    root,
    {
      "kit-owned-paths.txt": "# manifest\n.github/agent-runtime/\n",
      ...Object.assign({}, ...workflows.map(copy)),
      ...copy("examples/plan-implement-review-caller.yml"),
      ...copy("examples/security-audit-caller.yml"),
      ...copy("examples/threat-pack/threat-model.md"),
      ...copy("examples/threat-pack/findings-ledger.md"),
      ...copy("examples/setup-presets/node.sh"),
    },
    kit.repo,
  );
  git(kit, "init", "-q");
  for (const tag of [FROM, TO]) {
    writeSet(
      root,
      { ".github/agent-runtime/hook.mjs": `export const tag = "${tag}";\n` },
      kit.repo,
    );
    git(kit, "add", "-A");
    git(kit, "commit", "-q", "-m", tag);
    git(kit, "tag", "-a", "-m", tag, tag);
  }
  return pathToFileURL(kit.repo).href;
}

/** A Consumer's repository, and the CLI run in it against the made-up kit. */
function makeConsumer(root, remoteUrl) {
  const consumer = { root, repo: join(root, "consumer") };
  mkdirSync(consumer.repo);
  git(consumer, "init", "-q");
  writeSet(root, { "README.md": "app\n" }, consumer.repo);
  const commit = () => {
    git(consumer, "add", "-A");
    git(consumer, "commit", "-q", "-m", "made up");
  };
  commit();
  const agentKit = async (...argv) => {
    const out = [];
    const code = await main(argv, {
      cwd: consumer.repo,
      stdout: (text) => out.push(text),
      stderr: (text) => out.push(text),
      runner: (command, ...rest) =>
        command === "git"
          ? systemRunner(command, ...rest)
          : { status: 1, stdout: "", stderr: "", missing: true },
      openRepo: (options) => openKitRepo({ ...options, remoteUrl }),
      openTag: (options) => openKitTag({ ...options, remoteUrl }),
    });
    return { code, text: out.join("\n") };
  };
  return { consumer, commit, agentKit };
}

const FLAGS = ["--flows", "pipeline", "--actors", "alice", "--verify", "npm test"];
const INIT = [
  ...["init", "--tag", FROM, ...FLAGS, "--preset", "node", "--default-branch", "main", "--yes"],
];

nodeTest("init, doctor and upgrade neither name nor write a set", { skip: SKIP }, async () => {
  const set = setOf(makeClone());
  const root = scratchFolder();
  const remoteUrl = makeKit(root, set);
  const { consumer, commit, agentKit } = makeConsumer(root, remoteUrl);
  const named = () => Object.keys(contentsOf(consumer.repo)).filter((path) => NAMES.test(path));

  const first = await agentKit(...INIT);
  assert.equal(first.code, 0, first.text);
  assert.ok(readdirSync(join(consumer.repo, ".github")).includes("agent-runtime"));
  assert.deepEqual(named(), []);
  commit();

  const taken = writeSet(root, set, join(consumer.repo, TAKEN_IN));
  commit();
  const before = contentsOf(taken);
  const checked = await agentKit("doctor", "--ci");
  assert.match(checked.text, /PASS {2}Kit-owned paths match the pinned tag/);
  const moved = await agentKit("upgrade", "--tag", TO, "--yes");
  assert.equal(moved.code, 0, moved.text);
  const hook = readFileSync(join(consumer.repo, ".github/agent-runtime/hook.mjs"), "utf8");
  assert.ok(hook.includes(TO));
  assert.deepEqual(contentsOf(taken), before);
  assert.deepEqual(
    named().sort(),
    Object.keys(before)
      .map((path) => `${TAKEN_IN}/${path}`)
      .sort(),
  );
  for (const { text } of [first, checked, moved]) {
    assert.doesNotMatch(text, NAMES);
    assert.doesNotMatch(text, READS);
  }
  for (const path of Object.keys(contentsOf(consumer.repo))) {
    if (path.startsWith(`${TAKEN_IN}/`) || path.startsWith(".git/")) continue;
    assert.doesNotMatch(path, READS);
    assert.doesNotMatch(readFileSync(join(consumer.repo, path), "utf8"), READS, path);
  }
});

nodeTest("the three print the same with a kit that lacks the check", { skip: SKIP }, async () => {
  const set = setOf(makeClone());
  const printed = [];
  for (const workflows of [[WORKFLOW], [WORKFLOW, CHECK]]) {
    const root = scratchFolder();
    const { commit, agentKit } = makeConsumer(root, makeKit(root, set, workflows));
    const runs = [await agentKit(...INIT)];
    commit();
    runs.push(await agentKit("doctor", "--ci"), await agentKit("upgrade", "--tag", TO, "--yes"));
    printed.push(runs.map(({ code, text }) => ({ code, text: text.replaceAll(root, "<root>") })));
  }
  assert.ok(printed[0].every(({ text }) => text.length > 100));
  assert.deepEqual(printed[1], printed[0]);
});

nodeTest("upgrade moves the tag of a check that was added by hand", { skip: SKIP }, async () => {
  const root = scratchFolder();
  const remoteUrl = makeKit(root, setOf(makeClone()));
  const { consumer, commit, agentKit } = makeConsumer(root, remoteUrl);
  assert.equal((await agentKit(...INIT)).code, 0);
  commit();
  const plain = await agentKit("doctor", "--ci");
  const path = ".github/workflows/approval-check.yml";
  writeSet(root, { [path]: pageCaller(FROM) }, consumer.repo);
  commit();
  const held = await agentKit("doctor", "--ci");
  const complaints = ({ text: lines }) => lines.split("\n").filter((l) => /^(?:FAIL|WARN)/.test(l));
  assert.deepEqual(complaints(held), complaints(plain));
  assert.equal(held.code, plain.code);
  const moved = await agentKit("upgrade", "--tag", TO, "--yes");
  assert.equal(moved.code, 0, moved.text);
  assert.equal(readFileSync(join(consumer.repo, path), "utf8"), pageCaller(TO));
  assert.deepEqual(complaints(await agentKit("doctor", "--ci")), complaints(plain));
});

nodeTest(
  "no example, Factory Caller or Kit-owned path names the two workflows or the set they read",
  () => {
    const files = execFileSync("git", ["ls-files", "-z"], { cwd: REPO, encoding: "utf8" })
      .split("\0")
      .filter((path) => /^(?:examples|\.github)\/|^kit-owned-paths\.txt$/.test(path));
    assert.ok(files.some((path) => path.startsWith("examples/factory/")));
    const named = files.filter((path) => {
      const text = readFileSync(join(REPO, path), "utf8");
      return /security-confidential|approved-release|release-approval-check/.test(text);
    });
    // The bundle holds the run reader, which names the workflow to compare a run with it, and
    // the reader of the approval at a commit.
    const bundle = ".github/agent-factory/sweep.mjs";
    assert.deepEqual(named, [bundle, CHECK, WORKFLOW]);
    const lines = readFileSync(join(REPO, bundle), "utf8")
      .split("\n")
      .filter((l) => /security-confidential|approved-release|release-approval-check/.test(l));
    assert.deepEqual(lines, [
      "const TRUSTED_APPROVAL_DIRECTORY = `${TRUSTED_FOLDER}/approved-release`;",
      "const SECURITY_REUSABLE = `${KIT_WORKFLOWS}/security-confidential-reusable.yml`;",
    ]);
  },
);
