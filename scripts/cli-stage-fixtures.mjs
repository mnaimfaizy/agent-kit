// Shared fixtures for the `agent-kit stage` contract suites
// (scripts/cli-stage-*.test.mjs), over the Deep scan suites' fakes: git runs
// for real against a local fixture repository, and the runtime CLIs are fake
// shims behind the CLI's real process allowlist.

import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { main } from "../cli/src/cli.mjs";
import {
  copiedIn,
  COPY_OUT,
  fakeTimers,
  gvisorWith,
  makeRepo,
  NO_REGISTRIES,
  REAL_KEY,
  spawnAsyncFor,
  spawnFor,
  shimCalls,
  tmp,
} from "./cli-deep-scan-fixtures.mjs";
import { tarOf } from "../cli/src/deep-scan/tar.mjs";

export const OPENAI_KEY = "sk-proj-TEST-not-a-key-000000000000";
export const OAUTH_TOKEN = "sk-ant-oat01-TEST-not-a-token-000000";

/** An audit report the Stage accepts, as report-format.md lays one out. */
export const AUDIT_REPORT = [
  "## Security audit report",
  "",
  "- **Mode:** pr",
  "- **Scope:** the pull request",
  "- **Date:** 2026-11-29",
  "- **Max severity:** high",
  "- **Finding count:** 1",
  "",
  "### F1 — a finding",
  "",
  "- **Severity:** High",
  "",
].join("\n");

/** What the fake harness's raw event stream holds: never to be printed or read. */
export const TRANSCRIPT = '{"type":"result","result":"TRANSCRIPT-MARKER ::error::x"}\n\u0000ÿ\n';
export const ERROR_OUTPUT = "ERROR-OUTPUT-MARKER\n";

export const BRIEF = "# The audit brief the trusted step built\n\nBRIEF-MARKER\n";

const fileTar = (name, text) => tarOf([{ path: name, data: Buffer.from(text) }]).toString("base64");

/** The fake's key for the archive of what crosses from setup's container (ADR 0047). */
export const CARRY = "~exec tar -c -f - --exclude=workspace/.git";

/** What setup leaves to cross, as the setup container's `tar` writes it. */
export const carryTar = (
  entries = [
    { path: "workspace", dir: true },
    { path: "workspace/node_modules", dir: true },
    { path: "workspace/node_modules/dep.js", data: Buffer.from("SETUP-INSTALLED\n") },
  ],
) => tarOf(entries).toString("base64");

export const COPY_TRANSCRIPT = "~tar -c -f - -C /agent-kit/logs agent.log";
export const COPY_ERRORS = "~tar -c -f - -C /agent-kit/logs agent.err";

/** A gVisor host whose agent leaves `report` (null: none), its stream and its error output. */
export function stageHost({
  report = AUDIT_REPORT,
  resultName = "report.md",
  bundle,
  extra = {},
} = {}) {
  return gvisorWith({
    ...NO_REGISTRIES,
    [COPY_OUT.replace("report.md", resultName)]:
      report === null
        ? { status: 3, stderr: `no file at /agent-kit/out/${resultName}` }
        : { status: 0, base64: fileTar(resultName, report) },
    [COPY_TRANSCRIPT]: { status: 0, base64: fileTar("agent.log", TRANSCRIPT) },
    [COPY_ERRORS]: { status: 0, base64: fileTar("agent.err", ERROR_OUTPUT) },
    [CARRY]: { status: 0, base64: carryTar() },
    // The harness's user in the sandbox: not root, as the factory-mode Stage requires.
    "~id -u": { status: 0, stdout: "1000\n" },
    // The writing Stage's git bundle (null: none).
    ...(bundle === undefined
      ? {}
      : {
          [COPY_OUT.replace("report.md", "branch.bundle")]:
            bundle === null
              ? { status: 3, stderr: "no file at /agent-kit/out/branch.bundle" }
              : { status: 0, base64: fileTar("branch.bundle", bundle) },
        }),
    ...extra,
  });
}

/** The repository a Stage audits: some code, and the files given. */
export const auditRepo = (files = {}) =>
  makeRepo({ committed: { "src/app.js": "app code\n", ...files }, adopted: false });

/**
 * Run `agent-kit stage audit` (or `command`'s Stage) on `dir` (default: a Claude Code Proving run on
 * gVisor with an API key), writing into a new private folder.
 */
export async function runStage(
  dir,
  args = [],
  {
    host = stageHost(),
    env = { PATH: "/usr/bin", ANTHROPIC_API_KEY: REAL_KEY },
    signals = new EventEmitter(),
    onSpawn,
    modelApi = "http://127.0.0.1:9",
    timers = fakeTimers(),
    provingRun = true,
    brief = BRIEF,
    command = ["stage", "audit"],
    paths = true,
    bundle = false,
  } = {},
) {
  const outDir = mkdtempSync(join(tmp, "stage-"));
  const briefFile = join(outDir, "brief.md");
  writeFileSync(briefFile, brief);
  const result = join(outDir, "result.md");
  const bundleFile = join(outDir, "branch.bundle");
  const transcript = join(outDir, "transcript.log");
  const errorLog = join(outDir, "errors.log");
  const out = [];
  const err = [];
  const calls = [];
  const envs = [];
  const code = await main(
    [
      ...command,
      ...(paths
        ? [
            "--brief",
            briefFile,
            "--result",
            result,
            "--transcript",
            transcript,
            "--error-log",
            errorLog,
          ]
        : []),
      ...(bundle ? ["--bundle", bundleFile] : []),
      ...(provingRun ? ["--proving-run"] : []),
      ...args,
    ],
    {
      cwd: dir,
      stdout: (s) => out.push(s),
      stderr: (s) => err.push(s),
      spawn: spawnFor(host, calls, envs),
      spawnAsync: spawnAsyncFor(host, calls, onSpawn, envs),
      platform: host.platform,
      env,
      signals,
      modelApi,
      timers,
    },
  );
  const read = (file) => (existsSync(file) ? readFileSync(file) : null);
  const res = {
    code,
    out: out.join("\n"),
    err: err.join("\n"),
    text: [...out, ...err].join("\n"),
    calls,
    envs,
    shims: shimCalls(host),
    host,
    outDir,
    timers,
    result: read(result),
    bundle: read(bundleFile),
    transcript: read(transcript),
    errorLog: read(errorLog),
  };
  return res;
}

/** The files copied into the sandbox's workspace, as { path: text }. */
export function workspaceOf(res) {
  return Object.fromEntries(
    copiedIn(res)
      .filter((e) => e.name.startsWith("workspace/"))
      .map((e) => [e.name.slice("workspace/".length), e.data.toString("utf8")]),
  );
}
