// Records of CI recovery live in git refs of the repository itself. A write is one new commit on
// top of the commit the writer read, pushed with a lease on that commit, so git refuses every
// writer that did not see the latest one: the push is the compare-and-set. A record holds ids,
// digests, counters and states, never patch text.

import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AGENT_COMMIT_IDENTITY } from "../factory/checks/bundle-paths.mjs";

export const REF_ROOT = "refs/agent-kit/ci-recovery";
export const MAX_RECORD_BYTES = 256 * 1024;
export const MAX_STRING_LENGTH = 4096;
// The envelope around a value (format, kind, name, time) counts against the same bound on read.
const ENVELOPE_ALLOWANCE = 512;
export const RECORD_FILE = "record.json";

const FORMAT = 1;
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const KIND = /^[a-z][a-z-]{0,23}$/;
// A diff in any of these shapes is a patch, whatever field carries it.
const PATCH_TEXT =
  /^(?:diff --git |@@ -\d|--- (?:a\/|\/dev\/null)|\+\+\+ (?:b\/|\/dev\/null)|GIT binary patch|index [0-9a-f]{7,}\.\.[0-9a-f]{7,})/m;
const PATCH_KEYS = new Set(["patch", "diff"]);
// The codes of a record that is itself wrong, as against a read or delete that did not happen.
export const DAMAGE = new Set(["record-damaged", "record-too-large"]);

/** A failure with a fixed code; git's own text can hold a remote URL and is never passed on. */
export class RefStoreError extends Error {
  constructor(code) {
    super(code);
    this.name = "RefStoreError";
    this.code = code;
  }
}

export const isRecordName = (name) => typeof name === "string" && NAME.test(name);

/** Whether a value carries patch text, or a string too long for a record to need. */
export function patchTextIn(value, depth = 0) {
  if (depth > 32) return "too-deep";
  if (typeof value === "string") {
    if (value.length > MAX_STRING_LENGTH) return "long-string";
    return PATCH_TEXT.test(value) ? "patch-text" : null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = patchTextIn(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (PATCH_KEYS.has(key) && item !== null && item !== undefined) return "patch-text";
      const found = patchTextIn(key, depth + 1) ?? patchTextIn(item, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

const commitTime = (ms) => `${Math.floor(ms / 1000)} +0000`;

/**
 * @typedef {{ parse: (value: unknown) => unknown, removable: (value: any, at: { now: number, writtenMs: number }) => boolean }} RecordKind
 * `parse` throws (or returns false) for a value the kind's own parser refuses; `removable` says
 * whether the record may be removed at `now`; `finished` is the caller's word that its subject is over.
 */

/**
 * @param {{ runner: import("../exec.mjs").Runner, cwd: string, kinds: Record<string, RecordKind>, remote?: string, pushEnv?: Record<string, string>, clock?: () => number, nonce?: () => string, identity?: { name: string, email: string } }} input
 */
export function createRefStore({
  runner,
  cwd,
  kinds,
  remote = "origin",
  pushEnv = {},
  clock = Date.now,
  nonce = () => randomBytes(12).toString("hex"),
  identity = AGENT_COMMIT_IDENTITY,
}) {
  for (const kind of Object.keys(kinds))
    if (!KIND.test(kind)) throw new Error(`not a record kind: ${kind}`);

  const run = (args, { extraEnv } = {}) => {
    const out = runner("git", args, { cwd, env: { GIT_TERMINAL_PROMPT: "0", ...extraEnv } });
    return { status: out.status ?? 1, stdout: out.stdout ?? "" };
  };
  const must = (args, code, options) => {
    const out = run(args, options);
    if (out.status !== 0) throw new RefStoreError(code);
    return out.stdout;
  };

  function refOf(kind, name) {
    if (!Object.hasOwn(kinds, kind)) throw new RefStoreError("bad-kind");
    if (!isRecordName(name)) throw new RefStoreError("bad-name");
    return `${REF_ROOT}/${kind}/${name}`;
  }

  function tipOf(ref) {
    const out = must(["ls-remote", remote, ref], "remote-unreadable");
    const line = out.split("\n").find((l) => l.endsWith(`\t${ref}`));
    if (!line) return null;
    const sha = line.split("\t")[0];
    if (!SHA.test(sha)) throw new RefStoreError("remote-unreadable");
    return sha;
  }

  function checked(kind, value) {
    let ok;
    try {
      ok = kinds[kind].parse(value) !== false;
    } catch {
      ok = false;
    }
    return ok;
  }

  function open(kind, name, sha) {
    if (run(["cat-file", "-e", `${sha}^{commit}`]).status !== 0) {
      must(["fetch", "--quiet", "--no-tags", remote, sha], "fetch-failed");
      if (run(["cat-file", "-e", `${sha}^{commit}`]).status !== 0)
        throw new RefStoreError("fetch-failed");
    }
    const tree = must(["ls-tree", "-l", "-z", sha], "record-damaged").split("\0").filter(Boolean);
    const m = /^100644 blob [0-9a-f]{40}\s+(\d+)\t(.*)$/s.exec(tree[0] ?? "");
    if (tree.length !== 1 || !m || m[2] !== RECORD_FILE) throw new RefStoreError("record-damaged");
    if (Number(m[1]) > MAX_RECORD_BYTES) throw new RefStoreError("record-too-large");
    let envelope;
    try {
      envelope = JSON.parse(must(["cat-file", "blob", `${sha}:${RECORD_FILE}`], "record-damaged"));
    } catch (error) {
      if (error instanceof RefStoreError) throw error;
      throw new RefStoreError("record-damaged");
    }
    const sound =
      envelope !== null &&
      typeof envelope === "object" &&
      envelope.format === FORMAT &&
      envelope.kind === kind &&
      envelope.name === name &&
      Number.isSafeInteger(envelope.writtenMs) &&
      "value" in envelope &&
      patchTextIn(envelope.value) === null &&
      checked(kind, envelope.value);
    if (!sound) throw new RefStoreError("record-damaged");
    return { found: true, sha, value: envelope.value, writtenMs: envelope.writtenMs };
  }

  /** The record now in the ref: `{ found: false }`, or its commit, value and write time. */
  function read(kind, name) {
    const ref = refOf(kind, name);
    const sha = tipOf(ref);
    return sha === null ? { found: false } : open(kind, name, sha);
  }

  function build(kind, name, value, parent) {
    const dir = mkdtempSync(join(tmpdir(), "agent-kit-record-"));
    try {
      const env = { GIT_INDEX_FILE: join(dir, "index") };
      const file = join(dir, RECORD_FILE);
      const now = clock();
      writeFileSync(
        file,
        JSON.stringify({ format: FORMAT, kind, name, writtenMs: now, value }),
        "utf8",
      );
      const blob = must(["hash-object", "-w", file], "write-failed").trim();
      must(
        ["update-index", "--add", "--cacheinfo", `100644,${blob},${RECORD_FILE}`],
        "write-failed",
        {
          extraEnv: env,
        },
      );
      const tree = must(["write-tree"], "write-failed", { extraEnv: env }).trim();
      const when = commitTime(now);
      // The nonce makes every write a distinct commit: git answers a push of a commit the ref
      // already holds with "up to date", which two writers of equal records would both read as a win.
      const args = ["-c", "commit.gpgsign=false", "commit-tree", tree];
      if (parent) args.push("-p", parent);
      args.push("-m", `ci-recovery record ${kind}/${name} ${nonce()}`);
      return must(args, "write-failed", {
        extraEnv: {
          GIT_AUTHOR_NAME: identity.name,
          GIT_AUTHOR_EMAIL: identity.email,
          GIT_AUTHOR_DATE: when,
          GIT_COMMITTER_NAME: identity.name,
          GIT_COMMITTER_EMAIL: identity.email,
          GIT_COMMITTER_DATE: when,
        },
      }).trim();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // The lease names the commit that was read (empty: the ref must not exist), so a record removed
  // since cannot be created again by a writer that read it earlier.
  function push(ref, expect, source) {
    const out = run(
      [
        "push",
        "--porcelain",
        `--force-with-lease=${ref}:${expect ?? ""}`,
        remote,
        `${source}:${ref}`,
      ],
      { extraEnv: { ...pushEnv, LC_ALL: "C" } },
    );
    const rows = out.stdout.split("\n").map((line) => line.split("\t"));
    const mine = rows.find(([, refs]) => refs?.endsWith(`:${ref}`));
    if (out.status === 0 && mine) return { flag: mine[0], summary: mine[2] ?? "" };
    const summary = mine?.[2] ?? "";
    // The row is the same for a lost ref lock and a server refusal, so it is unproven: `settled` decides.
    if (mine?.[0] === "!" && summary.startsWith("[remote rejected]")) return { flag: "r", summary };
    return { flag: mine?.[0] === "!" && summary.startsWith("[rejected]") ? "!" : "?", summary };
  }

  // A result that is not a definite refusal may have landed, and a later writer may have built on
  // it before it is read back. A write is a win when its commit is the tip or in the tip's history;
  // a ref that is gone, or history that cannot be read, proves nothing, so it is an error and
  // never a loss. A delete is a win when the ref is gone, a loss only when the ref still holds the
  // commit the delete was leased on, and unproven when it holds anything else.
  function settled(kind, name, outcome, commit, { deleting = false, expectSha = null } = {}) {
    if (outcome.flag === "!" || outcome.flag === "=") return false;
    if (outcome.flag === "*" || outcome.flag === " " || outcome.flag === "-") return true;
    const unconfirmed = new RefStoreError("write-unconfirmed");
    let tip;
    try {
      tip = tipOf(refOf(kind, name));
    } catch {
      throw unconfirmed;
    }
    // The server's own ref lock answers an overlapping push with "[remote rejected]", the row a
    // ruleset or a missing permission also gives. The push did not land either way; it is another
    // writer's win when the ref moved on, and a refusal only when it is as it was leased.
    if (outcome.flag === "r") {
      if (tip === expectSha) throw new RefStoreError("push-refused");
      return deleting && tip === null;
    }
    if (deleting) {
      if (tip === null) return true;
      if (tip === expectSha) return false;
      throw unconfirmed;
    }
    if (tip === null) throw unconfirmed;
    if (tip === commit) return true;
    if (run(["cat-file", "-e", `${commit}^{commit}`]).status !== 0) throw unconfirmed;
    try {
      if (run(["cat-file", "-e", `${tip}^{commit}`]).status !== 0)
        must(["fetch", "--quiet", "--no-tags", remote, tip], "fetch-failed");
    } catch {
      throw unconfirmed;
    }
    const ancestry = run(["merge-base", "--is-ancestor", commit, tip]).status;
    if (ancestry === 0) return true;
    if (ancestry === 1) return false;
    throw unconfirmed;
  }

  /**
   * Write `value` if the ref still holds `expectSha` (null: it must not exist).
   * @returns {{ won: true, sha: string } | { won: false }}
   */
  function write(kind, name, value, { expectSha = null } = {}) {
    const ref = refOf(kind, name);
    if (expectSha !== null && !SHA.test(String(expectSha))) throw new RefStoreError("bad-revision");
    const json = (() => {
      try {
        return JSON.stringify(value);
      } catch {
        return undefined;
      }
    })();
    if (json === undefined) throw new RefStoreError("bad-record");
    if (Buffer.byteLength(json) > MAX_RECORD_BYTES - ENVELOPE_ALLOWANCE)
      throw new RefStoreError("record-too-large");
    const stored = patchTextIn(value);
    if (stored) throw new RefStoreError(stored);
    if (!checked(kind, value)) throw new RefStoreError("bad-record");
    if (expectSha !== null && run(["cat-file", "-e", `${expectSha}^{commit}`]).status !== 0)
      must(["fetch", "--quiet", "--no-tags", remote, expectSha], "fetch-failed");
    const commit = build(kind, name, JSON.parse(json), expectSha);
    const outcome = push(ref, expectSha, commit);
    return settled(kind, name, outcome, commit, { expectSha })
      ? { won: true, sha: commit }
      : { won: false };
  }

  function remove(kind, name, { expectSha }) {
    const ref = refOf(kind, name);
    if (!SHA.test(String(expectSha))) throw new RefStoreError("bad-revision");
    return settled(kind, name, push(ref, expectSha, ""), null, { deleting: true, expectSha });
  }

  /** The names of the records of one kind. */
  function list(kind) {
    refOf(kind, "x");
    const prefix = `${REF_ROOT}/${kind}/`;
    const out = must(["ls-remote", remote, `${prefix}*`], "remote-unreadable");
    const names = [];
    for (const line of out.split("\n")) {
      const [sha, ref] = line.split("\t");
      if (!SHA.test(sha ?? "") || !ref?.startsWith(prefix)) continue;
      const name = ref.slice(prefix.length);
      if (isRecordName(name)) names.push(name);
    }
    return names.sort();
  }

  /**
   * Remove every record its kind says may go at `now`. A record that cannot be read, or that fails
   * its parser, is reported and left alone: it is never judged expired, repaired or counted as
   * missing. A record rewritten since it was read is kept. `isFinished(kind, name)` says whether
   * the thing a record counts for (a pull request, an incident) is over; a kind that holds limits
   * for it is removed only when the caller says so, and the default is to keep it. A record the
   * store could not read or delete (the remote unreadable, a server refusal, an unproven delete) is
   * reported in `failed` with its code and left, and the sweep goes on; only a failed list ends it.
   * @returns {{ removed: { kind: string, name: string }[], kept: number, damaged: { kind: string, name: string, code: string }[], failed: { kind: string, name: string, code: string }[] }}
   */
  function expire({ now, isFinished = () => false }) {
    if (!Number.isSafeInteger(now)) throw new RefStoreError("bad-clock");
    const report = { removed: [], kept: 0, damaged: [], failed: [] };
    for (const kind of Object.keys(kinds)) {
      for (const name of list(kind)) {
        let record;
        try {
          record = read(kind, name);
        } catch (error) {
          if (!(error instanceof RefStoreError)) throw error;
          const list = DAMAGE.has(error.code) ? report.damaged : report.failed;
          list.push({ kind, name, code: error.code });
          continue;
        }
        if (!record.found) continue;
        let may = false;
        try {
          may =
            kinds[kind].removable(record.value, {
              now,
              writtenMs: record.writtenMs,
              finished: isFinished(kind, name) === true,
            }) === true;
        } catch {
          may = false;
        }
        if (!may) {
          report.kept += 1;
          continue;
        }
        let gone;
        try {
          gone = remove(kind, name, { expectSha: record.sha });
        } catch (error) {
          if (!(error instanceof RefStoreError)) throw error;
          report.failed.push({ kind, name, code: error.code });
          continue;
        }
        if (gone) report.removed.push({ kind, name });
        else report.kept += 1;
      }
    }
    return report;
  }

  return { read, write, remove, list, expire };
}
