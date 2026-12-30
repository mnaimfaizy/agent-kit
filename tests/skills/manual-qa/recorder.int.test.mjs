/**
 * Contract suite for `recorder.mjs` and the Storyboards built from its records:
 * `mobile` and `desktop` steps, driven by a harness's own tool. The PNG test
 * needs Playwright with Chromium, and skips without it unless
 * `AGENT_KIT_REQUIRE_CHROMIUM=1`.
 * See ADR 0080.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

import { findPlaywright } from "../../../skills/manual-qa/adapter.mjs";
import { main as mp4 } from "../../../skills/manual-qa/mp4.mjs";
import { STEP_KEYS } from "../../../skills/manual-qa/web.mjs";
import { main as recorder } from "../../../skills/manual-qa/recorder.mjs";
import {
  layout,
  loadScenario,
  main as storyboard,
  storyboardHtml,
} from "../../../skills/manual-qa/storyboard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
const EMAIL = "admin@example.test";
const PASSWORD = "Corr3ct-Horse-Battery";
const ENV = { QA_A_EMAIL: EMAIL, QA_A_PASSWORD: PASSWORD };
const NEEDS_CHROMIUM =
  findPlaywright(ROOT).chromium || process.env.AGENT_KIT_REQUIRE_CHROMIUM === "1"
    ? false
    : "Playwright with Chromium is not installed in this repository";
const PHONE = { width: 1179, height: 2556 };

const dirs = [];
after(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), "recorder-"));
  dirs.push(dir);
  return dir;
}

/** A real one-colour greyscale PNG of a given size. */
function pngOf({ width, height }) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height, 0x80))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function scenarioFile(dir, surface, edit = {}) {
  const side = (steps, text) => ({ steps, expected: text, observed: text, judged: "expected" });
  const path = join(dir, "s1-storyboard.json");
  writeFileSync(
    path,
    JSON.stringify({
      scenario: "S1",
      title: "Newest first puts the newest note on top",
      result: "PASS",
      after: side(`s1-${surface}/steps.json`, "The newest note is first"),
      before: {
        ...side(`s1-before-${surface}/steps.json`, "The oldest note is first"),
        state: "matched",
      },
      commits: { base: "1111111aaaaaaa", head: "4444444ddddddd" },
      variables: ["QA_A_EMAIL", "QA_A_PASSWORD"],
      ...edit,
    }),
  );
  return path;
}

/** One step file written by hand, for the layout alone. */
function stepFolder(dir, name, size, subject = null) {
  mkdirSync(join(dir, name));
  writeFileSync(join(dir, name, "step-01-a.png"), pngOf(size));
  const step = { session: "A", index: 1, caption: "The list", still: "step-01-a.png" };
  writeFileSync(
    join(dir, name, "steps.json"),
    JSON.stringify({ steps: [{ ...step, subject, text: "", atMs: 0, withheld: null }] }),
  );
}

const near = (a, b, why) => assert.ok(Math.abs(a - b) < 0.02, `${why}: ${a} is not ${b}`);
/** Each still's drawn width and height, from the page. */
const drawnImages = (html) =>
  [...html.matchAll(/<img [^>]*width:([\d.]+)px;height:([\d.]+)px/g)].map((m) => m[1] / m[2]);
const drawnFrames = (html) =>
  [...html.matchAll(/class="frame[^"]*" style="width:([\d.]+)px;height:([\d.]+)px/g)].map(
    (m) => m[1] / m[2],
  );

test("a Storyboard keeps each still's own proportions, and Before and After may differ in size", () => {
  const dir = tempDir();
  const older = { width: 750, height: 1334 };
  stepFolder(dir, "s1-mobile", PHONE, { x: 0, y: 600, width: 1179, height: 200 });
  stepFolder(dir, "s1-before-mobile", older);
  const { meta, records, problems } = loadScenario(scenarioFile(dir, "mobile"));
  assert.deepEqual(problems, []);
  const html = storyboardHtml(layout(records, meta), (side) =>
    pngOf(side === "after" ? PHONE : older),
  );
  for (const drawn of [drawnImages(html), drawnFrames(html)]) {
    near(drawn[0], 750 / 1334, "Before");
    near(drawn[1], 1179 / 2556, "After");
  }
});

const VARIABLES = "QA_A_EMAIL,QA_A_PASSWORD";

/** A started recorder folder, with one call per step. */
function recording(name = "s1-mobile", { dir = tempDir(), env = ENV, now } = {}) {
  const out = join(dir, name);
  const call = (argv, { stdin = "", ...io } = {}) => {
    const result = recorder(argv, { env, stdin: () => stdin, ...(now ? { now } : {}), ...io });
    let json = null;
    try {
      json = JSON.parse(result.out);
    } catch {
      // usage text
    }
    return { ...result, json };
  };
  assert.equal(call(["start", "--out", out]).code, 0);
  return {
    dir,
    out,
    call,
    /** Records a screenshot a harness's tool saved. */
    step({ caption = "The list", text = "Notes", size = PHONE, args = [], flags = {} } = {}) {
      const source = join(dir, "tool.png");
      writeFileSync(source, pngOf(size));
      const given = {
        "--session": "A",
        "--caption": caption,
        "--variables": VARIABLES,
        "--password-field": "none",
        "--still": source,
        ...flags,
      };
      const argv = Object.entries(given).flatMap(([k, v]) => (v === null ? [] : [k, v]));
      return { source, ...call(["step", "--out", out, ...argv, ...args], { stdin: text }) };
    },
    record: () => JSON.parse(readFileSync(join(out, "steps.json"), "utf8")).steps.at(-1),
    files: () => readdirSync(out).sort(),
  };
}

test("a step is saved in the drivers' step format, with its still moved in and its time", () => {
  let clock = 1_000;
  const run = recording("s1-mobile", { now: () => clock });
  clock = 3_500;
  const { code, json, source } = run.step({
    caption: "Newest first is chosen",
    text: "Sort: Newest",
  });
  assert.equal(code, 0);
  assert.equal(json.still, "step-01-a.png");
  assert.deepEqual(Object.keys(run.record()), STEP_KEYS);
  assert.deepEqual(run.record(), {
    session: "A",
    index: 1,
    caption: "Newest first is chosen",
    still: "step-01-a.png",
    subject: null,
    text: "Sort: Newest",
    atMs: 2_500,
    withheld: null,
    masked: [],
  });
  assert.ok(existsSync(join(run.out, "step-01-a.png")));
  assert.equal(existsSync(source), false, "the tool's own copy is not left behind");
  run.step();
  assert.equal(run.record().index, 2);
  assert.equal(run.record().atMs, 2_501, "the time rises from step to step");
});

test("a box in the tool's own coordinates is converted to the still's pixels", () => {
  const run = recording();
  run.step({ flags: { "--box": "10,100,373,60", "--box-space": "393x852" } });
  assert.deepEqual(run.record().subject, { x: 30, y: 300, width: 1119, height: 180 });
});

test("a box that cannot be converted is left out, and the step is kept", () => {
  const run = recording();
  for (const flags of [
    { "--box": "10,100,373,60" },
    { "--box": "10,100,373,60", "--box-space": "852x393" },
  ]) {
    const { code, json } = run.step({ flags });
    assert.equal(code, 0);
    assert.match(json.box, /left out/);
    assert.equal(run.record().subject, null);
    assert.ok(run.record().still);
  }
});

test("a new start clears what an earlier run recorded, and nothing else", () => {
  const run = recording();
  run.step();
  writeFileSync(join(run.out, "notes.txt"), "mine");
  assert.equal(run.call(["start", "--out", run.out]).code, 0);
  assert.deepEqual(run.files(), ["notes.txt", "steps.json"]);
});

test("a folder the Storyboard would not read is refused", () => {
  const run = recording();
  for (const name of ["s1-web", "mobile", "s1-before"])
    assert.equal(run.call(["start", "--out", join(run.dir, name)]).code, 2);
});

const allText = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
    .join("\n");

const WITHHELD_WHEN = [
  ["no screen text was given", { text: "" }, /no screen text/],
  ...[
    "ERROR: could not get idle state.\n",
    "ERROR: null root node returned by UiTestAutomationBridge.\r\n",
    "UI hierchary dumped to: /dev/tty\n",
    "adb: error: device 'emulator-5554' not found",
    'ERROR: could not get idle state.\n<node text="An earlier screen" password="false" />',
  ].map((text) => [
    `the text is the reader's own message (${JSON.stringify(text)})`,
    { text },
    /could not be read/,
  ]),
  ["a sign-in value is in the text", { text: `Signed in as ${EMAIL}` }, /sign-in value/],
  [
    "a sign-in value is in the text in another case",
    { text: EMAIL.toUpperCase() },
    /sign-in value/,
  ],
  [
    "a zero-width character splits the value",
    { text: "admin\u200b@example.test" },
    /sign-in value/,
  ],
  ["a password field holds a value", { flags: { "--password-field": "filled" } }, /password field/],
  [
    "a password field's state is unknown",
    { flags: { "--password-field": null } },
    /password field/,
  ],
  [
    "the text shows a filled password field the run called empty",
    {
      text: 'SecureTextField 0,0,10,10 "Password" ="••••••"',
      flags: { "--password-field": "empty" },
    },
    /password field/,
  ],
];
for (const [name, given, why] of WITHHELD_WHEN)
  test(`a still is withheld, and not left on disk, when ${name}`, () => {
    const run = recording();
    const { code, json, source } = run.step(given);
    assert.equal(code, 0);
    assert.equal(json.still, null);
    assert.match(run.record().withheld, why);
    assert.equal(run.record().still, null);
    assert.deepEqual(run.files(), ["steps.json"]);
    assert.equal(existsSync(source), false);
  });

test("a screen that shows an error, or a dump with the reader's status line, keeps the still", () => {
  const run = recording();
  for (const text of [
    "Checkout\nError: the card was declined",
    '<node text="Notes" password="false" />UI hierchary dumped to: /dev/tty\n',
    '<node text="Notes" password="false" />\nUI hierchary dumped to: /dev/tty\n',
  ]) {
    run.step({ text });
    assert.equal(run.record().withheld, null, text);
  }
});

test("the screen's text may arrive late on a pipe, as a slow command's output does", async () => {
  const run = recording();
  const still = join(run.dir, "tool.png");
  writeFileSync(still, pngOf(PHONE));
  const script = join(ROOT, "skills", "manual-qa", "recorder.mjs");
  const argv = ["step", "--out", run.out, "--session", "A", "--caption", "The list"];
  const checks = ["--still", still, "--variables", "none", "--password-field", "none"];
  const child = spawn(process.execPath, [script, ...argv, ...checks]);
  let errors = "";
  child.stderr.on("data", (data) => (errors += data));
  child.stdin.on("error", () => {}); // The script may have ended before the text was sent.
  setTimeout(() => child.stdin.end("Notes"), 1000);
  const code = await new Promise((done) => child.on("close", done));
  assert.equal(code, 0, errors);
  assert.equal(run.record().text, "Notes");
  assert.equal(run.record().still, "step-01-a.png");
});

test("a value too short to look for inside words still withholds as a word of its own", () => {
  const run = recording("s1-mobile", { env: { QA_A_PIN: "042" } });
  const flags = { "--variables": "QA_A_PIN" };
  run.step({ text: "Code 042", flags });
  assert.match(run.record().withheld, /sign-in value/);
  assert.doesNotMatch(run.record().text, /042/);
  run.step({ text: "Order 90421", flags });
  assert.equal(run.record().withheld, null);
});

test("an empty password field, or none, keeps the still", () => {
  const run = recording();
  for (const state of ["none", "empty"]) {
    run.step({ flags: { "--password-field": state } });
    assert.ok(run.record().still);
  }
});

test("Android's text marks each element as a password or not, and only a filled one withholds", () => {
  const run = recording();
  const node = (text, password) => `<node text="${text}" password="${password}" />`;
  run.step({ text: node("• Milk", false) + node("", true) });
  assert.equal(run.record().withheld, null);
  run.step({ text: node("• Milk", false) + node("••••", true) });
  assert.match(run.record().withheld, /password field/);
});

const ESCAPED = [
  ["O'Neil&Sons1", `text="O'Neil&amp;Sons1"`],
  ["O'Neil&Sons1", "O&apos;Neil&#x26;Sons1"],
  [EMAIL, "admin&#64;example.test"],
  ["Zoé-pass-1", '"value": "Zo\\u00e9-pass-1"'],
  [EMAIL, "admin@\nexample.test"],
  [EMAIL, "admin\u2068@example.test"],
];
for (const [value, text] of ESCAPED)
  test(`a sign-in value the tool wrote as ${JSON.stringify(text)} withholds the still and is not recorded`, () => {
    const run = recording("s1-mobile", { env: { QA_A_PASSWORD: value } });
    run.step({ text: `Inbox\n${text}`, flags: { "--variables": "QA_A_PASSWORD" } });
    assert.match(run.record().withheld, /sign-in value/);
    assert.equal(run.record().text.includes(text), false);
  });

test("a filled password field is seen across the lines of a tool's JSON, in either order", () => {
  const run = recording();
  for (const text of [
    '{\n "type": "SecureTextField",\n "value": "••••••"\n}',
    '{\n "value": "••••••",\n "type": "SecureTextField"\n}',
  ]) {
    run.step({ text });
    assert.match(run.record().withheld, /password field/);
  }
  run.step({ text: "Forgot password?\n• Use 8 characters" });
  assert.equal(run.record().withheld, null);
});

test("no sign-in value reaches the step record or the recorder's output", () => {
  const run = recording();
  const text = `${EMAIL}\n${encodeURIComponent(EMAIL)}\n${PASSWORD.toLowerCase()}\nInbox`;
  const { out } = run.step({ text });
  const seen = (out + allText(run.dir)).toLowerCase();
  for (const value of [EMAIL, encodeURIComponent(EMAIL), PASSWORD])
    assert.equal(seen.includes(value.toLowerCase()), false);
  assert.match(run.record().text, /\[redacted:QA_A_EMAIL\][^]*\[redacted:QA_A_PASSWORD\]\nInbox/);
});

test("a caption holding a sign-in value is refused by its variable's name, and nothing is recorded", () => {
  const run = recording();
  const { code, out } = run.step({ caption: `Signed in as ${EMAIL}` });
  assert.equal(code, 1);
  assert.match(out, /QA_A_EMAIL/);
  assert.equal(out.includes(EMAIL), false);
  assert.equal(run.record(), undefined);
});

test("the run must name its variables and give each one, or nothing is recorded", () => {
  const run = recording();
  for (const [names, why] of [
    [null, /--variables/],
    ["QA_A_EMAIL,QA_B_CODE", /QA_B_CODE is not set/],
  ]) {
    const { code, out } = run.step({ flags: { "--variables": names } });
    assert.equal(code, 1);
    assert.match(out, why);
  }
  const { code, out } = run.step({ flags: { "--variables": PASSWORD } });
  assert.equal(code, 1);
  assert.equal(out.includes(PASSWORD), false, "a value given in a name's place is not repeated");
  assert.equal(run.record(), undefined);
});

test("a screenshot that is not a PNG is refused", () => {
  const run = recording();
  const source = join(run.dir, "photo.jpg");
  writeFileSync(source, Buffer.from("ffd8ffe000104a464946", "hex"));
  const { code, out } = run.step({ flags: { "--still": source } });
  assert.equal(code, 1);
  assert.match(out, /not a PNG/);
  assert.equal(run.record(), undefined);
});

const DEVICE = "89428F78-69C8-4078-AFC2-B24DAE896E09";
const NO_SHELL_SCRIPTS = process.platform === "win32" && "the stand-ins are shell scripts";

/** A run whose PATH holds stand-ins for `xcrun` and `adb`, which log their arguments and environment. */
function fallback({ prints = "", fails = false } = {}) {
  const dir = tempDir();
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const screen = join(dir, "screen.bin");
  writeFileSync(screen, Buffer.concat([Buffer.from(prints), pngOf(PHONE)]));
  // As the real ones do: simctl writes the file it is given, even when that is `-`; adb prints.
  const into = { xcrun: '> "$6"', adb: "" };
  for (const [name, target] of Object.entries(into))
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\necho "${name} $*" >> "${dir}/calls"\n/usr/bin/env >> "${dir}/environment"\n` +
        (fails ? `echo "device offline" >&2\nexit 1\n` : `/bin/cat "${screen}" ${target}\n`),
      { mode: 0o755 },
    );
  const run = recording("s1-mobile", { dir, env: { ...ENV, PATH: bin } });
  const checks = ["--variables", VARIABLES, "--password-field"];
  return {
    ...run,
    calls: () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8") : ""),
    environment: () => readFileSync(join(dir, "environment"), "utf8"),
    shoot: (stdin, { device = ["--ios", DEVICE], field = "none", args = [] } = {}) =>
      run.call(
        ["shoot", "--out", run.out, "--session", "A", "--caption", "The list"].concat(
          device,
          checks,
          field,
          args,
        ),
        { stdin },
      ),
    after: (stdin, { field = "none" } = {}) =>
      run.call(["after", "--out", run.out, ...checks, field], { stdin }),
  };
}

for (const [device, command] of [
  [["--ios", DEVICE], `xcrun simctl io ${DEVICE} screenshot --type=png OUT/unchecked.png`],
  [["--android", "emulator-5554"], "adb -s emulator-5554 exec-out screencap -p"],
])
  test(
    `${device[0]} takes the screenshot, kept once both readings pass`,
    { skip: NO_SHELL_SCRIPTS },
    () => {
      const run = fallback();
      const shot = run.shoot("Notes", {
        device,
        args: ["--box", "0,100,393,60", "--box-space", "393x852"],
      });
      assert.equal(shot.code, 0, shot.out);
      assert.equal(shot.json.next, "after");
      assert.equal(run.calls().trim().replace(run.out, "OUT"), command);
      assert.equal(run.record().still, null, "not a still until the second reading");
      assert.match(run.record().withheld, /not read again/);
      const { code, json } = run.after("Notes");
      assert.equal(code, 0);
      assert.equal(json.still, "step-01-a.png");
      assert.equal(run.record().withheld, null);
      assert.deepEqual(run.record().subject, { x: 0, y: 300, width: 1179, height: 180 });
      assert.deepEqual(run.files(), ["step-01-a.png", "steps.json"]);
      assert.doesNotMatch(
        run.environment(),
        /QA_A_/,
        "the command is not given the sign-in values",
      );
    },
  );

test("a first reading that fails its check takes no screenshot", { skip: NO_SHELL_SCRIPTS }, () => {
  for (const [text, options] of [
    ["", {}],
    [EMAIL, {}],
    ["Notes", { field: "filled" }],
  ]) {
    const run = fallback();
    const { code, json } = run.shoot(text, options);
    assert.equal(code, 0);
    assert.equal(json.next, undefined);
    assert.ok(run.record().withheld);
    assert.equal(run.calls(), "");
    assert.deepEqual(run.files(), ["steps.json"]);
  }
});

test(
  "a second reading that fails its check withholds the still and leaves no file",
  { skip: NO_SHELL_SCRIPTS },
  () => {
    for (const [text, options, why] of [
      ["", {}, /no screen text/],
      ["ERROR: could not get idle state.", {}, /could not be read/],
      [`Signed in as ${EMAIL}`, {}, /sign-in value/],
      ["Notes", { field: "unknown" }, /password field/],
    ]) {
      const run = fallback();
      run.shoot("Notes");
      const { code, out } = run.after(text, options);
      assert.equal(code, 0);
      assert.match(run.record().withheld, why);
      assert.deepEqual(run.files(), ["steps.json"]);
      assert.equal((out + readFileSync(join(run.out, "steps.json"))).includes(EMAIL), false);
    }
  },
);

test(
  "a refused `after` drops the screenshot and its step, so nothing unchecked is left",
  { skip: NO_SHELL_SCRIPTS },
  () => {
    const run = fallback();
    run.shoot("Notes");
    const fewer = ["after", "--out", run.out, "--variables", "none", "--password-field", "none"];
    const { code, out } = run.call(fewer, { stdin: EMAIL, env: {} });
    assert.equal(code, 1);
    assert.match(out, /looked for .*QA_A_EMAIL.*shoot again/);
    assert.deepEqual(run.files(), ["steps.json"]);
    assert.equal(run.record(), undefined);
  },
);

test(
  "a screenshot still unchecked when the Storyboard is built is removed",
  { skip: NO_SHELL_SCRIPTS },
  async () => {
    const run = fallback();
    run.shoot("Notes");
    const path = scenarioFile(run.dir, "mobile", { before: null });
    const renderer = async () => pngOf(PHONE);
    assert.equal((await storyboard(["render", path], { env: ENV, cwd: ROOT, renderer })).code, 0);
    assert.deepEqual(run.files(), ["steps.json"]);
  },
);

test(
  "a screenshot whose second reading never came is removed by the next command",
  { skip: NO_SHELL_SCRIPTS },
  () => {
    const run = fallback();
    run.shoot("Notes");
    run.step();
    assert.deepEqual(run.files(), ["step-02-a.png", "steps.json"]);
    const [first] = JSON.parse(readFileSync(join(run.out, "steps.json"), "utf8")).steps;
    assert.match(first.withheld, /not read again/);
    assert.equal(run.after("Notes").code, 1, "there is no screenshot waiting");
    run.shoot("Notes");
    run.call(["start", "--out", run.out]);
    assert.deepEqual(run.files(), ["steps.json"]);
  },
);

test(
  "a warning adb prints before the PNG is left out of the still",
  { skip: NO_SHELL_SCRIPTS },
  () => {
    const run = fallback({ prints: "[Warning] Multiple displays were found\n" });
    run.shoot("Notes", { device: ["--android", "emulator-5554"] });
    run.after("Notes");
    assert.deepEqual(readFileSync(join(run.out, "step-01-a.png")), pngOf(PHONE));
  },
);

test(
  "a command that cannot take the screenshot records nothing, and says why",
  { skip: NO_SHELL_SCRIPTS },
  () => {
    const run = fallback({ fails: true });
    const { code, json } = run.shoot("Notes");
    assert.equal(code, 2);
    assert.match(json.problem, /xcrun.*device offline/);
    assert.equal(run.record(), undefined);
    assert.deepEqual(run.files(), ["steps.json"]);
  },
);

test("the fallback needs one device, by its id, and there is none for `desktop`", () => {
  const run = recording();
  const flags = ["--session", "A", "--caption", "c", "--variables", "none"];
  for (const device of [[], ["--ios", "--help"], ["--ios", DEVICE, "--android", "emulator-5554"]])
    assert.equal(run.call(["shoot", "--out", run.out, ...flags, ...device]).code, 1);
  const desktop = recording("s1-desktop");
  const { code, out } = desktop.call(["shoot", "--out", desktop.out, ...flags, "--ios", DEVICE]);
  assert.equal(code, 1);
  assert.match(out, /desktop/);
});

/** Records Before and After as the skill does, and returns the scenario file. */
function recordedScenario(surface, beforeSize, afterSize) {
  const dir = tempDir();
  for (const [name, size, top] of [
    [`s1-before-${surface}`, beforeSize, "Oldest note"],
    [`s1-${surface}`, afterSize, "Newest note"],
  ]) {
    const run = recording(name, { dir });
    run.step({ caption: "Newest first is chosen", text: "Sort: Newest first", size });
    const box = `0,${size.height / 4},${size.width},${size.height / 8}`;
    const flags = { "--box": box, "--box-space": "pixels" };
    run.step({ caption: "The top of the list", text: top, size, flags });
  }
  return { dir, path: scenarioFile(dir, surface) };
}

const SIZES = [
  ["mobile", { width: 1080, height: 2400 }, PHONE],
  ["desktop", { width: 1440, height: 900 }, { width: 1000, height: 800 }],
];
for (const [surface, beforeSize, afterSize] of SIZES) {
  test(`a recorded \`${surface}\` scenario makes one Storyboard, Before beside After, in proportion`, async () => {
    const { dir, path } = recordedScenario(surface, beforeSize, afterSize);
    let html = "";
    let laid;
    const { code, out } = await storyboard(["render", path], {
      env: ENV,
      cwd: ROOT,
      renderer: async (given, stillOf) => {
        laid = given;
        html = storyboardHtml(given, stillOf);
        return pngOf(PHONE);
      },
    });
    assert.equal(code, 0, out);
    assert.equal(laid.columns, 2);
    assert.deepEqual(
      laid.rows.map((row) => [row.before.caption, row.after.caption, row.proves]),
      [
        ["Newest first is chosen", "Newest first is chosen", false],
        ["The top of the list", "The top of the list", true],
      ],
    );
    assert.ok(laid.rows[1].after.outline, "the step's box is outlined");
    const ratio = ({ width, height }) => width / height;
    for (const drawn of [drawnImages(html), drawnFrames(html)])
      drawn.forEach((shape, i) => near(shape, ratio(i % 2 ? afterSize : beforeSize), `image ${i}`));
    assert.equal(drawnImages(html).length, 4);
    assert.equal(html.includes(EMAIL) || html.includes(PASSWORD), false);
    assert.ok(existsSync(join(dir, "s1-storyboard.png")));
  });

  test(
    `a recorded \`${surface}\` Storyboard renders in Chromium`,
    { skip: NEEDS_CHROMIUM },
    async () => {
      const { dir, path } = recordedScenario(surface, beforeSize, afterSize);
      const { code, out } = await storyboard(["render", path], { env: ENV, cwd: ROOT });
      assert.equal(code, 0, out);
      assert.ok(readFileSync(join(dir, "s1-storyboard.png")).readUInt32BE(16) >= 1000);
    },
  );
}

test("a phone's still is shown whole, and its edge-to-edge row keeps all four sides of its outline", () => {
  const { path } = recordedScenario("mobile", PHONE, PHONE);
  const { meta, records } = loadScenario(path);
  const { crop, outline } = layout(records, meta).rows[1].after;
  assert.ok(crop.width >= PHONE.width && crop.height >= PHONE.height);
  assert.ok(crop.x < outline.x && crop.x + crop.width > outline.x + outline.width);
});

test("a withheld still's empty frame has the shape of the scenario's other stills", () => {
  const { dir } = recordedScenario("mobile", PHONE, PHONE);
  const run = recording("s1-mobile", { dir });
  run.step();
  run.step({ text: EMAIL });
  const { meta, records } = loadScenario(join(dir, "s1-storyboard.json"));
  const html = storyboardHtml(layout(records, meta), () => pngOf(PHONE));
  assert.match(html, /Still withheld: a sign-in value is on the screen/);
  for (const shape of drawnFrames(html)) near(shape, 1179 / 2556, "frame");
});

test("the Storyboard's caption privacy check covers recorded steps", async () => {
  const { dir, path } = recordedScenario("mobile", PHONE, PHONE);
  const file = join(dir, "s1-mobile", "steps.json");
  const run = JSON.parse(readFileSync(file, "utf8"));
  run.steps[0].caption = `Signed in as ${EMAIL}`;
  writeFileSync(file, JSON.stringify(run));
  const { code, out } = await storyboard(["render", path], { env: ENV, cwd: ROOT });
  assert.equal(code, 1);
  assert.match(out, /After step 1 \(A\): caption/);
  assert.equal((out + readFileSync(file, "utf8")).includes(EMAIL), false);
});

test("a `mobile` or `desktop` scenario has no MP4, and the reason says so", async () => {
  for (const surface of ["mobile", "desktop"]) {
    const { path } = recordedScenario(surface, PHONE, PHONE);
    const { code, out } = await mp4(["build", path], { env: { ...ENV, PATH: "" }, cwd: ROOT });
    assert.equal(code, 2);
    const { reason } = JSON.parse(out);
    assert.equal(
      reason,
      `no MP4: there is no video for the \`${surface}\` surface; the row keeps its Storyboard`,
    );
  }
});
