// The run of an admitted audit, from admission until its private folder is
// gone: what it may print, its interruptions, and how each ending becomes one
// sealed transfer and one hand-over file. The Launcher does the audit itself
// and says here only what it saw. docs/design/workflow-publication.md holds the
// table of endings.
// See ADR 0075

import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";

import { Interrupted } from "../deep-scan/steps.mjs";
import { executionFault, incompleteRunSubject, subjectDigest } from "./audit-delivery.mjs";
import { auditEnvelope, auditPayload } from "./audit-payload.mjs";
import { sealTransfer, transferKeySet } from "./audit-transfer.mjs";

/** How long a transfer may be opened: 72 hours from the seal. */
const WINDOW_MS = 72 * 60 * 60 * 1000;

/**
 * Every line an admitted run may print. The audit's own steps print to
 * nowhere, so that a line added to one of them later cannot show an ending.
 */
export const SEALED_LINES = Object.freeze({
  started: "Sealed audit: admitted. Nothing is printed until it ends.",
  ended: "Sealed audit: ended. The --handover file holds what it handed over.",
  interrupted: "Sealed audit: interrupted. Nothing was handed over.",
});

const INTERRUPTED_EXIT = Object.freeze({ SIGINT: 130, SIGTERM: 143 });
const PARTS = Object.freeze(["input", "cache_write", "cache_read", "output"]);
const nowhere = () => {};

const count = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
const everyPart = (value) => Object.fromEntries(PARTS.map((part) => [part, value]));

/**
 * The hand-over's usage, which has one form for every ending. `counted` is
 * undefined before a proxy started, null where none counts, and else the total
 * with each model's own split, or no `models` when they do not add up to it.
 * @param {{ tokens: number, models?: { model: string, split: Record<string, number> }[] } | null | undefined} counted
 * @param {string} credential the credential's kind
 */
export function usageForm(counted, credential) {
  const form = (tokens, model, split) => ({ tokens, stopped: null, model, split, credential });
  if (counted === undefined) return form(0, null, everyPart(0));
  if (counted === null) return form(null, null, everyPart(null));
  const { models } = counted;
  const tokens = count(counted.tokens);
  if (models === undefined) return form(tokens, null, everyPart(tokens === 0 ? 0 : null));
  const split = Object.fromEntries(
    PARTS.map((part) => {
      const given = models.filter((m) => Object.hasOwn(m.split, part)).map((m) => m.split[part]);
      return [part, given.length === 0 ? null : count(given.reduce((a, b) => a + b, 0))];
    }),
  );
  return form(tokens, models.length === 1 ? models[0].model : null, split);
}

/**
 * The envelope's `completion` for a run that was not interrupted, or null when
 * no envelope can say it: a report that is there and did not come out. The
 * order of the lines is the order of the table.
 */
function completionOf({ code, crashed, seen }) {
  const failed = (exit) => ({ state: "failed", exit_code: exit });
  const stopped = seen.clocks?.stopped();
  if (stopped) return { state: "stopped", limit: stopped.limit };
  // `sandboxed` answers 0 whenever the audit ended, so 1 is a failed tear-down.
  if ((seen.clocks && code === 1) || seen.held) return failed(1);
  if (Number.isSafeInteger(seen.status) && seen.status > 0) return failed(seen.status);
  if (code !== 0 || crashed || seen.threw || seen.status !== 0 || !seen.report) return failed(1);
  if ("error" in seen.report) return null;
  return { state: seen.report.data?.length ? "completed" : "no-report" };
}

/** What is sealed for the ending, or null for nothing, and its word. */
function subjectOf({ completion, report, source, repository, head, base }) {
  const none = { subject: null, word: "incomplete" };
  if (completion === null) return none;
  const data = report?.data;
  const envelope = auditEnvelope({
    version: 1,
    source: { id: source, repository },
    mode: "pr",
    head,
    base,
    completion,
    ...(data?.length
      ? {
          input: {
            size: data.length,
            sha256: createHash("sha256").update(data).digest("hex"),
            format: "markdown",
          },
        }
      : {}),
  });
  if (completion.state !== "completed") {
    return { subject: incompleteRunSubject(envelope), word: "incomplete" };
  }
  const read = auditPayload(envelope, data);
  if (!read.ok) return none;
  const clean = read.payload.report.findings.every((finding) => finding.introduced === "no");
  return { subject: read.payload, word: clean ? "clean" : "held" };
}

/** Whether a run's source, head, base and key have the form that a delivery's identity needs. */
export const executionFits = ({ source, key, head, base }) =>
  executionFault({ version: 1, source, mode: "pr", head, base, execution: key }) === null;

const activeKeyId = (keys) => transferKeySet(keys).keys.find((k) => k.state === "active")?.id;

/** The ciphertext of `subject`, or null when it cannot be sealed. */
async function sealed(run, subject, at, expires) {
  const { admitted, source, key, head, base, agePath, seams } = run;
  const record = {
    version: 1,
    execution: {
      version: 1,
      source,
      mode: "pr",
      head,
      base,
      execution: key,
    },
    destination: admitted.destination,
    key: activeKeyId(admitted.keys),
    expires_at: expires,
    subject: {
      kind: Object.hasOwn(subject, "refusal") ? "incomplete-run" : "payload",
      ...subjectDigest(subject),
    },
  };
  const transfer = { tool: agePath, keys: admitted.keys, record, subject, now: at };
  const answer = await sealTransfer(transfer, seams);
  return answer.ok ? answer.ciphertext : null;
}

/** The two files' bytes for a run that ended; `ciphertext` is null when nothing was sealed. */
async function handedOver(run, { code, crashed, seen }) {
  let ciphertext = null;
  let word = "incomplete";
  const at = run.now();
  const expires = at + WINDOW_MS;
  try {
    const completion = completionOf({ code, crashed, seen });
    const found = subjectOf({ ...run, completion, report: seen.report });
    if (found.subject !== null) ciphertext = await sealed(run, found.subject, at, expires);
    if (ciphertext !== null) word = found.word;
  } catch {
    ciphertext = null;
  }
  let counted = null;
  try {
    counted = seen.counted?.();
  } catch {}
  const handover = {
    ciphertext:
      ciphertext === null
        ? "none"
        : {
            size: ciphertext.length,
            sha256: createHash("sha256").update(ciphertext).digest("hex"),
          },
    expires_at: expires,
    usage: usageForm(counted, run.credential),
    word,
  };
  return { ciphertext, handover: Buffer.from(`${JSON.stringify(handover)}\n`, "utf8") };
}

/** Writes a new file, first named in `made`, so that a part of one is removed too. */
function create(path, bytes, made) {
  const fd = openSync(path, "wx", 0o600);
  made.push(path);
  try {
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}

/** Makes a file, or the entries of a folder, outlive a crash of the computer. */
function flush(path) {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** A new folder of mode 0700; one that is there already is never taken. */
function privateFolder(path) {
  if (path === undefined) return mkdtempSync(join(tmpdir(), "agent-kit-sealed-"));
  mkdirSync(path, { mode: 0o700 });
  return path;
}

function remove(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 3 });
  } catch {}
}

/** Lets a signal or an error that fell due during synchronous work reach its handler. */
async function settle() {
  // The first turn can still run in the poll phase that the signal missed.
  await turn();
  await turn();
}

/**
 * Runs an admitted audit and hands its result over. It never throws: every end
 * but an interruption prints the same lines and gives 0. It leaves its handler
 * for uncaught errors on `run.signals`, for the rest of the process.
 *
 * With `onFact`, the work starts only once the admission is stored: a run that
 * nobody recorded could not be told from one that never was. Without that
 * answer it ends as interrupted.
 *
 * `work` gets the run's private `folder`, the `out`, `err` and `signals` that
 * the audit must use, `seen`, where it leaves what it saw (`status` the agent's
 * exit code, `report` what `copyOut` gave, `held` when the report holds the
 * credential, `counted` a function for `usageForm`), and `sandboxed`, which
 * wraps the body given to `runInSandbox`. It gives `runInSandbox`'s exit code.
 *
 * @param {{
 *   admitted: { destination: number, keys: object },
 *   source: number,
 *   repository: string,
 *   key: string,
 *   head: string,
 *   base: string,
 *   credential: string,
 *   agePath: string,
 *   sealedPath: string,
 *   handoverPath: string,
 *   plainPath?: string,
 *   onFact?: import("../deep-scan/sandbox-run.mjs").OnFact,
 *   signals: { on: Function, off: Function },
 *   now: () => number,
 *   out: (s: string) => void,
 *   err: (s: string) => void,
 *   seams?: { qualify?: Function, spawnAsync?: Function },
 * }} run  `key` is the execution's key. `plainPath` is the private folder, made
 *   new, else one of a random name. `seams` are `sealTransfer`'s, for tests only.
 * @param {(audit: object) => Promise<number>} work
 * @returns {Promise<number>} 0, or 130 or 143 when interrupted
 */
export async function sealedRun(run, work) {
  const say = (print, line) => {
    try {
      print(line);
    } catch {}
  };
  const inner = new EventEmitter();
  let interrupted = null;
  let crashed = false;
  const stop = (signal) => {
    // A throw inside a handler for uncaught errors would end the process with its text.
    try {
      inner.emit(signal);
    } catch {}
  };
  const interrupt = (signal) => () => {
    interrupted ??= signal;
    stop(signal);
  };
  const handlers = {
    SIGINT: interrupt("SIGINT"),
    SIGTERM: interrupt("SIGTERM"),
    // Node would print the error. It ends the audit as a failed run instead.
    uncaughtException: () => {
      crashed = true;
      stop("SIGTERM");
    },
  };
  for (const [name, handler] of Object.entries(handlers)) run.signals.on(name, handler);
  const signals = {
    on(name, handler) {
      inner.on(name, handler);
      // One that came before the sandbox's own handler was there still counts.
      if (name === (interrupted ?? (crashed ? "SIGTERM" : null))) handler();
    },
    off: (name, handler) => inner.off(name, handler),
  };

  say(run.out, SEALED_LINES.started);
  const seen = { clocks: null, threw: false, held: false };
  const sandboxed = (body) => async (sandbox) => {
    seen.clocks = sandbox.clocks;
    try {
      await body(sandbox);
    } catch (e) {
      if (e instanceof Interrupted) throw e;
      seen.threw = true;
    }
    return 0;
  };
  let folder = null;
  let code = null;
  const made = [];
  try {
    if (run.onFact !== undefined) {
      const { destination, keys } = run.admitted;
      const fact = { type: "admitted", destination, key: activeKeyId(keys) };
      const stored = await (async () => run.onFact(fact))().catch(() => false);
      if (stored !== true) interrupted ??= "SIGTERM";
    }
    // Without `onFact` an interruption reaches the work, which stops by itself.
    if (run.onFact === undefined || interrupted === null) {
      folder = privateFolder(run.plainPath);
      code = await work({ folder, out: nowhere, err: nowhere, signals, seen, sandboxed });
    }
  } catch {
    // The error's text stays here: the ending is that of a failed run.
  }
  // A Ctrl+C in a terminal can end the runtime's command before it reaches the handler above.
  if (!crashed && code === 130) interrupted ??= "SIGINT";
  if (!crashed && code === 143) interrupted ??= "SIGTERM";
  await settle();
  // An error can come at any `await`, and what was built before it then says too
  // much. So each round builds both files anew, and the hand-over is written only
  // in the same turn as the last look at `crashed`.
  for (let done = false; !done && interrupted === null;) {
    const known = crashed;
    const files = await handedOver(run, { code, crashed: known, seen });
    try {
      if (files.ciphertext !== null) create(run.sealedPath, files.ciphertext, made);
      await settle();
      if (interrupted !== null || crashed !== known) {
        made.splice(0).forEach(remove);
        continue;
      }
      create(run.handoverPath, files.handover, made);
      // The caller's record vouches for both files once this ends, and it is flushed itself.
      if (run.onFact !== undefined) [...made, dirname(run.handoverPath)].forEach(flush);
    } catch {
      made.splice(0).forEach(remove);
    }
    done = true;
  }
  if (folder !== null) remove(folder);
  await settle();
  if (interrupted !== null) made.forEach(remove);
  // The handler for uncaught errors stays: a closed stream reports the last line's
  // failure only after this returns, and Node would print it and exit 1.
  for (const name of Object.keys(INTERRUPTED_EXIT)) run.signals.off(name, handlers[name]);
  if (interrupted !== null) {
    say(run.err, SEALED_LINES.interrupted);
    return INTERRUPTED_EXIT[interrupted];
  }
  say(run.out, SEALED_LINES.ended);
  return 0;
}
