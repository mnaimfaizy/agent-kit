// Taking an observation: a CLI command's output, and a still Manual QA
// already captured. Every outside effect (running a command, reading a file)
// is a parameter, so a missing tool is an answer, never a throw.
// Contract suite: scripts/evidence-record.static.test.mjs.

import { createHash } from "node:crypto";

import { OBSERVATION_TEXT_CAP } from "./record.mjs";

const OUTPUT_CUT_NOTE = "\n[cut by agent-kit]";

/**
 * Run one command and keep what it printed.
 * @param {object} input
 * @param {string[]} input.argv the command and its arguments; never a shell line
 * @param {string} [input.cwd]
 * @param {(argv: string[], options: {cwd?: string}) => {status: number | null, stdout?: string, stderr?: string, error?: {code?: string}}} input.exec
 * @returns {{ observation: object } | { missingTool: string } | { failed: string }}
 */
export function observeCli({ argv, cwd, exec }) {
  if (
    !Array.isArray(argv) ||
    argv.length === 0 ||
    !argv.every((a) => typeof a === "string" && a !== "" && !a.includes("\0"))
  )
    return { failed: "the command is not a list of non-empty arguments" };
  let ran;
  try {
    ran = exec(argv, { cwd });
  } catch (error) {
    return error?.code === "ENOENT"
      ? { missingTool: argv[0] }
      : { failed: "the command could not be run" };
  }
  if (ran.error?.code === "ENOENT") return { missingTool: argv[0] };
  if (ran.error) return { failed: "the command could not be run" };
  if (!Number.isInteger(ran.status)) return { failed: "the command was stopped before it exited" };
  const all = `${ran.stdout ?? ""}${ran.stderr ?? ""}`;
  const output =
    all.length > OBSERVATION_TEXT_CAP
      ? `${all.slice(0, OBSERVATION_TEXT_CAP - OUTPUT_CUT_NOTE.length)}${OUTPUT_CUT_NOTE}`
      : all;
  return { observation: { command: argv.join(" "), exitCode: ran.status, output } };
}

/** The observation of a still: its working-folder path and the hash of its bytes. */
export function stillObservation(file, bytes) {
  return { file, sha256: createHash("sha256").update(bytes).digest("hex") };
}

const QA_AFTER_STILL = /^(?:(.*)\/)?s(\d+)(?:-([a-z]))?\.png$/;
const QA_BEFORE_STILL = /^(?:(.*)\/)?s(\d+)-before(?:-([a-z]))?\.png$/;

/**
 * Pair Manual QA's stills by its own file names: `s<n>.png` beside
 * `s<n>-before.png`, and `s<n>-<session>.png` beside `s<n>-before-<session>.png`.
 * A Storyboard, a failure still or a step still is no side of a pair.
 * @param {string[]} files evidence paths as the QA Report links them
 * @returns {{ pairs: {scenario: number, session: string | null, before: string, after: string}[], unpaired: string[] }}
 */
export function pairQaStills(files) {
  const befores = new Map();
  const afters = new Map();
  const unpaired = [];
  for (const file of [...new Set(files)]) {
    const b = QA_BEFORE_STILL.exec(file);
    const a = b ? null : QA_AFTER_STILL.exec(file);
    const m = b ?? a;
    if (!m || /-(?:fail|storyboard)\.png$/.test(file)) continue;
    const key = `${m[1] ?? ""}\0${m[2]}\0${m[3] ?? ""}`;
    (b ? befores : afters).set(key, { file, scenario: Number(m[2]), session: m[3] ?? null });
  }
  const pairs = [];
  for (const [key, after] of afters) {
    const before = befores.get(key);
    if (before)
      pairs.push({
        scenario: after.scenario,
        session: after.session,
        before: before.file,
        after: after.file,
      });
    else unpaired.push(after.file);
  }
  for (const [key, before] of befores) if (!afters.has(key)) unpaired.push(before.file);
  pairs.sort((x, y) => x.scenario - y.scenario || (x.session ?? "").localeCompare(y.session ?? ""));
  return { pairs, unpaired: unpaired.sort() };
}
