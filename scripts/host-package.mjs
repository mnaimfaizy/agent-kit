#!/usr/bin/env node
// Administrator tooling, run from the clone in a host's protected place: checks
// that place, its approval, the clone, the installed CLI package and, when one
// is named, the Consumer's clone. The commands, the order, the refusals and the
// result line are in docs/design/host-package.md.
// See ADR 0076

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { serialise } from "./candidate-manifest.mjs";
import { canFetchLazily, checkConsumer } from "./consumer-compatibility.mjs";
import { readApproval } from "./host-approval.mjs";
import { Refusal, checkRootOwned, execute, readOwnCommit } from "./verify-cli-package.mjs";

const SCRIPT = fileURLToPath(import.meta.url);
const CHECKOUT = dirname(dirname(SCRIPT));

// The one protected place. No option, setting or variable names another.
const PLACE = "/opt/agent-kit-confidential";
const IN_PLACE = ["agent-kit", "approval", "packages"];
const COMMANDS = { "approve-check": [], check: ["consumer", "consumer-commit", "after"] };
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const DIGEST = /^[0-9a-f]{64}$/;
const MAX_OUTPUT = 64 * 1024 * 1024;
// Never `os.tmpdir()`: it reads TMPDIR, and the tool reads no environment
// variable but PATH.
const TEMP_ROOT = "/tmp";

// Absolute entries alone, as the builder searches: a relative or empty one
// would find a `node` or `npm` in whatever folder the caller stands in.
const SEARCH = (process.env.PATH ?? "").split(delimiter).filter((folder) => isAbsolute(folder));
const SEARCH_PATH = SEARCH.join(delimiter);

// A child's whole environment. Node adds NODE_V8_COVERAGE from the caller to
// any child whose environment does not name it, so it is named, as undefined,
// and every child holds PATH and HOME alone whatever the caller sets.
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

/** A refusal of the tool. Its `detail` names a key, a path or a digest. */
export class HostRefusal extends Error {
  constructor(reason, detail) {
    // A path can hold a line break, which would add a line of its own.
    const line = detail.replace(
      /[\p{C}\p{Zl}\p{Zp}]/gu,
      (c) => `\\u{${c.codePointAt(0).toString(16)}}`,
    );
    super(`host-package: refused ${reason}: ${line}`);
    this.reason = reason;
    this.detail = detail;
  }
}

const refuse = (reason, detail) => {
  throw new HostRefusal(reason, detail);
};

// Git that could not be run at all, which is never an answer about a commit.
class GitFailed extends Error {
  constructor(cwd, code) {
    super("git could not be run");
    this.cwd = cwd;
    this.code = code;
  }
}

/**
 * The result line of a passed check.
 * @param {{ archiveSha256: string, package: "candidate" | "release",
 *   product: { name: string, version: string }, expectedSha256: string,
 *   approvalSha256: string, verifierCommit: string, consumerCommit: string | null,
 *   packageRoot: string }} found
 * @returns {string}
 */
export function resultLine(found) {
  return serialise({
    version: 1,
    kind: "host-package",
    archive: { sha256: found.archiveSha256 },
    package: found.package,
    product: found.product,
    expected_sha256: found.expectedSha256,
    approval_sha256: found.approvalSha256,
    verifier_commit: found.verifierCommit,
    consumer_commit: found.consumerCommit,
    package_root: found.packageRoot,
  }).toString("utf8");
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  if (!Object.hasOwn(COMMANDS, command ?? "")) refuse("usage", "command");
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    const match = /^--([a-z0-9-]+)(?:=(.*))?$/s.exec(rest[i]);
    const name = match?.[1];
    if (!match || !COMMANDS[command].includes(name)) refuse("usage", "option");
    if (Object.hasOwn(options, name)) refuse("usage", `--${name}`);
    let value = match[2];
    if (value === undefined) {
      if (i + 1 >= rest.length) refuse("usage", `--${name}`);
      value = rest[++i];
    }
    if (value === "") refuse("usage", `--${name}`);
    options[name] = value;
  }
  const { consumer, after } = options;
  const commit = options["consumer-commit"];
  if ((consumer === undefined) !== (commit === undefined)) {
    refuse("usage", consumer === undefined ? "--consumer" : "--consumer-commit");
  }
  if (consumer !== undefined && !isAbsolute(consumer)) refuse("usage", "--consumer");
  if (commit !== undefined && !OBJECT_ID.test(commit)) refuse("usage", "--consumer-commit");
  if (after !== undefined && !DIGEST.test(after)) refuse("usage", "--after");
  return { command, options };
}

const isFolder = (path) => {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

// Git with the verifier's environment. Only the clone is ever named as
// `safe.directory`, and only once it met the rule.
function gitReader(git, home, { clone, safeDirectory }) {
  return (cwd, args) => {
    const trusted =
      cwd === clone && safeDirectory !== undefined ? ["-c", `safe.directory=${safeDirectory}`] : [];
    const run = spawnSync(
      git,
      [
        ...["-c", "core.fsmonitor=false", ...trusted],
        ...["--no-replace-objects", "--literal-pathspecs", ...args],
      ],
      { cwd, env: childEnv(home), maxBuffer: MAX_OUTPUT },
    );
    if (run.error || run.signal !== null) {
      // A folder that cannot be entered is the folder's fault, not Git's.
      if (cwd !== clone && !isFolder(cwd)) return null;
      throw new GitFailed(cwd, run.error?.code);
    }
    return run.status === 0 ? run.stdout : null;
  };
}

function releaseChecker(node, home, flags) {
  const script = join(dirname(SCRIPT), "release-approval.mjs");
  return (folder) => {
    const run = spawnSync(node, [script, "check", ...flags, folder], {
      cwd: home,
      env: childEnv(home),
      encoding: "utf8",
      maxBuffer: MAX_OUTPUT,
    });
    return {
      status: run.error ? null : run.status,
      stdout: run.stdout ?? "",
      stderr: run.stderr ?? "",
    };
  };
}

const isAbsent = (path) => {
  try {
    lstatSync(path);
    return false;
  } catch (e) {
    return e.code === "ENOENT";
  }
};

// The clone as the program that judges: whole, clean, at the approval's
// verifier commit and holding the package's commit.
function checkClone(git, clone, approval, safeDirectory) {
  const fault = (detail) => refuse("clone", detail);
  const text = (args) => git(clone, args)?.toString("utf8").replace(/\n$/, "") ?? null;
  // Before git runs: each of these lets it read what nothing has judged.
  const dotGit = join(clone, ".git");
  try {
    if (!lstatSync(dotGit).isDirectory()) throw new Error();
  } catch {
    fault(".git");
  }
  for (const path of ["objects/info/alternates", "commondir"]) {
    if (!isAbsent(join(dotGit, path))) fault(`.git/${path}`);
  }
  const top = text(["rev-parse", "--show-toplevel"]);
  if (top === null || resolve(top) !== clone) fault(".git");
  if (text(["rev-parse", "--is-shallow-repository"]) !== "false") fault("shallow");
  if (canFetchLazily(git, clone)) fault("partial clone");
  if (text(["for-each-ref", "--format=%(refname)", "refs/replace/"]) !== "") {
    fault("refs/replace/");
  }
  const grafts = text(["rev-parse", "--git-path", "info/grafts"]);
  if (grafts === null || !isAbsent(resolve(clone, grafts))) fault("info/grafts");

  if (text(["rev-parse", "--symbolic-full-name", "HEAD"]) !== "HEAD") fault("HEAD");
  if (text(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]) !== approval.verifierCommit) {
    fault("verifier_commit");
  }
  if (readOwnCommit({ safeDirectory }) !== approval.verifierCommit) fault("not clean");
  // The approval binds its verifier files by digest, so the set need not be read.
  for (const { path, sha256 } of approval.verifierFiles) {
    let bytes;
    try {
      bytes = readFileSync(join(clone, path));
    } catch {
      fault(path);
    }
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) fault(path);
  }

  const { commit, tree, object_format: format } = approval.repository;
  if (text(["rev-parse", "--show-object-format"]) !== format) fault("repository.object_format");
  if (git(clone, ["cat-file", "-e", `${commit}^{commit}`]) === null) fault("repository.commit");
  if (text(["rev-parse", "--verify", "--quiet", `${commit}^{tree}`]) !== tree) {
    fault("repository.tree");
  }
}

/**
 * The tool over one protected place. Every parameter exists for the suites
 * alone: the shipped entry gives none.
 * @param {{ place?: string, lstat?: typeof lstatSync, access?: typeof accessSync,
 *   status?: string, clock?: () => number }} [hooks]
 * @returns {(argv: string[]) => string} runs one command and gives its line
 */
export function createHostPackage({ place = PLACE, lstat, access, status, clock = Date.now } = {}) {
  const rules = { lstat, access, status };

  const ownedByRoot = (reason, paths) => {
    try {
      checkRootOwned(paths, rules);
    } catch (e) {
      if (e instanceof Refusal) refuse(reason, e.detail);
      throw e;
    }
  };

  // Rule 1: the names the place may hold.
  const checkNames = () => {
    const only = (folder, allowed) => {
      let names;
      try {
        names = readdirSync(folder);
      } catch {
        refuse("place", folder);
      }
      for (const name of names) if (!allowed(name)) refuse("place", join(folder, name));
      return names;
    };
    if (only(place, (name) => IN_PLACE.includes(name)).includes("packages")) {
      only(join(place, "packages"), (name) => DIGEST.test(name));
    }
  };

  function judge(command, options, home) {
    const checking = command === "check";
    const program = (name) => onPath(name) ?? refuse("tools", name);
    let node = process.execPath;
    if (checking) {
      const found = ["node", "npm", "git"].map(program);
      for (const path of found) ownedByRoot("tools", [path]);
      [node] = found;
    }
    // The program that judges has to be the clone in the place.
    let clone;
    try {
      clone = realpathSync(join(place, "agent-kit"));
    } catch {
      clone = null;
    }
    const safeDirectory = checking && clone !== null ? clone : undefined;
    const git = gitReader(program("git"), home, { clone, safeDirectory });
    if (checking) {
      let said = null;
      try {
        said = git(home, ["--version"]);
      } catch (e) {
        if (!(e instanceof GitFailed)) throw e;
      }
      const version = /^git version (\d+)\.(\d+)/.exec(said?.toString("utf8") ?? "");
      if (!version || +version[1] < 2 || (+version[1] === 2 && +version[2] < 41)) {
        refuse("tools", "git version");
      }
    }

    const approval = readApproval({
      folder: join(place, "approval"),
      now: clock(),
      after: options.after !== undefined,
      releaseCheck: releaseChecker(node, home, checking ? ["--without-history"] : []),
      refuse: (detail) => refuse("approval", detail),
    });
    if (options.after !== undefined && options.after !== approval.approvalSha256) {
      refuse("approval-changed", approval.approvalSha256);
    }

    if (clone === null || clone !== CHECKOUT) refuse("clone", "agent-kit");
    checkClone(git, clone, approval, safeDirectory);

    if (!checking) {
      // A release's history was judged by release-approval.mjs.
      const { verifierCommit, repository } = approval;
      const ancestry = ["merge-base", "--is-ancestor", verifierCommit, repository.commit];
      if (
        approval.package === "candidate" &&
        git(clone, ["-c", "core.commitGraph=false", ...ancestry]) === null
      ) {
        refuse("approval", "verifier_commit");
      }
      return `host-package: approval ${approval.package} ${approval.approvalSha256} judged with the history`;
    }

    let verified;
    try {
      verified = JSON.parse(
        execute(
          [
            "check",
            `--expected=${approval.expectedPath}`,
            `--expected-sha256=${approval.expectedSha256}`,
            `--prefix=${join(place, "packages", approval.expectedSha256)}`,
            "--owner=root",
          ],
          rules,
        ),
      );
    } catch (e) {
      if (e instanceof Refusal) refuse("package", e.reason);
      throw e;
    }
    if (verified.verifier.commit !== approval.verifierCommit) refuse("clone", "verifier.commit");

    const consumerCommit = options["consumer-commit"] ?? null;
    if (options.consumer !== undefined) {
      checkConsumer(git, {
        checkout: clone,
        refuse: (reason, detail, side) => refuse(side, `${reason}: ${detail}`),
        repository: approval.repository,
        tag: approval.tag,
        version: approval.product.version,
        consumer: options.consumer,
        consumerCommit,
      });
    }
    return resultLine({
      ...approval,
      consumerCommit,
      packageRoot: verified.package_root,
    });
  }

  return (argv) => {
    const { command, options } = parseArgs(argv);
    if (process.platform !== "linux") refuse("usage", "platform");
    // `approve-check` is the administrator's and may run as root.
    if (command === "check") {
      ownedByRoot("account", []);
      ownedByRoot("place", [place]);
      checkNames();
    }
    let temp;
    try {
      temp = mkdtempSync(join(TEMP_ROOT, `host-package-${process.pid}-`));
    } catch {
      refuse("clone", "temporary folder");
    }
    try {
      const home = join(temp, "home");
      mkdirSync(home);
      return judge(command, options, home);
    } catch (e) {
      if (!(e instanceof GitFailed)) throw e;
      // Output over the limit in the Consumer's clone is what that clone holds.
      const theirs = e.cwd === options.consumer && e.code === "ENOBUFS";
      return refuse(theirs ? "consumer" : "clone", "git");
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  };
}

if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === SCRIPT) {
  try {
    console.log(createHostPackage()(process.argv.slice(2)));
  } catch (e) {
    // Any other error's message can hold what a file held, so it is not printed.
    const refusal = e instanceof HostRefusal ? e : new HostRefusal("internal", "unexpected error");
    console.error(refusal.message);
    process.exitCode = 1;
  }
}
