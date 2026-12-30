// The recorder for the `mobile` and `desktop` surfaces: saves each step a
// harness's own tool carried out as the step record `web.mjs` writes, so a
// Storyboard can be built from it. It drives nothing and judges nothing.
// Commands, flags and exit codes: ADAPTER.md, "The recorder".
// See ADR 0080.

import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isatty } from "node:tty";
import { fileURLToPath } from "node:url";

import { encodedForms } from "./http.mjs";
import {
  NO_VIDEO,
  beginRecording,
  endRecording,
  planRecording,
  withoutSignIns,
} from "./recording.mjs";
import {
  PNG_START,
  TOKEN_SHAPES,
  UNCHECKED,
  escapeRegExp,
  knownFromEnv,
  pngSize,
  privacyCheck,
} from "./storyboard.mjs";

/** The folder of one scenario's steps on one pass: the ones `storyboard.mjs` reads. */
const FOLDER = /^s\d+(?:-before)?-(?:mobile|desktop)$/;
/** What the recorder writes there, removed when a run starts again. */
const OWN_FILE =
  /^(?:steps\.json|step-\d+-[a-z]\.png|unchecked\.png|video-[a-z]\.(?:mp4|mov|webm)|recording-[a-z]\.(?:log|stop))$/;
const PASSWORD_STATES = ["none", "empty", "filled", "unknown"];
/** A screen's text longer than this is cut in its record. */
const TEXT_LIMIT = 20_000;
/** A value shorter than this is looked for only as a word of its own: inside words it would match common text. */
const MIN_INSIDE_WORDS = 4;
/** A value at least this long is also looked for across line breaks and spaces. */
const MIN_ACROSS_LINES = 8;
/** A tool's screen and the still are the same shape when their scales differ by less than this. */
const SHAPE_TOLERANCE = 0.02;

const NO_TEXT = "no screen text was given, so the still could not be checked";
const NOT_READ = "the screen's text could not be read: the text given is the reader's own message";
const PASSWORD_UNKNOWN = "whether a password field holds a value is not known";
const PASSWORD_FILLED = "a password field holds a value";
const NOT_READ_AGAIN = "the screen's text was not read again after the screenshot";
const SIGN_IN = "a sign-in value is on the screen";

const USAGE = `usage:
  node recorder.mjs start --out <s<n>-mobile | s<n>-desktop | s<n>-before-mobile | s<n>-before-desktop>
  node recorder.mjs step --out <dir> --session <A> --caption <text> --still <file.png> <checks> [<box>]
  node recorder.mjs shoot --out <dir> --session <A> --caption <text> (--ios <simulator udid> | --android <serial>) <checks> [<box>]
  node recorder.mjs after --out <dir> <checks>
  node recorder.mjs record --out <dir> --session <A> [--ios <simulator udid> | --android <serial>] <checks>
  node recorder.mjs stop --out <dir> [--session <A> --video <file.mp4|.mov|.webm> --started-at <ISO time with its zone>]
  node recorder.mjs no-video --out <dir> --why <sign-in|capture-rules|no-tool>
  checks: --variables <QA_NAME,…|none> --password-field <none|empty|filled|unknown>, the screen's text on stdin
  box: --box <x,y,width,height> --box-space <widthxheight|pixels>
`;

/** A problem the run can fix and call again: nothing was recorded. */
class Refused extends Error {}
/** The screenshot could not be taken, or the video not started: nothing was recorded. */
class NotTaken extends Error {}

/**
 * The command that takes a phone's screen, by the flag that names its device.
 * `simctl` writes the file; its help offers `-` for stdout, but it may write a
 * file of that name. `adb` prints the PNG.
 */
const SCREENSHOT = {
  "--ios": (id, file) => ["xcrun", ["simctl", "io", id, "screenshot", "--type=png", file]],
  "--android": (id) => ["adb", ["-s", id, "exec-out", "screencap", "-p"]],
};
const DEVICE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

/** Text as it is compared: invisible characters out, and one form for each look-alike character. */
const plain = (text) => text.normalize("NFKC").replace(/\p{Cf}/gu, "");

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const character = (code) => (code <= 0x10ffff ? String.fromCodePoint(code) : "");
/** A text with its XML and JSON escapes read, as a tool may write any one character escaped. */
const unescaped = (text) =>
  plain(
    text
      .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => character(parseInt(hex, 16)))
      .replace(/\\(["'\\/])/g, "$1")
      .replace(/&#x([0-9a-f]+);/gi, (_, hex) => character(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, digits) => character(Number(digits)))
      .replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => ENTITIES[name]),
  );
const joined = (text) => text.replace(/\s+/g, "").toLowerCase();
/** The run's sign-in values, each with the pattern that finds and redacts it. */
function signInValues(names, env) {
  const used = names === "none" ? [] : (names ?? "").split(",");
  if (!used.length && names !== "none")
    throw new Refused("--variables is missing: name each QA_ variable the run used, or none");
  if (!used.every((name) => /^QA_[A-Z0-9_]+$/.test(name)))
    throw new Refused("--variables is not a list of QA_ variable names: QA_A_EMAIL,QA_A_PASSWORD");
  const unset = used.filter((name) => !env[name]);
  if (unset.length)
    throw new Refused(
      `${unset.join(", ")} is not set: give each variable the run used as this command's own`,
    );
  return knownFromEnv(env, used)
    .map((known) => ({ ...known, value: plain(known.value) }))
    .filter(({ value }) => value)
    .sort((a, b) => b.value.length - a.value.length)
    .map((known) => {
      const forms = known.exact ? [known.value] : encodedForms(known.value);
      const any = forms
        .sort((a, b) => b.length - a.length)
        .map(escapeRegExp)
        .join("|");
      const word = known.exact || known.value.length < MIN_INSIDE_WORDS;
      return {
        ...known,
        pattern: new RegExp(
          word ? `(?<![A-Za-z0-9])(?:${any})(?![A-Za-z0-9])` : any,
          known.exact ? "g" : "gi",
        ),
      };
    });
}

/** Why a text may not be kept, each naming a variable or a shape, never a value. */
function leaksIn(text, known) {
  const read = unescaped(text);
  const whys = [text, read].flatMap((form) => [
    ...privacyCheck([{ field: "text", text: form }], known).map(({ why }) => why),
    ...known.filter(({ pattern }) => form.search(pattern) >= 0).map(holds),
  ]);
  const across = joined(read);
  const wrapped = known.filter(
    ({ value, exact }) =>
      !exact && value.length >= MIN_ACROSS_LINES && across.includes(joined(value)),
  );
  return [...new Set([...whys, ...wrapped.map(holds)])];
}
const holds = ({ name, kind }) =>
  kind === "secret" ? `holds a value marked secret (${name})` : `holds a sign-in value (${name})`;

/** The screen's text as its record keeps it, with every sign-in value redacted. */
function recordText(text, known) {
  let kept = plain(text).trim();
  for (const { name, pattern } of known) kept = kept.replace(pattern, () => `[redacted:${name}]`);
  for (const [shape, pattern] of TOKEN_SHAPES)
    kept = kept.replace(new RegExp(pattern, "g"), () => `[redacted: ${shape}]`);
  if (leaksIn(kept, known).length) return "[withheld]";
  return kept.length > TEXT_LIMIT
    ? `${kept.slice(0, TEXT_LIMIT)} [cut at ${TEXT_LIMIT} characters]`
    : kept;
}

const SECURE_FIELD = /secure\s*text|password(?!"?\s*[=:]\s*"?false)/i;
const DOTS = "[•●∙⦁*]{3}";
/** How far apart a tool's JSON may put a field's kind and its value. */
const APART = "[^<]{0,200}?";
const SPLIT_FIELD = new RegExp(
  `(?:${SECURE_FIELD.source})${APART}${DOTS}|${DOTS}${APART}(?:${SECURE_FIELD.source})`,
  "i",
);

/**
 * Whether the text itself shows a filled password field: dots in the same line or
 * XML tag as a secure field, or a run of them in the lines around it.
 */
const showsPassword = (text) =>
  SPLIT_FIELD.test(text) ||
  text.split(/[\n<]/).some((element) => SECURE_FIELD.test(element) && /[•●∙⦁]/.test(element));

/** `uiautomator`'s own failures. What follows one may be an earlier screen's dump. */
const READER_FAILED =
  /^ERROR: (?:could not get idle state|null root node returned by UiTestAutomationBridge)\.?$/;
/** A line `uiautomator` or `adb` prints about itself; its misspelling is theirs. */
const READER_LINE = /^(?:ERROR: |error: |adb: |UI hierchary dumped to: )/;

/** Whether the text is a screen reader's message about itself, with no screen in it. */
function isReaderMessage(text) {
  const lines = text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  return (
    lines.some((line) => READER_FAILED.test(line)) || lines.every((line) => READER_LINE.test(line))
  );
}

/** A password field in a tool's text, filled or not; Android marks every element, most of them false. */
const PASSWORD_FIELD = /secure\s*text|\bpassword"?\s*[=:]\s*"?true/i;

/**
 * Why a screen may not be in a video, as a `NO_VIDEO` code, or null. Stricter
 * than a still's check on password fields, since a phone's keyboard shows each
 * key as it is typed; an account's email is let through, and `report.mjs`
 * warns of it before an upload.
 */
function barsVideo(text, passwordField, known) {
  const seen = plain(text);
  if (passwordField === "filled" || passwordField === "empty" || PASSWORD_FIELD.test(seen))
    return "password-field";
  if (passwordField !== "none") return "unknown-field";
  if (!seen.trim() || isReaderMessage(seen)) return "unread";
  const secrets = known.filter(({ kind }) => kind === "secret");
  return leaksIn(seen, secrets).length ? "secret" : null;
}

/** Why one reading of the screen withholds the still, or null. */
function withholds(text, passwordField, known) {
  const seen = plain(text);
  if (!seen.trim()) return NO_TEXT;
  if (isReaderMessage(seen)) return NOT_READ;
  if (passwordField === "filled" || showsPassword(seen)) return PASSWORD_FILLED;
  if (passwordField === undefined || passwordField === "unknown") return PASSWORD_UNKNOWN;
  return leaksIn(seen, known).length ? SIGN_IN : null;
}

/**
 * The step's box in the still's pixels, or why it is left out. A tool's own
 * coordinates are converted only when its screen has the still's shape.
 */
function subjectFor(box, space, size) {
  if (box === undefined) return { subject: null };
  const [x, y, width, height] = box.split(",").map(Number);
  const out = (why) => ({ subject: null, box: `left out: ${why}` });
  if (space === undefined) return out("--box-space was not given");
  const [, w, h] = /^(\d+)x(\d+)$/.exec(space) ?? [];
  const across = space === "pixels" ? 1 : size.width / Number(w);
  const down = space === "pixels" ? 1 : size.height / Number(h);
  if (Math.abs(across / down - 1) > SHAPE_TOLERANCE)
    return out("the tool's screen and the screenshot are not the same shape");
  return {
    subject: {
      x: Math.round(x * across),
      y: Math.round(y * down),
      width: Math.round(width * across),
      height: Math.round(height * down),
    },
  };
}

/** Problems with the flags one step takes, before anything is read or written. */
function checkStep(flags, known) {
  const caption = flags["--caption"] ?? "";
  if (!/^[A-Z]$/.test(flags["--session"] ?? ""))
    throw new Refused("--session is not a single capital letter (A, B, …)");
  if (!caption.trim() || caption.length > 300 || /[\x00-\x1f\x7f]/.test(caption))
    throw new Refused("--caption is not one line of 1 to 300 characters");
  const leaks = leaksIn(plain(caption), known);
  if (leaks.length) throw new Refused(`--caption ${leaks.join("; ")}`);
  if (
    flags["--box"] !== undefined &&
    !/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?,\d+(?:\.\d+)?,\d+(?:\.\d+)?$/.test(flags["--box"])
  )
    throw new Refused("--box is not x,y,width,height");
  if (
    flags["--box-space"] !== undefined &&
    !/^(?:pixels|[1-9]\d*x[1-9]\d*)$/.test(flags["--box-space"])
  )
    throw new Refused("--box-space is not the tool's screen size (393x852), or pixels");
}

function checkPasswordField(flags) {
  const state = flags["--password-field"];
  if (state !== undefined && !PASSWORD_STATES.includes(state))
    throw new Refused(`--password-field is not one of ${PASSWORD_STATES.join(", ")}`);
}

/** The screenshot a tool saved: its bytes and size. */
function readStill(path, out) {
  if (path === undefined) throw new Refused("--still is missing: the screenshot the tool saved");
  const file = resolve(path);
  if (!existsSync(file) || !lstatSync(file).isFile())
    throw new Refused("--still is not a file that is there");
  if (realpathSync(dirname(file)) === realpathSync(out) && OWN_FILE.test(basename(file)))
    throw new Refused("--still is a still already recorded: give the tool's new screenshot");
  const bytes = readFileSync(file);
  const size = pngSize(bytes);
  if (!size) throw new Refused("--still is not a PNG: have the tool save a PNG");
  return { file, bytes, size };
}

const isPhone = (out) => basename(out).endsWith("-mobile");

/** The one device a command was given: its flag and id. */
function deviceOf(flags, command) {
  const given = Object.keys(SCREENSHOT).filter((flag) => flags[flag] !== undefined);
  if (given.length !== 1 || !DEVICE_ID.test(flags[given[0]]))
    throw new Refused(
      `${command} needs one device id: --ios <simulator udid> or --android <serial>`,
    );
  return /** @type {[string, string]} */ ([given[0], flags[given[0]]]);
}

function screenshotCommand(flags, out) {
  if (!isPhone(out))
    throw new Refused("shoot is for a phone: on `desktop`, only the harness's tool takes a still");
  const [flag, id] = deviceOf(flags, "shoot");
  return SCREENSHOT[flag](id, join(out, UNCHECKED));
}

/** Runs it, without the run's sign-in values, and leaves the PNG in `file`; returns its size. */
function takeScreenshot([command, args], env, file) {
  const { stdout, stderr, status, error } = spawnSync(command, args, {
    env: withoutSignIns(env),
    timeout: 30_000,
    maxBuffer: 256 * 1024 * 1024,
  });
  const why = (text) => {
    rmSync(file, { force: true });
    return new NotTaken(`${command} did not take the screenshot: ${text}`);
  };
  if (error) throw why(/** @type {any} */ (error).code ?? "it did not run");
  if (status !== 0)
    throw why(stderr.toString("utf8").trim().split("\n")[0].slice(0, 300) || `exit ${status}`);
  // adb may print a warning before the PNG.
  const start = stdout.indexOf(PNG_START);
  if (start >= 0) writeFileSync(file, stdout.subarray(start));
  const size = existsSync(file) ? pngSize(readFileSync(file)) : null;
  if (!size) throw why("it gave no PNG");
  return size;
}

const readRun = (out) => {
  const file = join(out, "steps.json");
  if (!existsSync(file)) throw new Refused("no run was started in --out: run start first");
  return JSON.parse(readFileSync(file, "utf8"));
};
const writeRun = (out, run) =>
  writeFileSync(join(out, "steps.json"), `${JSON.stringify(run, null, 2)}\n`);

function addRecord(run, { flags, text, known, now, subject }) {
  delete run.unchecked;
  const atMs = Math.max(now - Date.parse(run.startedAt), (run.steps.at(-1)?.atMs ?? -1) + 1);
  const session = flags["--session"];
  const record = {
    session,
    index: run.steps.length + 1,
    caption: flags["--caption"],
    still: /** @type {string | null} */ (null),
    subject,
    text: recordText(text, known),
    atMs,
    withheld: /** @type {string | null} */ (null),
    masked: [],
  };
  run.steps.push(record);
  run.sessions[session] ??= { startedAtMs: atMs, video: null };
  return record;
}

const pendingOf = (run) => Object.entries(run.recordings ?? {});

/** Ends every recording of the pass and keeps none, for one reason; what stayed on a device, if anything. */
function dropVideo(out, run, code, env) {
  const left = [];
  for (const [session, recording] of pendingOf(run))
    if (recording.id) left.push(endRecording(out, session, recording, env, { keep: false }).left);
  delete run.recordings;
  for (const entry of Object.values(run.sessions ?? {})) {
    if (entry.video) rmSync(join(out, entry.video), { force: true });
    entry.video = null;
  }
  // The first reason is the one that ended the video.
  if (!run.noVideo || run.noVideo === "not-started") run.noVideo = code;
  return videoGone(run, left);
}

function videoGone(run, left = []) {
  const stayed = left.filter(Boolean);
  return { noVideo: NO_VIDEO[run.noVideo], ...(stayed.length ? { leftOnDevice: stayed } : {}) };
}

/** Drops the pass's video when a step's screen may not be in one. */
function checkVideo(run, { flags, text, known, out, env }) {
  // A step after `stop` is one the recording cannot show.
  const over = run.sessions[flags["--session"]]?.video ? "ended-early" : null;
  const code = barsVideo(text, flags["--password-field"], known) ?? over;
  const has = pendingOf(run).length || Object.values(run.sessions).some(({ video }) => video);
  return code && has ? dropVideo(out, run, code, env) : {};
}

/** Ends what an earlier run of this folder left recording; a step file that cannot be read has nothing to say. */
function leftFromBefore(out, env) {
  let run;
  try {
    run = readRun(out);
  } catch {
    return undefined;
  }
  return run?.recordings ? dropVideo(out, run, "late", env).leftOnDevice : undefined;
}

const VIDEO_FILE = /\.(mp4|mov|webm)$/i;
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Takes in the recording a desktop tool saved, when it shows only what came after the sign-in. */
function takeVideo(flags, { out, env, run }) {
  const session = flags["--session"] ?? "";
  const startedAt = flags["--started-at"] ?? "";
  if (!flags["--video"] || !TIME.test(startedAt) || Number.isNaN(Date.parse(startedAt)))
    throw new Refused(
      "stop needs --session, --video and --started-at, an ISO 8601 time with its zone; " +
        "when the tool gives no file or no start time, run stop with none of them",
    );
  const file = resolve(flags["--video"]);
  if (!VIDEO_FILE.test(file) || !existsSync(file) || !lstatSync(file).isFile())
    throw new Refused("--video is not an .mp4, .mov or .webm file that is there");
  if (realpathSync(dirname(file)) === realpathSync(out))
    throw new Refused("--video is in the recorder's own folder: give the file the tool saved");
  const pending = Object.hasOwn(run.recordings ?? {}, session) ? run.recordings[session] : null;
  if (!pending && !run.noVideo)
    throw new Refused(
      "no recording was announced for this Session: run record before the first step",
    );
  const atMs = Date.parse(startedAt) - Date.parse(run.startedAt);
  let gone = run.noVideo ? videoGone(run) : null;
  if (!gone && atMs < pending.checkedAtMs) gone = dropVideo(out, run, "before-check", env);
  if (!gone && run.steps.length && atMs > run.steps[0].atMs)
    gone = dropVideo(out, run, "late", env);
  if (!gone) {
    const video = `video-${session.toLowerCase()}.${VIDEO_FILE.exec(file)[1].toLowerCase()}`;
    copyFileSync(file, join(out, video));
    run.sessions[session] = { startedAtMs: atMs, video };
    delete run.recordings[session];
  }
  // Moved, not copied, and not left behind when it may show a sign-in.
  rmSync(file);
  writeRun(out, run);
  return gone ?? { videos: [run.sessions[session].video] };
}

const stillName = ({ index, session }) =>
  `step-${String(index).padStart(2, "0")}-${session.toLowerCase()}.png`;

const COMMANDS = {
  start(flags, { out, env, now }) {
    mkdirSync(out, { recursive: true });
    // A pass that was cut off may have left its recording running.
    const stayed = leftFromBefore(out, env);
    for (const file of readdirSync(out)) if (OWN_FILE.test(file)) rmSync(join(out, file));
    writeRun(out, {
      startedAt: new Date(now()).toISOString(),
      steps: [],
      sessions: {},
      notes: [],
      rateLimits: [],
      error: null,
    });
    return { started: true, leftOnDevice: stayed };
  },

  step(flags, { out, env, now, stdin }) {
    const run = readRun(out);
    const known = signInValues(flags["--variables"], env);
    checkStep(flags, known);
    checkPasswordField(flags);
    const { file, bytes, size } = readStill(flags["--still"], out);
    const text = stdin();
    const { subject, box } = subjectFor(flags["--box"], flags["--box-space"], size);
    rmSync(join(out, UNCHECKED), { force: true });
    const record = addRecord(run, { flags, text, known, now: now(), subject });
    record.withheld = withholds(text, flags["--password-field"], known);
    if (!record.withheld) {
      record.still = stillName(record);
      writeFileSync(join(out, record.still), bytes);
    }
    rmSync(file);
    const video = checkVideo(run, { flags, text, known, out, env });
    writeRun(out, run);
    return { step: record.index, still: record.still, withheld: record.withheld, box, ...video };
  },

  shoot(flags, { out, env, now, stdin }) {
    const run = readRun(out);
    const known = signInValues(flags["--variables"], env);
    checkStep(flags, known);
    checkPasswordField(flags);
    const command = screenshotCommand(flags, out);
    const text = stdin();
    const withheld = withholds(text, flags["--password-field"], known);
    rmSync(join(out, UNCHECKED), { force: true });
    const size = withheld ? null : takeScreenshot(command, env, join(out, UNCHECKED));
    const { subject, box } = size
      ? subjectFor(flags["--box"], flags["--box-space"], size)
      : { subject: null };
    const record = addRecord(run, { flags, text, known, now: now(), subject });
    // Withheld until `after`: a run that stops in between leaves no record of a still nobody checked.
    record.withheld = withheld ?? NOT_READ_AGAIN;
    if (size) run.unchecked = known.map(({ name }) => name);
    const video = checkVideo(run, { flags, text, known, out, env });
    writeRun(out, run);
    if (!size) return { step: record.index, still: null, withheld, ...video };
    return { step: record.index, next: "after", box, ...video };
  },

  after(flags, { out, env, stdin }) {
    const run = readRun(out);
    const unchecked = join(out, UNCHECKED);
    if (!run.unchecked || !existsSync(unchecked))
      throw new Refused("no screenshot is waiting for its second reading: run shoot first");
    const record = run.steps.at(-1);
    const looked = run.unchecked;
    delete run.unchecked;
    let video;
    try {
      const known = signInValues(flags["--variables"], env);
      const missing = looked.filter((name) => !known.some((value) => value.name === name));
      if (missing.length)
        throw new Refused(
          `shoot looked for ${missing.join(", ")}, and this command was not given it`,
        );
      checkPasswordField(flags);
      const text = stdin();
      record.withheld = withholds(text, flags["--password-field"], known);
      video = checkVideo(run, { flags, text, known, out, env });
    } catch (error) {
      // An unchecked still is not kept for a retry: its step goes too, so the steps still pair.
      rmSync(unchecked);
      run.steps.pop();
      writeRun(out, run);
      if (!(error instanceof Refused)) throw error;
      throw new Refused(
        `${error.message}; the screenshot was removed and its step dropped: shoot again`,
      );
    }
    if (record.withheld) rmSync(unchecked);
    else {
      record.still = stillName(record);
      renameSync(unchecked, join(out, record.still));
    }
    writeRun(out, run);
    return { step: record.index, still: record.still, withheld: record.withheld, ...video };
  },

  record(flags, { out, env, now, stdin }) {
    const run = readRun(out);
    const known = signInValues(flags["--variables"], env);
    checkPasswordField(flags);
    const session = flags["--session"] ?? "";
    if (!/^[A-Z]$/.test(session))
      throw new Refused("--session is not a single capital letter (A, B, …)");
    if (!isPhone(out) && Object.keys(SCREENSHOT).some((flag) => flag in flags))
      throw new Refused("a device is for a phone: on `desktop`, the harness's tool records");
    const device = isPhone(out) ? deviceOf(flags, "record") : null;
    if (run.steps.length) {
      const { noVideo } = dropVideo(out, run, "late", env);
      writeRun(out, run);
      throw new Refused(`there is no video: ${noVideo}`);
    }
    if (run.noVideo && run.noVideo !== "not-started")
      throw new Refused(`there is no video: ${NO_VIDEO[run.noVideo]}`);
    const taken = pendingOf(run).some(
      ([other, { id }]) => other === session || (device && id === device[1]),
    );
    if (taken || run.sessions[session]?.video)
      throw new Refused("this Session, or this device, is already recorded");
    const text = stdin();
    const seen = plain(text);
    if (!seen.trim()) throw new Refused("no screen text was given: record only past the sign-in");
    if (isReaderMessage(seen)) throw new Refused(`${NOT_READ}: read it again`);
    const bars = barsVideo(text, flags["--password-field"], known);
    if (bars) throw new Refused(`record only once past the sign-in: ${NO_VIDEO[bars]}`);
    delete run.noVideo;
    run.recordings ??= {};
    if (!device) {
      run.recordings[session] = { checkedAtMs: now() - Date.parse(run.startedAt) };
      writeRun(out, run);
      return { next: "start the tool's recording, before the first step" };
    }
    const recording = planRecording(session, device);
    run.recordings[session] = recording;
    writeRun(out, run);
    const failed = beginRecording(out, session, recording, env);
    const startedAtMs = now() - Date.parse(run.startedAt);
    if (failed) {
      const { leftOnDevice } = dropVideo(out, run, "not-started", env);
      writeRun(out, run);
      throw new NotTaken(leftOnDevice ? `${failed}; still on the device: ${leftOnDevice}` : failed);
    }
    recording.began = true;
    run.sessions[session] = { startedAtMs, video: null };
    writeRun(out, run);
    return { recording: session, startedAtMs };
  },

  stop(flags, { out, env }) {
    const run = readRun(out);
    if (["--session", "--video", "--started-at"].some((flag) => flag in flags)) {
      if (isPhone(out)) throw new Refused("on `mobile`, stop takes --out alone");
      return takeVideo(flags, { out, env, run });
    }
    const left = [];
    for (const [session, recording] of pendingOf(run)) {
      // One whose `record` was cut off has no start time, so it cannot be used.
      const keep = Boolean(recording.began);
      const end = recording.id ? endRecording(out, session, recording, env, { keep }) : null;
      const code = !end ? "no-tool" : keep ? end.code : "not-started";
      left.push(end?.left);
      delete run.recordings[session];
      if (code) {
        left.push(...(dropVideo(out, run, code, env).leftOnDevice ?? []));
        break;
      }
      run.sessions[session].video = recording.video;
    }
    delete run.recordings;
    writeRun(out, run);
    if (run.noVideo) return videoGone(run, left);
    const videos = Object.values(run.sessions).flatMap(({ video }) => video ?? []);
    const stayed = left.filter(Boolean);
    return { videos, ...(stayed.length ? { leftOnDevice: stayed } : {}) };
  },

  "no-video"(flags, { out, env }) {
    const run = readRun(out);
    if (!WHY.includes(flags["--why"])) throw new Refused(`--why is not one of ${WHY.join(", ")}`);
    const gone = dropVideo(out, run, flags["--why"], env);
    writeRun(out, run);
    return gone;
  },
};
/** The reasons only the run can know. */
const WHY = ["sign-in", "capture-rules", "no-tool"];
const CHECKS = ["--variables", "--password-field"];
const STEP = ["--session", "--caption", "--box", "--box-space", ...CHECKS];
const FLAGS = {
  start: ["--out"],
  step: ["--out", "--still", ...STEP],
  shoot: ["--out", ...Object.keys(SCREENSHOT), ...STEP],
  after: ["--out", ...CHECKS],
  record: ["--out", "--session", ...Object.keys(SCREENSHOT), ...CHECKS],
  stop: ["--out", "--session", "--video", "--started-at"],
  "no-video": ["--out", "--why"],
};

/**
 * Stops the pass's recordings when a step failed for more than its flags: the
 * run may never call again. A refused call is run again at once, so it does not.
 */
function stopAfterFailure(command, out, env) {
  if (!["step", "shoot", "after"].includes(command)) return {};
  const run = readRun(out);
  if (!pendingOf(run).length) return {};
  const gone = dropVideo(out, run, "step-failed", env);
  writeRun(out, run);
  return gone;
}

/**
 * @param {string[]} argv the arguments after the script
 * @param {{env?: Record<string, string | undefined>, stdin?: () => string, now?: () => number}} [io]
 * @returns {{code: number, out: string}}
 */
export function main(argv, io = {}) {
  const [command, ...rest] = argv;
  const usage = { code: 2, out: USAGE };
  if (!Object.hasOwn(COMMANDS, command)) return usage;
  const flags = {};
  for (let i = 0; i < rest.length; i += 2) {
    if (!FLAGS[command].includes(rest[i]) || rest[i] in flags || rest[i + 1] === undefined)
      return usage;
    flags[rest[i]] = rest[i + 1];
  }
  if (flags["--out"] === undefined) return usage;
  const out = resolve(flags["--out"]);
  if (!FOLDER.test(basename(out))) return usage;
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const env = io.env ?? process.env;
  try {
    const result = COMMANDS[command](flags, {
      out,
      env,
      now: io.now ?? Date.now,
      // Not `process.stdin.isTTY`: touching `process.stdin` makes a pipe non-blocking, so late text fails with EAGAIN.
      stdin: io.stdin ?? (() => (isatty(0) ? "" : readFileSync(0, "utf8"))),
    });
    return { code: 0, out: json(result) };
  } catch (error) {
    const refused = error instanceof Refused;
    const video = refused ? {} : stopAfterFailure(command, out, env);
    if (!refused && !(error instanceof NotTaken)) throw error;
    return {
      code: refused ? 1 : 2,
      out: json({ recorded: false, problem: error.message, ...video }),
    };
  }
}

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

if (process.argv[1] && real(fileURLToPath(import.meta.url)) === real(process.argv[1])) {
  const { code, out } = main(process.argv.slice(2));
  process.stdout.write(out);
  process.exitCode = code;
}
