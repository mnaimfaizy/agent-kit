// Runs one confidential audit of the engine in a process of its own, and keeps
// its Host run record. The child tells each fact over its channel and goes on
// only once the engine has answered that the fact is on the disk. A message that
// does not fit ends the run, since a record that skips a step would say too much.
// The package is checked again once the process has ended, and the record says how.

import { join } from "node:path";

import { startConfidentialChild } from "../../exec.mjs";
import { refusalLine } from "../../security/audit-gate.mjs";
import { executionFits, SEALED_LINES } from "../../security/sealed-run.mjs";
import { CLI_VERSION } from "../../tags.mjs";
import {
  childGone,
  createRecord,
  endOf,
  executionKey,
  identityOf,
  removeRecord,
  RUN_FILES,
  runFolder,
  storeRecord,
} from "./confidential-record.mjs";

/** The engine's one line for a child that ended before its audit was admitted or refused. */
export const NOT_ADMITTED_LINE = "Confidential audit: it ended before it was admitted.";

/** Every reason that the Launcher can refuse an engine's sealed audit for. */
export const REFUSAL_REASONS = Object.freeze([
  "untrusted-override",
  "trusted-settings-unknown",
  "unknown-version",
  "settings-invalid",
  "input-invalid",
  "settings-conflict",
  "source-not-permitted",
  "unsupported-profile",
  "deep-scan",
  "unsupported-combination",
  "fallback-configured",
  "no-active-key",
  "dormant",
  "interim-release",
  "preview-unqualified",
  "proof-missing",
  "qualification-mismatch",
  "qualification-stale",
  "protection-missing",
  "capability-missing",
  "admitted",
  "not-in-force",
]);

/** What the child may ask to have printed: the name it sends, and the engine's own text for it. */
export const CHILD_LINES = Object.freeze({
  ...SEALED_LINES,
  ...Object.fromEntries(REFUSAL_REASONS.map((reason) => [reason, refusalLine(reason)])),
});

// Beside the Stage's own environment. Without the first six the child could ask
// another Docker than the engine does.
const CHILD_ENV = Object.freeze([
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "DOCKER_CONFIG",
  "DOCKER_TLS_VERIFY",
  "DOCKER_CERT_PATH",
  "DOCKER_API_VERSION",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "DBUS_SESSION_BUS_ADDRESS",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "TZ",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
]);

/** The child's whole environment, from the Stage's and, by name, the engine's own. */
export function childEnv(stageEnv, env) {
  const given = CHILD_ENV.filter((name) => env[name] !== undefined);
  return { ...Object.fromEntries(given.map((name) => [name, env[name]])), ...stageEnv };
}

/**
 * What a message makes of the record, or null when it does not follow what came
 * before it. `said` is the last line the child sent.
 */
function recordAfter(message, { record, said, folder, now }) {
  const { type } = message;
  const { sandbox } = record;
  if (type === "admitted") {
    if (said !== "started" || record.destination !== undefined) return null;
    return { ...record, destination: message.destination, transfer_key: message.key };
  }
  if (record.destination === undefined || record.state !== undefined) return null;
  if (type === "end") {
    const ended = said === "ended";
    if ((!ended && said !== "interrupted") || message.ended !== ended) return null;
    return { ...record, ...endOf(record, folder, { ended, now: now() }) };
  }
  if (said !== "started" || record.teardown !== undefined) return null;
  if (type === "teardown") return { ...record, teardown: message.answer };
  if (type === "sandbox") {
    const { runtime, id, docker } = message;
    return sandbox === undefined ? { ...record, sandbox: { runtime, id, docker } } : null;
  }
  if (sandbox === undefined) return null;
  if (type === "template") {
    if (sandbox.template !== undefined) return null;
    return { ...record, sandbox: { ...sandbox, template: message.image } };
  }
  if (type === "volumes" && Array.isArray(message.names)) {
    // A volume that was there once is asked for until it is gone.
    if (sandbox.volumes?.some((name) => !message.names.includes(name))) return null;
    return { ...record, sandbox: { ...sandbox, volumes: message.names } };
  }
  return null;
}

/** Whether the child may send this line now: one at its start, and one at its end. */
function lineFollows(line, { record, said }) {
  if (typeof line !== "string" || !Object.hasOwn(CHILD_LINES, line)) return false;
  if (line === "ended" || line === "interrupted") {
    return said === "started" && record.destination !== undefined;
  }
  return said === null;
}

/**
 * Runs the audit, and answers once its process has ended.
 *
 * @param {{
 *   options: { issue: string, claim: string, base: string, repositoryId: number, harness: string, [name: string]: unknown },
 *   head: string,
 *   stateDir: string,
 *   stageEnv: Record<string, string>,
 *   env: Record<string, string | undefined>,
 *   signal: AbortSignal,
 *   log: (line: string) => void,
 *   now?: () => number,
 *   startChild?: typeof startConfidentialChild,
 *   check: { result: object, after: () => Promise<{ failed?: string }> },
 * }} run  `check` is what the check before the run gave, and the one to make after it.
 *   `options` are the Launcher's, but for the two files, which this names;
 *   `stageEnv` is what the Launcher gets on every Stage, `env` the engine's own.
 *   An abort of `signal` cancels the run. Only tests pass a `startChild`.
 * @returns {Promise<{ started: false } | { started: true, admitted: boolean, code: number | null }>}
 *   `started: false` when nothing ran and nothing is kept: the Claim cannot name
 *   a run or has one already, or no child came up. `code` is null for a child
 *   that a signal ended.
 */
export async function confidentialAudit({
  options,
  head,
  stateDir,
  stageEnv,
  env,
  signal,
  log,
  now = Date.now,
  startChild = startConfidentialChild,
  check,
}) {
  const { claim, issue, base, repositoryId: source, harness } = options;
  const NOTHING = { started: false };
  if (signal.aborted) return NOTHING;
  let folder;
  let record;
  try {
    folder = runFolder(stateDir, claim);
    const key = executionKey(source, claim);
    if (!executionFits({ source, key, head, base })) return NOTHING;
    record = {
      version: 1,
      source,
      key,
      issue: Number(issue),
      head,
      base,
      harness,
      kit: CLI_VERSION,
      started_at: now(),
      package: { result: check.result },
    };
    createRecord(stateDir, claim, record);
  } catch {
    return NOTHING;
  }
  const discard = () => {
    try {
      removeRecord(stateDir, claim);
    } catch {
      // The next start finds a record without admission, and removes it.
    }
  };
  const store = (next) => {
    storeRecord(stateDir, claim, next);
    record = next;
  };

  let child;
  try {
    child = startChild(childEnv(stageEnv, env));
  } catch {
    discard();
    return NOTHING;
  }
  child.on("error", () => {});
  if (child.pid === undefined) {
    discard();
    return NOTHING;
  }
  const exited = new Promise((resolve) => child.once("exit", resolve));
  // It comes after the last message, which can be read later than the exit.
  const drained = new Promise((resolve) => child.once("disconnect", resolve));

  let said = null;
  let last = 0;
  let listening = true;
  const send = (message) => child.connected && child.send(message, () => {});
  const hangUp = () => {
    listening = false;
    if (child.connected) child.disconnect();
  };
  const cancel = () => {
    try {
      if (record.state === undefined && record.cancelled === undefined) {
        store({ ...record, cancelled: true });
      }
    } catch {
      // Without it the child still ends, and its own answer says how.
    }
    // To the child alone: its group holds the commands that remove the sandbox.
    child.kill("SIGTERM");
  };

  child.on("message", (message) => {
    if (!listening) return;
    let next = null;
    const fits = message?.n === last + 1;
    last += 1;
    if (fits && message.type === "line") {
      if (lineFollows(message.line, { record, said })) {
        said = message.line;
        log(CHILD_LINES[said]);
        return;
      }
    } else if (fits) {
      next = recordAfter(message, { record, said, folder, now });
    }
    if (next === null) {
      cancel();
      hangUp();
      return;
    }
    try {
      store(next);
    } catch {
      hangUp();
      return;
    }
    send({ type: "stored", n: message.n });
  });

  signal.addEventListener("abort", cancel, { once: true });
  try {
    store({ ...record, child: identityOf(child.pid) });
    send({
      type: "options",
      n: 0,
      options: {
        ...options,
        sealedPath: join(folder, RUN_FILES.sealed),
        handoverPath: join(folder, RUN_FILES.handover),
      },
    });
  } catch {
    // A child without its options ends when its channel closes.
    hangUp();
  }
  const code = await exited;
  await drained;
  signal.removeEventListener("abort", cancel);

  // On every way out on which a process was there, also one that was never admitted.
  const after = (await check.after()).failed === undefined ? "passed" : "failed";
  const admitted = record.destination !== undefined;
  if (admitted) {
    try {
      store({ ...record, package: { ...record.package, after } });
    } catch {
      // Without it nothing is handed over until a start or a sweep writes "missing".
    }
    return { started: true, admitted, code };
  }
  if (said === null || said === "started") log(NOT_ADMITTED_LINE);
  // Else a process that the child left could still write there; a later start looks again.
  if (childGone(record.child)) discard();
  return { started: true, admitted, code };
}
