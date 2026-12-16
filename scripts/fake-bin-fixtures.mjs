// Fake executables on PATH for integration suites that run a shell script.
// Each fake records its argv, then answers from rules or hands off to the real binary.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after } from "node:test";

/** The absolute path of `name` on `path` (the current PATH by default), or null. */
export function which(name, path = process.env.PATH ?? "") {
  for (const dir of path.split(delimiter)) {
    const candidate = join(dir, name);
    if (dir && existsSync(candidate)) return candidate;
  }
  return null;
}

const FAKE = `
const { appendFileSync, readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const [name, rulesFile, log, real] = process.argv.slice(2, 6);
const args = process.argv.slice(6);
appendFileSync(log, JSON.stringify([name, ...args]) + "\\n");
const rules = JSON.parse(readFileSync(rulesFile, "utf8"));
const joined = args.join(" ");
const rule = rules.find((r) => new RegExp(r.args).test(joined));
if (!rule) {
  if (real) {
    const r = spawnSync(real, args, { stdio: "inherit" });
    process.exit(r.status ?? 1);
  }
  process.stderr.write(name + ": unexpected call: " + joined + "\\n");
  process.exit(97);
}
if (rule.stdout) process.stdout.write(rule.stdout);
if (rule.stderr) process.stderr.write(rule.stderr);
process.exit(rule.status ?? 0);
`;

// Removed once the suite's file finishes, so a run leaves nothing under the temp directory.
const roots = [];
after(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/**
 * A scratch directory with a `bin` that holds fakes and links to real tools.
 * `bin.fake(name, rules, { passthrough })`: rules are `{ args, stdout, stderr, status }`,
 * matched in order against the space-joined argv with the regex `args`. An unmatched call
 * goes to the real binary when `passthrough` is set, and otherwise fails with status 97.
 * `bin.link(...names)` puts real tools on the PATH, for a PATH that leaves one out.
 */
export function fakeBinDir(prefix = "fake-bin-") {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  const dir = join(root, "bin");
  mkdirSync(dir);
  const log = join(root, "calls.jsonl");
  const driver = join(root, "fake.cjs");
  writeFileSync(log, "");
  writeFileSync(driver, FAKE);

  return {
    root,
    dir,
    fake(name, rules = [], { passthrough = false } = {}) {
      const rulesFile = join(root, `${name}.rules.json`);
      writeFileSync(rulesFile, JSON.stringify(rules));
      const real = passthrough ? which(name) : "";
      if (passthrough && !real) throw new Error(`${name} is not on PATH`);
      writeFileSync(
        join(dir, name),
        `#!/bin/sh\nexec "${process.execPath}" "${driver}" "${name}" "${rulesFile}" "${log}" "${real}" "$@"\n`,
        { mode: 0o755 },
      );
    },
    link(...names) {
      for (const name of names) {
        // A PATH can hold wrappers that look up the real tool on the PATH they were given,
        // which a reduced PATH no longer has, so the system directories come first.
        const real = which(name, ["/usr/bin", "/bin", process.env.PATH].join(delimiter));
        if (!real) throw new Error(`${name} is not on PATH`);
        if (!existsSync(join(dir, name))) symlinkSync(real, join(dir, name));
      }
    },
    /** Every recorded call as `[name, ...args]`, optionally only those of `name`. */
    calls(name) {
      const all = readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      return name ? all.filter(([n]) => n === name).map(([, ...args]) => args) : all;
    },
    /** PATH with the fakes first; `only` drops the rest of PATH, so only linked tools exist. */
    path({ only = false } = {}) {
      return only ? dir : `${dir}${delimiter}${process.env.PATH}`;
    },
  };
}

/** A git identity and no user or system config, so a suite runs the same on every machine. */
export function isolatedGitEnv(root) {
  const config = join(root, "gitconfig");
  writeFileSync(config, "");
  return {
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
}

// A suite started from a git hook inherits GIT_DIR and GIT_INDEX_FILE, which would
// point every git call at the outer repository.
const outsideGit = () =>
  Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));

/** Run the real git in `cwd` for a suite's setup, and return its trimmed stdout. */
export function realGit(cwd, env, ...args) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...outsideGit(), ...env } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** Run `script` with `args` in `cwd`, without a terminal. */
export function runScript(script, args, { cwd, env = {}, path }) {
  const r = spawnSync(script, args, {
    cwd,
    encoding: "utf8",
    env: { ...outsideGit(), ...env, PATH: path },
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** The `key: value` lines of the last `---` block in `text`, as an object. */
export function trailerOf(text) {
  const blocks = text.split(/^---$/m);
  const block = blocks.length >= 3 ? blocks[blocks.length - 2] : "";
  const fields = {};
  for (const line of block.split("\n")) {
    const m = /^([a-z-]+): (.*)$/.exec(line);
    if (m) (fields[m[1]] ??= []).push(m[2]);
  }
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.length === 1 ? v[0] : v]));
}

/**
 * Copy a Pattern guide runner to `dest` as a Consumer would adopt it: each `NAME=` line
 * named in `values` gets that value, single-quoted for the shell, and each `[from, to]`
 * in `edits` replaces text that must occur in the runner.
 */
export function adoptRunner(source, dest, values = {}, edits = []) {
  let text = readFileSync(source, "utf8");
  for (const [from, to] of edits) {
    if (!text.includes(from)) throw new Error(`${source} has no ${from}`);
    text = text.replaceAll(from, to);
  }
  for (const [name, value] of Object.entries(values)) {
    const line = new RegExp(`^${name}=.*$`, "m");
    if (!line.test(text)) throw new Error(`${source} has no ${name}= line`);
    text = text.replace(line, () => `${name}='${value.replaceAll("'", `'\\''`)}'`);
  }
  writeFileSync(dest, text, { mode: 0o755 });
  return dest;
}
