// The approved snapshot region, run under bash in a fixture repository with a
// candidate the builder made: it installs with the real verifier, a stand-in
// for `launch` reads a dummy credential only after it exits 0, and a changed
// verifier file, manifest.json or cli.tgz each stop it first.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import { baseFiles, expectBuild, makeRepo } from "./candidate-manifest-fixtures.mjs";
import {
  CANDIDATE,
  INVENTORY,
  RESOLVER_FILES,
  ROOT,
  VERIFIER_FILES,
  commit,
  git,
  read,
  runResolver,
  scratch,
  sha256,
  snapshotArgs,
  write,
  writeAdmission,
} from "./cli-resolver-fixtures.mjs";
import { SKIP, dummyCredential } from "./verify-cli-package-fixtures.mjs";

const WORKFLOW = ".github/workflows/plan-reusable.yml";
const PLAN = `on:
  workflow_call:
jobs:
  plan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@0000000000000000000000000000000000000000
      - name: Install the CLI
        id: cli
        env:
          TRUSTED_SHA: \${{ github.sha }}
        shell: bash
        run: |
          set -euo pipefail
          prefix="$RUNNER_TEMP/agent-kit-cli"
          # generated:cli-resolver:plan-cli
          echo "replaced by the resolver"
          # /generated:cli-resolver:plan-cli
          echo "bin=$prefix/bin/fixture" >> "$GITHUB_OUTPUT"
`;
const MARKED =
  /# generated:cli-resolver:plan-cli\n([\s\S]*?) *# \/generated:cli-resolver:plan-cli\n/;

/**
 * The fixture's history: the verifier's commit, the candidate on top of it,
 * built with the builder, then the commit that adds the snapshot folder.
 */
function fixture(t) {
  const root = scratch(t, "cli-resolver-install-");
  const files = baseFiles();
  for (const path of RESOLVER_FILES) files[path] = readFileSync(join(ROOT, path), "utf8");
  files[WORKFLOW] = PLAN;
  files[INVENTORY] = `${JSON.stringify({
    sites: [
      {
        key: { file: WORKFLOW, job: "plan", step: "cli" },
        forms: [{ form: "registry-pin", matches: 1, resolver: "plan-cli" }],
      },
    ],
    notSites: [],
  })}\n`;
  const repo = makeRepo(root, files);
  const home = { home: join(root, "home") };
  const verifier = git(repo, ["rev-parse", "HEAD"], home).trim();
  write(repo, "cli/src/a.mjs", "export const a = 2;\n");
  const candidate = commit(root, repo, "candidate");
  const { out } = expectBuild(root, repo);
  const manifest = readFileSync(join(out, "candidate-manifest.json"));
  assert.equal(JSON.parse(manifest).subject.repository.commit, candidate);
  const archive = readdirSync(out).find((n) => n.endsWith(".tgz"));
  write(repo, `${CANDIDATE}/manifest.json`, manifest);
  writeFileSync(join(repo, CANDIDATE, "cli.tgz"), readFileSync(join(out, archive)));
  for (const path of VERIFIER_FILES) write(repo, `${CANDIDATE}/verifier/${path}`, read(repo, path));
  const snapshot = commit(root, repo, "snapshot");
  const admission = writeAdmission(root, {
    manifest_sha256: sha256(manifest),
    verifier_commit: verifier,
  });
  const run = runResolver(repo, snapshotArgs("generate", admission));
  assert.equal(run.status, 0, run.stderr);
  const region = MARKED.exec(read(repo, WORKFLOW))[1];
  return { root, repo, home, verifier, snapshot, manifest, region };
}

/**
 * The step's script around the region, then a stand-in for `launch` that
 * reads the credential, in one shell as the job runs them: the second starts
 * only when the first exits 0.
 */
function runJob(ctx, trusted) {
  const temp = join(ctx.root, `runner-${readdirSync(ctx.root).length}`);
  mkdirSync(temp, { mode: 0o755 });
  chmodSync(temp, 0o755);
  const credential = join(ctx.root, "credential");
  const secret = dummyCredential();
  writeFileSync(credential, secret);
  const step = `set -euo pipefail\nprefix="$RUNNER_TEMP/agent-kit-cli"\n${ctx.region}echo "bin=$prefix/bin/fixture" >> "$GITHUB_OUTPUT"\n`;
  const launch =
    'cat "$CREDENTIAL" > "$RUNNER_TEMP/launched"\n"$(grep ^bin= "$GITHUB_OUTPUT" | cut -d= -f2)"\n';
  writeFileSync(join(temp, "step.sh"), step);
  writeFileSync(join(temp, "launch.sh"), launch);
  const run = spawnSync(
    "bash",
    ["-c", 'bash "$RUNNER_TEMP/step.sh" && bash "$RUNNER_TEMP/launch.sh"'],
    {
      cwd: ctx.repo,
      env: {
        PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
        HOME: join(ctx.root, "home"),
        RUNNER_TEMP: temp,
        GITHUB_OUTPUT: join(temp, "output"),
        TRUSTED_SHA: trusted,
        CREDENTIAL: credential,
      },
      encoding: "utf8",
    },
  );
  const launched = join(temp, "launched");
  return {
    ...run,
    temp,
    secret,
    launched: existsSync(launched) ? readFileSync(launched, "utf8") : null,
  };
}

function changeAndCommit(ctx, path, change) {
  const file = join(ctx.repo, CANDIDATE, path);
  writeFileSync(file, change(readFileSync(file)));
  return commit(ctx.root, ctx.repo, `change ${path}`);
}

const appended = (b) => Buffer.concat([b, Buffer.from("// changed\n")]);

describe("the approved snapshot region under bash", { skip: SKIP }, () => {
  it("installs the candidate, and the launch stand-in reads the credential after it", (t) => {
    const ctx = fixture(t);
    const ids = VERIFIER_FILES.map((p) =>
      git(ctx.repo, ["rev-parse", `${ctx.verifier}:${p}`], ctx.home).trim(),
    );
    const lines = ctx.region.split("\n");
    assert.equal(
      lines[5],
      `          test "$(git rev-parse --verify --quiet "$TRUSTED_SHA:${CANDIDATE}/verifier/scripts/verify-cli-package.mjs")" = "${ids[0]}" || exit 1`,
    );
    assert.equal(
      lines[14],
      `          git cat-file blob "${ids[4]}" > "$verifier/cli/src/harness/custom/schema.mjs"`,
    );
    assert.equal(
      lines[19],
      `            --expected-sha256 "${sha256(ctx.manifest)}" --archive "$archive/cli.tgz" --prefix "$prefix"`,
    );
    const run = runJob(ctx, ctx.snapshot);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.launched, run.secret);
    assert.match(run.stdout, /"kind":"candidate"/);
    assert.match(run.stdout, /"verifier":\{"commit":null,"from_expected":false\}/);
    assert.match(run.stdout, /^fixture$/m);
    assert.ok(!`${run.stdout}${run.stderr}`.includes(run.secret));
  });

  const stops = {
    "a changed verifier file": [
      "verifier/scripts/verify-cli-package.mjs",
      appended,
      (run) =>
        assert.ok(!existsSync(join(run.temp, "agent-kit-verifier/scripts/verify-cli-package.mjs"))),
    ],
    "a changed copy of the builder": [
      "verifier/scripts/candidate-manifest.mjs",
      appended,
      (run) =>
        assert.ok(!existsSync(join(run.temp, "agent-kit-verifier/scripts/candidate-manifest.mjs"))),
    ],
    "a changed manifest.json": [
      "manifest.json",
      (b) => Buffer.from(b.toString("utf8").replace('"fixture-cli"', '"fixture-cla"')),
      (run) => assert.match(run.stderr, /^refused: expected-identity: --expected-sha256$/m),
    ],
    "a changed cli.tgz": [
      "cli.tgz",
      (b) => Buffer.concat([b, Buffer.from([0])]),
      (run) => assert.match(run.stderr, /^refused: archive-digest: /m),
    ],
  };
  for (const [name, [path, change, why]] of Object.entries(stops)) {
    it(`stops on ${name}, before the launch stand-in`, (t) => {
      const ctx = fixture(t);
      const trusted = changeAndCommit(ctx, path, change);
      const run = runJob(ctx, trusted);
      assert.notEqual(run.status, 0);
      assert.equal(run.launched, null);
      assert.deepEqual(readdirSync(join(run.temp, "agent-kit-cli")), []);
      why(run);
    });
  }

  it("stops when the trusted commit holds no snapshot folder", (t) => {
    const ctx = fixture(t);
    const run = runJob(ctx, ctx.verifier);
    assert.notEqual(run.status, 0);
    assert.equal(run.launched, null);
  });
});
