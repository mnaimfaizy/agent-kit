/**
 * Contract suite for the video of a `mobile` or `desktop` scenario: the
 * recorder's `record`, `stop` and `no-video`, and the MP4 built from what they
 * keep. `xcrun` and `adb` are stand-ins. The tests that build an MP4 need
 * ffmpeg, and skip without it unless `AGENT_KIT_REQUIRE_FFMPEG=1`.
 * See ADR 0083.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { after, test } from "node:test";

import { onPath } from "../../../skills/manual-qa/adapter.mjs";
import {
  BETWEEN_SPEED,
  HOLD_SECONDS,
  SIDE,
  SIGNED_IN,
  TALL_SIDE,
  TITLE_SECONDS,
  main as mp4,
  overlayFields,
  overlayPages,
  timeline,
} from "../../../skills/manual-qa/mp4.mjs";
import { main as recorder } from "../../../skills/manual-qa/recorder.mjs";
import { NO_VIDEO } from "../../../skills/manual-qa/recording.mjs";
import { loadScenario } from "../../../skills/manual-qa/storyboard.mjs";

const EMAIL = "admin@example.test";
const ENV = { QA_A_EMAIL: EMAIL, QA_A_PASSWORD: "Corr3ct-Horse-Battery" };
const VARIABLES = Object.keys(ENV).join(",");
const IOS = ["--ios", "89428F78-69C8-4078-AFC2-B24DAE896E09"];
const ANDROID = ["--android", "emulator-5554"];
const WINDOWS = process.platform === "win32" && "the stand-ins are shell scripts";
const FFMPEG = onPath("ffmpeg") && onPath("ffprobe");
const NEEDS_FFMPEG =
  FFMPEG || process.env.AGENT_KIT_REQUIRE_FFMPEG === "1" ? false : "ffmpeg is not on PATH";
/** How long a stand-in takes to begin, so a start time taken too soon shows. */
const DELAY_MS = 400;

const dirs = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "recording-"));
  dirs.push(dir);
  return dir;
}

/** The smallest file the recorder takes for a PNG. */
function png({ width = 1178, height = 2556 } = {}) {
  const head = Buffer.from("89504e470d0a1a0a0000000d494844520000000000000000", "hex");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.from("IEND")]);
}

/**
 * A folder of stand-ins. Each recorder begins late, runs until SIGINT and only
 * then writes a whole file, as the real ones do. `adb` runs its command in a
 * real shell, on a folder that stands for the device's.
 */
function phone({ mode = "works", drops = false, dir = tempDir() } = {}) {
  const bin = join(dir, "bin");
  const device = join(dir, "device");
  mkdirSync(bin);
  mkdirSync(device);
  const script = (name, body) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const records = (began) =>
    [
      `echo $$ > "${dir}/pid"`,
      ...(mode === "refuses" ? ['echo "device offline" >&2', "exit 1"] : []),
      `trap 'echo whole >&3; exit 0' INT`,
      // Held open, as a device's recorder holds it: a file removed meanwhile stays removed.
      'exec 3> "$file"',
      `/bin/sleep ${DELAY_MS / 1000}`,
      began,
      ...(mode === "stops by itself" ? ["/bin/sleep 0.5", "echo whole >&3", "exit 0"] : []),
      "while :; do /bin/sleep 0.05; done",
    ].join("\n");
  script(
    "xcrun",
    `/usr/bin/env >> "${dir}/environment"\necho "$*" >> "${dir}/calls"\n` +
      `if [ "$4" = screenshot ]; then echo "no screen" >&2; exit 1; fi\nfile="$6"\n` +
      records('echo "Recording started" >&2'),
  );
  script("screenrecord", `file="$1"\n${records("echo head >&3")}`);
  writeFileSync(
    join(dir, "launch.cjs"),
    'require("node:child_process").spawn("/bin/sh", ["-c", process.argv[2]], { stdio: "inherit" });',
  );
  script(
    "adb",
    `/usr/bin/env >> "${dir}/environment"\necho "$*" >> "${dir}/calls"\n` +
      `on() { printf '%s' "$1" | /usr/bin/sed "s#/data/local/tmp#${device}#g"; }\n` +
      // Through Node: a shell has its background jobs ignore SIGINT, as the real recorder never does.
      (drops
        ? `case "$4" in *exec*) "${process.execPath}" "${dir}/launch.cjs" "$(on "$4")" &\n` +
          `while [ ! -e "${dir}/drop" ]; do /bin/sleep 0.05; done; exit 1 ;; esac\n`
        : "") +
      `case "$3" in\n  shell) exec /bin/sh -c "$(on "$4")" ;;\n` +
      `  pull) exec /bin/cp "$(on "$4")" "$5" ;;\n  *) echo "no screen" >&2; exit 1 ;;\nesac`,
  );
  return {
    dir,
    env: { ...ENV, PATH: [bin, "/bin", "/usr/bin"].join(delimiter) },
    running: () => {
      try {
        process.kill(Number(readFileSync(join(dir, "pid"), "utf8")), 0);
        return true;
      } catch {
        return false;
      }
    },
    onDevice: () => readdirSync(device),
    seen: (name) => readFileSync(join(dir, name), "utf8"),
  };
}

/** One pass of a scenario, started. */
function pass(name = "s1-mobile", { dir = tempDir(), env = ENV, now } = {}) {
  const out = join(dir, name);
  const call = (argv, stdin = "") => {
    const io = { env, stdin: () => stdin, ...(now ? { now } : {}) };
    const [command, ...rest] = argv;
    const result = recorder([command, "--out", out, ...rest], io);
    return { ...result, json: result.out.startsWith("{") ? JSON.parse(result.out) : null };
  };
  const checks = (field) => ["--variables", VARIABLES, "--password-field", field];
  assert.equal(call(["start"]).code, 0);
  return {
    dir,
    out,
    call,
    record: ({ device = [], session = "A", text = "Notes", field = "none" } = {}) =>
      call(["record", "--session", session, ...device, ...checks(field)], text),
    step({ session = "A", text = "Notes", field = "none", caption = "The list" } = {}) {
      const still = join(dir, "tool.png");
      writeFileSync(still, png());
      const flags = ["--session", session, "--caption", caption, "--still", still];
      return call(["step", ...flags, ...checks(field)], text);
    },
    shoot: (device) =>
      call(["shoot", "--session", "A", "--caption", "c", ...device, ...checks("none")], "Notes"),
    stop: (...flags) => call(["stop", ...flags]),
    run: () => JSON.parse(readFileSync(join(out, "steps.json"), "utf8")),
    files: () => readdirSync(out).filter((file) => !file.startsWith("step-")),
  };
}

function scenarioFile(dir, surface, { edit = {}, before = null, kind = "role" } = {}) {
  const side = (steps) => ({ steps, expected: "Newest", observed: "Newest", judged: "expected" });
  const path = join(dir, "s1-storyboard.json");
  const meta = {
    scenario: "S1",
    title: "Newest first",
    result: "PASS",
    after: side(`s1-${surface}/steps.json`),
    before: before && { ...side(`s1-before-${surface}/steps.json`), state: "matched" },
    commits: { base: "1111111aaaaaaa", head: "4444444ddddddd" },
    context: { accounts: ["admin"], sessions: [{ session: "A", account: "admin", kind }] },
    story: ["The admin sorts the list."],
    variables: Object.keys(ENV),
    ...edit,
  };
  writeFileSync(path, JSON.stringify(meta));
  return path;
}

/** The reason `mp4.mjs` gives for a pass's scenario, which the row's note carries. */
async function reasonFor(run) {
  const surface = basename(run.out).split("-").at(-1);
  const path = scenarioFile(run.dir, surface);
  const board = join(run.dir, "s1-storyboard.png");
  writeFileSync(board, "kept");
  const { code, out } = await mp4(["build", path], { env: { ...ENV, PATH: "" } });
  assert.equal(code, 2, out);
  assert.equal(readFileSync(board, "utf8"), "kept", "the Storyboard stays");
  assert.equal(existsSync(join(run.dir, "s1.mp4")), false);
  return JSON.parse(out).reason;
}
const noMp4 = (code, side = "After") =>
  `no MP4: ${side}: ${NO_VIDEO[code]}; the row keeps its Storyboard`;

for (const [device, video] of [
  [IOS, "video-a.mov"],
  [ANDROID, "video-a.mp4"],
]) {
  const on = `${device[0].slice(2)}: `;
  const NO_PROC =
    device === ANDROID && !existsSync("/proc/self/cmdline") && "the stand-in device needs /proc";
  const phoneTest = (name, run) => test(on + name, { skip: WINDOWS || NO_PROC }, run);

  phoneTest("a recording runs from its real start to `stop`, and nothing is left behind", () => {
    const stand = phone();
    const run = pass("s1-mobile", stand);
    const began = run.record({ device });
    assert.equal(began.code, 0, began.out);
    assert.ok(began.json.startedAtMs >= DELAY_MS, "when it began, not when it was asked for");
    assert.equal(stand.running(), true);
    assert.equal(run.step().code, 0);
    assert.deepEqual(run.stop().json, { videos: [video] });
    assert.equal(stand.running(), false);
    assert.deepEqual(stand.onDevice(), []);
    assert.deepEqual(run.files(), ["steps.json", video]);
    assert.match(readFileSync(join(run.out, video), "utf8"), /whole\n$/, "it was closed properly");
    const { sessions, recordings, steps } = run.run();
    assert.deepEqual(sessions, { A: { startedAtMs: began.json.startedAtMs, video } });
    assert.equal(recordings, undefined);
    assert.ok(steps[0].atMs >= sessions.A.startedAtMs);
    assert.doesNotMatch(stand.seen("environment"), /QA_A_/);
    assert.deepEqual(run.stop().json, { videos: [video] }, "stopping again changes nothing");
  });

  phoneTest("a step that fails stops the recording, and the note says so", async () => {
    const stand = phone();
    const run = pass("s1-mobile", stand);
    run.record({ device });
    const failed = run.shoot(device);
    assert.equal(failed.code, 2);
    assert.equal(failed.json.noVideo, NO_VIDEO["step-failed"]);
    assert.equal(stand.running(), false);
    assert.deepEqual(stand.onDevice(), []);
    assert.deepEqual(run.files(), ["steps.json"]);
    assert.equal(run.step().code, 0, "the scenario still has its Storyboard's steps");
    assert.equal(await reasonFor(run), noMp4("step-failed"));
  });

  phoneTest("a recording that ended before the scenario did is not kept", async () => {
    const stand = phone({ mode: "stops by itself" });
    const run = pass("s1-mobile", stand);
    assert.equal(run.record({ device }).code, 0);
    run.step();
    // The stand-in ends half a second after it began, and its holder notes that.
    const log = join(run.out, "recording-a.log");
    while (!readFileSync(log, "utf8").includes("ended"))
      await new Promise((done) => setTimeout(done, 20));
    assert.equal(run.stop().json.noVideo, NO_VIDEO["ended-early"]);
    assert.deepEqual(stand.onDevice(), []);
    assert.deepEqual(run.files(), ["steps.json"]);
    assert.equal(await reasonFor(run), noMp4("ended-early"));
  });

  phoneTest("one that does not start says why, and may be tried again", async () => {
    const run = pass("s1-mobile", phone({ mode: "refuses" }));
    const { code, json } = run.record({ device });
    assert.equal(code, 2);
    assert.match(json.problem, /did not start the recording: device offline/);
    assert.deepEqual(run.files(), ["steps.json"]);
    assert.equal(await reasonFor(run), noMp4("not-started"));
    assert.equal(run.record({ device }).code, 2, "asked again, it tries again");
  });

  phoneTest("a password field on a later screen stops the recording and drops it", async () => {
    const stand = phone();
    const run = pass("s1-mobile", stand);
    run.record({ device });
    run.step();
    const { code, json } = run.step({ field: "empty" });
    assert.equal(code, 0);
    assert.equal(json.noVideo, NO_VIDEO["password-field"]);
    assert.equal(stand.running(), false);
    assert.deepEqual(stand.onDevice(), []);
    assert.deepEqual(run.files(), ["steps.json"]);
    assert.equal(await reasonFor(run), noMp4("password-field"));
  });

  phoneTest("a step after `stop` drops the video, which cannot show it", async () => {
    const run = pass("s1-mobile", phone());
    run.record({ device });
    run.step();
    run.stop();
    assert.equal(run.step().json.noVideo, NO_VIDEO["ended-early"]);
    assert.deepEqual(run.files(), ["steps.json"]);
    assert.equal(await reasonFor(run), noMp4("ended-early"));
  });

  phoneTest("a step whose screen text was not read drops the video", () => {
    const stand = phone();
    const run = pass("s1-mobile", stand);
    run.record({ device });
    assert.equal(
      run.step({ text: "ERROR: could not get idle state." }).json.noVideo,
      NO_VIDEO.unread,
    );
    assert.equal(stand.running(), false);
  });

  phoneTest("a recording whose folder is removed stops, and leaves the device", async () => {
    const stand = phone();
    const run = pass("s1-mobile", stand);
    run.record({ device });
    rmSync(run.out, { recursive: true });
    const last = Date.now() + 10_000;
    while ((stand.running() || stand.onDevice().length) && Date.now() < last)
      await new Promise((done) => setTimeout(done, 50));
    assert.equal(stand.running(), false);
    assert.deepEqual(stand.onDevice(), []);
  });

  phoneTest("a new `start` stops what a cut-off pass left recording", () => {
    const stand = phone();
    const run = pass("s1-mobile", stand);
    run.record({ device });
    assert.equal(run.call(["start"]).code, 0);
    assert.equal(stand.running(), false);
    assert.deepEqual(stand.onDevice(), []);
    assert.deepEqual(run.files(), ["steps.json"]);
    assert.equal(run.run().noVideo, undefined);
  });
}

test(
  "a lost `adb` connection does not leave the device recording",
  { skip: process.platform !== "linux" && "the stand-in device needs /proc" },
  async () => {
    const stand = phone({ drops: true });
    const run = pass("s1-mobile", stand);
    assert.equal(run.record({ device: ANDROID }).code, 0);
    writeFileSync(join(stand.dir, "drop"), "");
    const log = join(run.out, "recording-a.log");
    while (!readFileSync(log, "utf8").includes("ended"))
      await new Promise((done) => setTimeout(done, 20));
    assert.equal(run.stop().json.noVideo, NO_VIDEO["ended-early"]);
    await new Promise((done) => setTimeout(done, 200));
    assert.equal(stand.running(), false);
    assert.deepEqual(stand.onDevice(), []);
  },
);

test("a recording begins only once the screen is past the sign-in", { skip: WINDOWS }, () => {
  const stand = phone();
  const run = pass("s1-mobile", stand);
  for (const [screen, why] of [
    [{ field: "empty" }, /password field/],
    [{ field: "filled" }, /password field/],
    [{ field: "unknown" }, /not known/],
    [{ text: "SecureTextField 0,0,10,10" }, /password field/],
    [{ text: '<node text="" password="true" />' }, /password field/],
    [{ text: "" }, /no screen text/],
    [{ text: "ERROR: could not get idle state." }, /could not be read/],
    [{ text: ENV.QA_A_PASSWORD }, /secret/],
  ]) {
    const { code, json } = run.record({ device: IOS, ...screen });
    assert.equal(code, 1);
    assert.match(json.problem, why);
  }
  assert.equal(existsSync(join(stand.dir, "calls")), false, "nothing was started");
  const signedIn = `<node text="${EMAIL}" password="false" />\nChange password`;
  assert.equal(run.record({ device: IOS, text: signedIn }).code, 0);
  assert.equal(run.stop().code, 0);
});

test("a scenario that signs in part way through has no video", { skip: WINDOWS }, async () => {
  const stand = phone();
  const run = pass("s1-mobile", stand);
  run.record({ device: IOS });
  run.step();
  // Session B signs in only now, on a second device.
  const { code, json } = run.record({ device: ANDROID, session: "B" });
  assert.equal(code, 1);
  assert.ok(json.problem.includes(NO_VIDEO.late));
  assert.equal(stand.running(), false, "Session A's recording is stopped too");
  assert.deepEqual(run.files(), ["steps.json"]);
  assert.equal(await reasonFor(run), noMp4("late"));
});

test("the run can say why there is no video, and that reason reaches the note", async () => {
  for (const why of ["sign-in", "capture-rules", "no-tool"]) {
    const run = pass();
    assert.equal(run.call(["no-video", "--why", why]).json.noVideo, NO_VIDEO[why]);
    assert.match(run.record({ device: IOS }).json.problem, /there is no video/);
    run.step();
    assert.equal(await reasonFor(run), noMp4(why));
  }
  assert.equal(pass().call(["no-video", "--why", "bored"]).code, 1);
});

/** A `desktop` pass whose clock the test sets, in milliseconds since it started. */
function desktop() {
  const zero = Date.parse("2026-11-16T10:00:00.000Z");
  let ms = 0;
  const run = pass("s1-desktop", { now: () => zero + ms });
  const file = join(run.dir, "Screen Recording.mov");
  writeFileSync(file, "whole");
  return {
    ...run,
    file,
    at: (next) => (ms = next),
    take: (startMs) => {
      const startedAt = new Date(zero + startMs).toISOString();
      return run.stop("--session", "A", "--video", file, "--started-at", startedAt);
    },
  };
}

test("a desktop tool's recording is taken in with its own start time", () => {
  const run = desktop();
  run.at(1000);
  assert.equal(run.record().code, 0);
  run.at(4000);
  run.step();
  assert.deepEqual(run.take(1500).json, { videos: ["video-a.mov"] });
  assert.deepEqual(run.run().sessions, { A: { startedAtMs: 1500, video: "video-a.mov" } });
  assert.equal(existsSync(run.file), false, "the tool's copy is not left behind");
});

test("a desktop recording that may show the sign-in, or has no file or start, is not used", async () => {
  for (const [start, code] of [
    [500, "before-check"],
    [4500, "late"],
  ]) {
    const run = desktop();
    run.at(1000);
    run.record();
    run.at(4000);
    run.step();
    assert.equal(run.take(start).json.noVideo, NO_VIDEO[code]);
    assert.equal(existsSync(run.file), false);
    assert.equal(await reasonFor(run), noMp4(code));
  }
  const none = desktop();
  none.record();
  none.step();
  assert.equal(none.stop("--session", "A", "--video", none.file).code, 1, "no start time given");
  assert.equal(none.stop().json.noVideo, NO_VIDEO["no-tool"]);
  assert.equal(await reasonFor(none), noMp4("no-tool"));
});

test("a recording never announced or never stopped is a reason too", async () => {
  const forgotten = desktop();
  forgotten.record();
  forgotten.step();
  assert.match(await reasonFor(forgotten), /After: its recording was never stopped/);

  const never = pass();
  never.step();
  const bin = tempDir();
  for (const name of ["ffmpeg", "ffprobe"]) writeFileSync(join(bin, name), "");
  const path = scenarioFile(never.dir, "mobile");
  const { code, out } = await mp4(["build", path], { env: { ...ENV, PATH: bin } });
  assert.equal(code, 2);
  assert.match(JSON.parse(out).reason, /no recording of Session A on After \(recorder\.mjs record/);
});

/** A step file by hand: each step's Session and time, each Session's recording. */
function stepFile(dir, name, steps, sessions) {
  mkdirSync(join(dir, name), { recursive: true });
  const record = ([session, atMs], i) => ({
    session,
    index: i + 1,
    caption: `Step ${i + 1}`,
    still: null,
    subject: null,
    text: "",
    atMs,
    withheld: "no screen text",
    masked: [],
  });
  writeFileSync(
    join(dir, name, "steps.json"),
    JSON.stringify({ startedAt: "2026-11-16T10:00:00.000Z", steps: steps.map(record), sessions }),
  );
}
const laidOut = (path) => {
  const { meta, records, raw, problems } = loadScenario(path);
  assert.deepEqual(problems, []);
  return { meta, records, laid: timeline(records, meta, raw) };
};

test("the opening Title card says the person is already signed in, for every kind of account", () => {
  const dir = tempDir();
  const video = { startedAtMs: 1000, video: "video-a.mov" };
  stepFile(dir, "s1-mobile", [["A", 3000]], { A: video });
  for (const kind of ["role", "scenario account"]) {
    const { meta, records, laid } = laidOut(scenarioFile(dir, "mobile", { kind }));
    assert.equal(laid.sides[0].steps[0].from, 0, "it plays from the recording's start");
    assert.equal(laid.sides[0].steps[0].at, 2);
    const [card] = overlayPages(laid, meta, records).filter((page) => page.kind === "title");
    assert.ok(card.html.includes("The admin sorts the list."));
    assert.ok(card.html.includes(SIGNED_IN));
    assert.ok(overlayFields(laid).some(({ text }) => text === SIGNED_IN));
  }
  const { laid } = laidOut(scenarioFile(dir, "mobile", { kind: "nobody" }));
  assert.equal(laid.scenes[0].signedIn, undefined);
});

test("a second Session opens where the story is, not on the time it waited", () => {
  const dir = tempDir();
  const steps = [
    ["A", 2000],
    ["B", 9000],
    ["A", 12000],
  ];
  const video = (letter) => ({ startedAtMs: 1000, video: `video-${letter}.mov` });
  stepFile(dir, "s1-mobile", steps, { A: video("a"), B: video("b") });
  const sessions = ["A", "B"].map((session) => ({ session, account: "admin", kind: "role" }));
  const edit = { context: { sessions }, story: ["One.", "Two.", "Three."] };
  const { laid } = laidOut(scenarioFile(dir, "mobile", { edit }));
  assert.deepEqual(
    laid.sides[0].steps.map(({ from, at }) => [from, at]),
    [
      [0, 1],
      [1, 8],
      [8, 11],
    ],
  );
  assert.deepEqual(
    laid.scenes.map((scene) => Boolean(scene.signedIn)),
    [true, true, false],
  );
});

const ffmpeg = (...args) => {
  const made = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    maxBuffer: 64 * 1024 * 1024,
  });
  assert.equal(made.status, 0, String(made.stderr));
  return made.stdout;
};
/** Overlays as plain white images, in place of Chromium's. */
const white = async (pages) =>
  pages.map(({ width, height }) =>
    ffmpeg(
      ...["-f", "lavfi", "-i", `color=c=white:s=${width}x${Math.max(height, 60)}`],
      ...["-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"],
    ),
  );
/** A recording of one colour, then another, holding a frame only where the screen changed. */
const deviceVideo = (file, { width, height }, changeAt) =>
  ffmpeg(
    ...["-f", "lavfi", "-i", `color=c=red:s=${width}x${height}:r=25:d=${changeAt}`],
    ...["-f", "lavfi", "-i", `color=c=blue:s=${width}x${height}:r=25:d=1`],
    ...["-filter_complex", `[0][1]concat,select=eq(n\\,0)+eq(n\\,${changeAt * 25})`],
    ...["-fps_mode", "vfr", "-c:v", "mpeg4", "-q:v", "4", "-f", "mp4", file],
  );
/** One frame's row of pixels, as r, b or w, at a height in the video. */
function row(file, at, y, width) {
  const raw = ffmpeg(
    ...["-ss", String(at), "-i", file, "-frames:v", "1", "-vf", `crop=${width}:2:0:${y}`],
    ...["-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
  );
  return Array.from({ length: width }, (_, x) => {
    const [r, , b] = raw.subarray(x * 3, x * 3 + 3);
    return r > 170 && b > 170 ? "w" : r > b ? "r" : "b";
  }).join("");
}
const near = (a, b, by, why) => assert.ok(Math.abs(a - b) <= by, `${why}: ${a}, expected ${b}`);

test(
  "phone recordings build an MP4, Before beside After, each picture in its own proportions",
  { skip: NEEDS_FFMPEG },
  async () => {
    const dir = tempDir();
    const phones = { "s1-before-mobile": [540, 1200], "s1-mobile": [590, 1278] };
    for (const [name, [width, height]] of Object.entries(phones)) {
      stepFile(
        dir,
        name,
        [
          ["A", 2000],
          ["A", 6000],
        ],
        {
          A: { startedAtMs: 1000, video: "video-a.mp4" },
        },
      );
      // The screen changes 3 s in; the steps are 1 s and 5 s in.
      deviceVideo(join(dir, name, "video-a.mp4"), { width, height }, 3);
    }
    const path = scenarioFile(dir, "mobile", { before: true });
    const { code, out } = await mp4(["build", path], {
      env: { ...ENV, PATH: process.env.PATH },
      renderer: white,
    });
    assert.equal(code, 0, out);
    const { sides, seconds } = JSON.parse(out);
    assert.deepEqual(sides, ["Before", "After"]);
    assert.equal(seconds, TITLE_SECONDS + 5 / BETWEEN_SPEED + 2 * HOLD_SECONDS);

    const file = join(dir, "s1.mp4");
    const middle = 60 + TALL_SIDE.height / 2;
    const width = 2 * TALL_SIDE.width;
    const first = TITLE_SECONDS + 1 / BETWEEN_SPEED;
    const held = row(file, first + 1, middle, width);
    for (const [side, [w, h]] of [
      [held.slice(0, TALL_SIDE.width), phones["s1-before-mobile"]],
      [held.slice(TALL_SIDE.width), phones["s1-mobile"]],
    ]) {
      const drawn = side.replaceAll("w", "");
      assert.match(drawn, /^r+$/, "the first step is before the screen changed");
      near(drawn.length / TALL_SIDE.height, w / h, 0.01, "width over height");
    }
    // The change is 2 s after the first step, so 4 s into the slowed stretch to the second.
    const change = first + HOLD_SECONDS + 2 / BETWEEN_SPEED;
    assert.match(row(file, change - 0.3, middle, width).replaceAll("w", ""), /^r+$/);
    assert.match(row(file, change + 0.3, middle, width).replaceAll("w", ""), /^b+$/);
    assert.match(row(file, seconds - 0.5, middle, width).replaceAll("w", ""), /^b+$/);
  },
);

test(
  "a phone recording that repeats a frame's time still shows each step's own screen",
  { skip: NEEDS_FFMPEG },
  async () => {
    const dir = tempDir();
    stepFile(dir, "s1-mobile", [["A", 2500]], { A: { startedAtMs: 0, video: "video-a.mov" } });
    // Red, then blue 3 s in. As `simctl` can write it: two frames share a time, and decode times run behind.
    ffmpeg(
      ...["-f", "lavfi", "-i", "color=c=red:s=590x1278:r=25:d=3"],
      ...["-f", "lavfi", "-i", "color=c=blue:s=590x1278:r=25:d=1"],
      ...["-filter_complex", "[0][1]concat", "-c:v", "mpeg4", "-q:v", "4"],
      ...["-bsf:v", "setts=pts=if(eq(N\\,26)\\,PREV_OUTPTS\\,PTS):dts=DTS-1/TB"],
      join(dir, "s1-mobile", "video-a.mov"),
    );
    const { code, out } = await mp4(["build", scenarioFile(dir, "mobile")], {
      env: { ...ENV, PATH: process.env.PATH },
      renderer: white,
    });
    assert.equal(code, 0, out);
    const { seconds } = JSON.parse(out);
    const held = row(
      join(dir, "s1.mp4"),
      seconds - HOLD_SECONDS / 2,
      60 + TALL_SIDE.height / 2,
      TALL_SIDE.width,
    );
    assert.match(held.replaceAll("w", ""), /^r+$/, "the step is before the screen changed");
  },
);

test(
  "a desktop recording shorter than the scenario makes no MP4, and one that lasts does",
  { skip: NEEDS_FFMPEG },
  async () => {
    const dir = tempDir();
    const size = { width: 640, height: 400 };
    const path = scenarioFile(dir, "desktop");
    const build = () =>
      mp4(["build", path], { env: { ...ENV, PATH: process.env.PATH }, renderer: white });
    stepFile(dir, "s1-desktop", [["A", 6000]], { A: { startedAtMs: 0, video: "video-a.mov" } });
    const video = join(dir, "s1-desktop", "video-a.mov");
    deviceVideo(video, size, 3);
    const short = await build();
    assert.equal(short.code, 2);
    assert.equal(JSON.parse(short.out).reason, noMp4("too-short"));
    deviceVideo(video, size, 7);
    const whole = await build();
    assert.equal(whole.code, 0, whole.out);
    const probed = spawnSync("ffprobe", [
      ...["-v", "error", "-show_entries", "stream=width", "-of", "csv=p=0"],
      join(dir, "s1.mp4"),
    ]);
    assert.equal(Number(probed.stdout), SIDE.width);
  },
);

test("a Session whose kind is not given is a problem to fix, since its card must say who is signed in", async () => {
  const dir = tempDir();
  stepFile(dir, "s1-mobile", [["A", 0]], { A: { startedAtMs: 0, video: "video-a.mov" } });
  const bin = tempDir();
  for (const name of ["ffmpeg", "ffprobe"]) writeFileSync(join(bin, name), "");
  const path = scenarioFile(dir, "mobile", { edit: { context: undefined } });
  const { code, out } = await mp4(["build", path], { env: { ...ENV, PATH: bin } });
  assert.equal(code, 1);
  assert.match(JSON.parse(out).problems[0], /no kind for Session A/);
});
