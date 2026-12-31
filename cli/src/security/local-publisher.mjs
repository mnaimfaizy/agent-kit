// The publisher's account on the Orchestrate engine's computer, `agent-kit
// security publish-local`: it takes the engine's requests from the spool, one
// after the other, checks each before anything secret is opened, and has the
// publisher deliver its own copy. Dormant: the build's stage refuses every call.
// Its rules and order are in docs/design/local-publication.md.
// See ADR 0075
// It checks the package before it reads a secret, and again after its publisher.

import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  accessSync,
  closeSync,
  constants as fs,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

import { startLocalPublisher, TRANSFER_OUTPUT_CAP } from "../exec.mjs";
import {
  childGone,
  flushFolder,
  identityOf,
  parsed,
  readPlainFile,
} from "../factory/run/confidential-record.mjs";
import { problems } from "../harness/custom/schema.mjs";
import { checkAfterUse, checkBeforeUse } from "../host-check.mjs";
import { requestToken, revokeToken } from "./app-token.mjs";
import { executionFactsFault } from "./audit-delivery.mjs";
import { BUILD_STAGE, readReportingPolicy } from "./eligibility.mjs";
import {
  FILE_MODE,
  isInside,
  isRequestName,
  permissions,
  receiptFits,
  requestName,
  sharedFolder,
} from "./local-request.mjs";
import {
  checkpointFolderSafe,
  holdsFactoryCredential,
  IDENTITIES_VAR,
  TOKEN_VAR,
} from "./publisher.mjs";

const schemaOf = (name) =>
  JSON.parse(readFileSync(new URL(`../../${name}.schema.json`, import.meta.url), "utf8"));
const REQUEST_SCHEMA = schemaOf("local-publication-request");
const NOTE_SCHEMA = schemaOf("local-publication-note");
// A lock names its process in the same form as the engine's record names a child.
const PROCESS_SCHEMA = schemaOf("host-run-record").properties.child;

/** The command's options, each a string given once: what `cli/src/cli.mjs` parses with. */
export const PUBLISH_LOCAL_OPTIONS = Object.freeze(
  Object.fromEntries(
    ["settings", "request"].map((name) => [
      name,
      Object.freeze({ type: "string", multiple: true }),
    ]),
  ),
);

const NUMBERS = [
  "source",
  "destination",
  "owner",
  "publisher",
  "app",
  "installation",
  "engine_account",
];
const PATHS = ["key", "identities", "age", "spool", "receipts", "checkpoints", "working"];
const SETTINGS = ["version", ...NUMBERS, ...PATHS];

const JSON_LIMIT = 64 * 1024;
// As the publisher reads a policy: a smaller limit would refuse one that it takes.
const POLICY_LIMIT = 1024 * 1024;
const OWN_FILE = 0o600;
const OWN_FOLDER = 0o700;
const FOR_OTHERS = 0o077;
const DOCKER_SOCKET = "/var/run/docker.sock";

const POLICY = "policy.json";
const REQUEST = "request.json";
const FACTS = "facts.json";
const TRANSFER = "transfer.age";
const LOCK = "lock";
/** What a call makes in the working folder beside the lock and the notes, each with its process's name. */
const LEFTOVER = /^(?:\.lock|\.taken|\.note|call)-([0-9a-f-]{36})\.([1-9][0-9]*)\.([0-9]{1,20})$/;

const MAX_CALLS = 5;
const CALL_GAP_MS = 15 * 60 * 1000;
const PUBLISHER_LIMIT_MS = 30 * 60 * 1000;

// The publisher's one line, and the exit code that its page gives for each status.
const ANSWER = /^security publish: (([a-z-]+)(?: [a-z-]+){0,2})$/;
const ANSWER_LIMIT = 200;
const ANSWER_EXITS = { delivered: 0, refused: 1, pending: 3, "in-progress": 3, suspended: 4 };
const USAGE_EXIT = 2;

const OWN_LINE = "security publish-local: ";
const EXITS = { delivered: 0, refused: 1, open: 3 };
/** A receipt that has no note on its package is not known to have been checked. */
const UNCHECKED = Object.freeze({ version: 1, result: null, after: "missing" });

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const positive = (v) => Number.isSafeInteger(v) && v > 0;
const whole = (v) => Number.isSafeInteger(v) && v >= 0;
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const holds = (value, names) =>
  isRecord(value) && Object.keys(value).sort().join() === [...names].sort().join();
const present = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

// A refusal that ends the call; any other throw is `internal`.
class Refusal extends Error {
  constructor(reason) {
    super("refused");
    this.reason = reason;
  }
}
const refuse = (reason) => {
  throw new Refusal(reason);
};

/** Removes what the next call would remove too, so a failure here changes no answer. */
function tidy(path) {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {}
}

// What opening a name says when nothing usable is there. Anything else can pass by itself.
const NOT_USABLE = ["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "ENXIO"];

/** Opens what is there under a name, or gives null when nothing usable is. */
function opened(path, flags) {
  try {
    return openSync(path, fs.O_RDONLY | fs.O_NOFOLLOW | flags);
  } catch (error) {
    if (NOT_USABLE.includes(error.code)) return null;
    throw error;
  }
}

/**
 * As `readPlainFile`, but it throws when the file could not be read: a passing
 * error of the disk must not count as a wrong file, which waits for a person.
 */
function readOrThrow(path, limit, fits) {
  const fd = opened(path, fs.O_NONBLOCK);
  if (fd === null) return null;
  try {
    const info = fstatSync(fd);
    return info.isFile() && info.size <= limit && fits(info) ? readFileSync(fd) : null;
  } finally {
    closeSync(fd);
  }
}

/** A new file of this account alone, on the disk when this returns. */
function writeOwn(path, bytes) {
  const fd = openSync(path, "wx", OWN_FILE);
  try {
    fchmodSync(fd, OWN_FILE);
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Gives a file one more name, and never replaces one that is there. */
function linked(from, to) {
  try {
    linkSync(from, to);
    return true;
  } catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
}

function argsOf(options) {
  if (!isRecord(options) || !isRecord(options.values) || !Array.isArray(options.positionals)) {
    refuse("usage");
  }
  const { values, positionals } = options;
  if (positionals.length !== 1 || positionals[0] !== "publish-local") refuse("usage");
  const given = {};
  for (const [name, list] of Object.entries(values)) {
    if (!Object.hasOwn(PUBLISH_LOCAL_OPTIONS, name)) refuse("usage");
    if (!Array.isArray(list) || list.length !== 1) refuse("usage");
    if (typeof list[0] !== "string") refuse("usage");
    given[name] = list[0];
  }
  if (given.settings === undefined || !isAbsolute(given.settings)) refuse("usage");
  if (given.request !== undefined && !isRequestName(given.request)) refuse("usage");
  return given;
}

const areSettings = (v) =>
  holds(v, SETTINGS) &&
  v.version === 1 &&
  NUMBERS.every((name) => positive(v[name])) &&
  PATHS.every((name) => typeof v[name] === "string" && isAbsolute(v[name]));

/**
 * The settings, and what was seen of their file. A link is followed here and
 * refused later, so that each reason keeps its place in the order.
 */
function readSettings(path, look) {
  let fd;
  try {
    const isLink = lstatSync(path).isSymbolicLink();
    fd = openSync(path, fs.O_RDONLY | fs.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > JSON_LIMIT) return null;
    const settings = parsed(readFileSync(fd));
    if (!areSettings(settings)) return null;
    const { uid, mode } = look(path, info);
    return { settings, file: { isLink, uid, mode } };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Whether this account can start containers: it could then read what the engine's account can. */
function reachesDocker(env, socket) {
  const sockets = [socket];
  const host = env.DOCKER_HOST;
  if (host !== undefined) {
    const path = host.startsWith("unix://") ? host.slice("unix://".length) : "";
    if (!isAbsolute(path)) return true;
    sockets.push(path);
  }
  return sockets.some((path) => {
    try {
      accessSync(path, fs.W_OK);
      return true;
    } catch (error) {
      return !["ENOENT", "ENOTDIR", "EACCES"].includes(error.code);
    }
  });
}

const isPrivate = (seen, uid) => [uid, 0].includes(seen.uid) && (seen.mode & FOR_OTHERS) === 0;

/** The group of the two shared folders, or null when a file or folder is not safe to use. */
function groupOfSafe({ settings, file }, { uid, look }) {
  const stat = (path) => {
    const info = lstatSync(path);
    const { uid: owner, mode } = look(path, info);
    return { uid: owner, mode, isLink: !info.isFile(), isDirectory: () => info.isDirectory() };
  };
  const isPrivateFile = (path) => {
    try {
      const seen = stat(path);
      return !seen.isLink && isPrivate(seen, uid);
    } catch {
      return false;
    }
  };
  const isPrivateFolder = (path) =>
    checkpointFolderSafe(path, stat) && (stat(path).mode & FOR_OTHERS) === 0;

  const { key, identities, working, checkpoints } = settings;
  if (file.isLink || !isPrivate(file, uid) || ![key, identities].every(isPrivateFile)) return null;
  if (![working, checkpoints].every(isPrivateFolder)) return null;
  const spool = sharedFolder(settings.spool, settings.engine_account, look);
  const receipts = sharedFolder(settings.receipts, uid, look);
  if (spool === null || receipts === null || spool.group !== receipts.group) return null;
  // `checkpointFolderSafe` takes only a path that is its own real one.
  const folders = [spool.real, receipts.real, checkpoints, working];
  const isNested = folders.some((path, i) =>
    folders.some((other, j) => i !== j && isInside(path, other)),
  );
  return isNested ? null : spool.group;
}

const nameOfProcess = ({ boot, pid, start }) => `${boot}.${pid}.${start}`;

/** The process a lock names, or null: whether one without the exact form is gone cannot be asked. */
function processIn(bytes) {
  const value = bytes === null ? undefined : parsed(bytes);
  return problems(PROCESS_SCHEMA, value).length === 0 && positive(value.pid) ? value : null;
}

/**
 * Takes the working folder for this call, or gives null while another has it.
 * @returns {{ id: string, isMine: () => boolean, release: () => void } | null}
 */
function takeLock(working, uid) {
  const mine = identityOf(process.pid);
  const id = nameOfProcess(mine);
  const bytes = Buffer.from(`${JSON.stringify(mine)}\n`, "utf8");
  const path = join(working, LOCK);
  const read = (at) => readPlainFile(at, JSON_LIMIT, (info) => info.uid === uid);
  const isMine = () => read(path)?.equals(bytes) === true;
  const release = () => {
    if (isMine()) tidy(path);
  };

  /** Frees the name of a lock whose process is gone. Another call may do the same meanwhile. */
  const freed = () => {
    const held = read(path);
    const owner = processIn(held);
    if (owner === null || !childGone(owner)) return false;
    const taken = join(working, `.taken-${id}`);
    rmSync(taken, { force: true });
    try {
      renameSync(path, taken);
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
    const isSame = read(taken)?.equals(held) === true;
    if (!isSame) linked(taken, path);
    rmSync(taken, { force: true });
    return isSame;
  };

  const made = join(working, `.lock-${id}`);
  rmSync(made, { force: true });
  try {
    writeOwn(made, bytes);
    if (!linked(made, path) && !(freed() && linked(made, path))) return null;
  } finally {
    tidy(made);
  }
  try {
    flushFolder(working);
  } catch (error) {
    release();
    throw error;
  }
  return { id, isMine, release };
}

/** Removes what calls left that a kill ended. One that still runs keeps its own. */
function removeLeftovers(working) {
  for (const name of readdirSync(working)) {
    const [, boot, pid, start] = LEFTOVER.exec(name) ?? [];
    if (boot === undefined) continue;
    if (childGone({ boot, pid: Number(pid), start })) tidy(join(working, name));
  }
}

const NEW_NOTE = Object.freeze({ version: 1, calls: 0, last: null, waiting: false, package: null });
// What was counted is lost, so only a person may start it again. So is what was checked.
const LOST_NOTE = Object.freeze({
  ...NEW_NOTE,
  calls: MAX_CALLS,
  waiting: true,
  package: Object.freeze({ archive: null, after: "missing" }),
});

const isNote = (v) =>
  problems(NOTE_SCHEMA, v).length === 0 && whole(v.calls) && (v.last === null || whole(v.last));

/**
 * What the note says of the package once a call with this archive has begun. It
 * speaks for all calls so far: only a passed one with the same archive leaves a
 * later one able to pass.
 */
function begun(before, archive) {
  const said = before?.after ?? "passed";
  if (said === "failed") return { archive, after: "failed" };
  const isSame = before === null || (said === "passed" && before.archive === archive);
  return { archive, after: isSame ? "open" : "missing" };
}

/** What it says once that call's check after use has ended. */
function ended(during, isFailed) {
  if (isFailed) return { ...during, after: "failed" };
  return during.after === "open" ? { ...during, after: "passed" } : during;
}

/** When a request may be tried by itself: `now`, `later`, or `never` without a person. */
function dueOf({ calls, last, waiting }, now) {
  if (waiting || calls >= MAX_CALLS) return "never";
  // After a changed clock the last call can lie in the future.
  return last === null || last > now || now - last >= CALL_GAP_MS ? "now" : "later";
}

/** The publisher's answer, or null for output that is not exactly one line of its own. */
function answerOf(output, exit) {
  const text = output.toString("latin1");
  const line = text.slice(0, -1);
  const [, said, status] = ANSWER.exec(line) ?? [];
  if (text !== `${line}\n`) return null;
  const expected = said === "refused usage" ? USAGE_EXIT : ANSWER_EXITS[status];
  return exit === expected ? { status, line } : null;
}

/**
 * Waits for the publisher to end, and ends it with everything it started after
 * `limit` milliseconds. It rejects when there never was a process.
 * @returns {Promise<{ status: string, line: string } | null>}
 */
function answerFrom(child, limit) {
  // Such a child has no streams either, and says why in an event.
  if (child.pid === undefined) return once(child, "error").then(([error]) => Promise.reject(error));
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let isCut = false;
    const timer = setTimeout(() => {
      isCut = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {}
      // A process that left the group could hold the stream open for good.
      child.stdout.destroy();
    }, limit);
    // Once it runs, only its end counts.
    child.on("error", () => {});
    child.stdout.on("error", () => {});
    child.stdout.on("data", (chunk) => {
      if (size <= ANSWER_LIMIT) chunks.push(chunk);
      size += chunk.length;
    });
    child.once("close", (exit) => {
      clearTimeout(timer);
      resolve(isCut || size > ANSWER_LIMIT + 1 ? null : answerOf(Buffer.concat(chunks), exit));
    });
  });
}

/** One call that holds the lock. */
function openCall({ settings, group, lock, deps }) {
  const { env, hostTool, uid, look, now, say, print, fetch, start, limit, isStopped } = deps;
  const { spool, receipts, working, source, destination, engine_account: engine } = settings;
  const folder = join(working, `call-${lock.id}`);
  const notePath = (name) => join(working, `${name}.json`);
  const doneName = (name) => `${name}.done`;

  /** Another call may have taken this one's lock by mistake, and gone on. */
  const mustHoldLock = () => {
    if (!lock.isMine()) refuse("busy");
  };

  const readShared = (name) => {
    const path = join(receipts, name);
    return readOrThrow(path, JSON_LIMIT, (info) => {
      const seen = look(path, info);
      return seen.uid === uid && permissions(seen) === FILE_MODE;
    });
  };

  /** Puts a new file for the engine to read under its name, whole or not at all. */
  function putShared(name, bytes) {
    const making = join(receipts, `.${name}`);
    rmSync(making, { force: true });
    const fd = openSync(making, "wx", OWN_FILE);
    try {
      try {
        fchmodSync(fd, FILE_MODE);
        const seen = look(making, fstatSync(fd));
        if (seen.gid !== group || permissions(seen) !== FILE_MODE) {
          throw new Error("a file of the receipts did not get its group and mode");
        }
        writeFileSync(fd, bytes);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      if (!linked(making, join(receipts, name))) throw new Error("the name is taken");
    } finally {
      tidy(making);
    }
    flushFolder(receipts);
  }

  /**
   * Whether the request has a receipt: `fits`, `none`, or `wrong` for one that is
   * not its own. Without the request's checked `expected`, the receipt's own
   * execution has to give the request's name.
   */
  function receiptOf(name, expected) {
    if (!present(join(receipts, name))) return "none";
    const bytes = readShared(name);
    const receipt = bytes === null ? undefined : parsed(bytes);
    const execution = expected ?? (isRecord(receipt?.execution) ? receipt.execution : {});
    // The source first: JSON can hold a number that no digest can be taken of.
    const isOwn =
      execution.source === source &&
      receiptFits(receipt, execution, destination) &&
      requestName(execution.execution) === name;
    return isOwn ? "fits" : "wrong";
  }

  const isDone = (name) => readShared(doneName(name)) !== null;
  const isFinished = (name) => receiptOf(name) === "fits" && isDone(name);

  function readNote(name) {
    const path = notePath(name);
    if (!present(path)) return NEW_NOTE;
    const bytes = readOrThrow(path, JSON_LIMIT, (info) => info.uid === uid);
    const note = bytes === null ? undefined : parsed(bytes);
    return isNote(note) ? note : LOST_NOTE;
  }

  function writeNote(name, note) {
    mustHoldLock();
    const making = join(working, `.note-${lock.id}`);
    rmSync(making, { force: true });
    writeOwn(making, `${JSON.stringify(note)}\n`);
    renameSync(making, notePath(name));
    flushFolder(working);
  }

  const setWaiting = (name) => {
    const note = readNote(name);
    if (!note.waiting) writeNote(name, { ...note, waiting: true });
  };

  /**
   * The last steps of a delivery: each call may repeat them, until the note `done`
   * is there. `published` is what the delivering call knows of its package; a
   * later one knows nothing, and no note is replaced.
   */
  function finish(name, published = UNCHECKED) {
    const note = `${name}.package`;
    if (readShared(note) === null) {
      mustHoldLock();
      putShared(note, `${JSON.stringify(published)}\n`);
    }
    if (!isDone(name)) {
      mustHoldLock();
      putShared(doneName(name), "");
    }
    tidy(notePath(name));
  }

  /** The policy's checked bytes, or a refusal. */
  function policyBytes() {
    const path = join(spool, POLICY);
    const bytes = readPlainFile(path, POLICY_LIMIT, (info) => look(path, info).uid === engine);
    let doc;
    try {
      // A byte order mark stays in the text, so that the reader refuses it as the publisher does.
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      ({ doc } = readReportingPolicy(text));
    } catch {}
    const isSame =
      doc?.delivery === "confidential" &&
      doc.source === source &&
      doc.destination.id === destination &&
      doc.owner === settings.owner &&
      doc.publisher === settings.publisher;
    return isSame ? bytes : refuse("policy-mismatch");
  }

  /** A request's checked bytes, or null for one that is not valid. It throws when it cannot tell. */
  function readRequest(name) {
    const path = join(spool, name);
    const fd = opened(path, fs.O_DIRECTORY);
    if (fd === null) return null;
    try {
      if (look(path, fstatSync(fd)).uid !== engine) return null;
      // Through the open folder: its name may stand for another one by now.
      const inside = `/proc/self/fd/${fd}`;
      const read = (file, limit) =>
        readOrThrow(
          join(inside, file),
          limit,
          (info) => look(join(path, file), info).uid === engine,
        );
      const request = parsed(read(REQUEST, JSON_LIMIT) ?? "");
      if (problems(REQUEST_SCHEMA, request).length > 0 || !positive(request.not_after)) return null;
      const names = Object.keys(request.files);
      if (readdirSync(inside).sort().join() !== [REQUEST, ...names].sort().join()) return null;
      const files = {};
      for (const file of names) {
        const bytes = read(file, file === TRANSFER ? TRANSFER_OUTPUT_CAP : JSON_LIMIT);
        if (bytes === null || sha256(bytes) !== request.files[file]) return null;
        files[file] = bytes;
      }
      const facts = parsed(files[FACTS]);
      return isOwnRequest(name, facts, files[TRANSFER])
        ? { files, execution: facts.execution, notAfter: request.not_after }
        : null;
    } finally {
      closeSync(fd);
    }
  }

  function isOwnRequest(name, facts, transfer) {
    if (executionFactsFault(facts) !== null) return false;
    const { execution, handover } = facts;
    const isWhole =
      handover.state === "transfer"
        ? transfer?.length === handover.size && sha256(transfer) === handover.sha256
        : transfer === undefined;
    return (
      isWhole &&
      execution.source === source &&
      facts.destination === destination &&
      requestName(execution.execution) === name
    );
  }

  /** The two secrets, or null when one cannot be read. They were only looked at by name before. */
  function readSecrets() {
    const read = (path) =>
      readPlainFile(path, JSON_LIMIT, (info) => isPrivate(look(path, info), uid));
    const [identities, key] = [settings.identities, settings.key].map(read);
    if (identities === null || key === null) return null;
    try {
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(identities);
      // No environment can hold a NUL.
      return text.includes("\0") ? null : { identities: text, key };
    } catch {
      return null;
    }
  }

  /** Has the publisher deliver one checked copy, with a token that ends with it. */
  async function publish(request, { copy, receipt, onStart }) {
    const secrets = readSecrets();
    if (secrets === null) return { text: "no-token" };
    if (isStopped()) return { text: "not-started" };
    const { app, installation } = settings;
    const { token, isGood } = await requestToken({
      app,
      installation,
      destination,
      key: secrets.key,
      now: now(),
      fetch,
    });
    if (token === null) return { text: "no-token" };
    try {
      if (!isGood) return { text: "no-token" };
      if (isStopped()) return { text: "not-started" };
      const options = {
        "policy-file": join(folder, POLICY),
        "execution-file": join(copy, FACTS),
        ...(request.files[TRANSFER] ? { transfer: join(copy, TRANSFER) } : {}),
        "not-after": String(request.notAfter),
        tool: settings.age,
        checkpoints: settings.checkpoints,
        receipt,
      };
      const child = start({
        args: Object.entries(options).flatMap(([name, value]) => [`--${name}`, value]),
        env: { [TOKEN_VAR]: token, [IDENTITIES_VAR]: secrets.identities },
        cwd: working,
      });
      if (child.pid !== undefined) onStart();
      return (await answerFrom(child, limit)) ?? { text: "no-answer" };
    } finally {
      if (!(await revokeToken({ token, fetch }))) print("token not revoked");
    }
  }

  /** Puts the publisher's receipt where the engine reads it, and never over another one. */
  function storeReceipt(name, bytes, execution) {
    try {
      if (receiptOf(name, execution) !== "fits") putShared(name, bytes);
      return true;
    } catch {
      return false;
    }
  }

  /** One call of the publisher for a request, up to its stored receipt. */
  async function deliver(name, onStart) {
    const request = readRequest(name);
    if (request === null) return { text: "refused request-invalid", isFinal: true };
    const copy = join(folder, name);
    const receipt = join(copy, "receipt", "receipt.json");
    try {
      mkdirSync(copy, { mode: OWN_FOLDER });
      mkdirSync(dirname(receipt), { mode: OWN_FOLDER });
      for (const [file, bytes] of Object.entries(request.files)) writeOwn(join(copy, file), bytes);
      const answer = await publish(request, { copy, receipt, onStart });
      if (answer.status !== "delivered") {
        return { ...answer, isFinal: ["refused", "suspended"].includes(answer.status) };
      }
      const bytes = readOrThrow(receipt, JSON_LIMIT, (info) => info.uid === uid);
      if (!receiptFits(parsed(bytes), request.execution, destination)) {
        return { text: "waiting", isFinal: true };
      }
      return storeReceipt(name, bytes, request.execution) ? answer : { text: "not-stored" };
    } finally {
      tidy(copy);
    }
  }

  /**
   * Stores how the check after use went, and gives what the note then says, or
   * null when it could not be written: the note then still says that a call began.
   */
  function storeChecked(name, during, isFailed) {
    try {
      const after = ended(during, isFailed);
      writeNote(name, { ...readNote(name), package: after });
      return after;
    } catch (error) {
      if (error instanceof Refusal) throw error;
      return null;
    }
  }

  /**
   * Tries one request once, and gives what then holds for it: `package` when the
   * check after use failed, which ends the call.
   */
  async function attempt(name) {
    const { result } = await checkBeforeUse({ env, hostTool });
    if (result === undefined) refuse("package");
    // A stop can come while the tool runs: nothing is counted then.
    if (isStopped()) return "open";
    const note = readNote(name);
    const calls = note.calls + 1;
    const during = begun(note.package, result.archive.sha256);
    writeNote(name, { ...note, calls, last: now(), package: during });
    let isStarted = false;
    let answer;
    try {
      answer = await deliver(name, () => {
        isStarted = true;
      });
    } catch {
      answer = { text: isStarted ? "no-answer" : "not-started" };
    }
    // On every way out of a counted call, also one that started no publisher.
    const isFailed = (await checkAfterUse({ result, hostTool })).failed !== undefined;
    // A call that lost its lock writes nothing, and ends as busy below.
    const stored = lock.isMine() ? storeChecked(name, during, isFailed) : null;
    let isDelivered = answer.status === "delivered" && stored !== null;
    if (isDelivered) {
      try {
        finish(name, { version: 1, result, after: stored.after });
      } catch (error) {
        if (error instanceof Refusal) throw error;
        isDelivered = false;
      }
    }
    // Without its note, or what follows it, a delivery does not count as answered.
    const isUnsaid =
      lock.isMine() && (stored === null || (answer.status === "delivered" && !isDelivered));
    const line = isUnsaid ? `${OWN_LINE}no-answer` : (answer.line ?? `${OWN_LINE}${answer.text}`);
    say(isFailed ? `${OWN_LINE}package` : line, name);
    mustHoldLock();
    if (answer.isFinal || (!isDelivered && calls >= MAX_CALLS)) {
      try {
        setWaiting(name);
      } catch (error) {
        // The count is stored, so the request comes to rest without this note too.
        if (error instanceof Refusal) throw error;
      }
    }
    if (isFailed) return "package";
    return isDelivered ? "delivered" : "open";
  }

  /** Runs one request's step. What fails in it stays with this request. */
  async function alone(name, step) {
    try {
      return await step();
    } catch (error) {
      if (error instanceof Refusal) throw error;
      say(`${OWN_LINE}not-started`, name);
      return "open";
    }
  }

  /** What there is to do for a request, without looking at a file of it. */
  function standing(name, isAsked) {
    const receipt = receiptOf(name);
    if (receipt === "fits") {
      finish(name);
      return "delivered";
    }
    if (receipt === "wrong") setWaiting(name);
    const due = receipt === "wrong" ? "never" : isAsked ? "now" : dueOf(readNote(name), now());
    if (due === "now") return "try";
    if (due === "never") say(`${OWN_LINE}waiting`, name);
    return "open";
  }

  /** The notes of requests that the engine took away before this account could remove them. */
  function removeOldNotes(inSpool) {
    for (const file of readdirSync(working)) {
      const name = file.replace(/\.json$/, "");
      if (file === name || !isRequestName(name) || inSpool.includes(name)) continue;
      try {
        if (isFinished(name)) finish(name);
      } catch {
        // The next call looks again, and the requests of this one go on.
      }
    }
  }

  /** The dot names of `putShared` that a kill left, also beside a file that got its name. */
  function removeHalfMade() {
    for (const file of readdirSync(receipts)) {
      if (file.startsWith(".") && isRequestName(file.slice(1).replace(/\.(?:done|package)$/, ""))) {
        tidy(join(receipts, file));
      }
    }
  }

  /**
   * @returns {Promise<"delivered" | "open" | "refused">} whether every request it
   *   looked at is delivered, or that a failed check ended the call
   */
  async function handle(asked) {
    removeLeftovers(working);
    removeHalfMade();
    const inSpool = readdirSync(spool).filter(isRequestName).sort();
    if (asked !== undefined && !inSpool.includes(asked)) {
      return alone(asked, () => {
        if (isFinished(asked)) {
          finish(asked);
          return "delivered";
        }
        say(`${OWN_LINE}refused request-invalid`, asked);
        return "open";
      });
    }
    if (asked === undefined) removeOldNotes(inSpool);
    const names = asked === undefined ? inSpool : [asked];
    const found = new Map();
    for (const name of names) {
      found.set(name, await alone(name, () => standing(name, asked !== undefined)));
    }
    const open = names.filter((name) => found.get(name) === "try");
    if (open.length > 0) {
      const policy = policyBytes();
      rmSync(folder, { recursive: true, force: true });
      try {
        mkdirSync(folder, { mode: OWN_FOLDER });
        writeOwn(join(folder, POLICY), policy);
        for (const name of open) {
          if (isStopped()) break;
          found.set(name, await alone(name, () => attempt(name)));
          // No further request is tried once the package failed its check.
          if (found.get(name) === "package") return "refused";
        }
      } finally {
        tidy(folder);
      }
    }
    return names.every((name) => found.get(name) === "delivered") ? "delivered" : "open";
  }

  return { handle };
}

async function publishLocal(options, deps) {
  const { stage, env, platform, uid, look, socket } = deps;
  const args = argsOf(options);
  if (platform !== "linux") refuse("usage");
  const read = readSettings(args.settings, look) ?? refuse("usage");
  const { settings } = read;
  if (holdsFactoryCredential(env)) refuse("factory-credential");
  if (stage?.kind !== "preview") refuse("dormant");
  if (uid === 0 || uid === settings.engine_account || reachesDocker(env, socket)) {
    refuse("account");
  }
  const group = groupOfSafe(read, { uid, look }) ?? refuse("settings-unsafe");
  const lock = takeLock(settings.working, uid) ?? refuse("busy");
  try {
    const call = openCall({ settings, group, lock, deps });
    return await call.handle(args.request);
  } finally {
    lock.release();
  }
}

function bind({ stage, env, now, fetch, start, limit, accounts = {} }) {
  const {
    platform = process.platform,
    uid = process.getuid?.(),
    look = (_, info) => info,
    socket = DOCKER_SOCKET,
    hostTool,
  } = accounts;
  return async (options, { stdout, signal }) => {
    // A failing stdout changes neither a file nor the exit.
    const write = (line) => {
      try {
        stdout(line);
      } catch {}
    };
    const print = (text) => write(`${OWN_LINE}${text}`);
    const say = (line, name) => write(`${line} ${name.slice(0, 8)}`);
    const isStopped = () => signal?.aborted === true;
    const seams = { stage, env, now, fetch, start, limit, platform, uid, look, socket, hostTool };
    const deps = { ...seams, print, say, isStopped };
    try {
      return EXITS[await publishLocal(options, deps)];
    } catch (error) {
      print(`refused ${error instanceof Refusal ? error.reason : "internal"}`);
      return EXITS.refused;
    }
  };
}

/**
 * Test only: the command at another stage, with another environment, clock,
 * `fetch`, publisher process and time limit for it, and `accounts` for what a
 * suite cannot have: another system, account, owner of a file or Docker socket.
 * Only suites under scripts/ may call it; a static test fails on any other caller.
 * @param {{
 *   stage: { kind: string },
 *   env: Record<string, string | undefined>,
 *   now?: () => number,
 *   fetch: typeof globalThis.fetch,
 *   start: (call: { args: string[], env: Record<string, string>, cwd: string }) => import("node:child_process").ChildProcess,
 *   limit?: number,
 *   accounts?: {
 *     platform?: string,
 *     uid?: number,
 *     look?: (path: string, info: import("node:fs").Stats) => { uid: number, gid: number, mode: number },
 *     socket?: string,
 *     hostTool?: string,
 *   },
 * }} options
 * @returns {{ run: (options: object | null, io: { stdout: (line: string) => void, signal?: AbortSignal }) => Promise<number> }}
 */
export function createLocalPublisher(options) {
  const { stage, env, now = Date.now, fetch, start, limit = PUBLISHER_LIMIT_MS } = options;
  return Object.freeze({
    run: bind({ stage, env, now, fetch, start, limit, accounts: options.accounts }),
  });
}

/**
 * `agent-kit security publish-local`, at the build's stage: its lines on stdout,
 * and its exit code. Once `signal` is aborted it starts nothing new, and a
 * publisher that runs ends by itself.
 * @param {object | null} options `parseArgs` over `PUBLISH_LOCAL_OPTIONS`, or null when it threw
 * @param {{ env: Record<string, string | undefined>, stdout: (line: string) => void, signal: AbortSignal }} io
 * @returns {Promise<number>}
 */
export async function runPublishLocal(options, { env, stdout, signal }) {
  const run = bind({
    stage: BUILD_STAGE,
    env,
    now: Date.now,
    fetch: globalThis.fetch,
    start: startLocalPublisher,
    limit: PUBLISHER_LIMIT_MS,
  });
  return run(options, { stdout, signal });
}
