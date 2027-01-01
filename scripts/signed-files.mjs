#!/usr/bin/env node
// Maintainer tooling: writes a Qualification session or a Release approval to
// be signed, puts a signature into it, and shows what a file allows. It reads
// no private key and runs no ssh-keygen. It starts only git and, for an approval
// set, release-approval.mjs. See docs/design/signed-files.md.
// See ADR 0075

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalBytes } from "../cli/src/security/delivery-identity.mjs";
import {
  readApproval,
  readApprovalToSign,
  readApprovalUnproven,
  readSession,
  readSessionToSign,
  readSessionUnproven,
} from "../cli/src/security/signed-files.mjs";
import {
  APPROVAL_NAMESPACE,
  SESSION_NAMESPACE,
  keyFingerprint,
} from "../cli/src/security/ssh-signature.mjs";
import { manifestProblem, serialise } from "./candidate-manifest.mjs";
import { Refusal as ResolverRefusal, renderedFiles } from "./cli-resolver.mjs";
import { Refusal as ReleaseRefusal, withClone } from "./release-approval.mjs";

const ROOT = realpathSync(dirname(dirname(fileURLToPath(import.meta.url))));
const RELEASE_TOOL = join(ROOT, "scripts/release-approval.mjs");

const MAX_FILE = 64 * 1024;
const MAX_SIGNATURE = 4 * 1024;
const MAX_INPUT = 64 * 1024 * 1024;
const MAX_DAYS = 184;
const DAY = 24 * 60 * 60 * 1000;

const KINDS = {
  session: {
    title: "Qualification session",
    namespace: SESSION_NAMESPACE,
    read: readSession,
    toSign: readSessionToSign,
    unproven: readSessionUnproven,
  },
  approval: {
    title: "Release approval",
    namespace: APPROVAL_NAMESPACE,
    read: readApproval,
    toSign: readApprovalToSign,
    unproven: readApprovalUnproven,
  },
};
const KIND_OF = { "qualification-session": "session", "release-approval": "approval" };

const SESSION_OPTIONS = [
  ...["path", "source", "destination", "subject", "shown", "under-test"],
  ...["start", "end", "runs", "approver", "out"],
];
const COPY_OPTIONS = ["admission", "admission-sha256", "copy-commit"];
const APPROVAL_OPTIONS = ["set", "use", "expires", "approver", "out"];
const ATTACH_OPTIONS = ["kind", "file", "signature", "out"];
// These alone may be empty: an empty list of facts.
const LISTS = ["shown", "under-test"];

class Refusal extends Error {
  constructor(reason, detail) {
    super(`refused: ${reason}: ${detail}`);
    this.reason = reason;
  }
}

const refuse = (reason, detail) => {
  throw new Refusal(reason, detail);
};

// Every printed line goes through this, so that nothing from a file or a path
// adds a line or turns the reading direction.
const UNSAFE = /[\p{C}\p{Zl}\p{Zp}]/u;
const oneLine = (text) =>
  text.replace(new RegExp(UNSAFE, "gu"), (c) => `\\u{${c.codePointAt(0).toString(16)}}`);

/** One word for a POSIX shell, on one line whatever the text holds. */
function quoted(text) {
  if (!UNSAFE.test(text)) return `'${text.replaceAll("'", "'\\''")}'`;
  const body = [...text].map((c) => {
    if (c === "'" || c === "\\") return `\\${c}`;
    if (!UNSAFE.test(c)) return c;
    return [...Buffer.from(c)].map((b) => `\\x${b.toString(16).padStart(2, "0")}`).join("");
  });
  return `$'${body.join("")}'`;
}

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A regular file's bytes, at most `limit`. */
function readInput(path, limit, what) {
  let file;
  try {
    // Without O_NONBLOCK, opening a named pipe would wait for a writer.
    file = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = fstatSync(file);
    if (info.isFile() && info.size <= limit) return readFileSync(file);
  } catch {
    // Refused below.
  } finally {
    if (file !== undefined) closeSync(file);
  }
  return refuse("unreadable", what);
}

/** Writes a file that does not exist yet. An exclusive open follows no link. */
function writeNew(path, bytes) {
  let file;
  try {
    file = openSync(path, "wx", 0o644);
  } catch (e) {
    refuse("out", e.code === "EEXIST" ? "it exists already" : "it cannot be written");
  }
  try {
    writeFileSync(file, bytes);
  } catch {
    rmSync(path, { force: true });
    refuse("out", "it cannot be written");
  } finally {
    closeSync(file);
  }
}

function parseOptions(words, allowed) {
  const options = {};
  for (let i = 0; i < words.length; i += 1) {
    const match = /^--([a-z0-9-]+)(?:=(.*))?$/s.exec(words[i]);
    const name = match?.[1];
    if (!match || !allowed.includes(name)) refuse("usage", "option");
    if (Object.hasOwn(options, name)) refuse("usage", `--${name}`);
    let value = match[2];
    if (value === undefined) {
      if (i + 1 >= words.length) refuse("usage", `--${name}`);
      value = words[(i += 1)];
    }
    if (value === "" && !LISTS.includes(name)) refuse("usage", `--${name}`);
    options[name] = value;
  }
  return options;
}

const need = (options, names) => {
  for (const name of names) if (!Object.hasOwn(options, name)) refuse("usage", `--${name}`);
};
const forbid = (options, names) => {
  for (const name of names) if (Object.hasOwn(options, name)) refuse("usage", `--${name}`);
};

/** A candidate's manifest and archive, by the manifest's own rules. */
function readCandidate(folder) {
  const bytes = readInput(join(folder, "manifest.json"), MAX_INPUT, "manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(utf8.decode(bytes));
    if (!isObject(manifest) || !serialise(manifest).equals(bytes)) throw new Error();
  } catch {
    refuse("manifest", "not a manifest in canonical bytes");
  }
  const problem = manifestProblem(manifest);
  if (problem !== null) refuse("manifest", problem);
  const archive = readInput(join(folder, "cli.tgz"), MAX_INPUT, "cli.tgz");
  if (sha256(archive) !== manifest.build.archive.sha256) {
    refuse("archive", "cli.tgz has another digest than the manifest names");
  }
  return { manifest, sha256: sha256(bytes) };
}

/** An approval set that `release-approval.mjs check` accepts, with the history. */
function readSet(given) {
  const folder = resolve(given);
  const approval = readInput(join(folder, "approval.json"), MAX_FILE, "approval.json");
  const expected = readInput(join(folder, "expected.json"), MAX_INPUT, "expected.json");
  const run = spawnSync(process.execPath, [RELEASE_TOOL, "check", folder], {
    env: { PATH: process.env.PATH ?? "" },
    encoding: "utf8",
  });
  if (run.status !== 0) {
    const said = /^refused: ([^\n]*)\n$/.exec(run.stderr ?? "");
    refuse("set", said === null ? "release-approval.mjs check failed" : said[1]);
  }
  // The process read the files for itself: it has to have judged these bytes.
  const lines = run.stdout.split("\n");
  for (const [name, bytes] of [
    ["approval.json", approval],
    ["expected.json", expected],
  ]) {
    if (!lines.includes(`${name} sha256: ${sha256(bytes)}`)) refuse("set", "it changed");
  }
  return { bytes: approval, expected: JSON.parse(utf8.decode(expected)) };
}

/** The entries of a commit's whole tree. A path keeps its bytes, as latin1. */
function entriesOf(clone, commit) {
  const run = clone.git(["ls-tree", "-r", "-z", "--full-tree", commit]);
  if (run.status !== 0) refuse("clone", "a tree cannot be read");
  return new Map(
    run.stdout
      .toString("latin1")
      .split("\0")
      .filter(Boolean)
      .map((record) => {
        const tab = record.indexOf("\t");
        const [mode, , oid] = record.slice(0, tab).split(" ");
        return [record.slice(tab + 1), { mode, oid }];
      }),
  );
}

const shownPath = (path) => Buffer.from(path, "latin1").toString("utf8");

function blobOf(clone, oid) {
  const run = clone.git(["cat-file", "blob", oid]);
  if (run.status !== 0) refuse("clone", "a file cannot be read");
  return run.stdout;
}

// The index, then each file's own bytes: `git status` trusts the index's flags
// and runs filters, and this trusts neither.
function checkTracked(clone, commit) {
  const entries = entriesOf(clone, commit);
  const format = clone.format();
  const listed = clone.git(["ls-files", "-s", "-z"]);
  if (listed.status !== 0) refuse("clone", "the index cannot be read");
  const records = listed.stdout.toString("latin1").split("\0").filter(Boolean);
  const differs = (path) => refuse("clone", `${shownPath(path)} is not the commit's`);
  for (const record of records) {
    const tab = record.indexOf("\t");
    const [mode, oid, stage] = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    const entry = entries.get(path);
    if (stage !== "0" || entry?.mode !== mode || entry.oid !== oid) differs(path);
  }
  if (records.length !== entries.size) refuse("clone", "the index lacks a file of the commit");
  for (const [path, { mode, oid }] of entries) {
    const at = Buffer.concat([Buffer.from(`${ROOT}/`), Buffer.from(path, "latin1")]);
    let bytes = null;
    try {
      const info = lstatSync(at);
      if (mode === "120000") {
        if (info.isSymbolicLink()) bytes = readlinkSync(at, { encoding: "buffer" });
      } else if (mode !== "160000" && info.isFile()) {
        bytes = readFileSync(at);
      }
    } catch {
      // Missing, which differs.
    }
    if (bytes === null) differs(path);
    const id = createHash(format).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (id !== oid) differs(path);
  }
}

/** The copy is the release-prepared commit with exactly the resolver's texts. */
function checkCopy(clone, commit, copy, changes) {
  if (clone.resolved(copy, "commit") !== copy) refuse("copy", "--copy-commit names no commit");
  const release = entriesOf(clone, commit);
  const copied = entriesOf(clone, copy);
  // The resolver reads paths as UTF-8, and a tree's are held here as their bytes.
  const expected = new Map(
    changes
      .filter((c) => c.after !== c.before)
      .map((c) => [Buffer.from(c.path).toString("latin1"), Buffer.from(c.after)]),
  );
  for (const path of new Set([...release.keys(), ...copied.keys()])) {
    const from = release.get(path);
    const to = copied.get(path);
    const name = shownPath(path);
    if (from === undefined) refuse("copy", `${name} is added`);
    if (to === undefined) refuse("copy", `${name} is removed`);
    if (from.mode !== to.mode) refuse("copy", `${name} has another mode`);
    const text = expected.get(path);
    if (text === undefined) {
      if (from.oid !== to.oid) refuse("copy", `${name} differs, and the resolver leaves it`);
    } else if (!blobOf(clone, to.oid).equals(text)) {
      refuse("copy", `${name} is not what the resolver writes`);
    }
  }
  for (const path of expected.keys()) {
    if (!release.has(path)) refuse("copy", `${shownPath(path)} is in neither commit`);
  }
}

/** The session's `package`, `commit` and `candidate`, from a candidate or a set. */
function subjectOf(options) {
  if (Object.hasOwn(options, "set")) {
    forbid(options, ["candidate", ...COPY_OPTIONS]);
    const { bytes, expected } = readSet(options.set);
    const read = readApproval(bytes);
    if (read.status !== "signed") {
      refuse("approval", `not signed by this build's key: ${read.check ?? read.status}`);
    }
    const { product, release_commit: commit, expires } = read.values;
    if (Date.parse(expires) <= Date.now()) refuse("approval", "it has ended");
    return {
      package: { kind: "release", version: product.version, sha256: expected.archive.sha256 },
      commit,
      candidate: null,
    };
  }

  need(options, ["candidate"]);
  const local = options.path === "local";
  if (local) forbid(options, COPY_OPTIONS);
  else need(options, COPY_OPTIONS);
  // The resolver takes a folder of its own clone, and the other path any folder.
  const folder = resolve(local ? process.cwd() : ROOT, options.candidate);
  const { manifest, sha256: digest } = readCandidate(folder);
  const { commit } = manifest.subject.repository;

  if (!local) {
    withClone((clone) => {
      clone.checkFit();
      if (clone.resolved("HEAD", "commit") !== commit) {
        refuse("clone", "it does not stand at the manifest's commit");
      }
      checkTracked(clone, commit);
      const { changes, manifestSha256 } = renderedFiles(
        ["candidate", "admission", "admission-sha256"].map((name) => `--${name}=${options[name]}`),
      );
      // The resolver read the manifest again, and judged that one by the admission.
      if (manifestSha256 !== digest) refuse("manifest", "it changed");
      checkCopy(clone, commit, options["copy-commit"], changes);
    });
  }
  return {
    package: {
      kind: "candidate",
      version: manifest.subject.product.version,
      sha256: manifest.build.archive.sha256,
    },
    commit,
    candidate: {
      sha256: digest,
      ...(local ? {} : { copy_commit: options["copy-commit"] }),
    },
  };
}

/** Why no approval is to be signed with this end, by today's clock, or null. */
function endProblem(expires) {
  const ahead = Date.parse(expires) - Date.now();
  if (ahead <= 0) return "it has passed";
  return ahead > MAX_DAYS * DAY ? `it is more than ${MAX_DAYS} days ahead` : null;
}

const checkEnd = (expires) => {
  const problem = endProblem(expires);
  if (problem !== null) refuse("expires", problem);
};

// Anything but digits becomes a number no form takes.
const count = (text) => (/^[1-9][0-9]*$/.test(text) ? Number(text) : 0);
const list = (text) => (text === "" ? [] : text.split(",").sort());

const readAgain = (path, when = "") => [
  "",
  `Read it again from a fresh clone${when}:`,
  `  node scripts/signed-files.mjs show ${quoted(path)}`,
];

function writeToSign(kind, values, out) {
  const bytes = canonicalBytes(values);
  const read = KINDS[kind].toSign(bytes);
  if (read.status !== "to-sign") refuse(read.status, read.place ?? "the file");
  const path = resolve(out);
  writeNew(path, bytes);
  return [...shown(kind, path, bytes).lines, ...readAgain(path, " before you sign it")];
}

function sessionMake(words) {
  const options = parseOptions(words, [...SESSION_OPTIONS, "candidate", "set", ...COPY_OPTIONS]);
  need(options, SESSION_OPTIONS);
  const subject =
    options.subject === "model"
      ? { kind: "model" }
      : { kind: "fixed-report", case: options.subject };
  const values = {
    version: 1,
    kind: "qualification-session",
    ...subjectOf(options),
    path: options.path,
    source: count(options.source),
    destination: count(options.destination),
    subject,
    shown: list(options.shown),
    under_test: list(options["under-test"]),
    start: options.start,
    end: options.end,
    runs: count(options.runs),
    approver: options.approver,
    signature: null,
  };
  return writeToSign("session", values, options.out);
}

function approvalMake(words) {
  const options = parseOptions(words, APPROVAL_OPTIONS);
  need(options, APPROVAL_OPTIONS);
  const { bytes } = readSet(options.set);
  const { use, expires, approver } = options;
  const values = { ...JSON.parse(utf8.decode(bytes)), use, expires, approver, signature: null };
  const read = readApprovalToSign(canonicalBytes(values));
  if (read.status !== "to-sign") refuse(read.status, read.place ?? "the file");
  checkEnd(expires);
  return writeToSign("approval", values, options.out);
}

const REASONS = {
  "no-key": "this build holds no public key, so no signature can be checked",
  namespace: "the signature was made for another purpose",
  form: "the signature is not of the accepted form",
  key: "the signature is by another key",
  signature: "the signature does not fit the file",
};

/** The base64 of OpenSSH's signature file, without its first and last line. */
function armored(bytes) {
  const lines = bytes.toString("latin1").replaceAll("\r\n", "\n").replace(/\n$/, "").split("\n");
  if (
    lines[0] !== "-----BEGIN SSH SIGNATURE-----" ||
    lines.at(-1) !== "-----END SSH SIGNATURE-----"
  ) {
    refuse("signature", "not a signature file of ssh-keygen");
  }
  return lines.slice(1, -1).join("");
}

function attach(words) {
  const options = parseOptions(words, ATTACH_OPTIONS);
  need(options, ATTACH_OPTIONS);
  if (!Object.hasOwn(KINDS, options.kind)) refuse("usage", "--kind");
  const { read, toSign } = KINDS[options.kind];
  const unsigned = toSign(readInput(options.file, MAX_INPUT, "--file"));
  if (unsigned.status !== "to-sign") refuse(unsigned.status, unsigned.place ?? "--file");
  // The file may have changed since `make` judged its end.
  if (options.kind === "approval") checkEnd(unsigned.values.expires);
  const signature = armored(readInput(options.signature, MAX_SIGNATURE, "--signature"));
  const bytes = canonicalBytes({ ...unsigned.values, signature });
  const signed = read(bytes);
  if (signed.status === "form") refuse("signature", "not a signature for this kind of file");
  if (signed.status === "signature") refuse("signature", REASONS[signed.check]);
  if (signed.status !== "signed") refuse("signature", signed.status);
  const out = resolve(options.out);
  writeNew(out, bytes);
  return [`written: ${out}`, `SHA-256: ${signed.sha256}`, ...readAgain(out)];
}

const windowOf = (start, end) => {
  const now = Date.now();
  if (start !== null && now < Date.parse(start)) return "the time has not come";
  return now < Date.parse(end) ? "the time runs now" : "the time has passed";
};

const facts = (list) => (list.length === 0 ? "none" : list.join(", "));

function sessionWords(v) {
  const { candidate, subject } = v;
  return [
    `package: ${v.package.kind} ${v.package.version}`,
    `archive SHA-256: ${v.package.sha256}`,
    `commit: ${v.commit}`,
    ...(candidate === null ? [] : [`candidate manifest SHA-256: ${candidate.sha256}`]),
    ...(candidate?.copy_commit === undefined ? [] : [`test copy commit: ${candidate.copy_commit}`]),
    `path: ${v.path}`,
    `source repository id: ${v.source}`,
    `destination repository id: ${v.destination}`,
    subject.kind === "model" ? "subject: a model" : `subject: a fixed report, case ${subject.case}`,
    `facts taken as shown: ${facts(v.shown)}`,
    `facts under test: ${facts(v.under_test)}`,
    "This tool does not know whether a fact was really shown.",
    `from: ${v.start}`,
    `to: ${v.end}`,
    windowOf(v.start, v.end),
    `planned runs: ${v.runs} (no program counts them)`,
    `approver: ${v.approver}`,
  ];
}

const USES = { test: "tests", general: "general use" };

function approvalWords(v) {
  return [
    `product: ${v.product.name} ${v.product.version}`,
    `release commit: ${v.release_commit}`,
    `expected identity SHA-256: ${v.expected_sha256}`,
    `publication record SHA-256: ${v.publication_record_sha256}`,
    `verifier commit: ${v.verifier.commit}`,
    ...v.verifier.files.map((f) => `verifier file: ${f.path} SHA-256 ${f.sha256}`),
    `approver: ${v.approver}`,
    `state: ${v.state}`,
    ...(v.use === null
      ? ["use: none, so it admits no audit"]
      : [`use: for ${USES[v.use]}`, `until: ${v.expires}`, windowOf(null, v.expires)]),
  ];
}

/** What a file says, and the exit status that stands for it. */
function shown(kind, path, bytes) {
  const { title, namespace, read, toSign, unproven } = KINDS[kind];
  const result = read(bytes);
  if (result.status === "withdrawn") {
    return { status: 1, lines: [`WITHDRAWN: ${title}. It allows nothing.`] };
  }
  const pending = result.status === "signed" ? null : toSign(bytes);
  const unsigned = pending?.status === "to-sign";
  const values = result.values ?? (unsigned ? pending.values : unproven(bytes).values);
  if (values === undefined) refuse(result.status, result.place ?? "the file");

  const head =
    result.status === "signed"
      ? [`SIGNED by the key of this build: ${title}`]
      : unsigned || result.status === "unsigned"
        ? [`NOT SIGNED: ${title}`]
        : [
            `NOT SIGNED BY THE KEY OF THIS BUILD: ${title}`,
            `signature: ${REASONS[result.check]}. Do not rely on what follows.`,
          ];
  const words = kind === "session" ? sessionWords(values) : approvalWords(values);
  const fingerprint = keyFingerprint() ?? "none, this build holds no key";
  const lines = [
    ...head,
    ...words,
    `file SHA-256: ${sha256(bytes)}`,
    `key of this build: ${fingerprint}`,
  ];
  if (!unsigned) return { status: result.status === "signed" ? 0 : 1, lines };
  // No command follows a refusal, so that the last lines never ask for a signature.
  const late = kind === "approval" ? endProblem(values.expires) : null;
  if (late !== null) {
    const warning = `DO NOT SIGN: the end is refused, ${late}; attach refuses it.`;
    return { status: 3, lines: [...lines, warning] };
  }
  return {
    status: 3,
    lines: [
      ...lines,
      "To sign it, run this. <your key file> is the private key's file, or the file of its public half when an SSH agent holds the key; the command is then the same with the ssh-keygen of another system, where the file's path is written as that system names it.",
      `  ssh-keygen -Y sign -f '<your key file>' -n ${namespace} ${quoted(path)}`,
    ],
  };
}

function show(words) {
  if (words.length !== 1 || words[0] === "") refuse("usage", "one file");
  const path = resolve(words[0]);
  const bytes = readInput(path, MAX_INPUT, "the file");
  if (bytes.length > MAX_FILE) refuse("too-large", "the file");
  let kind;
  try {
    kind = JSON.parse(utf8.decode(bytes))?.kind;
  } catch {
    refuse("not-json", "the file");
  }
  if (!Object.hasOwn(KIND_OF, kind)) refuse("kind", "neither a session nor an approval");
  return shown(KIND_OF[kind], path, bytes);
}

function execute([first, ...rest]) {
  if (first === "show") return show(rest);
  const ran = (lines) => ({ status: 0, lines });
  if (first === "attach") return ran(attach(rest));
  const [command, ...words] = rest;
  if (command !== "make") refuse("usage", "command");
  if (first === "session") return ran(sessionMake(words));
  if (first === "approval") return ran(approvalMake(words));
  return refuse("usage", "command");
}

try {
  const { status, lines } = execute(process.argv.slice(2));
  for (const line of lines) console.log(oneLine(line));
  process.exitCode = status;
} catch (e) {
  const known = [Refusal, ResolverRefusal, ReleaseRefusal].some((type) => e instanceof type);
  // Any other error's message can hold what a file held, so it is not printed.
  console.error(known ? oneLine(e.message) : "failed: unexpected error");
  process.exitCode = known && e.reason === "usage" ? 2 : 1;
}
