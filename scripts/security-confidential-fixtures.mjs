// Reads the confidential audit workflow and runs a step's script as GitHub
// does: taken out of the YAML as written, under `bash` with the runner's own
// options, with stand-ins first on PATH and the real git, jq and openssl
// behind them. Nothing here reaches a network.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import { TEMPLATES, render } from "./cli-resolver.mjs";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const WORKFLOW = ".github/workflows/security-confidential-reusable.yml";
export const AUDIT_WORKFLOW = ".github/workflows/security-audit-reusable.yml";
export const readFile = (path) => readFileSync(join(ROOT, path), "utf8");
export const parseWorkflow = (path = WORKFLOW) => parseYamlSubset(readFile(path));

/** The step of `job` named `name`, which must be there once. */
export function stepNamed(workflow, job, name) {
  const found = workflow.jobs[job].steps.filter((step) => step.name === name);
  assert.equal(found.length, 1, `${job} has one step named ${name}`);
  return found[0];
}

/**
 * The whole `run` of the step that holds the check region `region`, as the
 * reader gives it. The check after a use also says that it passed.
 */
export function checkRun(region) {
  const lines = [
    "set -euo pipefail",
    `# generated:cli-resolver:${region}`,
    render(TEMPLATES["release-check"], { mode: "pin" }).trim(),
    `# /generated:cli-resolver:${region}`,
    ...(region.endsWith("-after") ? ['echo "checked=true" >> "$GITHUB_OUTPUT"'] : []),
  ];
  return lines.join("\n          ");
}

const roots = [];
after(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A runner's folders: `temp` is RUNNER_TEMP, `work` the checkout, `bin` the stand-ins'. */
export function runner() {
  const root = mkdtempSync(join(tmpdir(), "security-confidential-"));
  roots.push(root);
  const at = Object.fromEntries(["temp", "work", "bin", "home"].map((n) => [n, join(root, n)]));
  for (const folder of Object.values(at)) mkdirSync(folder);
  return { root, ...at };
}

/** A repository in the runner's checkout, with `commit(files)` that gives each commit's id. */
export function repository(at) {
  const git = (...args) =>
    execFileSync(
      "git",
      ["-C", at.work, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
      {
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: at.home, GIT_CONFIG_NOSYSTEM: "1" },
      },
    ).trim();
  git("init", "-q", "-b", "trunk");
  const commit = (files) => {
    for (const [path, text] of Object.entries(files)) {
      const file = join(at.work, path);
      if (text === null) rmSync(file, { recursive: true });
      else {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, text);
      }
    }
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", "x");
    return git("rev-parse", "HEAD");
  };
  return { git, commit };
}

// The reader keeps a block's indentation, which GitHub takes off.
function dedent(run) {
  const lines = run.split("\n");
  const depth = Math.min(
    ...lines.filter((l) => l.trim() !== "").map((l) => l.length - l.trimStart().length),
  );
  return lines.map((l) => l.slice(depth)).join("\n");
}

/** Puts an executable bash stand-in `name` in the runner's `bin`. */
export function standIn(at, name, script) {
  const path = join(at.bin, name);
  writeFileSync(path, `#!/usr/bin/env bash\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}

/** The outputs a step wrote, the last value of a name counting; a line of another form throws. */
function outputsOf(text) {
  const outputs = {};
  for (const line of text.split("\n").slice(0, -1)) {
    const at = line.indexOf("=");
    assert.ok(at > 0 && /^[a-z0-9_]+$/.test(line.slice(0, at)), "each output is one line");
    outputs[line.slice(0, at)] = line.slice(at + 1);
  }
  return outputs;
}

/**
 * Runs the step's script in the runner `at`. `log` is what the runner's log
 * would show: stdout and stderr, without the mask commands, which the runner
 * takes and does not print, and whose values are in `masked`.
 */
export function runStep(at, step, env = {}, { path = process.env.PATH } = {}) {
  assert.equal(step.shell, "bash");
  const script = join(at.root, "step.sh");
  const output = join(at.root, "output");
  writeFileSync(script, dedent(step.run));
  writeFileSync(output, "");
  const run = spawnSync("bash", ["--noprofile", "--norc", "-e", "-o", "pipefail", script], {
    cwd: at.work,
    env: {
      PATH: `${at.bin}:${path}`,
      HOME: at.home,
      RUNNER_TEMP: at.temp,
      GITHUB_WORKSPACE: at.work,
      GITHUB_OUTPUT: output,
      GITHUB_ACTIONS: "true",
      ...env,
    },
    encoding: "utf8",
    timeout: 60_000,
  });
  const masked = [];
  const lines = `${run.stdout}${run.stderr}`.split("\n").filter((line) => {
    const mask = /^::add-mask::(.*)$/.exec(line);
    if (mask) masked.push(mask[1]);
    return !mask;
  });
  const written = readFileSync(output, "utf8");
  return { code: run.status, log: lines.join("\n"), masked, written, outputs: outputsOf(written) };
}

/** What a stand-in kept in `file`, or null when it was never called. */
export const kept = (file) => (existsSync(file) ? readFileSync(file, "utf8") : null);

/** Whether `text` holds one of `values`, so that a failing assertion shows none of them. */
export const holdsAny = (text, values) => values.some((v) => v !== "" && text.includes(v));
