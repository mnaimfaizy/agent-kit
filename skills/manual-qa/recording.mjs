// Starts and stops a phone's own screen recorder for `recorder.mjs`. The
// recorder's commands end at once, so a small process of this file holds each
// recording: it stops it when asked, when its folder goes, or at a time limit.
// See ADR 0082.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Why a pass has no video, by the code its step file keeps: fixed texts, so none carries a value. */
export const NO_VIDEO = Object.freeze({
  "sign-in":
    "the scenario signs in part way through, or is about signing in, and a sign-in is never on camera here",
  "capture-rules":
    "the Run brief's Capture rules add to the baseline, and a video cannot withhold a moment",
  "no-tool": "no tool here saves a recording to a file and gives its start time",
  "password-field":
    "a password field was on the screen, as when a scenario signs in part way through, and a sign-in is never on camera here",
  "unknown-field": "whether a password field was on the screen is not known",
  secret: "a value marked secret, or a token, was on the screen",
  late: "the recording did not begin before the first step, as when a scenario signs in part way through",
  "before-check": "the recording began before the screen was checked to be past the sign-in",
  unread: "the screen's text could not be read at a step, so what the video shows is not known",
  "too-short":
    "the recording's file is shorter than the scenario, so it may have ended before the last step",
  "ended-early": "the recording ended before the scenario did",
  "step-failed": "a step could not be recorded, so the recording was stopped",
  "not-started": "the recording did not start",
  "not-saved": "the recording could not be saved",
});

/** A recording is stopped after this long, in case nothing ever asks. */
const LIMIT_MS = 30 * 60_000;
const START_MS = 20_000;
/** Longer than `KILL_MS`, so a recorder that ignores its signal is ended first. */
const STOP_MS = 20_000;
const KILL_MS = 15_000;
const ENDED = "[recording ended]";

const logOf = (out, session) => join(out, `recording-${session.toLowerCase()}.log`);
const haltOf = (out, session) => join(out, `recording-${session.toLowerCase()}.stop`);
const read = (file) => (existsSync(file) ? readFileSync(file, "utf8") : "");
const ended = (log) => read(log).includes(ENDED);

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function until(check, ms) {
  const last = performance.now() + ms;
  while (!check()) {
    if (performance.now() > last) return false;
    pause(25);
  }
  return true;
}

/** An environment without the run's sign-in values, for a command that does not need them. */
export const withoutSignIns = (env) =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !/^QA_/i.test(name)));

const adb = (id, args, env, timeout = 10_000) => {
  const { status, stdout } = spawnSync("adb", ["-s", id, ...args], {
    env: withoutSignIns(env),
    encoding: "utf8",
    timeout,
  });
  return { ok: status === 0, stdout: stdout ?? "" };
};

/**
 * What a recording will be called, before it starts: written to the step file
 * first, so one whose command is cut off can still be found and stopped.
 * @param {string} session
 * @param {[string, string]} device its flag and id
 */
export function planRecording(session, [flag, id]) {
  const android = flag === "--android";
  return {
    flag,
    id,
    video: `video-${session.toLowerCase()}.${android ? "mp4" : "mov"}`,
    remote: android ? `/data/local/tmp/agent-kit-qa-${randomBytes(6).toString("hex")}.mp4` : null,
  };
}

/**
 * Starts it, and waits until it has really begun: `simctl` says so once it has
 * the first frame; `screenrecord` says nothing, but writes to its file only
 * from the first frame on.
 * @returns {string | null} why it did not start, or null
 */
export function beginRecording(out, session, recording, env) {
  const { flag, id, video, remote } = recording;
  const log = logOf(out, session);
  for (const file of [log, haltOf(out, session), join(out, video)]) rmSync(file, { force: true });
  writeFileSync(log, "");
  const [command, args] =
    flag === "--android"
      ? ["adb", ["-s", id, "shell", `echo $$; exec screenrecord ${remote}`]]
      : ["xcrun", ["simctl", "io", id, "recordVideo", "--codec=h264", join(out, video)]];
  const holder = spawn(
    process.execPath,
    [
      fileURLToPath(import.meta.url),
      JSON.stringify({ command, args, log, halt: haltOf(out, session), remote, limit: LIMIT_MS }),
    ],
    { detached: true, stdio: "ignore", env: withoutSignIns(env) },
  );
  holder.on("error", () => {}); // It then never begins, which is what is reported.
  holder.unref();
  const began = () =>
    remote
      ? adb(id, ["shell", `[ -s ${remote} ] && echo began`], env).stdout.includes("began")
      : /Recording started/i.test(read(log));
  until(() => ended(log) || began(), START_MS);
  if (!ended(log) && began()) return null;
  const said = read(log)
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line && !/^\d+$/.test(line) && line !== ENDED);
  return `${command} did not start the recording: ${(said ?? "it never said it began").slice(0, 300)}`;
}

/**
 * Stops it, brings an Android file here, and leaves nothing on the device.
 * @returns {{code: string | null, left: string | null}} why there is no video,
 *   as a `NO_VIDEO` code, and what could not be removed from the device
 */
export function endRecording(out, session, { id, video, remote }, env, { keep }) {
  const log = logOf(out, session);
  const file = join(out, video);
  const early = ended(log);
  if (!early) {
    writeFileSync(haltOf(out, session), "");
    until(() => ended(log), STOP_MS);
  }
  const stopped = ended(log);
  let code = early ? "ended-early" : stopped ? null : "not-saved";
  // `adb` may be gone while the device still records.
  if (remote && (early || !stopped)) interrupt(id, read(log), remote, env);
  if (keep && !code && remote && !adb(id, ["pull", remote, file], env, 120_000).ok)
    code = "not-saved";
  if (keep && !code && !(existsSync(file) && statSync(file).size)) code = "not-saved";
  if (!keep || code) rmSync(file, { force: true });
  const removed = !remote || adb(id, ["shell", `rm -f ${remote}`], env).ok;
  for (const own of [log, haltOf(out, session)]) rmSync(own, { force: true });
  return { code, left: removed ? null : `${remote} on ${id}` };
}

/**
 * Signals the device's own recorder, so it closes its file: ending `adb` would
 * not. The process is looked at first, since its number may have been reused.
 */
function interrupt(id, said, remote, env) {
  const pid = /^\d+$/m.exec(said.replace(/\r/g, ""))?.[0];
  return (
    Boolean(pid) &&
    adb(id, ["shell", `grep -q ${remote} /proc/${pid}/cmdline && kill -INT ${pid}`], env).ok
  );
}

/** The process that holds one recording until it ends. */
function hold({ command, args, log, halt, remote, limit }) {
  const id = args[1];
  const output = openSync(log, "a");
  const child = spawn(command, args, { stdio: ["ignore", output, output] });
  let asked = false;
  // Kept from the log, which goes with its folder.
  let said = "";
  const signal = () => interrupt(id, read(log) || said, remote, process.env);
  const stop = () => {
    if (asked) return;
    asked = true;
    if (!remote) child.kill("SIGINT");
    else if (!signal()) child.kill();
    setTimeout(() => child.kill("SIGKILL"), KILL_MS);
  };
  setInterval(() => {
    if (existsSync(log)) said = read(log);
    if (existsSync(halt) || !existsSync(log)) stop();
  }, 100);
  setTimeout(stop, limit);
  const done = (error) => {
    // Nobody asked for it to end, so nobody may come for its file.
    if (remote && !existsSync(halt)) {
      signal();
      adb(id, ["shell", `rm -f ${remote}`], process.env);
    }
    if (existsSync(log)) appendFileSync(log, `\n${error?.message ?? ""}\n${ENDED}\n`);
    process.exit();
  };
  child.on("error", done);
  child.on("exit", () => done());
}

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
if (process.argv[1] && real(fileURLToPath(import.meta.url)) === real(process.argv[1]))
  hold(JSON.parse(process.argv[2]));
