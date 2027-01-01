// The engine's side of a confidential audit's delivery: the host's settings, the
// request it leaves in the spool for the publisher's account, the policy beside
// it, and what a start or a sweep finishes: a run that was cut short, and the
// removal of a request that is delivered. A run is handed over only when nothing
// of its sandbox and no plaintext is left, and only after a package check that
// this start or sweep made. A failed package check stops the engine.
// See ADR 0075

import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  askTeardown,
  dockerId,
  limitedCommands,
  readVolumes,
  removeLeft,
} from "../../deep-scan/sandbox-left.mjs";
import { problems } from "../../harness/custom/schema.mjs";
import { checkAfterUse, checkBeforeUse } from "../../host-check.mjs";
import { executionFactsFault } from "../../security/audit-delivery.mjs";
import { qualifyTransferTool } from "../../security/audit-transfer.mjs";
import {
  FILE_MODE,
  FOLDER_MODE,
  isInside,
  isRequestName,
  permissions,
  receiptFits,
  requestName,
  sharedFolder,
} from "../../security/local-request.mjs";
import { readPolicyAt } from "../../security/policy-at.mjs";
import { readReportingPolicy } from "../../security/reporting-policy.mjs";
import { parseUsage } from "../claims/release.mjs";
import { runIdOf } from "../records/engine-record.mjs";
import {
  childGone,
  confidentialDir,
  endOf,
  flushFolder,
  isRecord,
  listRecords,
  MAX_JSON,
  parsed,
  plaintextGone,
  present,
  readHandover,
  readPlainFile,
  readRecord,
  removeRecord,
  removeUnfinished,
  RUN_FILES,
  runFolder,
  storeRecord,
} from "./confidential-record.mjs";

const schemaOf = (name) =>
  JSON.parse(readFileSync(new URL(`../../../${name}.schema.json`, import.meta.url), "utf8"));
const REQUEST_SCHEMA = schemaOf("local-publication-request");

/** The environment variable that names the host's settings file. */
export const HOST_SETTING = "AGENT_KIT_CONFIDENTIAL_HOST";
const SETTINGS = Object.freeze(["version", "publisher", "spool", "receipts", "age"]);

const WINDOW_MS = 72 * 60 * 60 * 1000;
const POLICY = "policy.json";

/** The engine's fixed lines. None holds a value: the first names a setting, the others a Claim. */
export const settingsLine = (name) => `Confidential audit: the host setting ${name} is not valid.`;
export const leftLine = (claim) =>
  `Confidential audit ${claim}: not handed over, since something of it may be left.`;
export const waitsLine = (claim) =>
  `Confidential audit ${claim}: it could not be finished now, and waits for the next sweep.`;
export const unreadableLine = (claim) =>
  `Confidential audit ${claim}: its record cannot be read. A person has to look.`;

export const packageLine = (reason) => `Confidential audit: the package check failed: ${reason}.`;

/** A run whose check after it is not known was not checked to its end. */
const unchecked = (record) => record.package !== undefined && record.package.after === undefined;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const jsonFile = (value) => Buffer.from(`${JSON.stringify(value)}\n`, "utf8");

/**
 * How the host's files are seen. Only tests pass one: no test can own a file as
 * another account, or run the pinned age binary.
 * @typedef {{
 *   platform?: string,
 *   uid?: number,
 *   look?: (path: string, info: import("node:fs").Stats) => { uid: number, gid: number, mode: number },
 *   qualify?: (path: string) => { ok: boolean },
 *   hostTool?: string,
 * }} Accounts
 * @typedef {{ spool: string, receipts: string, publisher: number, age: string, group: number }} HostSettings
 *   `group` is the one that the two folders share.
 */

/**
 * The host's settings, or the name of the first one that is wrong. The file
 * itself goes by the name of its variable.
 * @param {Record<string, string | undefined>} env
 * @param {Accounts} [accounts]
 * @returns {{ settings: HostSettings } | { wrong: string }}
 */
export function readHostSettings(
  env,
  {
    platform = process.platform,
    uid = process.getuid?.(),
    look = (_, info) => info,
    qualify = qualifyTransferTool,
  } = {},
) {
  const path = env[HOST_SETTING];
  if (platform !== "linux" || typeof path !== "string" || !isAbsolute(path)) {
    return { wrong: HOST_SETTING };
  }
  const trusted = (info) => {
    const seen = look(path, info);
    return (seen.uid === uid || seen.uid === 0) && (seen.mode & 0o022) === 0;
  };
  const bytes = readPlainFile(path, MAX_JSON, trusted);
  const given = bytes === null ? undefined : parsed(bytes);
  if (!isRecord(given) || Object.keys(given).some((name) => !SETTINGS.includes(name))) {
    return { wrong: HOST_SETTING };
  }
  const { version, publisher, spool, receipts, age } = given;
  const folders = {};
  const folderFits = (name, owner) => {
    folders[name] = sharedFolder(given[name], owner, look);
    return folders[name] !== null;
  };
  const fits = {
    version: () => version === 1,
    publisher: () => positive(publisher) && publisher !== uid,
    spool: () => folderFits("spool", uid),
    receipts: () =>
      folderFits("receipts", publisher) &&
      folders.receipts.group === folders.spool.group &&
      !isInside(folders.receipts.real, folders.spool.real) &&
      !isInside(folders.spool.real, folders.receipts.real),
    age: () => typeof age === "string" && qualify(age).ok,
  };
  const wrong = SETTINGS.find((name) => !fits[name]());
  if (wrong !== undefined) return { wrong };
  return { settings: { spool, receipts, publisher, age, group: folders.spool.group } };
}

/**
 * What the engine does for confidential audits beside running them.
 *
 * @param {{
 *   runner: import("../../exec.mjs").Runner,
 *   env: Record<string, string | undefined>,
 *   stateDir: string,
 *   cwd: string,
 *   fetchCommit: () => string,
 *   isRunning: (claim: string) => boolean,
 *   now: () => number,
 *   log: (line: string) => void,
 *   onFailedCheck?: () => void,
 *   timers?: { setTimeout: Function, clearTimeout: Function },
 *   accounts?: Accounts,
 * }} deps  `env` is the engine's own. `fetchCommit` fetches the default branch
 *   anew and gives its commit, or throws. `isRunning` tells whether the Claim's
 *   Stage still runs in this engine. `onFailedCheck` stops the engine. Only tests
 *   pass `timers` or `accounts`.
 */
export function createConfidential({
  runner,
  env,
  stateDir,
  cwd,
  fetchCommit,
  isRunning,
  now,
  log,
  onFailedCheck = () => {},
  timers = globalThis,
  accounts = {},
}) {
  const { look = (_, info) => info, hostTool } = accounts;
  const said = new Set();
  /** Prints a line once for each start of the engine: a sweep would repeat it every minute. */
  const sayOnce = (line) => {
    if (said.has(line)) return;
    said.add(line);
    log(line);
  };

  // A Consumer that does not fit says nothing against the host: it refuses one audit.
  function judged(checked, print = log) {
    if (checked.failed === undefined) return checked;
    print(packageLine(checked.failed));
    if (checked.failed !== "consumer") onFailedCheck();
    return checked;
  }

  /** The package check before a use; `consumer` for an audit alone. */
  const checkBefore = async (consumer, print) =>
    judged(await checkBeforeUse({ env, consumer, hostTool }), print);

  /** The exact text of a valid policy that asks for confidential delivery, or null. */
  function confidentialPolicy(commit) {
    const policy = readPolicyAt({ runner, root: cwd, commit });
    if (policy.state !== "present") return null;
    return readReportingPolicy(policy.text).doc?.delivery === "confidential" ? policy.text : null;
  }

  /** A new file for the publisher to read. It is empty until its group and mode are right. */
  function writeShared(path, bytes, { group }) {
    const fd = openSync(path, "wx", 0o600);
    try {
      fchmodSync(fd, FILE_MODE);
      const seen = look(path, fstatSync(fd));
      if (seen.gid !== group || permissions(seen) !== FILE_MODE) {
        throw new Error("a file of the spool did not get its group and mode");
      }
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  /**
   * Writes the default branch's policy into the spool, or removes the one there.
   * It throws only when an old one could not be removed: its keys would pass for
   * the current ones.
   */
  function refreshPolicy(settings) {
    const path = join(settings.spool, POLICY);
    const making = join(settings.spool, `.${POLICY}`);
    rmSync(making, { force: true });
    try {
      const text = confidentialPolicy(fetchCommit());
      if (text !== null) {
        writeShared(making, Buffer.from(text, "utf8"), settings);
        renameSync(making, path);
        flushFolder(settings.spool);
        return;
      }
    } catch {
      // Without a policy the request stays open until there is one again.
    }
    rmSync(making, { force: true });
    rmSync(path, { force: true });
    flushFolder(settings.spool);
  }

  const executionOf = ({ source, head, base, key }) => ({
    version: 1,
    source,
    mode: "pr",
    head,
    base,
    execution: key,
  });

  /** The bytes of a file of the publisher's account in the receipts folder, or null. */
  function readReceived(settings, name, fits = () => true) {
    const path = join(settings.receipts, name);
    return readPlainFile(path, MAX_JSON, (info) => {
      const seen = look(path, info);
      return seen.uid === settings.publisher && fits(seen);
    });
  }

  /** Whether the publisher has delivered this run already. */
  function isDelivered(settings, name, record, fits) {
    const bytes = readReceived(settings, name, fits);
    const receipt = bytes === null ? undefined : parsed(bytes);
    return receiptFits(receipt, executionOf(record), record.destination);
  }

  /** The request's files, by name. A cancelled run hands nothing over, whatever it left. */
  function filesOf(claim, record) {
    const left = record.state === "ended" ? readHandover(runFolder(stateDir, claim)) : null;
    const tokens = left?.handover.usage.tokens ?? null;
    const ciphertext = left?.ciphertext ?? null;
    const facts = {
      version: 1,
      execution: executionOf(record),
      destination: record.destination,
      key: record.transfer_key,
      run: { id: runIdOf(claim), attempt: 1 },
      harness: record.harness,
      kit: record.kit,
      usage: tokens === null ? { state: "unknown" } : { state: "known", tokens },
      handover:
        ciphertext === null
          ? { state: "none" }
          : { state: "transfer", size: ciphertext.length, sha256: sha256(ciphertext) },
    };
    if (executionFactsFault(facts) !== null) throw new Error("the facts do not have their form");
    const files = {
      "facts.json": jsonFile(facts),
      ...(ciphertext === null ? {} : { "transfer.age": ciphertext }),
    };
    const request = {
      version: 1,
      not_after: left?.handover.expires_at ?? now() + WINDOW_MS,
      files: Object.fromEntries(Object.entries(files).map(([name, data]) => [name, sha256(data)])),
    };
    if (problems(REQUEST_SCHEMA, request).length > 0 || !positive(request.not_after)) {
      throw new Error("the request does not have its form");
    }
    return { ...files, "request.json": jsonFile(request) };
  }

  /** Makes the request under a dot name, which the publisher skips, and then gives it its name. */
  function writeRequest(settings, name, files) {
    const making = join(settings.spool, `.${name}`);
    try {
      mkdirSync(making, { mode: 0o700 });
      chmodSync(making, FOLDER_MODE);
      const seen = look(making, lstatSync(making));
      if (seen.gid !== settings.group || permissions(seen) !== FOLDER_MODE) {
        throw new Error("a request did not get its group and mode");
      }
      for (const [file, bytes] of Object.entries(files)) {
        writeShared(join(making, file), bytes, settings);
      }
      flushFolder(making);
      renameSync(making, join(settings.spool, name));
    } catch (error) {
      rmSync(making, { recursive: true, force: true });
      throw error;
    }
    flushFolder(settings.spool);
  }

  /**
   * What the hand-over of a run needs, or null while its record or the host does
   * not allow one.
   */
  function readyFor(claim) {
    const record = readRecord(stateDir, claim);
    if (record === null || record.handed_over || record.state === undefined) return null;
    // A process that the child left could still write, or hold something of the sandbox.
    if (unchecked(record) || !childGone(record.child)) return null;
    const gone = plaintextGone(runFolder(stateDir, claim));
    // A record that names no sandbox has nothing to remove, so nobody asked.
    const torn = record.teardown ?? (record.sandbox === undefined ? "confirmed" : "unconfirmed");
    if (torn !== "confirmed" || !gone) {
      sayOnce(leftLine(claim));
      return null;
    }
    const { settings, wrong } = readHostSettings(env, accounts);
    if (wrong !== undefined) {
      sayOnce(settingsLine(wrong));
      return null;
    }
    return { record, torn, gone, settings };
  }

  /**
   * Hands a run over when it is ready, and says whether it did. `refresh` writes
   * the policy, which has to be there before the request.
   */
  function handOver(claim, refresh) {
    const ready = readyFor(claim);
    if (ready === null) return false;
    const { record, torn, gone, settings } = ready;
    const name = requestName(record.key);
    rmSync(join(settings.spool, `.${name}`), { recursive: true, force: true });
    if (!present(join(settings.spool, name)) && !isDelivered(settings, name, record)) {
      const files = filesOf(claim, record);
      refresh(settings);
      writeRequest(settings, name, files);
    }
    storeRecord(stateDir, claim, {
      ...record,
      teardown: torn,
      plaintext_gone: gone,
      handed_over: true,
    });
    return true;
  }

  /**
   * Closes one run whose child is gone and removes what is left of it. True when the run may then
   * be handed over: never one whose Stage still runs, which hands it over itself.
   */
  async function settle(claim, { ask, signal }) {
    let record = readRecord(stateDir, claim);
    if (record === null || record.handed_over || isRunning(claim)) return false;
    if (!childGone(record.child)) return false;
    if (record.destination === undefined) {
      removeRecord(stateDir, claim);
      return false;
    }
    const folder = runFolder(stateDir, claim);
    const store = (next) => {
      if (isDeepStrictEqual(next, record)) return;
      storeRecord(stateDir, claim, next);
      record = next;
    };
    try {
      rmSync(join(folder, RUN_FILES.plain), { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // The look at it below says that it is still there.
    }
    // Its Stage did not live to store how the check after it went.
    if (unchecked(record)) {
      try {
        store({ ...record, package: { ...record.package, after: "missing" } });
      } catch {
        // This write holds up no removal, and a record without `after` is never handed over.
        // Its sandbox stays when a later write comes first: its `state`, or its volumes' names.
      }
    }
    if (record.state === undefined) {
      const ended = readHandover(folder)?.fits === true;
      store({ ...record, ...endOf(record, folder, { ended, now: now() }) });
    }
    let { teardown = "confirmed" } = record;
    if (record.sandbox !== undefined && record.teardown !== "confirmed") {
      const { runtime, id, docker } = record.sandbox;
      if (runtime !== "sbx" && (await dockerId(ask)) === docker) {
        const names = await readVolumes(ask, id);
        if (names !== null) {
          // Before anything is removed: with the container its volumes' names are gone.
          const volumes = [...new Set([...(record.sandbox.volumes ?? []), ...names])];
          store({ ...record, sandbox: { ...record.sandbox, volumes } });
        }
      }
      const sandbox = { ...record.sandbox, folder: join(folder, RUN_FILES.sbx) };
      await removeLeft(ask, sandbox, signal);
      teardown = await askTeardown(ask, sandbox);
      // A stop leaves the rest unasked, which is no answer.
      if (signal.aborted) return false;
    }
    store({ ...record, teardown, plaintext_gone: plaintextGone(folder) });
    return true;
  }

  /**
   * Removes the request and the sealed file of a run that the publisher is done with. The dot
   * name is the one of `writeRequest`, which never runs again for a stored `handed_over`.
   */
  function removeDelivered(claim, hostNow) {
    const record = readRecord(stateDir, claim);
    if (record === null || !record.handed_over || isRunning(claim)) return;
    const { settings } = hostNow();
    if (settings === undefined) return;
    const name = requestName(record.key);
    const request = join(settings.spool, name);
    const leaving = join(settings.spool, `.${name}`);
    const sealed = join(runFolder(stateDir, claim), RUN_FILES.sealed);
    if (![request, leaving, sealed].some(present)) return;
    const hasMode = (seen) => permissions(seen) === FILE_MODE;
    // The note on the package is not judged: a damaged one would else stay for ever.
    if (readReceived(settings, `${name}.package`, hasMode) === null) return;
    if (readReceived(settings, `${name}.done`, hasMode) === null) return;
    if (!isDelivered(settings, name, record, hasMode)) return;
    if (present(request)) {
      rmSync(leaving, { recursive: true, force: true, maxRetries: 3 });
      renameSync(request, leaving);
      flushFolder(settings.spool);
    }
    rmSync(leaving, { recursive: true, force: true, maxRetries: 3 });
    rmSync(sealed, { force: true });
  }

  const requestsIn = ({ spool }) => readdirSync(spool).filter(isRequestName);

  /** Hands over what is ready, after one package check for the whole pass. */
  async function handOverReady(claims, { signal, refresh, hostNow }) {
    let checked;
    for (const claim of claims) {
      if (signal.aborted) return;
      try {
        if (readyFor(claim) === null) continue;
        if (checked === undefined) {
          checked = (await checkBefore()).failed === undefined;
          // A stop or a lost lease can come while the tool runs.
          if (signal.aborted) return;
        }
        if (checked && handOver(claim, refresh)) removeDelivered(claim, hostNow);
      } catch {
        sayOnce(waitsLine(claim));
      }
    }
  }

  /**
   * Goes through every record in two passes, so that no check holds up the removal
   * of plaintext and sandboxes. Then renews the policy while a request is in the spool.
   */
  async function goThrough(signal) {
    const ask = limitedCommands({ runner, timers, signal });
    let refreshed = false;
    const refresh = (settings) => {
      if (refreshed) return;
      refreshPolicy(settings);
      refreshed = true;
    };
    // The check hashes the whole age binary, and every delivered run keeps its record.
    let host;
    const hostNow = () => (host ??= readHostSettings(env, accounts));
    const toHandOver = [];
    for (const { claim } of listRecords(stateDir)) {
      if (signal.aborted) return;
      try {
        if (await settle(claim, { ask, signal })) toHandOver.push(claim);
        removeDelivered(claim, hostNow);
      } catch {
        sayOnce(waitsLine(claim));
      }
    }
    await handOverReady(toHandOver, { signal, refresh, hostNow });
    if (signal.aborted) return;
    const { settings } = readHostSettings(env, accounts);
    if (settings !== undefined && requestsIn(settings).length > 0) refresh(settings);
  }

  /** Never throws: what could not be done waits for the next sweep. */
  async function atSweep(signal) {
    try {
      await goThrough(signal);
    } catch {
      // The folder of the records or the spool could not be read.
    }
  }

  return {
    /** Whether the policy at the Stage's trusted commit asks for a confidential audit. */
    isAsked: (commit) => confidentialPolicy(commit) !== null,

    checkBefore,

    /** Whether that policy was read and asks for none: one that cannot be read does not say so. */
    asksNone(commit) {
      const policy = readPolicyAt({ runner, root: cwd, commit });
      if (policy.state !== "present") return policy.state === "absent";
      return readReportingPolicy(policy.text).doc?.delivery === "private";
    },

    /**
     * What a confidential audit needs of the host: the settings, then the package
     * check with the engine's folder at the Stage's trusted `commit` as the
     * Consumer. Null after the one line that says why not. `check` goes beside the
     * Launcher's `options`, never into them.
     */
    async prepare(print, commit) {
      const { settings, wrong } = readHostSettings(env, accounts);
      if (wrong !== undefined) {
        print(settingsLine(wrong));
        return null;
      }
      const consumer = { path: cwd, commit };
      const { result } = await checkBefore(consumer, print);
      if (result === undefined) return null;
      const after = async () => judged(await checkAfterUse({ result, consumer, hostTool }));
      return { options: { agePath: settings.age }, check: { result, after } };
    },

    /**
     * Hands over what an admitted audit left when its Stage ends. It never throws,
     * and gives the text for the run's usage file, or null when nothing is known.
     */
    finish(claim) {
      try {
        handOver(claim, refreshPolicy);
      } catch {
        sayOnce(waitsLine(claim));
      }
      if (readRecord(stateDir, claim)?.state !== "ended") return null;
      const usage = readHandover(runFolder(stateDir, claim))?.handover.usage;
      if (usage === undefined) return null;
      const text = JSON.stringify(usage);
      if (parseUsage(text) !== null) return text;
      return usage.tokens === null ? null : JSON.stringify({ stopped: null, tokens: usage.tokens });
    },

    /** Whether a start or a sweep has anything to look at. It runs no command and prints nothing. */
    hasWork() {
      try {
        if (present(confidentialDir(stateDir))) return true;
        if (env[HOST_SETTING] === undefined) return false;
        const { settings } = readHostSettings(env, accounts);
        return settings !== undefined && requestsIn(settings).length > 0;
      } catch {
        return false;
      }
    },

    /** Before the engine's own clean-up of sandboxes. Nothing of this engine runs yet. */
    async atStart(signal) {
      try {
        removeUnfinished(stateDir);
        for (const { claim, record } of listRecords(stateDir)) {
          if (record === null) sayOnce(unreadableLine(claim));
        }
      } catch {
        // The sweep below looks at the same folder again.
      }
      await atSweep(signal);
    },

    atSweep,

    /** The sandboxes that the engine's general clean-up leaves alone. */
    openSandboxes() {
      try {
        return listRecords(stateDir).flatMap(({ record }) =>
          record?.sandbox === undefined || record.handed_over ? [] : [record.sandbox.id],
        );
      } catch {
        return [];
      }
    },
  };
}
