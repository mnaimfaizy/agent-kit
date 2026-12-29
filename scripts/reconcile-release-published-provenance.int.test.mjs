// The provenance of a published release: what the tool hands to gh, and every
// answer it does not take. A stand-in plays gh; no real one ever runs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import {
  SKIP,
  TAG,
  TRUSTED_ROOT,
  VERSION_TEXT,
  copyOf,
  expectPublished,
  expectUnpublished,
  ghCalls,
  git,
  makeRelease,
  program,
  publish,
  republished,
  recompressed,
  sha256,
  standIn,
  toolCheckout,
} from "./reconcile-release-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : publish(makeRelease());

const PROVENANCE = "https://slsa.dev/provenance/v1";
const MIB = 1024 * 1024;
const unverified = (detail, change, release = clean, run = {}) =>
  expectUnpublished(release, `provenance-unverified: ${detail}`, change, run);

test("gh gets exactly these files, arguments and variables, in a private folder of its own", () => {
  const { calls, publication } = expectPublished(clean);
  const { cwd } = calls.version;
  const env = {
    HOME: join(cwd, "home"),
    GH_CONFIG_DIR: join(cwd, "config"),
    GH_TELEMETRY: "0",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_PROMPT_DISABLED: "1",
    NO_COLOR: "1",
  };
  const file = (bytes) => ({ mode: "600", sha256: sha256(bytes) });
  const folder = { mode: "700", entries: [] };
  const { bundle } = clean.attestations.attestations[1];
  const holds = {
    "bundle.json": file(JSON.stringify(bundle)),
    config: folder,
    home: folder,
    "package.tgz": file(readFileSync(clean.publishedArchive)),
    "trusted_root.jsonl": file(TRUSTED_ROOT),
  };
  const call = { env, cwd, started: clean.gh, holds };
  assert.deepEqual(calls.version, { args: ["--version"], ...call });
  assert.deepEqual(calls.verify, {
    args: [
      ...["attestation", "verify", "package.tgz", "--bundle", "bundle.json"],
      ...["--custom-trusted-root", "trusted_root.jsonl", "--hostname", "github.com"],
      ...["--repo", "mnaimfaizy/agent-kit", "--digest-alg", "sha512"],
      ...["--predicate-type", PROVENANCE],
      ...["--signer-workflow", "mnaimfaizy/agent-kit/.github/workflows/publish-cli.yml"],
      ...["--source-ref", `refs/tags/${TAG}`, "--source-digest", clean.commits.prepared],
      ...["--deny-self-hosted-runners", "--format", "json"],
    ],
    ...call,
  });
  assert.ok(!existsSync(cwd));
  assert.deepEqual(publication.value.gh, {
    version: "2.102.0",
    sha256: sha256(readFileSync(clean.gh)),
  });
});

test("nothing planted runs, and gh sees nothing of the caller's", () => {
  const release = copyOf(clean);
  const marks = join(release.root, "marks");
  const here = join(release.root, "here");
  const home = join(release.root, "hostile");
  const coverage = join(release.root, "coverage");
  mkdirSync(marks);
  mkdirSync(join(here, "bin"), { recursive: true });
  mkdirSync(join(home, ".config/gh"), { recursive: true });
  writeFileSync(join(home, ".config/gh/hosts.yml"), "github.com:\n  user: made-up\n");
  for (const folder of [here, join(here, "bin"), release.repo]) {
    for (const name of ["gh", "git", "python3"]) {
      program(join(folder, name), `: > '${join(marks, name)}'`);
    }
  }
  const env = {
    HOME: home,
    GH_CONFIG_DIR: join(home, ".config/gh"),
    GH_TOKEN: "made up",
    GITHUB_TOKEN: "made up",
    GH_HOST: "example.invalid",
    NODE_V8_COVERAGE: coverage,
  };
  // The last folder holds a gh alone, so the real git is still found.
  const last = join(release.root, "last");
  mkdirSync(last);
  program(join(last, "gh"), `: > '${join(marks, "gh")}'`);
  for (const first of [".", "", "bin", last]) {
    const path = `${first}:${process.env.PATH}`;
    const { calls } = expectPublished(release, {}, { cwd: here, path, env });
    for (const call of [calls.version, calls.verify]) {
      assert.deepEqual(Object.keys(call.env).sort(), [
        "GH_CONFIG_DIR",
        "GH_NO_UPDATE_NOTIFIER",
        "GH_PROMPT_DISABLED",
        "GH_TELEMETRY",
        "HOME",
        "NO_COLOR",
      ]);
      assert.equal(call.env.HOME, join(call.cwd, "home"));
      assert.equal(call.env.GH_CONFIG_DIR, join(call.cwd, "config"));
    }
  }
  assert.deepEqual(readdirSync(marks), []);
});

test("a link is followed once: the file that was hashed is the one that runs", () => {
  const release = copyOf(clean);
  const real = release.gh;
  const link = join(release.root, "linked-gh");
  const mark = join(release.root, "mark");
  const other = program(join(release.root, "other"), `: > '${mark}'`);
  symlinkSync(real, link);
  const { calls, publication } = expectPublished(release, {
    options: { gh: link },
    gh: { version: { remove: link, link: [other, link] } },
  });
  assert.equal(calls.version.started, real);
  assert.equal(calls.verify.started, real);
  assert.equal(publication.value.gh.sha256, sha256(readFileSync(real)));
  assert.ok(!existsSync(mark));
});

/** Paths that hold no readable file of a fitting size. */
function unfit(release) {
  const large = join(release.root, "large");
  writeFileSync(large, "");
  truncateSync(large, 32 * MIB + 1);
  const pipe = join(release.root, "pipe");
  assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
  return [release.repo, join(release.root, "absent"), "/dev/null", pipe, large];
}

test("the two fetched files: unreadable, or not of the form", () => {
  const release = copyOf(clean);
  const paths = unfit(release);
  for (const name of ["attestations", "trusted-root"]) {
    for (const path of paths) unverified(`--${name}`, { options: { [name]: path } }, release);
  }
  for (const text of ["", '{"mediaType":"made up"}', '{"mediaType":"made up"}\n{"a":1}']) {
    unverified("--trusted-root: the last line break", { bytes: { "trusted-root": text } });
  }
  const text = JSON.stringify(clean.attestations);
  for (const [detail, bytes] of [
    ["JSON", "{"],
    ["JSON", "[]"],
    ["JSON", Buffer.from('{"a":"\xff"}', "latin1")],
    ["a repeated key", `{"attestations":[],${text.slice(1)}`],
    ["attestations", "{}"],
    ["attestations", '{"attestations":{}}'],
  ]) {
    unverified(`--attestations: ${detail}`, { bytes: { attestations: bytes } });
  }
  assert.equal(ghCalls(clean).version, null);
});

test("no provenance statement, two, or one without a bundle", () => {
  const cases = [
    ["predicateType", (list) => list.pop()],
    ["predicateType", (list) => list.push(list[1])],
    ["predicateType", (list) => (list[1].predicateType += "/")],
    ["predicateType", (list) => (list[1].predicateType = [PROVENANCE])],
    ["predicateType", (list) => (list[1] = null)],
    ["bundle", (list) => delete list[1].bundle],
    ["bundle", (list) => (list[1].bundle = [])],
    ["bundle", (list) => (list[1].bundle = "text")],
  ];
  for (const [detail, change] of cases) {
    const release = copyOf(clean);
    change(release.attestations.attestations);
    unverified(`--attestations: ${detail}`, {}, release);
    assert.equal(ghCalls(release).version, null);
  }
  // The order of the statements and what else they hold do not matter.
  const release = copyOf(clean);
  release.attestations.attestations.reverse();
  release.attestations.more = true;
  expectPublished(release);
});

test("the version of gh: 2.102.0 or later, and nothing that has to be guessed", () => {
  const said = (stdout, status = 0) => ({ gh: { version: { stdout, status } } });
  for (const version of ["2.101.0", "2.101.99", "1.200.0", "0.0.0", "2.102", "2.102.0-rc.1"]) {
    unverified("--gh: version", said(`gh version ${version} (2001-01-01)\n`));
  }
  for (const text of ["", "SECRET\n", "\ngh version 2.102.0 (x)\n", "git version 2.102.0\n"]) {
    unverified("--gh: version", said(text));
  }
  unverified("--gh: version", said(VERSION_TEXT, 1));
  assert.equal(ghCalls(clean).verify, null);
  for (const version of ["2.102.0", "2.102.1", "2.108.0", "3.0.0", "10.1.0"]) {
    const { publication } = expectPublished(clean, said(`gh version ${version} (2001-01-01)\n`));
    assert.equal(publication.value.gh.version, version);
  }
});

test("a gh that cannot be read, does not start, or is gone before the second call", () => {
  const release = copyOf(clean);
  const large = join(release.root, "large-gh");
  writeFileSync(large, "", { mode: 0o755 });
  truncateSync(large, 256 * MIB + 1);
  unverified("--gh", { options: { gh: large } }, release);
  const hidden = join(release.root, "hidden-gh");
  writeFileSync(hidden, "#!/bin/sh\n", { mode: 0o111 });
  // The super-user reads it all the same.
  if (process.getuid() !== 0) unverified("--gh", { options: { gh: hidden } }, release);
  for (const text of ["no program\0", "#!/absent/interpreter\n"]) {
    const gh = join(release.root, `broken-${text.length}`);
    writeFileSync(gh, text, { mode: 0o755 });
    unverified("--gh: version", { options: { gh } }, release);
  }
  const change = { gh: { version: { remove: release.gh } } };
  unverified("--gh: attestation verify", change, release);
  release.gh = standIn(release.root);
  expectPublished(release);
});

test("files of exactly the size that is allowed", () => {
  const release = copyOf(clean);
  const full = (bytes, fill) => Buffer.concat([bytes, Buffer.alloc(32 * MIB - bytes.length, fill)]);
  const gh = program(join(release.root, "full-gh"), `exec '${release.gh}' "$@"`);
  truncateSync(gh, 256 * MIB);
  expectPublished(release, {
    options: { gh },
    bytes: {
      registry: full(Buffer.from(JSON.stringify(clean.registry)), " "),
      attestations: full(Buffer.from(JSON.stringify(clean.attestations)), " "),
      "trusted-root": full(TRUSTED_ROOT, "\n"),
    },
  });
  // Read whole, so that it is refused for what it holds.
  const archive = join(release.root, "full-archive");
  writeFileSync(archive, "");
  truncateSync(archive, 64 * MIB);
  const change = { options: { "published-archive": archive } };
  expectUnpublished(release, "registry-mismatch: --registry: dist.integrity", change);
});

test("a gh that fails, says nothing, says too much or something malformed", () => {
  const verify = (step) => ({ gh: { verify: step } });
  // Its answer is perfect; only the exit is not.
  for (const status of [1, 4]) unverified("--gh: attestation verify", verify({ status }));
  const endless = { stdout: " ".repeat(65536), endless: true };
  unverified("--gh: attestation verify", verify(endless));
  unverified("--gh: version", { gh: { version: endless } });
  // Its own exit is 0, but what it started goes on past the limit.
  unverified("--gh: attestation verify", verify({ later: true }));
  for (const [detail, stdout] of [
    ["JSON", ""],
    ["JSON", "SECRET"],
    ["JSON", '[{"verificationResult":'],
    ["JSON", '["\xff"]'],
    ["a repeated key", '[{"verificationResult":{},"verificationResult":{}}]'],
    ["one entry", "{}"],
    ["one entry", "null"],
    ["one entry", "[]"],
  ]) {
    unverified(`--gh: ${detail}`, verify({ stdout }));
  }
  unverified("--gh: one entry", { gh: { answer: (said) => [...said, ...said] } });
  // Perfect, but an object that only looks like a list of one.
  unverified("--gh: one entry", { gh: { answer: ([entry]) => ({ 0: entry, length: 1 }) } });
});

test("a gh that never ends is stopped, and leaves no folder", () => {
  const release = copyOf(clean);
  release.tool = toolCheckout(release.root);
  const script = join(release.tool, "scripts/reconcile-release.mjs");
  const text = readFileSync(script, "utf8");
  const short = text.replace("const GH_TIMEOUT = 2 * 60 * 1000;", "const GH_TIMEOUT = 3000;");
  assert.notEqual(short, text);
  writeFileSync(script, short);
  git(release.root, release.tool, "commit", "-q", "-a", "-m", "a shorter limit");
  unverified("--gh: version", { gh: { version: { hang: true } } }, release);
  unverified("--gh: attestation verify", { gh: { verify: { hang: true } } }, release);
});

const CERTIFICATE = "signature.certificate";
const REPO_URL = "https://github.com/mnaimfaizy/agent-kit";
const WORKFLOWS = `${REPO_URL}/.github/workflows`;
const RUNS = `${REPO_URL}/actions/runs`;
const upper = TAG.toUpperCase();

// For each key, answers that are not the release's.
const LIES = {
  [`${CERTIFICATE}.subjectAlternativeName`]: [
    `${WORKFLOWS}/publish-cli.yml.other.yml@refs/tags/${TAG}`,
    `${WORKFLOWS}/ci.yml@refs/tags/${TAG}`,
    `${WORKFLOWS}/publish-cli.yml@refs/tags/${upper}`,
    `${WORKFLOWS}/publish-cli.yml@refs/heads/main`,
    `https://github.com/another/agent-kit/.github/workflows/publish-cli.yml@refs/tags/${TAG}`,
  ],
  [`${CERTIFICATE}.issuer`]: ["https://token.actions.githubusercontent.com/another"],
  [`${CERTIFICATE}.sourceRepositoryURI`]: [
    "https://github.com/another/agent-kit",
    `${REPO_URL}-other`,
    "https://github.com/MNaimFaizy/agent-kit",
  ],
  [`${CERTIFICATE}.sourceRepositoryRef`]: [
    "refs/tags/v7.1.0-beta.2",
    `refs/tags/${upper}`,
    `refs/heads/${TAG}`,
    TAG,
  ],
  [`${CERTIFICATE}.sourceRepositoryDigest`]: ["1".repeat(40), SKIP ? "" : clean.commits.candidate],
  [`${CERTIFICATE}.runnerEnvironment`]: ["self-hosted"],
  [`${CERTIFICATE}.runInvocationURI`]: [
    `${RUNS}/1`,
    `${RUNS}/0/attempts/1`,
    `${RUNS}/1/attempts/0`,
    `${RUNS}/1/attempts/1/`,
    `${RUNS}/1/attempts/1\n`,
    `x${RUNS}/1/attempts/1`,
    "https://github.com/another/agent-kit/actions/runs/1/attempts/1",
  ],
  "statement.predicateType": ["https://slsa.dev/provenance/v0.2"],
  "statement.subject": [[]],
  "statement.subject[0].digest.sha512": ["0".repeat(128)],
};

/** Applies `change(holder, key)` where a path of `LIES` points. */
function edit(said, path, change) {
  const keys = path.replace("[0]", ".0").split(".");
  const last = keys.pop();
  const holder = keys.reduce((at, key) => at[key], said[0].verificationResult);
  change(holder, last);
}

for (const [path, values] of Object.entries(LIES)) {
  test(`a gh that exits 0 and lies about ${path}`, () => {
    const lie = (change) =>
      unverified(`--gh: verificationResult.${path}`, {
        gh: { answer: (said) => edit(said, path, change) },
      });
    lie((at, key) => delete at[key]);
    lie((at, key) => (at[key] = null));
    // A list of the right text is that text to a careless comparison.
    if (path !== "statement.subject") lie((at, key) => (at[key] = [at[key]]));
    for (const value of values) lie((at, key) => (at[key] = value));
  });
}

test("a subject of two, in upper case, or for another archive", () => {
  const lie = (key, change) =>
    unverified(`--gh: verificationResult.statement.${key}`, {
      gh: { answer: ([entry]) => change(entry.verificationResult.statement) },
    });
  lie("subject", (statement) => void statement.subject.push(statement.subject[0]));
  lie("subject", (statement) => {
    statement.subject = { 0: statement.subject[0], length: 1 };
  });
  lie("subject[0].digest.sha512", ({ subject: [{ digest }] }) => {
    digest.sha512 = digest.sha512.toUpperCase();
  });
  // A true statement about the prepared archive says nothing of this one.
  const release = copyOf(clean);
  const prepared = readFileSync(clean.archive);
  republished(release, recompressed(prepared));
  let own;
  expectPublished(clean, { gh: { answer: (said) => void (own = structuredClone(said)) } });
  unverified(
    "--gh: verificationResult.statement.subject[0].digest.sha512",
    { gh: { answer: () => own } },
    release,
  );
});

test("only what gh verified is read, never the bundle's own text beside it", () => {
  const key = `verificationResult.${CERTIFICATE}.subjectAlternativeName`;
  unverified(`--gh: ${key}`, {
    gh: {
      answer: ([entry]) => {
        entry.attestation = entry.verificationResult;
        delete entry.verificationResult;
      },
    },
  });
  expectPublished(clean, {
    gh: { answer: ([entry]) => void (entry.attestation = { statement: "another" }) },
  });
});
