#!/usr/bin/env node
// Maintainer tooling: writes and checks an approval set, the Release approval
// of one published release with the files it names. It reads them as data and
// Git's objects of its own clone, runs none of them, and reaches no network.
// The commands and the refusals are in docs/design/release-approval.md.
// See ADR 0076

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { serialise } from "./candidate-manifest.mjs";
import { Refusal as VerifierRefusal, readExpected } from "./verify-cli-package.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const ROOT = realpathSync(dirname(dirname(SCRIPT)));
const APPROVAL_SCHEMA = "./release-approval.schema.json";
const RECORD_SCHEMA = "./release-publication-record.schema.json";
// Parsed only where it is used: a damaged one would otherwise end the run in
// Node's own words.
const schemaOf = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));

const PUBLISHED = "release-approvals";
const APPROVAL = "approval.json";
const EXPECTED = "expected.json";
const VERIFIER = "verifier";
// Those of version 1 of the approval, in byte order. Not the resolver's list,
// which may change: a set published before that must still be read.
const VERIFIER_PATHS = [
  "cli/src/harness/custom/schema.mjs",
  "scripts/candidate-manifest.mjs",
  "scripts/candidate-manifest.schema.json",
  "scripts/cli-package-expected.schema.json",
  "scripts/verify-cli-package.mjs",
];
const SET_FILES = [APPROVAL, EXPECTED, ...VERIFIER_PATHS.map((path) => `${VERIFIER}/${path}`)];
// Each folder after the one that holds it.
const SET_FOLDERS = [
  ...new Set(
    SET_FILES.flatMap((path) =>
      path
        .split("/")
        .slice(0, -1)
        .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
    ),
  ),
];
// All null, or all set. Their signature is not judged here: a later commit may
// hold another key.
const SIGNED_FIELDS = ["signature", "expires", "use"];

const PACKAGE = "@mnaimfaizy/agent-kit";
// Copies of the resolver's, which does not export them;
// scripts/release-approval.static.test.mjs holds them equal.
const PIN_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+\.\d+)?$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const MAX_APPROVAL = 64 * 1024;
const MAX_FILE = 32 * 1024 * 1024;
// Never `os.tmpdir()`: it reads TMPDIR, and the tool reads no environment
// variable but PATH.
const TEMP_ROOT = "/tmp";

const MAKE_OPTIONS = ["record", "record-sha256", "expected", "verifier-commit", "approver", "out"];
const COMMANDS = {
  make: { values: MAKE_OPTIONS, required: MAKE_OPTIONS, flags: [], folder: false },
  check: { values: ["published"], required: [], flags: ["without-history"], folder: true },
  "check-all": { values: [], required: [], flags: [], folder: false },
};

const NOT_PROVEN = [
  "not compared with a published set",
  "not proven: the archive's digests, the record's digest and approver",
];

export class Refusal extends Error {
  constructor(reason, detail) {
    super(`refused: ${reason}: ${oneLine(detail)}`);
    this.reason = reason;
    this.detail = detail;
  }
}

const refuse = (reason, detail) => {
  throw new Refusal(reason, detail);
};

// A path or a key comes from a set under check, and could otherwise add a line
// of its own to the output.
const oneLine = (text) =>
  text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

/** Runs `use`; the detail of any refusal in it starts with `where`. */
function within(where, use) {
  try {
    return use();
  } catch (e) {
    if (!(e instanceof Refusal)) throw e;
    return refuse(e.reason, `${where}: ${e.detail}`);
  }
}

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// Absolute entries alone: a relative or empty one would find a `git` in
// whatever folder the caller stands in.
const SEARCH = (process.env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder));
const SEARCH_PATH = SEARCH.join(delimiter);
// Node adds NODE_V8_COVERAGE to any child whose environment does not name it.
const childEnv = (home) => ({ PATH: SEARCH_PATH, HOME: home, NODE_V8_COVERAGE: undefined });

function onPath(name) {
  for (const folder of SEARCH) {
    const candidate = join(folder, name);
    try {
      const info = statSync(candidate);
      if (info.isFile() && (info.mode & 0o111) !== 0) return candidate;
    } catch {
      // Not in this folder.
    }
  }
  return null;
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!Object.hasOwn(COMMANDS, command ?? "")) refuse("usage", "command");
  const { values, required, flags, folder } = COMMANDS[command];
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith("-")) {
      if (!folder || rest[i] === "" || Object.hasOwn(options, "folder")) refuse("usage", "folder");
      options.folder = rest[i];
      continue;
    }
    const match = /^--([a-z0-9-]+)(?:=(.*))?$/s.exec(rest[i]);
    const name = match?.[1];
    const isFlag = flags.includes(name);
    if (!match || !(isFlag || values.includes(name))) refuse("usage", "option");
    if (Object.hasOwn(options, name)) refuse("usage", `--${name}`);
    let value = match[2];
    if (isFlag) {
      if (value !== undefined) refuse("usage", `--${name}`);
      value = true;
    } else if (value === undefined) {
      if (i + 1 >= rest.length) refuse("usage", `--${name}`);
      value = rest[++i];
    }
    if (value === "") refuse("usage", `--${name}`);
    options[name] = value;
  }
  for (const name of required) if (!Object.hasOwn(options, name)) refuse("usage", `--${name}`);
  if (folder && !Object.hasOwn(options, "folder")) refuse("usage", "folder");
  return { command, options };
}

const realFolder = (path) => {
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : null;
  } catch {
    return null;
  }
};

const inside = (child, parent) => {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel));
};

const FALSE = new Set(["false", "no", "off", "0"]);

const isPartial = ([key, value]) => {
  const lower = key.toLowerCase();
  return (
    lower === "extensions.partialclone" ||
    /^remote\..*\.partialclonefilter$/.test(lower) ||
    (/^remote\..*\.promisor$/.test(lower) && !FALSE.has(value.toLowerCase()))
  );
};

/** The tool's own clone, read with commands that change nothing. */
function openClone(home) {
  const program = onPath("git");
  const git = (args) => {
    const run = spawnSync(
      program,
      [
        ...["--no-replace-objects", "-c", "core.fsmonitor=false"],
        // Ancestry can otherwise come from a file beside the objects.
        ...["-c", "core.commitGraph=false"],
        ...args,
      ],
      {
        cwd: ROOT,
        env: childEnv(home),
        maxBuffer: 2 * MAX_FILE,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return { status: run.error ? null : run.status, stdout: run.stdout, stderr: run.stderr };
  };
  const text = (args) => {
    const run = git(args);
    return run.status === 0 ? run.stdout.toString("utf8").replace(/\n$/, "") : null;
  };

  const version = program && /^git version (\d+)\.(\d+)/.exec(text(["--version"]) ?? "");
  if (!version || +version[1] < 2 || (+version[1] === 2 && +version[2] < 41)) {
    refuse("usage", "git");
  }

  // Before any object is read: in a partial clone git would fetch a missing
  // one, and the others show another history than the real one.
  let fit = false;
  const checkFit = () => {
    if (fit) return;
    const unfit = (what) => refuse("history", what);
    const top = text(["rev-parse", "--show-toplevel"]);
    if (top === null || realFolder(top) !== ROOT) unfit("no clone");
    if (text(["rev-parse", "--is-shallow-repository"]) !== "false") unfit("shallow");
    const config = text(["config", "-z", "--list"]);
    const entries = config?.split("\0").map((item) => {
      const cut = item.indexOf("\n");
      return cut < 0 ? [item, ""] : [item.slice(0, cut), item.slice(cut + 1)];
    });
    if (entries === undefined || entries.some(isPartial)) unfit("partial clone");
    if (text(["for-each-ref", "--format=%(refname)", "refs/replace/"]) !== "") {
      unfit("refs/replace/");
    }
    const grafts = text(["rev-parse", "--git-path", "info/grafts"]);
    if (grafts === null || !isAbsent(resolve(ROOT, grafts))) unfit("info/grafts");
    fit = true;
  };

  return {
    git,
    checkFit,
    format: () => text(["rev-parse", "--show-object-format"]),
    resolved: (commit, kind) => text(["rev-parse", "--verify", "--quiet", `${commit}^{${kind}}`]),
    isAncestor: (older, newer) => {
      const { status, stderr } = git(["merge-base", "--is-ancestor", older, newer]);
      // Git 2.43 also exits 1, the status for no ancestor, when it cannot read
      // a commit between the two. Anything it prints there is taken as that.
      if (status !== 0 && (status !== 1 || stderr.length > 0)) refuse("history", "merge-base");
      return status === 0;
    },
    /** The bytes of a regular file in one commit, or null. */
    file: (commit, path) => {
      const entry = text(["ls-tree", "-z", "--full-tree", commit, "--", path]);
      const match = /^100(?:644|755) blob ([0-9a-f]+)\t([^\0]*)\0$/.exec(entry ?? "");
      if (match === null || match[2] !== path) return null;
      const read = git(["cat-file", "blob", match[1]]);
      return read.status === 0 && read.stdout.length <= MAX_FILE ? read.stdout : null;
    },
  };
}

function isAbsent(path) {
  try {
    lstatSync(path);
    return false;
  } catch (e) {
    return e.code === "ENOENT";
  }
}

/**
 * Runs `use` with this script's own clone, and removes the home `git` was
 * given. The maintainer's tool for signed files reads through it too.
 */
export function withClone(use) {
  const temp = mkdtempSync(join(TEMP_ROOT, `release-approval-${process.pid}-`));
  try {
    const home = join(temp, "home");
    mkdirSync(home);
    return use(openClone(home));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** A regular file's bytes, or null; `flags` may refuse to follow a link. */
function readBounded(path, limit, flags = 0) {
  let file;
  try {
    // Without O_NONBLOCK, opening a named pipe would wait for a writer.
    file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | flags);
    const info = fstatSync(file);
    if (!info.isFile() || info.size > limit) return null;
    const bytes = Buffer.alloc(info.size + 1);
    let length = 0;
    for (;;) {
      const count = readSync(file, bytes, length, bytes.length - length, null);
      length += count;
      if (count === 0) return bytes.subarray(0, length);
      if (length === bytes.length) return null;
    }
  } catch {
    return null;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

const kindOf = (path) => {
  try {
    const info = lstatSync(path);
    return info.isDirectory() ? "folder" : info.isFile() ? "file" : "other";
  } catch {
    return null;
  }
};

// A name that is not UTF-8 comes back with a replacement character, which no
// name that is allowed holds.
const namesIn = (path) =>
  readdirSync(path, { encoding: "buffer" })
    .sort(Buffer.compare)
    .map((raw) => raw.toString("utf8"));

/** Whether a folder can be listed and holds nothing. */
function isEmpty(folder) {
  try {
    return readdirSync(folder).length === 0;
  } catch {
    return false;
  }
}

/** Row 2: the bytes of exactly the seven files, by path. */
function readSet(top) {
  const bad = (path) => refuse("set-files", path);
  const files = new Map();
  const walk = (folder) => {
    let names;
    try {
      names = namesIn(join(top, folder));
    } catch {
      bad(folder === "" ? "." : folder);
    }
    for (const name of names) {
      const path = folder === "" ? name : `${folder}/${name}`;
      const kind = kindOf(join(top, path));
      if (kind === "folder" && SET_FOLDERS.includes(path)) {
        walk(path);
      } else if (kind === "file" && SET_FILES.includes(path)) {
        const limit = path === APPROVAL ? MAX_APPROVAL : MAX_FILE;
        files.set(path, readBounded(join(top, path), limit, constants.O_NOFOLLOW) ?? bad(path));
      } else {
        bad(path);
      }
    }
  };
  walk("");
  for (const path of SET_FILES) if (!files.has(path)) bad(path);
  return files;
}

/** Rows 3 and 4: the approval alone. */
function readApproval(bytes) {
  const invalid = (what) => refuse("approval-invalid", `${APPROVAL}: ${what}`);
  let approval;
  try {
    approval = JSON.parse(utf8.decode(bytes));
  } catch {
    invalid("JSON");
  }
  if (!isObject(approval)) invalid("JSON");
  const [problem] = problems(schemaOf(APPROVAL_SCHEMA), approval);
  // A problem starts with its place, and no message may hold one of the three values.
  const unfit = () => invalid(SIGNED_FIELDS.join(", "));
  if (SIGNED_FIELDS.some((key) => problem?.startsWith(`${key}: `))) unfit();
  if (problem !== undefined) invalid(problem);
  const unset = SIGNED_FIELDS.filter((key) => approval[key] === null).length;
  if (unset !== 0 && unset !== SIGNED_FIELDS.length) unfit();
  if (!serialise(approval).equals(bytes)) invalid("canonical bytes");
  if (!LOGIN.test(approval.approver)) invalid("approver");
  if (approval.product.name !== PACKAGE) invalid("product.name");
  if (!PIN_VERSION.test(approval.product.version)) invalid("product.version");
  const paths = approval.verifier.files.map((file) => file.path);
  if (
    paths.length !== VERIFIER_PATHS.length ||
    paths.some((path, i) => path !== VERIFIER_PATHS[i])
  ) {
    invalid("verifier.files");
  }
  return approval;
}

/**
 * Row 7: a release's expected identity as the verifier reads it, from the file
 * at `path` that holds `bytes`. `want` gives the values it must have, by key.
 */
function readIdentity(where, path, bytes, digest, want) {
  const differs = (detail) => refuse("expected-identity", detail);
  let found;
  try {
    found = readExpected(path, digest);
  } catch (e) {
    if (!(e instanceof VerifierRefusal)) throw e;
    // The verifier's own detail can hold what the file held.
    differs(where);
  }
  if (found.kind !== "release") differs(`${where}: kind`);
  // The verifier gives back no tag and no tree. The digest makes these bytes
  // the ones it read.
  const { tag, repository } = JSON.parse(utf8.decode(bytes));
  const has = {
    "product.name": found.product.name,
    "product.version": found.product.version,
    "repository.commit": found.commit,
    "repository.tree": repository.tree,
    tag,
    "archive.sha256": found.archive.sha256,
    "archive.sha512": found.archive.sha512,
  };
  for (const [key, value] of Object.entries(want)) {
    if (has[key] !== value) differs(`${where}: ${key}`);
  }
  return repository;
}

/**
 * Row 8. Without a clone only equal commits are refused. `names` says where
 * each value stands, for the detail.
 */
function checkCommits(clone, verifier, { commit, tree, object_format: format }, names) {
  const differs = (detail) => refuse("verifier-commit", detail);
  if (verifier === commit) differs(`${names.verifier}: the release's own commit`);
  if (clone === null) return;
  clone.checkFit();
  if (clone.format() !== format) differs(`${names.expected}: repository.object_format`);
  if (clone.resolved(commit, "commit") !== commit) differs(names.release);
  if (clone.resolved(commit, "tree") !== tree) differs(`${names.expected}: repository.tree`);
  if (clone.resolved(verifier, "commit") !== verifier) differs(names.verifier);
  if (!clone.isAncestor(verifier, commit)) differs(`${names.verifier}: no ancestor`);
}

/**
 * Rows 3 to 9, on bytes already read. `expectedPath` is a file with the bytes
 * of expected.json, for the verifier's own reader.
 */
function judge(files, expectedPath, clone, { folderName, withdrawnToo = false } = {}) {
  const approval = readApproval(files.get(APPROVAL));
  const { product, release_commit: release, verifier } = approval;
  if (folderName !== undefined && folderName !== product.version) {
    refuse("set-files", "the folder's name");
  }
  if (approval.state !== "approved" && !withdrawnToo) refuse("withdrawn", `${APPROVAL}: state`);
  const inSet = (path) => `${VERIFIER}/${path}`;
  for (const [path, digest] of [
    [EXPECTED, approval.expected_sha256],
    ...verifier.files.map((file) => [inSet(file.path), file.sha256]),
  ]) {
    if (sha256(files.get(path)) !== digest) refuse("digest", path);
  }
  const repository = readIdentity(
    EXPECTED,
    expectedPath,
    files.get(EXPECTED),
    approval.expected_sha256,
    {
      "product.name": product.name,
      "product.version": product.version,
      "repository.commit": release,
      tag: `v${product.version}`,
    },
  );
  checkCommits(clone, verifier.commit, repository, {
    verifier: `${APPROVAL}: verifier.commit`,
    release: `${APPROVAL}: release_commit`,
    expected: EXPECTED,
  });
  if (clone !== null) {
    for (const path of VERIFIER_PATHS) {
      if (!clone.file(verifier.commit, path)?.equals(files.get(inSet(path)))) {
        refuse("verifier-file", inSet(path));
      }
    }
  }
  return approval;
}

function judgeFolder(top, clone, how) {
  const files = readSet(top);
  return { files, approval: judge(files, join(top, EXPECTED), clone, how) };
}

const summary = ({ files, approval }) => [
  `version: ${approval.product.version}`,
  `release commit: ${approval.release_commit}`,
  `verifier commit: ${approval.verifier.commit}`,
  `${APPROVAL} sha256: ${sha256(files.get(APPROVAL))}`,
  `${EXPECTED} sha256: ${sha256(files.get(EXPECTED))}`,
];

const COMPARED =
  "compared: the approval with each file it names, and the commits and the verifier files with this clone";
const WITHOUT_HISTORY = [
  "compared: the approval with each file it names",
  "not checked: that both commits exist, and the tree of the release's",
  "not checked: that the verifier's commit is a proper ancestor of the release's",
  "not checked: that the verifier files are those of the verifier's commit",
];

function runCheck(options) {
  const given = realFolder(options.folder) ?? refuse("usage", "folder");
  const other = options.published === undefined ? null : realFolder(options.published);
  if (options.published !== undefined) {
    if (other === null || inside(given, other) || inside(other, given)) {
      refuse("usage", "--published");
    }
  }
  const withoutHistory = options["without-history"] === true;
  if (withoutHistory && [given, other].some((top) => top !== null && inside(top, ROOT))) {
    refuse("usage", "--without-history");
  }

  const run = (clone) => {
    const published = other && within("--published", () => judgeFolder(other, clone));
    const set = judgeFolder(given, clone);
    if (published) {
      for (const [path, bytes] of set.files) {
        if (!bytes.equals(published.files.get(path))) refuse("published", path);
      }
    }
    return set;
  };
  const set = withoutHistory ? run(null) : withClone(run);

  const place = (top) => `${oneLine(top)}${inside(top, ROOT) ? " (working tree)" : ""}`;
  return [
    `set: ${place(given)}`,
    ...summary(set),
    ...(withoutHistory ? WITHOUT_HISTORY : [COMPARED]),
    ...(other === null
      ? NOT_PROVEN
      : [
          `equal to the folder at ${place(other)}`,
          "not known: whether that folder is the published one",
        ]),
    ...(withoutHistory ? ["this was not a full check"] : []),
  ];
}

const valueAt = (value, path) => path.split(".").reduce((v, key) => v[key], value);

/** The record, whose own values must agree; whether it is accepted, no file says. */
function readRecord(options) {
  const invalid = (detail) => refuse("record-invalid", detail);
  const bytes = readBounded(options.record, MAX_FILE) ?? invalid("--record");
  if (sha256(bytes) !== options["record-sha256"]) invalid("--record-sha256");
  let record;
  try {
    record = JSON.parse(utf8.decode(bytes));
  } catch {
    invalid("--record: JSON");
  }
  const [problem] = problems(schemaOf(RECORD_SCHEMA), record);
  if (problem !== undefined) invalid(`--record: ${problem}`);
  if (!serialise(record).equals(bytes)) invalid("--record: canonical bytes");
  const { publication } = record;
  if (sha256(serialise(publication)) !== record.publication_sha256) {
    invalid("--record: publication_sha256");
  }
  for (const install of ["archive_install", "registry_install"]) {
    for (const [key, want] of Object.entries({
      kind: "release",
      expected_sha256: publication.expected_sha256,
      "archive.sha256": publication.published_archive.sha256,
      "product.name": PACKAGE,
    })) {
      if (valueAt(record[install], key) !== want) invalid(`--record: ${install}.${key}`);
    }
    if (`v${record[install].product.version}` !== publication.tag.name) {
      invalid(`--record: ${install}.product.version`);
    }
  }
  return record;
}

/** All of a set in an empty folder, or nothing of it. */
function writeSet(out, files) {
  const undo = [];
  try {
    for (const folder of SET_FOLDERS) {
      const target = join(out, folder);
      mkdirSync(target);
      undo.unshift(() => rmdirSync(target));
    }
    // The approval last: what a killed run leaves is then never a whole set.
    for (const path of [...SET_FILES].reverse()) {
      const target = join(out, path);
      const file = openSync(target, "wx", 0o644);
      undo.unshift(() => rmSync(target));
      try {
        writeFileSync(file, files.get(path));
      } finally {
        closeSync(file);
      }
    }
  } catch (e) {
    for (const step of undo) {
      try {
        step();
      } catch {
        // Somebody else's file is in it, or it is gone.
      }
    }
    throw e;
  }
}

function runMake(options) {
  const commit = options["verifier-commit"];
  if (!FULL_COMMIT.test(commit)) refuse("usage", "--verifier-commit");
  if (!LOGIN.test(options.approver)) refuse("usage", "--approver");
  const out = realFolder(options.out);
  if (out === null || !isEmpty(out)) refuse("usage", "--out");

  return withClone((clone) => {
    clone.checkFit();
    const record = readRecord(options);
    const { publication } = record;
    const { tag, candidate, prepared, published_archive: archive } = publication;
    const version = tag.name.slice(1);

    const expected = readBounded(options.expected, MAX_FILE);
    if (expected === null || sha256(expected) !== publication.expected_sha256) {
      refuse("expected-identity", "--expected");
    }
    const repository = readIdentity(
      "--expected",
      options.expected,
      expected,
      publication.expected_sha256,
      {
        tag: tag.name,
        "repository.commit": prepared.commit,
        "repository.tree": prepared.tree,
        "archive.sha256": archive.sha256,
        "archive.sha512": archive.sha512,
        "product.name": PACKAGE,
        "product.version": version,
      },
    );

    if (commit === candidate.commit) {
      refuse("verifier-commit", "--verifier-commit: the record's candidate");
    }
    checkCommits(clone, commit, repository, {
      verifier: "--verifier-commit",
      release: "--record: publication.prepared.commit",
      expected: "--expected",
    });
    const files = new Map([[EXPECTED, expected]]);
    for (const path of VERIFIER_PATHS) {
      const bytes = clone.file(commit, path) ?? refuse("verifier-file", path);
      files.set(`${VERIFIER}/${path}`, bytes);
    }
    files.set(
      APPROVAL,
      serialise({
        version: 1,
        kind: "release-approval",
        product: { name: PACKAGE, version },
        release_commit: prepared.commit,
        expected_sha256: publication.expected_sha256,
        publication_record_sha256: options["record-sha256"],
        verifier: {
          commit,
          files: VERIFIER_PATHS.map((path) => ({
            path,
            sha256: sha256(files.get(`${VERIFIER}/${path}`)),
          })),
        },
        approver: options.approver,
        state: "approved",
        signature: null,
        expires: null,
        use: null,
      }),
    );
    const approval = judge(files, options.expected, clone);
    writeSet(out, files);
    return [
      ...summary({ files, approval }),
      ...["archive_install", "registry_install"].map(
        (install) =>
          `the record's ${install} used verifier commit: ${record[install].verifier.commit ?? "none"}`,
      ),
      "not known: whether the Publication record is accepted; whoever runs this says so",
      ...NOT_PROVEN,
    ];
  });
}

function runCheckAll() {
  const top = join(ROOT, PUBLISHED);
  const none = [`${PUBLISHED}/: no published set`];
  if (isAbsent(top)) return none;
  if (kindOf(top) !== "folder") refuse("set-files", PUBLISHED);
  const names = namesIn(top);
  if (names.length === 0) return none;
  return withClone((clone) => [
    ...names.map((name) => {
      const where = `${PUBLISHED}/${name}`;
      const folder = join(top, name);
      if (!PIN_VERSION.test(name) || kindOf(folder) !== "folder") {
        refuse("set-files", where);
      }
      const how = { folderName: name, withdrawnToo: true };
      const { approval } = within(where, () => judgeFolder(folder, clone, how));
      return `${where}: ${approval.state}`;
    }),
    ...NOT_PROVEN,
  ]);
}

const RUN = { make: runMake, check: runCheck, "check-all": runCheckAll };

function execute(argv) {
  const { command, options } = parseArgs(argv);
  if (process.platform !== "linux") refuse("usage", "platform");
  return RUN[command](options);
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(SCRIPT)) {
  try {
    for (const line of execute(process.argv.slice(2))) console.log(line);
  } catch (e) {
    // Any other error's message can hold what a file held, so it is not printed.
    console.error(e instanceof Refusal ? e.message : "failed: unexpected error");
    process.exitCode = e instanceof Refusal && e.reason === "usage" ? 2 : 1;
  }
}
