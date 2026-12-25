// Contract for the implement workflow in a private repository: there, unlike in
// a public one, the job token reads nothing its job does not name. Each job names
// every scope its commands read, and a command this file does not know fails.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, it } from "node:test";
import { chooseBranch } from "../.github/agent-runtime/implement-branch.mjs";
import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";

const ROOT = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(ROOT, path), "utf8");
const TEXT = read(".github/workflows/agent-implement-reusable.yml");
const { jobs } = parseYamlSubset(TEXT);

/** What each command reads or writes on the job token. */
const COMMANDS = {
  "agent-command.mjs check-grant": { contents: "read", issues: "read" },
  "implement-branch.mjs": { contents: "read", issues: "read", "pull-requests": "read" },
  "implement-branch.mjs recover": {},
  "implement-publish.mjs open-pr": { contents: "read", issues: "write", "pull-requests": "write" },
  "implement-publish.mjs push": { contents: "write", issues: "read" },
  "plan-freshness.mjs": {},
  "review-response.mjs release-ci": { actions: "write" },
  "sweep.mjs build-check": {},
  "sweep.mjs build-plan": { issues: "read" },
  // On the App's token, which the Factory requires.
  "sweep.mjs build-pr": {},
  "sweep.mjs stage-limits": { issues: "read" },
};

const SCOPE_OF = { git: "contents", issues: "issues", pulls: "pull-requests", actions: "actions" };

const jobText = (id) => {
  const from = TEXT.indexOf(`\n  ${id}:\n`);
  assert.notEqual(from, -1, id);
  const next = TEXT.slice(from + 1).search(/\n {2}[a-z][a-z-]*:\n/);
  return next === -1 ? TEXT.slice(from) : TEXT.slice(from, from + 1 + next);
};
const code = (id) => jobText(id).replace(/^\s*#.*$/gm, "");

const commandsOf = (id) =>
  [...code(id).matchAll(/\bnode \S*?([a-z-]+\.mjs)(?: ([a-z][a-z-]*))?/g)].map(([, file, sub]) =>
    sub ? `${file} ${sub}` : file,
  );

const missing = (id, scopes) =>
  Object.entries(scopes)
    .filter(([scope, level]) => ![level, "write"].includes(jobs[id].permissions?.[scope]))
    .map(([scope, level]) => `${scope}: ${level}`);

describe("the implement workflow's permissions in a private repository", () => {
  it("knows every command, and names none that is gone", () => {
    const used = new Set(Object.keys(jobs).flatMap(commandsOf));
    assert.deepEqual([...used].toSorted(), Object.keys(COMMANDS).toSorted());
  });

  for (const id of Object.keys(jobs)) {
    it(`${id}: may read what its commands read`, () => {
      for (const command of commandsOf(id)) {
        assert.deepEqual(missing(id, COMMANDS[command]), [], command);
      }
    });

    it(`${id}: may read what its shell steps ask GitHub for`, () => {
      const own = code(id);
      const kinds = [...own.matchAll(/repos\/\$GITHUB_REPOSITORY\/([a-z-]+)/g)].map(([, k]) => k);
      if (/\bgh issue view\b/.test(own)) kinds.push("issues");
      for (const kind of kinds) {
        assert.ok(SCOPE_OF[kind], `no scope is known for ${kind}`);
        assert.deepEqual(missing(id, { [SCOPE_OF[kind]]: "read" }), [], kind);
      }
    });
  }

  it("the branch name's own reads are the ones listed", () => {
    const seen = new Set();
    const sha = "a".repeat(40);
    const answer = (path) => {
      const kind = /^repos\/o\/r\/([a-z-]+)/.exec(path)?.[1];
      seen.add(SCOPE_OF[kind] ?? kind);
      return kind === "issues" ? { title: "Add it", labels: [] } : [];
    };
    chooseBranch({
      env: { ISSUE: "7", BASE_SHA: sha, BASE_BRANCH: "main", GITHUB_REPOSITORY: "o/r" },
      api: answer,
      apiAll: answer,
    });
    assert.deepEqual(
      [...seen].toSorted(),
      Object.keys(COMMANDS["implement-branch.mjs"]).toSorted(),
    );
  });

  it("the push reads the issue's comments on the job token, not on the App's", () => {
    const step = code("publish").split("- name: Validate the bundle and push the branch")[1];
    assert.match(step, /^ {10}JOB_TOKEN: \$\{\{ github\.token \}\}$/m);
  });
});

describe("the GitHub CLI a runner has", () => {
  // The scripts that call `gh api --slurp`, which came with 2.48.0.
  const NEEDS = /\b(implement-branch|review-threads|review-response|resolve-conflicts)\.mjs\b/;
  for (const flow of [
    "agent-implement",
    "agent-review",
    "agent-review-response",
    "agent-resolve-conflicts",
  ]) {
    it(`${flow}: is checked before the first script that needs a recent one`, () => {
      const text = read(`.github/workflows/${flow}-reusable.yml`);
      const check = text.indexOf("- name: Check the GitHub CLI\n");
      assert.ok(check > 0);
      assert.ok(check < text.search(NEEDS));
    });
  }

  it("stops an old one with what to do, and passes a recent one", () => {
    const { run } = jobs.prepare.steps.find((s) => s.name === "Check the GitHub CLI");
    const bin = mkdtempSync(join(tmpdir(), "gh-check-"));
    try {
      const check = (help) => {
        writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '${help}'\n`, { mode: 0o755 });
        const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };
        return spawnSync("bash", ["-c", run], { encoding: "utf8", env });
      };
      const old = check("--paginate");
      assert.equal(old.status, 1);
      assert.match(old.stdout, /needs the GitHub CLI \(gh\) 2\.48\.0 or later/);
      assert.equal(check("--paginate --slurp").status, 0);
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});
