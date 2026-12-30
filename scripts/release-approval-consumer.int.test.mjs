// What a Consumer sees of the approval sets: nothing. `init`, `doctor` and
// `upgrade` run on a made-up kit that publishes a set, and on a repository
// that has taken one in.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { main } from "../cli/src/cli.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { openKitRepo, openKitTag } from "../cli/src/kit-tag.mjs";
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

/** A kit with two tags, each with a published set and one more Kit-owned file. */
function makeKit(root, set) {
  const kit = { root, repo: join(root, "kit") };
  writeSet(root, set, join(kit.repo, "release-approvals/7.1.0-beta.1"));
  const copy = (path) => ({ [path]: readFileSync(join(REPO, path)) });
  writeSet(
    root,
    {
      "kit-owned-paths.txt": "# manifest\n.github/agent-runtime/\n",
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

nodeTest("init, doctor and upgrade neither name nor write a set", { skip: SKIP }, async () => {
  const set = setOf(makeClone());
  const root = scratchFolder();
  const remoteUrl = makeKit(root, set);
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
  const named = () => Object.keys(contentsOf(consumer.repo)).filter((path) => NAMES.test(path));

  const flags = ["--flows", "pipeline", "--actors", "alice", "--verify", "npm test"];
  const first = await agentKit(
    ...["init", "--tag", FROM, ...flags, "--preset", "node", "--default-branch", "main", "--yes"],
  );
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
  for (const { text } of [first, checked, moved]) assert.doesNotMatch(text, NAMES);
});
