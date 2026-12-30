// The approved snapshot region, run under bash in a fixture repository with a
// candidate the builder made: it installs with the real verifier, a stand-in
// for `launch` reads a dummy credential only after it exits 0, and a changed
// verifier file, manifest.json or cli.tgz each stop it first. Then held
// regions of this tree's own steps, run with a stand-in `npm`: an execution
// site stops before its launch stand-in, and a record job says that no Run
// Record was kept and ends with status 0. Last, each ordinary pin of this
// tree calls a stand-in `npm` once. The approved installs run elsewhere.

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

import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";

import { baseFiles, expectBuild, makeRepo } from "./candidate-manifest-fixtures.mjs";
import {
  CANDIDATE,
  EXECUTION,
  INVENTORY,
  RECORDS,
  RESOLVER_FILES,
  ROOT,
  SITES,
  VERIFIER_FILES,
  commit,
  git,
  read,
  resultLines,
  runResolver,
  scratch,
  sha256,
  snapshotArgs,
  snapshotRepo,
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
        profile: "execution",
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
      `            --expected-sha256 "${sha256(ctx.manifest)}" --archive "$tarball/cli.tgz" --prefix "$prefix"`,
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
        assert.ok(!existsSync(join(run.temp, "package-verifier/scripts/verify-cli-package.mjs"))),
    ],
    "a changed copy of the builder": [
      "verifier/scripts/candidate-manifest.mjs",
      appended,
      (run) =>
        assert.ok(!existsSync(join(run.temp, "package-verifier/scripts/candidate-manifest.mjs"))),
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

/**
 * A copy of this tree, generated in approved snapshot mode with an admission
 * of plan-cli alone, so that every other region is held.
 */
function heldTree(t) {
  const root = scratch(t, "cli-resolver-held-");
  const { repo, at, manifest } = snapshotRepo(root);
  const admission = writeAdmission(root, {
    manifest_sha256: sha256(manifest),
    verifier_commit: at.verifier,
  });
  const run = runResolver(repo, snapshotArgs("generate", admission));
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.stdout, resultLines("written", ["plan-cli"]));
  return { root, repo };
}

const stepOf = (repo, file, job, pick) =>
  parseYamlSubset(read(repo, file)).jobs[job].steps.find(pick);

/** A runner's folders, and a stand-in `npm` that records each call. */
function runner(root) {
  const temp = join(root, `runner-${readdirSync(root).length}`);
  const bin = join(temp, "bin");
  mkdirSync(bin, { recursive: true });
  const calls = join(temp, "npm-calls");
  writeFileSync(join(bin, "npm"), `#!/usr/bin/env bash\necho "$*" >> "${calls}"\n`);
  chmodSync(join(bin, "npm"), 0o755);
  const credential = join(root, "credential");
  const secret = dummyCredential();
  writeFileSync(credential, secret);
  const env = {
    PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: join(root, "home"),
    RUNNER_TEMP: temp,
    GITHUB_OUTPUT: join(temp, "output"),
    GITHUB_STEP_SUMMARY: join(temp, "summary"),
    KIT_REPOSITORY: "false",
    TRUSTED_SHA: "0".repeat(40),
    CREDENTIAL: credential,
  };
  const read = (name) =>
    existsSync(join(temp, name)) ? readFileSync(join(temp, name), "utf8") : null;
  return { temp, env, secret, calls: () => read("npm-calls"), read };
}

// GitHub's own commands for `shell: bash` and for a step with no `shell`.
const SHELLS = { bash: ["--noprofile", "--norc", "-eo", "pipefail"], none: ["-e"] };

function runStep(r, script, shell, cwd) {
  const path = join(r.temp, `step-${readdirSync(r.temp).length}.sh`);
  writeFileSync(path, script);
  return spawnSync("bash", [...SHELLS[shell], path], { cwd, env: r.env, encoding: "utf8" });
}

describe("a held region under bash", { skip: SKIP }, () => {
  it("stops an execution site's step before a launch stand-in reads the credential", (t) => {
    const { root, repo } = heldTree(t);
    const { file, job } = SITES["implement-launch-cli"];
    const step = stepOf(repo, file, job, (s) => s.id === "cli");
    assert.equal(step.shell, "bash");
    assert.match(step.run, /refused: region-held: implement-launch-cli/);
    const r = runner(root);
    const install = runStep(r, step.run, "bash", repo);
    let launched = false;
    if (install.status === 0) {
      launched = runStep(r, 'cat "$CREDENTIAL" > "$RUNNER_TEMP/launched"\n', "bash", repo);
    }
    assert.equal(install.status, 1);
    assert.equal(install.stderr, "refused: region-held: implement-launch-cli\n");
    assert.equal(launched, false);
    assert.equal(r.read("launched"), null);
    assert.equal(r.calls(), null, "npm was called");
    assert.ok(!`${install.stdout}${install.stderr}`.includes(r.secret));
    assert.doesNotMatch(r.read("output") ?? "", /bin=/);
  });

  for (const name of ["record-build", "example-record-build"]) {
    it(`leaves the record job of ${name} green, saying that no Run Record was kept`, (t) => {
      const { root, repo } = heldTree(t);
      const { file, job } = SITES[name];
      const steps = parseYamlSubset(read(repo, file)).jobs[job].steps;
      const install = steps.find((s) => s.name === "Install the pinned CLI");
      const record = steps.find((s) => s.name === "Write the Run Record");
      assert.equal(String(install["continue-on-error"]), "true");
      assert.equal(install.shell, undefined);
      const r = runner(root);
      const held = runStep(r, install.run, "none", r.temp);
      assert.equal(held.status, 1);
      assert.equal(held.stderr, `refused: region-held: ${name}\n`);
      // continue-on-error: the job goes on to the next step.
      const written = runStep(r, record.run, "none", r.temp);
      assert.equal(written.status, 0, written.stderr);
      assert.match(r.read("summary"), /^Factory Run Record: no Run Record was kept: /m);
      assert.doesNotMatch(`${written.stdout}${written.stderr}${r.read("summary")}`, /region-held/);
      assert.equal(r.calls(), null, "npm was called");
    });
  }
});

// The sites whose step reads KIT_REPOSITORY, written by hand: the ten with a
// git-archive form, which ends the step before its region in this repository.
const READS_KIT_REPOSITORY = [
  "implement-launch-cli",
  "implement-recovery-cli",
  "implement-verify-cli",
  "plan-cli",
  "resolve-conflicts-cli",
  "review-cli",
  "review-response-cli",
  "factory-ci-repair-cli",
  "factory-resolve-cli",
  "security-audit-cli",
];

/**
 * A runner's folders and a stand-in `npm` that writes each call's folder and
 * arguments, one to a line, and puts a stand-in CLI at its prefix, so the
 * step's `--version` line has something to run.
 */
function pinRunner(root, name) {
  const temp = join(root, name);
  const bin = join(root, `${name}-bin`);
  const work = join(root, `${name}-work`);
  for (const dir of [temp, bin, work]) mkdirSync(dir, { recursive: true });
  const calls = join(root, `${name}-npm-calls`);
  writeFileSync(
    join(bin, "npm"),
    [
      "#!/usr/bin/env bash",
      `{ echo "cwd $PWD"; for a in "$@"; do echo "arg $a"; done; echo end; } >> "${calls}"`,
      'prefix=""; while [ "$#" -gt 0 ]; do [ "$1" = --prefix ] && prefix="$2"; shift; done',
      'mkdir -p "$prefix/bin"',
      `printf '#!/usr/bin/env bash\\necho stand-in\\n' > "$prefix/bin/agent-kit"`,
      'chmod 755 "$prefix/bin/agent-kit"',
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "npm"), 0o755);
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: join(root, "home"),
    RUNNER_TEMP: temp,
    GITHUB_OUTPUT: join(temp, "output"),
  };
  const read = () => (existsSync(calls) ? readFileSync(calls, "utf8") : "");
  return { temp, work, env, calls: read };
}

describe("each ordinary pin of this tree under bash, with a stand-in npm", { skip: SKIP }, () => {
  const v = JSON.parse(read(ROOT, "cli/package.json")).version;
  for (const name of [...EXECUTION, ...RECORDS]) {
    it(`${name} calls npm once, with the pin's own arguments`, (t) => {
      const root = scratch(t, "cli-resolver-pin-run-");
      const { file, job, profile } = SITES[name];
      const isRecord = profile === "operational records";
      const step = parseYamlSubset(read(ROOT, file)).jobs[job].steps.find((s) =>
        String(s.run ?? "").includes(`# generated:cli-resolver:${name}\n`),
      );
      const reads = Object.hasOwn(step.env ?? {}, "KIT_REPOSITORY");
      assert.equal(reads, READS_KIT_REPOSITORY.includes(name));
      const r = pinRunner(root, "runner");
      if (reads) r.env.KIT_REPOSITORY = "false";
      const script = join(root, "step.sh");
      writeFileSync(script, step.run);
      const shell = step.shell === "bash" ? SHELLS.bash : SHELLS.none;
      assert.equal(step.shell, isRecord ? undefined : "bash");
      const run = spawnSync("bash", [...shell, script], {
        cwd: r.work,
        env: r.env,
        encoding: "utf8",
      });
      assert.equal(run.status, 0, run.stderr);
      const prefix = isRecord ? `${r.temp}/kit` : `${r.temp}/agent-kit-cli`;
      // Execution steps install from outside the checkout; record jobs have none.
      const cwd = isRecord ? r.work : r.temp;
      assert.equal(
        r.calls(),
        [
          `cwd ${cwd}`,
          "arg install",
          "arg --global",
          "arg --prefix",
          `arg ${prefix}`,
          "arg --ignore-scripts",
          "arg --no-audit",
          "arg --no-fund",
          `arg @mnaimfaizy/agent-kit@${v}`,
          "end",
          "",
        ].join("\n"),
      );
    });
  }
});
