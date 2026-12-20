// `agent-kit factory dashboard [--repo o/r] [--port n] [--interval 2m] [--once]`: a read-only,
// local page for one repository, from the tracker alone (ADR 0044) and a read-only token.
//
// The token: `AGENT_KIT_DASHBOARD_TOKEN` (a fine-grained token with Issues, Pull requests,
// Commit statuses, Contents and Variables read, and Actions read for the Workflow engine's run
// links), else the user's own `gh` login. Never the engine's token: `GH_TOKEN` and
// `GITHUB_TOKEN` are blanked for every `gh` call, so a token exported for `factory run` is not
// used by accident. The token is given to `gh` through its environment only; it is never in a
// page, an event, a log line or an error (errors are scrubbed of it).

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { loadRecoveryRecords, readRecoveryFiles } from "../report/recovery-load.mjs";
import { ANALYTICS_DAYS, createAnalyticsReader } from "./analytics-panel.mjs";
import { renderPage } from "./page.mjs";
import { readModel } from "./read.mjs";
import { startDashboardServer } from "./server.mjs";

export const DEFAULT_INTERVAL_MS = 2 * 60_000;
export const MIN_INTERVAL_MS = 10_000;
export const DEFAULT_PORT = 7705;
export const ONCE_FILE = "factory-dashboard.html";
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const INTERVAL = /^([1-9][0-9]{0,3})([sm])$/;

/** `2m` is two minutes, `90s` ninety seconds; null when it is neither, or under ten seconds. */
export function parseInterval(value) {
  if (value === undefined) return DEFAULT_INTERVAL_MS;
  const m = INTERVAL.exec(String(value));
  if (!m) return null;
  const ms = Number(m[1]) * (m[2] === "m" ? 60_000 : 1000);
  return ms >= MIN_INTERVAL_MS ? ms : null;
}

/** `0` asks for any free port. */
export function parsePort(value) {
  if (value === undefined) return DEFAULT_PORT;
  if (!/^[0-9]{1,5}$/.test(String(value))) return null;
  const n = Number(value);
  return n <= 65535 ? n : null;
}

/**
 * The `gh` function the dashboard reads through: the dashboard's token, else the user's own login.
 * @param {(cmd: string, args: string[], opts?: object) => { status: number | null, stdout: string, stderr: string }} runner
 */
export function dashboardGh(runner, env) {
  const token = env.AGENT_KIT_DASHBOARD_TOKEN || "";
  const authEnv = {
    GH_TOKEN: token,
    GITHUB_TOKEN: "",
    GH_ENTERPRISE_TOKEN: "",
    GITHUB_ENTERPRISE_TOKEN: "",
  };
  return (args) => runner("gh", args, { env: authEnv });
}

/**
 * @param {{
 *   runner: Function, env: Record<string, string | undefined>, cwd?: string,
 *   repo?: string, port?: string, interval?: string, once?: boolean,
 *   recoveryRecords?: string, recoveryIdentity?: string,
 *   clock?: () => number, signal?: AbortSignal, tracker?: object, write?: (path: string, text: string) => void,
 *   out: (line: string) => void, err: (line: string) => void,
 * }} io
 * @returns {Promise<number>} 0 served until stopped, or wrote once; 1 the one read failed, or the port could not be bound; 2 usage
 */
export async function runFactoryDashboard({
  runner,
  env,
  cwd = process.cwd(),
  repo,
  port,
  interval,
  once = false,
  recoveryRecords,
  recoveryIdentity,
  clock = Date.now,
  signal,
  tracker,
  write = (path, text) => writeFileSync(path, text, { mode: 0o600 }),
  out,
  err,
}) {
  const intervalMs = parseInterval(interval);
  if (intervalMs === null) {
    err(
      `factory dashboard: --interval is a number of seconds or minutes of at least 10s, such as 2m or 90s, got ${JSON.stringify(interval)}`,
    );
    return 2;
  }
  const portNumber = parsePort(port);
  if (portNumber === null) {
    err(`factory dashboard: --port is a number from 0 to 65535, got ${JSON.stringify(port)}`);
    return 2;
  }
  const gh = dashboardGh(runner, env);
  let slug = repo ?? env.GITHUB_REPOSITORY;
  if (!slug) {
    const view = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
    if (view.status === 0) slug = view.stdout.trim();
  }
  if (!slug || !REPO.test(slug)) {
    err(`factory dashboard: no repository (pass --repo owner/name), got ${JSON.stringify(slug)}`);
    return 2;
  }
  const token = env.AGENT_KIT_DASHBOARD_TOKEN;
  const redact = (text) => (token ? String(text).split(token).join("[token]") : String(text));
  // One reader per run: it holds the report's cadence and its last good figures.
  const analytics = createAnalyticsReader();
  // The records are read again on every poll, so a copy a person refreshes shows up without a restart.
  let recovery;
  if (recoveryRecords !== undefined) {
    const first = readRecoveryFiles(recoveryRecords);
    if (first.refusal) {
      err(`factory dashboard: --recovery-records: ${first.refusal}`);
      return 2;
    }
    recovery = ({ now }) =>
      loadRecoveryRecords({ path: recoveryRecords, now, days: ANALYTICS_DAYS, recoveryIdentity });
  }
  const read = () =>
    readModel({ gh, repo: slug, env, clock, tracker, analytics, recovery, recoveryIdentity });

  if (once) {
    let model;
    try {
      model = read();
    } catch (error) {
      err(`factory dashboard: ${redact(error instanceof Error ? error.message : error)}`);
      return 1;
    }
    const file = join(cwd, ONCE_FILE);
    write(
      file,
      redact(renderPage({ state: { model, stale: false, error: null }, mode: "once", repo: slug })),
    );
    out(`wrote ${file}`);
    return 0;
  }

  let server;
  try {
    server = await startDashboardServer({
      read,
      intervalMs,
      repo: slug,
      port: portNumber,
      redact,
      log: (line) => err(`factory dashboard: ${line}`),
    });
  } catch (error) {
    const code = error?.code;
    err(
      code === "EADDRINUSE"
        ? `factory dashboard: port ${portNumber} is in use (pass --port 0 for a free one)`
        : code === "EACCES"
          ? `factory dashboard: no permission to listen on port ${portNumber} (pass --port 0 for a free one)`
          : `factory dashboard: ${redact(error instanceof Error ? error.message : error)}`,
    );
    return 1;
  }
  out(
    `Factory dashboard for ${slug}: ${server.url} (reads every ${intervalMs / 1000}s; Ctrl-C stops)`,
  );
  await new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const stop = () => resolve();
    if (signal) signal.addEventListener("abort", stop, { once: true });
    else {
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    }
  });
  await server.close();
  return 0;
}
