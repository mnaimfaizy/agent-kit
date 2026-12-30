// Fixtures for the cli-resolver suites: copies of the parts of this tree the
// resolver reads, as fresh repositories in temporary folders, and admissions
// written for them. Every value is made up; nothing reaches the network.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { serialise } from "./candidate-manifest.mjs";
import { git, sampleManifest, scratch } from "./candidate-manifest-fixtures.mjs";

export { git, scratch };

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const PLAN = ".github/workflows/agent-plan-reusable.yml";
export const INVENTORY = "scripts/cli-install-sites.json";
export const CANDIDATE = "candidates/plan-cli";
export const VERIFIER_FILES = [
  "scripts/verify-cli-package.mjs",
  "scripts/cli-package-expected.schema.json",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "cli/src/harness/custom/schema.mjs",
];
/** What the resolver loads, and what the copies' suites read. */
export const RESOLVER_FILES = [
  "scripts/cli-resolver.mjs",
  "scripts/candidate-admission.schema.json",
  "cli/src/yaml-subset.mjs",
  ...VERIFIER_FILES,
];

export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * Compares two values by the digest of their JSON, so a failure prints two
 * digests and never a diff of a whole workflow.
 */
export function sameValue(actual, expected, message) {
  assert.ok(sha256(JSON.stringify(actual)) === sha256(JSON.stringify(expected)), message);
}

const tracked = () =>
  spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 })
    .stdout.split("\0")
    .filter(Boolean);

/**
 * A new repository at `<root>/<name>` holding this tree's tracked YAML files,
 * cli/package.json, the inventory, the resolver and what it loads, and the
 * plan workflow's contract suite, committed once.
 */
export function copyTree(root, name = "repo") {
  const repo = join(root, name);
  const paths = [
    ...tracked().filter((p) => /\.ya?ml$/i.test(p)),
    "cli/package.json",
    INVENTORY,
    "scripts/plan-launcher-workflow-contract.test.py",
    ...RESOLVER_FILES,
  ];
  for (const path of new Set(paths)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    copyFileSync(join(ROOT, path), join(repo, path));
  }
  git(repo, ["init", "-q"], { home: join(root, "home") });
  commit(root, repo, "tree");
  return repo;
}

export function commit(root, repo, message = "change") {
  git(repo, ["add", "-A"], { home: join(root, "home") });
  git(repo, ["commit", "-q", "--allow-empty", "-m", message], { home: join(root, "home") });
  return git(repo, ["rev-parse", "HEAD"], { home: join(root, "home") }).trim();
}

export const read = (repo, path) => readFileSync(join(repo, path), "utf8");
export const write = (repo, path, text) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
export function edit(repo, path, from, to) {
  const text = read(repo, path);
  assert.equal(text.split(from).length, 2, `${path} holds \`${from}\` once`);
  write(repo, path, text.replace(from, to));
}

const IMPLEMENT = ".github/workflows/agent-implement-reusable.yml";
const execution = (file, job) => ({ file: `.github/workflows/${file}`, job, profile: "execution" });
const record = (folder, stage) => ({
  file: `${folder}/factory-${stage}.yml`,
  job: "record",
  profile: "operational records",
});

/**
 * The 27 install sites on the resolver, with each site's file, job and
 * profile, in the order of their regions. Written by hand, so that a region
 * that moves, goes or changes profile fails a case.
 */
export const SITES = {
  "implement-launch-cli": { file: IMPLEMENT, job: "launch", profile: "execution" },
  "implement-verify-cli": { file: IMPLEMENT, job: "verify", profile: "execution" },
  "implement-recovery-cli": { file: IMPLEMENT, job: "recovery-plan", profile: "execution" },
  "plan-cli": execution("agent-plan-reusable.yml", "plan"),
  // TRUSTED_SHA is in the job's env, not the step's.
  "resolve-conflicts-cli": execution("agent-resolve-conflicts-reusable.yml", "launch"),
  "review-response-cli": execution("agent-review-response-reusable.yml", "launch"),
  "review-cli": execution("agent-review-reusable.yml", "review"),
  "deep-scan-cli": execution("deep-scan-reusable.yml", "deep_scan"),
  "record-build": record(".github/workflows", "build"),
  "factory-ci-repair-cli": execution("factory-ci-repair-reusable.yml", "repair"),
  "record-ci-repair": record(".github/workflows", "ci-repair"),
  "record-plan": record(".github/workflows", "plan"),
  "record-qa": record(".github/workflows", "qa"),
  "factory-resolve-cli": execution("factory-resolve-reusable.yml", "resolve"),
  "record-resolve": record(".github/workflows", "resolve"),
  "record-review": record(".github/workflows", "review"),
  "record-security": record(".github/workflows", "security"),
  "security-audit-cli": execution("security-audit-reusable.yml", "security_audit"),
  "security-confidential-audit-cli": execution("security-confidential-reusable.yml", "audit"),
  "security-confidential-publish-cli": {
    file: ".github/workflows/security-confidential-reusable.yml",
    job: "publish",
    profile: "confidential publisher",
  },
  "example-record-build": record("examples/factory", "build"),
  "example-record-ci-repair": record("examples/factory", "ci-repair"),
  "example-record-plan": record("examples/factory", "plan"),
  "example-record-qa": record("examples/factory", "qa"),
  "example-record-resolve": record("examples/factory", "resolve"),
  "example-record-review": record("examples/factory", "review"),
  "example-record-security": record("examples/factory", "security"),
};
export const PINS = Object.keys(SITES);
/** The two sites that install only what an approval set names. */
export const APPROVED = ["security-confidential-audit-cli", "security-confidential-publish-cli"];
export const EXECUTION = PINS.filter(
  (name) => SITES[name].profile === "execution" && !APPROVED.includes(name),
);
export const RECORDS = PINS.filter((name) => SITES[name].profile === "operational records");
const check = (job) => ({ file: ".github/workflows/security-confidential-reusable.yml", job });
/** The four regions that check what the two sites above installed. */
export const CHECKS = {
  "security-confidential-audit-before": check("audit"),
  "security-confidential-audit-after": check("audit"),
  "security-confidential-publish-before": check("publish"),
  "security-confidential-publish-after": check("publish"),
};
export const PLACES = { ...SITES, ...CHECKS };
/** Every region of this tree, in the order `generate` and `check` print them. */
export const REGIONS = PINS.flatMap((name) => [
  name,
  ...(APPROVED.includes(name)
    ? Object.keys(CHECKS).filter((c) => CHECKS[c].job === SITES[name].job)
    : []),
]);
/** The six regions of the confidential workflow, which an admission names together. */
export const CONFIDENTIAL = REGIONS.filter((name) => name.startsWith("security-confidential-"));

/**
 * What `generate` or `check` prints for this tree: one line per region with
 * `result`, and ` (held)` after each region that `admitted` does not name
 * when `admitted` is given.
 */
export function resultLines(result, admitted, results = {}) {
  return REGIONS.map((name) => {
    const held = admitted !== undefined && !admitted.includes(name);
    return `${name}: ${results[name] ?? result}${held ? " (held)" : ""}\n`;
  }).join("");
}

/** The text between a region's markers, or null when the file has no such region. */
export function regionText(repo, file, name) {
  const open = `# generated:cli-resolver:${name}\n`;
  const text = read(repo, file);
  const start = text.indexOf(open);
  if (start < 0) return null;
  const body = text.indexOf("\n", start) + 1;
  const end = text.indexOf(`# /generated:cli-resolver:${name}\n`, body);
  return text.slice(body, text.lastIndexOf("\n", end) + 1);
}

/** Runs the copy's own resolver as a maintainer would, with an empty HOME. */
export function runResolver(repo, args, { cwd = repo } = {}) {
  const home = join(repo, "..", "home");
  mkdirSync(home, { recursive: true });
  const run = spawnSync(process.execPath, [join(repo, "scripts/cli-resolver.mjs"), ...args], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: home },
    encoding: "utf8",
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** Every path under `folder` but .git, with its bytes' digest and its mode. */
export function observe(folder) {
  const out = {};
  const walk = (rel) => {
    for (const entry of readdirSync(join(folder, rel)).sort()) {
      if (rel === "" && entry === ".git") continue;
      const path = rel === "" ? entry : `${rel}/${entry}`;
      const info = lstatSync(join(folder, path));
      if (info.isDirectory()) walk(path);
      else if (info.isSymbolicLink()) out[path] = `link ${readlinkSync(join(folder, path))}`;
      else out[path] = `${info.mode.toString(8)} ${sha256(readFileSync(join(folder, path)))}`;
    }
  };
  walk("");
  return out;
}

/**
 * Runs `args` and checks the refusal: its reason, an empty stdout, every file
 * under `watch` byte-identical, and no region, version or `latest` printed.
 */
export function expectRefusal(repo, args, reason, { watch = [repo], cwd } = {}) {
  const before = watch.map(observe);
  const run = runResolver(repo, args, { cwd });
  assert.equal(run.status, 1, `${args.join(" ")}\n${run.stdout}${run.stderr}`);
  assert.match(run.stderr, new RegExp(`^refused: ${reason}: [^\\n]*\\n$`), run.stderr);
  assert.equal(run.stdout, "");
  watch.map(observe).forEach((now, i) => {
    const was = before[i];
    const changed = [...new Set([...Object.keys(now), ...Object.keys(was)])].filter(
      (k) => now[k] !== was[k],
    );
    assert.ok(changed.length === 0, `changed: ${changed.slice(0, 5).join(", ")}`);
  });
  for (const bad of [
    /latest/i,
    /\d+\.\d+\.\d+/,
    /npm install|cat-file|RUNNER_TEMP/,
    /@mnaimfaizy/,
  ]) {
    assert.doesNotMatch(run.stderr, bad);
  }
  return run;
}

/**
 * Writes an admission to `<root>/<name>`, in canonical bytes unless `raw`
 * gives them; returns its path, digest and value.
 */
export function writeAdmission(root, fields = {}, { name = "admission.json", raw } = {}) {
  const value = {
    version: 1,
    kind: "candidate-admission",
    regions: ["plan-cli"],
    approver: "example-approver",
    expires: "2999-01-01T00:00:00Z",
    state: "admitted",
    ...fields,
  };
  for (const [k, v] of Object.entries(value)) if (v === undefined) delete value[k];
  const bytes = raw === undefined ? serialise(value) : Buffer.from(raw);
  const path = join(root, name);
  writeFileSync(path, bytes);
  return { path, digest: sha256(bytes), value };
}

export const snapshotArgs = (command, admission, dir = CANDIDATE) => [
  command,
  "--candidate",
  dir,
  "--admission",
  admission.path,
  "--admission-sha256",
  admission.digest,
];

/** A made-up manifest naming `commit`, in canonical bytes. */
export function manifestBytes(commit) {
  const manifest = sampleManifest();
  manifest.subject.repository.commit = commit;
  return serialise(manifest);
}

/**
 * A copy of the tree with the history the snapshot suites need, in order:
 * `root` (the copy), `verifier` and `candidate` on main, then `snapshot`,
 * which adds the snapshot folder of a manifest naming `candidate`; `side`, a
 * branch from `root` with the same verifier files, and `unrelated`, a commit
 * with no common history that holds them too.
 */
export function snapshotRepo(root, name = "repo") {
  const repo = copyTree(root, name);
  const home = { home: join(root, "home") };
  const at = {};
  at.root = git(repo, ["rev-parse", "HEAD"], home).trim();
  write(repo, "history/verifier.txt", "the verifier's commit\n");
  at.verifier = commit(root, repo, "verifier");
  write(repo, "history/candidate.txt", "the candidate\n");
  at.candidate = commit(root, repo, "candidate");
  const manifest = manifestBytes(at.candidate);
  writeSnapshot(repo, manifest);
  at.snapshot = commit(root, repo, "snapshot");
  git(repo, ["branch", "side", at.root], home);
  git(repo, ["checkout", "-q", "side"], home);
  write(repo, "history/side.txt", "diverged\n");
  at.side = commit(root, repo, "side");
  git(repo, ["checkout", "-q", "main"], home);
  const other = join(root, `${name}-unrelated`);
  mkdirSync(other);
  git(other, ["init", "-q"], home);
  for (const path of VERIFIER_FILES) write(other, path, read(repo, path));
  at.unrelated = commit(root, other, "unrelated");
  git(repo, ["fetch", "-q", other, "main:refs/heads/unrelated"], home);
  return { repo, at, manifest };
}

/** The snapshot folder: `manifest`, a made-up archive and the verifier copy. */
export function writeSnapshot(repo, manifest, dir = CANDIDATE) {
  write(repo, `${dir}/manifest.json`, manifest);
  write(repo, `${dir}/cli.tgz`, "not an archive: the resolver never reads it\n");
  for (const path of VERIFIER_FILES) write(repo, `${dir}/verifier/${path}`, read(repo, path));
}

/** A Python that can import yaml, for the plan workflow's contract suite, or null. */
export function python() {
  for (const candidate of [join(ROOT, ".venv/bin/python"), "python3"]) {
    const run = spawnSync(candidate, ["-c", "import yaml"], { encoding: "utf8" });
    if (run.status === 0) return candidate;
  }
  return null;
}

/** Runs one test function of the copy's plan workflow contract suite. */
export function runPlanContract(py, repo, test = "test_the_installs_are_the_reviews_own") {
  const code = [
    "import importlib.util, sys",
    "spec = importlib.util.spec_from_file_location('contract', sys.argv[1])",
    "module = importlib.util.module_from_spec(spec)",
    "spec.loader.exec_module(module)",
    `module.${test}()`,
  ].join("\n");
  return spawnSync(
    py,
    ["-c", code, join(repo, "scripts/plan-launcher-workflow-contract.test.py")],
    {
      encoding: "utf8",
    },
  );
}
