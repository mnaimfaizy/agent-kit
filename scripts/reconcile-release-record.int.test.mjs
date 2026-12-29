// `record`, with what the real verifier says about `expected.json`: its own
// lines are recorded, and each fault differs from them in one point.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test as nodeTest } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { serialise } from "./candidate-manifest.mjs";
import {
  SKIP,
  argsOf,
  checkRefusal,
  copyOf,
  expectPublished,
  git,
  makeRelease,
  publish,
  recompressed,
  recordOptions,
  repacked,
  republished,
  runTool,
  sha256,
} from "./reconcile-release-fixtures.mjs";
import {
  checkArgs,
  expectRefused,
  expectVerified,
  installArgs,
  prefixFolder,
  runVerifier,
  toolPath,
} from "./verify-cli-package-fixtures.mjs";

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const clean = SKIP ? null : publish(makeRelease());
const published = SKIP ? null : expectPublished(clean);
const QUALIFICATION = "5".repeat(64);

/** The archive and expected.json in folders of their own, as the verifier wants them. */
function forVerifier(release, { expected }, archive = readFileSync(release.publishedArchive)) {
  const folder = mkdtempSync(join(release.root, "fetched-"));
  const path = join(folder, "package.tgz");
  writeFileSync(path, archive);
  return { expected: expected.path, digest: expected.sha256, archive: path };
}

const verifier = (args) =>
  runVerifier(args, {
    script: join(clean.tool, "scripts/verify-cli-package.mjs"),
    path: toolPath("/usr/bin", "/bin"),
    umask: "022",
  });

/**
 * What an ordinary install leaves in an empty prefix. A person names the
 * package and npm fetches it; a test has only the archive.
 */
function ordinaryInstall(root, archive) {
  const prefix = prefixFolder(root);
  const own = mkdtempSync(join(root, "npm-"));
  for (const name of ["user", "global"]) writeFileSync(join(own, name), "");
  const run = spawnSync(
    "sh",
    [
      ...["-c", 'umask 022 && exec npm "$@"', "npm"],
      ...["install", "--global", "--prefix", prefix, "--ignore-scripts", "--offline"],
      ...["--no-audit", "--no-fund", `--userconfig=${own}/user`, `--globalconfig=${own}/global`],
      ...[`--cache=${own}/cache`, archive],
    ],
    { cwd: own, env: { PATH: toolPath("/usr/bin", "/bin"), HOME: own }, encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  return prefix;
}

/** Both real lines for one release, as the verifier printed them. */
function linesOf(release, result) {
  const given = forVerifier(release, result);
  const install = verifier(installArgs(given, prefixFolder(release.root)));
  const second = ordinaryInstall(release.root, given.archive);
  const check = verifier(checkArgs(given, second));
  expectVerified(install);
  expectVerified(check);
  return { given, second, install: install.stdout, check: check.stdout };
}

const real = SKIP ? null : linesOf(clean, published);
const lineOf = (value) => Buffer.concat([serialise(value), Buffer.from("\n")]);

/** The options of `record` for the genuine release; `change` replaces a file's bytes. */
function optionsFor(change = {}, more = {}, release = clean) {
  const files = mkdtempSync(join(release.root, "lines-"));
  const held = {
    publication: published.publication.bytes,
    expected: published.expected.bytes,
    "install-line": real.install,
    "check-line": real.check,
    ...change,
  };
  const options = { "qualification-sha256": QUALIFICATION };
  for (const [name, bytes] of Object.entries(held)) {
    options[name] = join(files, name);
    writeFileSync(options[name], bytes);
    if (!name.endsWith("-line")) options[`${name}-sha256`] = sha256(bytes);
  }
  return recordOptions(release, { ...options, ...more });
}

function refused(line, change, more, release = clean) {
  const options = optionsFor(change, more, release);
  checkRefusal(runTool(release, argsOf(options, "record")), line);
  assert.deepEqual(readdirSync(options.out), []);
}

function passes(change) {
  const options = optionsFor(change);
  const done = runTool(clean, argsOf(options, "record"));
  assert.equal(done.stderr, "");
  assert.equal(done.status, 0);
  assert.deepEqual(readdirSync(options.out), ["publication-record.json"]);
  const bytes = readFileSync(join(options.out, "publication-record.json"));
  assert.equal(done.stdout, `publication-record.json sha256: ${sha256(bytes)}\n`);
  const record = JSON.parse(bytes.toString("utf8"));
  assert.ok(serialise(record).equals(bytes), "canonical bytes");
  return record;
}

test("the verifier's own lines give a record of everything, and of nothing else", () => {
  const record = passes();
  assert.deepEqual(record, {
    version: 1,
    tool: { commit: git(clean.root, clean.tool, "rev-parse", "HEAD") },
    publication: published.publication.value,
    publication_sha256: published.publication.sha256,
    archive_install: JSON.parse(real.install),
    registry_install: JSON.parse(real.check),
    qualification_sha256: QUALIFICATION,
  });
  const schema = new URL("./release-publication-record.schema.json", import.meta.url);
  assert.deepEqual(problems(JSON.parse(readFileSync(schema, "utf8")), record), []);
});

test("the verifier refuses a changed archive and a changed install with expected.json", () => {
  const change = (files) => (files["package/src/a.mjs"].text = "export const a = 2;\n");
  const other = repacked(readFileSync(clean.publishedArchive), change);
  const given = forVerifier(clean, published, other);
  expectRefused(verifier(installArgs(given, prefixFolder(clean.root))), "archive-digest");
  const prefix = ordinaryInstall(clean.root, given.archive);
  expectRefused(verifier(checkArgs(given, prefix)), "installed-content-differs");
  const edited = prefixFolder(clean.root);
  cpSync(real.second, edited, { recursive: true, verbatimSymlinks: true });
  appendFileSync(join(edited, "lib/node_modules/fixture-cli/README.md"), "more");
  expectRefused(verifier(checkArgs(real.given, edited)), "installed-content-differs");
});

test("the verifier accepts expected.json of a release whose digest differs", () => {
  const release = republished(copyOf(clean), recompressed(readFileSync(clean.archive)));
  const result = expectPublished(release, { options: { "digest-reason": "Made up." } });
  const { install, check } = linesOf(release, result);
  const record = passes({
    publication: result.publication.bytes,
    expected: result.expected.bytes,
    "install-line": install,
    "check-line": check,
  });
  assert.equal(record.publication.digest, "differs");
  // Each file is good, but the lines are of another release's identity.
  refused("install-unverified: --install-line: expected_sha256", {
    publication: result.publication.bytes,
    expected: result.expected.bytes,
  });
});

const changedPublication = (change) => {
  const value = structuredClone(published.publication.value);
  change(value);
  return serialise(value);
};
const changedExpected = (change) => {
  const value = structuredClone(published.expected.value);
  change(value);
  const expected = serialise(value);
  const publication = changedPublication((own) => (own.expected_sha256 = sha256(expected)));
  return { expected, publication };
};

test("publication-invalid: a file that is not the one its digest names, or cannot be read", () => {
  const large = join(clean.root, "large");
  writeFileSync(large, "");
  truncateSync(large, 32 * 1024 * 1024 + 1);
  for (const name of ["publication", "expected"]) {
    const line = `publication-invalid: --${name}`;
    refused(`${line}-sha256`, {}, { [`${name}-sha256`]: "0".repeat(64) });
    for (const path of [clean.repo, join(clean.root, "absent"), "/dev/null", large]) {
      refused(line, {}, { [name]: path });
    }
  }
});

test("publication-invalid: publication.json is not well formed", () => {
  const { value } = published.publication;
  const line = "publication-invalid: --publication";
  for (const [detail, publication] of [
    ["JSON", "{"],
    ["JSON", "[]"],
    ["version: must be one of 1", changedPublication((own) => (own.version = 2))],
    ['the file: unknown key "approved"', changedPublication((own) => (own.approved = true))],
    ["the file: the run_url key is missing", changedPublication((own) => delete own.run_url)],
    ["digest: must be one of same, differs", changedPublication((own) => (own.digest = ""))],
    ["canonical bytes", JSON.stringify(value, null, 2)],
  ]) {
    refused(`${line}: ${detail}`, { publication });
  }
});

test("self-verification: the tool's own revision is a commit that publication.json names", () => {
  const own = git(clean.root, clean.tool, "rev-parse", "HEAD");
  for (const which of ["candidate", "prepared"]) {
    const publication = changedPublication((value) => (value[which].commit = own));
    refused(`self-verification: --publication: ${which}.commit`, { publication });
  }
});

test("publication-invalid: a digest or a reason that its own two archives do not bear out", () => {
  const other = { sha256: "1".repeat(64), sha512: `sha512-${"A".repeat(86)}==` };
  const line = "publication-invalid: --publication";
  const differs = (own) => {
    own.digest = "differs";
    own.reason = "Made up.";
  };
  for (const [detail, change] of [
    ["digest", (own) => (own.prepared_archive.sha256 = other.sha256)],
    ["digest", (own) => (own.prepared_archive.sha512 = other.sha512)],
    ["digest", differs],
    ["reason", (own) => (own.reason = "Made up.")],
    [
      "reason",
      (own) => {
        own.prepared_archive = other;
        own.digest = "differs";
      },
    ],
  ]) {
    refused(`${line}: ${detail}`, { publication: changedPublication(change) });
  }
  passes({
    publication: changedPublication((own) => {
      own.prepared_archive = other;
      differs(own);
    }),
  });
});

test("publication-invalid: an expected.json of another run, or a bad one", () => {
  const other = republished(copyOf(clean), recompressed(readFileSync(clean.archive)));
  const { expected } = expectPublished(other, { options: { "digest-reason": "Made up." } });
  refused("publication-invalid: --publication: expected_sha256", { expected: expected.bytes });

  const line = "publication-invalid: --expected";
  refused(
    `${line}: kind: must be one of release`,
    changedExpected((own) => (own.kind = "candidate")),
  );
  const loose = Buffer.from(JSON.stringify(published.expected.value, null, 2));
  refused(`${line}: canonical bytes`, {
    expected: loose,
    publication: changedPublication((own) => (own.expected_sha256 = sha256(loose))),
  });
  for (const [key, change] of [
    ["tag", (own) => (own.tag = "v7.1.0-beta.2")],
    ["repository.commit", (own) => (own.repository.commit = clean.commits.candidate)],
    ["repository.tree", (own) => (own.repository.tree = "1".repeat(40))],
    ["archive.sha256", (own) => (own.archive.sha256 = "1".repeat(64))],
    ["archive.sha512", (own) => (own.archive.sha512 = `sha512-${"A".repeat(86)}==`)],
  ]) {
    refused(`${line}: ${key}`, changedExpected(change));
  }
});

const LINES = ["install-line", "check-line"];
const textOf = (name) => (name === "install-line" ? real.install : real.check);
/** One of the two lines with a change that keeps its canonical bytes. */
const changedLine = (name, change) => {
  const value = JSON.parse(textOf(name));
  change(value);
  return { [name]: lineOf(value) };
};

test("install-unverified: a line that is missing, unreadable or not what the verifier prints", () => {
  const large = join(clean.root, "large-line");
  writeFileSync(large, "");
  truncateSync(large, 1024 * 1024 + 1);
  const full = join(clean.root, "full-line");
  writeFileSync(full, "");
  truncateSync(full, 1024 * 1024);
  for (const name of LINES) {
    const line = `install-unverified: --${name}`;
    refused(`${line}: the last line break`, {}, { [name]: full });
    for (const path of [clean.repo, join(clean.root, "absent"), "/dev/null", large]) {
      refused(line, {}, { [name]: path });
    }
    const text = textOf(name);
    const value = JSON.parse(text);
    const { installed: _, ...rest } = value;
    for (const [detail, bytes] of [
      ["the last line break", ""],
      ["the last line break", text.trimEnd()],
      ["the last line break", `${text} `],
      ["JSON", "\n"],
      ["JSON", "refused: archive-digest: sha256\n"],
      ["JSON", `${text}${text}`],
      ["canonical bytes", `${text}\n`],
      ["canonical bytes", ` ${text}`],
      ["canonical bytes", text.replace("\n", "\r\n")],
      ["canonical bytes", `${JSON.stringify(value, null, 2)}\n`],
      ['the file: unknown key "passed"', lineOf({ ...value, passed: true })],
      ["version: must be one of 1", lineOf({ ...value, version: 2 })],
      ["the file: the installed key is missing", lineOf(rest)],
    ]) {
      refused(`${line}: ${detail}`, { [name]: bytes });
    }
  }
});

test("install-unverified: a line for another identity, or by a verifier that may not judge", () => {
  const { candidate, prepared } = clean.commits;
  for (const name of LINES) {
    for (const [key, change] of [
      ["kind", (own) => (own.kind = "candidate")],
      ["expected_sha256", (own) => (own.expected_sha256 = "1".repeat(64))],
      ["product.name", (own) => (own.product.name = "another")],
      ["product.version", (own) => (own.product.version = "7.1.0-beta.2")],
      ["archive.sha256", (own) => (own.archive.sha256 = "1".repeat(64))],
      ["verifier.commit", (own) => (own.verifier.commit = null)],
      ["verifier.commit", (own) => (own.verifier.commit = candidate)],
      ["verifier.commit", (own) => (own.verifier.commit = prepared)],
      ["verifier.from_expected", (own) => (own.verifier.from_expected = true)],
    ]) {
      refused(`install-unverified: --${name}: ${key}`, changedLine(name, change));
    }
  }
  // Another reviewed revision than the tool's own may have run the verifier.
  passes(changedLine("check-line", (own) => (own.verifier.commit = "1".repeat(40))));
});

/** The line as the verifier would print it for another prefix. */
const movedTo = (prefix) => (own) => {
  own.prefix = prefix;
  own.package_root = join(prefix, "lib/node_modules", own.product.name);
};

test("install-unverified: a package root that is not the one of its prefix and package", () => {
  for (const name of LINES) {
    const { prefix, package_root: root } = JSON.parse(textOf(name));
    const [other] = LINES.filter((line) => line !== name);
    for (const value of [
      "/elsewhere",
      prefix,
      `${root}/`,
      `${root}-other`,
      join(prefix, "lib/node_modules/another"),
      JSON.parse(textOf(other)).package_root,
    ]) {
      const line = changedLine(name, (own) => (own.package_root = value));
      refused(`install-unverified: --${name}: package_root`, line);
    }
  }
});

test("install-unverified: a prefix that the verifier would not print", () => {
  for (const name of LINES) {
    const { prefix } = JSON.parse(textOf(name));
    for (const value of [`${prefix}/`, `${prefix}/../other`, `/${prefix}`]) {
      refused(`install-unverified: --${name}: prefix`, changedLine(name, movedTo(value)));
    }
  }
});

test("install-unverified: two lines that are not of two equal installs", () => {
  const line = "install-unverified: --check-line";
  const { prefix } = JSON.parse(real.install);
  refused(`${line}: prefix`, { "check-line": real.install });
  refused(`${line}: prefix`, { "install-line": real.check });
  for (const other of [prefix, `${prefix}/inner`, join(prefix, ".."), "/"]) {
    refused(`${line}: prefix`, changedLine("check-line", movedTo(other)));
  }
  passes(changedLine("check-line", movedTo(`${prefix}-other`)));
  refused(
    `${line}: installed`,
    changedLine("check-line", (own) => (own.installed = "1".repeat(64))),
  );
  refused(
    `${line}: commands`,
    changedLine("check-line", (own) => (own.commands[0].target = "../another")),
  );
});

test("the earlier reason wins", () => {
  const own = git(clean.root, clean.tool, "rev-parse", "HEAD");
  const absent = join(clean.root, "absent");
  // In the order of the refusals, each with every later one beside it.
  const later = { "check-line": absent };
  refused("install-unverified: --check-line", { "install-line": "{\n" }, later);
  refused(
    "install-unverified: --check-line: JSON",
    { ...changedLine("install-line", (value) => (value.kind = "candidate")), "check-line": "{\n" },
    {},
  );
  const both = {
    ...changedLine("install-line", (value) => (value.verifier.commit = null)),
    ...changedLine("check-line", (value) => (value.kind = "candidate")),
  };
  refused("install-unverified: --check-line: kind", both);
  const rootFirst = {
    ...changedLine("install-line", (value) => (value.package_root = "/elsewhere")),
    ...changedLine("check-line", (value) => (value.verifier.commit = null)),
  };
  refused("install-unverified: --check-line: verifier.commit", rootFirst);
  const beforePair = changedLine("check-line", (value) => {
    movedTo(JSON.parse(real.install).prefix)(value);
    value.package_root = "/elsewhere";
  });
  refused("install-unverified: --check-line: package_root", beforePair);
  const verifierFirst = {
    ...changedLine("install-line", (value) => (value.prefix = JSON.parse(real.check).prefix)),
    ...changedLine("check-line", (value) => (value.verifier.commit = null)),
  };
  refused("install-unverified: --check-line: verifier.commit", verifierFirst);
  const tag = changedExpected((value) => (value.tag = "v7.1.0-beta.2"));
  refused("publication-invalid: --expected: tag", tag, later);
  refused("publication-invalid: --expected", {}, { ...later, expected: absent });
  const untrue = changedPublication((value) => (value.digest = "differs"));
  refused(
    "publication-invalid: --publication: digest",
    { publication: untrue },
    { ...later, expected: absent },
  );
  const self = changedPublication((value) => (value.candidate.commit = own));
  refused(
    "self-verification: --publication: candidate.commit",
    { publication: self },
    { ...later, expected: absent },
  );
  refused(
    "publication-invalid: --publication-sha256",
    { publication: self },
    { "publication-sha256": "0".repeat(64) },
  );
  const release = copyOf(clean);
  release.tool = join(release.root, "tool");
  cpSync(clean.tool, release.tool, { recursive: true });
  writeFileSync(join(release.tool, "untracked"), "");
  refused("tool-unclean: untracked", {}, { publication: absent }, release);
  refused("usage: --qualification-sha256", {}, { "qualification-sha256": "x" }, release);
});

test("a result that cannot be written leaves nothing", () => {
  const options = optionsFor();
  const done = runTool(clean, argsOf(options, "record"), { blocks: 1 });
  assert.equal(done.stderr, "failed: unexpected error\n");
  assert.equal(done.stdout, "");
  assert.equal(done.status, 1);
  assert.deepEqual(readdirSync(options.out), []);
  mkdirSync(join(options.out, "kept"));
  checkRefusal(runTool(clean, argsOf(options, "record")), "usage: --out");
});
