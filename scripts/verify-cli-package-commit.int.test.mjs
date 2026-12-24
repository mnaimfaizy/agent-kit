// The `verifier` record: the verifier's own commit, read from its own
// checkout with every configured filter driver emptied and fsmonitor off, so a
// program that checkout's config names never runs; and `null`, never a
// refusal, when the commit cannot be read safely.

import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test as nodeTest } from "node:test";
import { fileURLToPath } from "node:url";

import { git } from "./candidate-manifest-fixtures.mjs";
import {
  SKIP,
  buildCandidate,
  expectVerified,
  installArgs,
  prefixFolder,
  realTool,
  runVerifier,
  scratch,
  releaseOf,
  writeExpected,
} from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const VERIFIER_FILES = [
  "scripts/verify-cli-package.mjs",
  "scripts/cli-package-expected.schema.json",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "cli/src/harness/custom/schema.mjs",
];

// A checkout of the verifier's own files whose config names a filter driver
// for every path and an fsmonitor program, each writing a marker if it runs.
function hostileCheckout(root, driver = "mark") {
  const checkout = join(root, "verifier-checkout");
  const markers = join(root, "markers");
  mkdirSync(markers);
  for (const path of VERIFIER_FILES) {
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    copyFileSync(join(REPO, path), join(checkout, path));
  }
  const home = join(root, "home");
  git(checkout, ["init", "-q"], { home });
  git(checkout, ["add", "-A"], { home });
  git(checkout, ["commit", "-q", "-m", "verifier"], { home });
  const program = (name) => {
    const path = join(root, `${name}.sh`);
    writeFileSync(path, `#!/bin/sh\nenv > "${markers}/${name}.$$"\ncat\n`, { mode: 0o755 });
    return path;
  };
  writeFileSync(join(checkout, ".gitattributes"), `* filter=${driver}\n`);
  git(checkout, ["add", ".gitattributes"], { home });
  git(checkout, ["commit", "-q", "-m", "attributes"], { home });
  for (const kind of ["clean", "smudge"]) {
    git(checkout, ["config", `filter.${driver}.${kind}`, program(kind)], { home });
  }
  git(checkout, ["config", `filter.${driver}.process`, program("process")], { home });
  git(checkout, ["config", "core.fsmonitor", program("fsmonitor")], { home });
  // Newer times than the index records, so status must read each file again
  // and would run the clean filter if it were not emptied.
  const later = new Date(Date.now() + 60_000);
  for (const path of [...VERIFIER_FILES, ".gitattributes"])
    utimesSync(join(checkout, path), later, later);
  const commit = git(checkout, ["rev-parse", "HEAD"], { home }).trim();
  return { verifier: join(checkout, VERIFIER_FILES[0]), markers, commit };
}

function run(root, script, candidate, options = {}) {
  return runVerifier(installArgs(candidate, prefixFolder(root)), { script, ...options });
}

test("a filter driver and an fsmonitor program in the verifier's checkout never run", (t) => {
  const root = scratch(t, "vcp-commit-");
  const candidate = buildCandidate(root);
  const { verifier, markers, commit } = hostileCheckout(root);
  const result = expectVerified(run(root, verifier, candidate));
  assert.deepEqual(readdirSync(markers), []);
  assert.equal(result.verifier.commit, commit);
  assert.equal(result.verifier.from_expected, false);
});

test("a driver name git -c cannot empty records null and never runs it", (t) => {
  const root = scratch(t, "vcp-commit-eq-");
  const candidate = buildCandidate(root);
  const { verifier, markers } = hostileCheckout(root, "a=b");
  const result = expectVerified(run(root, verifier, candidate));
  assert.deepEqual(readdirSync(markers), []);
  assert.deepEqual(result.verifier, { commit: null, from_expected: false });
});

test("a dirty checkout or no git on PATH records null and still passes", (t) => {
  const root = scratch(t, "vcp-commit-null-");
  const candidate = buildCandidate(root);
  const { verifier } = hostileCheckout(root);
  writeFileSync(join(dirname(verifier), "untracked.txt"), "x");
  assert.equal(expectVerified(run(root, verifier, candidate)).verifier.commit, null);
  // Links to node and npm alone, so no git can be beside them.
  const tools = join(root, "tools");
  mkdirSync(tools);
  symlinkSync(process.execPath, join(tools, "node"));
  symlinkSync(realpathSync(realTool("npm")), join(tools, "npm"));
  assert.deepEqual(readdirSync(tools).sort(), ["node", "npm"]);
  const noGit = run(root, verifier, candidate, { path: tools });
  assert.equal(expectVerified(noGit).verifier.commit, null);
});

test("a commit that is not a full object id records null", (t) => {
  const root = scratch(t, "vcp-commit-shape-");
  const candidate = buildCandidate(root);
  const fake = join(root, "fake-git");
  mkdirSync(fake);
  writeFileSync(
    join(fake, "git"),
    '#!/bin/sh\nfor a in "$@"; do [ "$a" = status ] && exit 0; done\necho "not-a-commit $0"\n',
    { mode: 0o755 },
  );
  const result = expectVerified(run(root, undefined, candidate, { bin: fake }));
  assert.deepEqual(result.verifier, { commit: null, from_expected: false });
});

test("a verifier whose commit is the expected identity's commit records from_expected", (t) => {
  const root = scratch(t, "vcp-commit-self-");
  const candidate = buildCandidate(root);
  const { verifier, commit } = hostileCheckout(root);
  const release = releaseOf(candidate.manifest, (r) => ({
    ...r,
    repository: { ...r.repository, commit },
  }));
  const self = { ...candidate, ...writeExpected(root, release) };
  const result = expectVerified(
    runVerifier(installArgs(self, prefixFolder(root)), { script: verifier }),
  );
  assert.deepEqual(result.verifier, { commit, from_expected: true });
});
