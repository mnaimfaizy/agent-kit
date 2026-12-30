// The whole way: a made-up release, its Publication record as the merged tools
// write it, then the approval set. The release's repository holds the tool, so
// it is also the clone that the set is checked in.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";

import { serialise } from "./candidate-manifest.mjs";
import {
  FROM,
  SKIP,
  TAG,
  argsOf,
  expectPublished,
  git,
  makeRelease,
  publish,
  recordOptions,
  releaseFiles,
  runTool as runReconcile,
  sha256,
} from "./reconcile-release-fixtures.mjs";
import {
  APPROVER,
  NAME,
  SET_FILES,
  TOOL_FILES,
  contentsOf,
  expectPass,
  expectRefusal,
  makeArgs,
  writeSet,
} from "./release-approval-fixtures.mjs";
import {
  checkArgs,
  expectVerified,
  installArgs,
  prefixFolder,
  runVerifier,
  toolPath,
} from "./verify-cli-package-fixtures.mjs";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));

function realRelease() {
  const files = releaseFiles(FROM);
  const pkg = JSON.parse(files["cli/package.json"]);
  files["cli/package.json"] = `${JSON.stringify({ ...pkg, name: NAME }, null, 2)}\n`;
  for (const path of TOOL_FILES) files[path] = readFileSync(join(REPO, path), "utf8");
  return publish(makeRelease({ files }));
}

/** What the real verifier prints for two installs of the published archive. */
function verifierLines(release, { expected }) {
  const folder = mkdtempSync(join(release.root, "fetched-"));
  const archive = join(folder, "package.tgz");
  writeFileSync(archive, readFileSync(release.publishedArchive));
  const given = { expected: expected.path, digest: expected.sha256, archive };
  const how = {
    script: join(release.tool, "scripts/verify-cli-package.mjs"),
    path: toolPath("/usr/bin", "/bin"),
    umask: "022",
  };
  const second = prefixFolder(release.root);
  const runs = [
    installArgs(given, prefixFolder(release.root)),
    installArgs(given, second),
    checkArgs(given, second),
  ].map((args) => runVerifier(args, how));
  runs.forEach(expectVerified);
  return [runs[0].stdout, runs[2].stdout];
}

nodeTest("a release, its record, its approval set, and check", { skip: SKIP }, () => {
  const release = realRelease();
  const result = expectPublished(release);
  const lines = verifierLines(release, result);
  const given = mkdtempSync(join(release.root, "lines-"));
  const [install, check] = ["install.txt", "check.txt"].map((name, i) => {
    writeFileSync(join(given, name), lines[i]);
    return join(given, name);
  });
  const recorded = recordOptions(release, {
    publication: result.publication.path,
    "publication-sha256": result.publication.sha256,
    expected: result.expected.path,
    "expected-sha256": result.expected.sha256,
    "install-line": install,
    "check-line": check,
  });
  const run = runReconcile(release, argsOf(recorded, "record"));
  assert.equal(run.stderr, "");
  assert.equal(run.status, 0);

  const record = join(recorded.out, "publication-record.json");
  const version = TAG.slice(1);
  const out = join(release.repo, "release-approvals", version);
  mkdirSync(out, { recursive: true });
  const verifier = git(release.root, release.repo, "rev-parse", `${FROM}^{commit}`);
  const made = expectPass(
    release,
    makeArgs({
      record,
      "record-sha256": sha256(readFileSync(record)),
      expected: result.expected.path,
      "verifier-commit": verifier,
      approver: APPROVER,
      out,
    }),
  );
  assert.ok(made.includes(`version: ${version}`));
  assert.ok(made.includes(`release commit: ${release.commits.prepared}`));
  assert.deepEqual(Object.keys(contentsOf(out)).sort(), [...SET_FILES].sort());
  assert.equal(contentsOf(out)["expected.json"], result.expected.sha256);
  expectPass(release, ["check", out]);
  assert.equal(expectPass(release, ["check-all"])[0], `release-approvals/${version}: approved`);

  // A real Candidate manifest is an identity that the verifier reads, but of
  // the other kind.
  const manifest = serialise(release.manifests.prepared);
  const candidate = join(given, "candidate.json");
  writeFileSync(candidate, manifest);
  const set = Object.fromEntries(SET_FILES.map((path) => [path, readFileSync(join(out, path))]));
  const approval = JSON.parse(set["approval.json"]);
  approval.expected_sha256 = sha256(manifest);
  set["approval.json"] = serialise(approval);
  set["expected.json"] = manifest;
  const folder = writeSet(release.root, set);
  expectRefusal(release, "expected-identity: expected.json: kind", ["check", folder]);

  const value = JSON.parse(readFileSync(record));
  value.publication.expected_sha256 = sha256(manifest);
  value.publication_sha256 = sha256(serialise(value.publication));
  for (const install of ["archive_install", "registry_install"]) {
    value[install].expected_sha256 = sha256(manifest);
  }
  const changed = join(given, "record.json");
  writeFileSync(changed, serialise(value));
  const args = makeArgs({
    record: changed,
    "record-sha256": sha256(readFileSync(changed)),
    expected: candidate,
    "verifier-commit": verifier,
    approver: APPROVER,
    out: mkdtempSync(join(release.root, "out-")),
  });
  expectRefusal(release, "expected-identity: --expected: kind", args);
});
