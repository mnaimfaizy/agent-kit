// `agent-kit factory run [--once] [--drain <dur>]`: the Orchestrate engine host (ADR 0039,
// docs/factory/engine.md). A foreground process for one repository, on the developer's
// own machine. It holds the PAT and the model keys in memory only, takes the local
// lockfile and the Engine lease, cleans up what a crashed run left (labelled sandboxes,
// its own open Claims released `engine-restart`), then polls: every sweep it renews the
// lease and runs the shared sweep over a tracker on the PAT and the local engine.
//
// Stopping: the first SIGINT/SIGTERM (Ctrl-C, or `factory stop` on this machine) drains:
// no more sweeps, running Stages finish for up to `--drain`, the rest are cancelled and
// their Claims released `stopped` (no Attempt), their tasks moved back. The second stops
// at once: every Stage cancelled and its sandbox torn down, nothing written to the
// tracker; the Claims expire or are released `engine-restart` by the next start.
//
// Exit codes: 0 drained or swept (`--once`), 1 refused (token, lease, lock) or the
// lease was lost, 2 not runnable (usage, missing secrets), 130 stopped at once.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";

import { startedByTool, watchStarter } from "../../host-starter.mjs";
import { createLocalEngine, LOCAL_ENGINE_NAME } from "../engine/local-engine.mjs";
import { readHostRun } from "../security/host-run.mjs";
import { acquireLease, leaseMs, releaseLease, renewLease } from "../engine/lease.mjs";
import { acquireLock, stateDirOf } from "../engine/lockfile.mjs";
import { createGithubTracker } from "../tracker/github.mjs";
import { runFromEnvironment } from "../sweep/run.mjs";
import { claimsOf } from "../sweep/sweep-core.mjs";
import { createS3 } from "./s3.mjs";
import { runMergeRecord, runMergeRun } from "../merge/command.mjs";
import { createKeepAwake } from "./awake.mjs";
import { createConfidential, HOST_SETTING, readHostSettings } from "./confidential-handover.mjs";
import { present, runFolder } from "./confidential-record.mjs";
import { createGh, gitPushEnv } from "./gh.mjs";
import { createLauncher } from "./launch.mjs";
import { createPipelines } from "./pipelines.mjs";
import { moveBack, noteStoppedRun, releaseOwnClaims, removeSandboxes } from "./restart.mjs";
import { describeStageGaps, stageStartupGaps, readSecrets, readSinks } from "./secrets.mjs";
import { createTeardown } from "./teardown.mjs";
import { checkToken } from "./token.mjs";
import { createCheckouts } from "./worktree.mjs";
import { resolveTreeLinks } from "./tree-links.mjs";

export const DEFAULT_POLL_MS = 60_000;
export const MIN_POLL_MS = 30_000;
export const DEFAULT_DRAIN_MS = 10 * 60_000;
export const PREVIEW = "preview";
export const TEARDOWN_FETCH_MS = 20_000;

// The repair Stage's own variables must pass too: the filter is the only way they reach it.
export const STAGE_SETTING =
  /^AGENT_KIT_(?:(?:PLAN|REVIEW|QA|SECURITY(?:_AUDIT)?|BUILD|RESOLVE|FACTORY_CI_REPAIR|CI_RECOVERY)_)?(?:HARNESS|MODEL|EFFORT)$|^AGENT_KIT_FACTORY_SECURITY_HARNESS$/;
const SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/** `90s`, `10m`, `2h` or a bare number of seconds, in milliseconds; null when it is not one. */
export function parseDuration(text) {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/.exec(String(text ?? "").trim());
  if (!match) return null;
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[match[2] ?? "s"];
  return Math.round(Number(match[1]) * unit);
}

const realSleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

const alivePid = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
};

/**
 * What the sweep's security evidence reads of this computer. The settings hash a
 * program, so they are read only when the reader is really called.
 * @param {{ engine: { running: () => Array<{ claim: string }> }, stateDir: string,
 *   env: Record<string, string | undefined>,
 *   accounts?: import("./confidential-handover.mjs").Accounts }} deps
 */
export function evidenceHostOf({ engine, stateDir, env, accounts }) {
  return {
    read: (given) => readHostRun(given, accounts),
    recorded: (claim) => hasRunRecord(stateDir, claim),
    running: (claim) => engine.running().some((run) => run.claim === claim),
    stateDir,
    get settings() {
      const { settings } = readHostSettings(env, accounts);
      if (!settings) throw new Error("the host's settings are not valid");
      return settings;
    },
  };
}

/**
 * Whether the engine has a Host run record for a Claim. One that cannot be read
 * counts as one, and a Claim that names no folder has none.
 */
function hasRunRecord(stateDir, claim) {
  let folder;
  try {
    folder = runFolder(stateDir, claim);
  } catch {
    return false;
  }
  try {
    return present(folder);
  } catch {
    return true;
  }
}

/**
 * @param {{
 *   runner: Function,
 *   env: Record<string, string | undefined>,
 *   repo?: string,
 *   once?: boolean,
 *   uploadRaw?: boolean,
 *   fetch?: Function,
 *   drainMs?: number,
 *   pollMs?: number,
 *   cwd?: string,
 *   clock?: () => number,
 *   sleep?: (ms: number, signal?: AbortSignal) => Promise<void>,
 *   signals?: { on: Function, off: Function },
 *   host?: string,
 *   pid?: number,
 *   platform?: string,
 *   home?: string,
 *   fs?: object,
 *   alive?: (pid: number) => boolean,
 *   uuid?: () => string,
 *   nonce?: (issue: number, attempt: number) => string,
 *   launch?: (opts: object) => Promise<number | object>,
 *   accounts?: import("./confidential-handover.mjs").Accounts,
 *   out: (line: string) => void,
 *   err: (line: string) => void,
 * }} io  Everything past `runner`, `env`, the options and `out`/`err` is a seam for tests.
 * @returns {Promise<number>}
 */
export async function runFactoryRun(params) {
  // A host that is set up for confidential audits reads no secret before its package is checked.
  if (params.env[HOST_SETTING] !== undefined && !startedByTool(params.env)) {
    params.err(
      `factory run: refused: ${HOST_SETTING} is set, and the host's package tool did not start this engine`,
    );
    return 1;
  }
  // The signal handlers go in first, so a Ctrl-C while the engine starts up is taken as a
  // drain too (the loop never begins, and the lease and lockfile are let go), not as the
  // default kill that would leave them behind.
  const ctl = {
    stops: 0,
    nap: new AbortController(),
    stopping: new AbortController(),
    engine: null,
    first: null,
    onFirst: () => {},
    checkFailed: false,
    onFailedCheck: () => {},
  };
  ctl.first = new Promise((resolve) => {
    ctl.onFirst = resolve;
  });
  const signals = params.signals ?? process;
  const onSignal = () => {
    ctl.stops += 1;
    if (ctl.stops === 1) {
      params.out(
        "factory run: draining: no new Claims; running Stages finish up to the drain time (Ctrl-C again stops at once)",
      );
      ctl.onFirst();
    } else params.out("factory run: stopping at once");
    if (ctl.stops >= 2) ctl.engine?.cancelAll();
    ctl.stopping.abort();
    ctl.nap.abort();
  };
  // No signal, so the next one is still the first. `stopping` stays as it is: it
  // would cut off a clean-up that runs beside the Stage whose check failed.
  ctl.onFailedCheck = () => {
    if (ctl.checkFailed) return;
    ctl.checkFailed = true;
    params.err(
      "factory run: a package check failed: draining: no new Claims; running Stages finish up to the drain time, and the engine exits",
    );
    ctl.onFirst();
    ctl.nap.abort();
  };
  signals.on("SIGINT", onSignal);
  signals.on("SIGTERM", onSignal);
  // A starter that is gone drains once. It never adds the second stop.
  const unwatch = watchStarter(params.env, () => {
    if (ctl.stops === 0) onSignal();
  });
  try {
    return await runEngine(params, ctl);
  } finally {
    unwatch();
    signals.off("SIGINT", onSignal);
    signals.off("SIGTERM", onSignal);
  }
}

async function runEngine(
  {
    runner,
    env,
    repo,
    once = false,
    uploadRaw = false,
    fetch = globalThis.fetch,
    drainMs = DEFAULT_DRAIN_MS,
    pollMs = DEFAULT_POLL_MS,
    cwd = process.cwd(),
    clock = Date.now,
    sleep = realSleep,
    host = hostname(),
    pid = process.pid,
    platform = process.platform,
    home = homedir(),
    fs = {
      mkdirSync,
      writeFileSync,
      readFileSync,
      rmSync,
      existsSync,
      readdirSync,
      statSync,
      chmodSync,
    },
    alive = alivePid,
    uuid = () => globalThis.crypto.randomUUID(),
    nonce,
    launch,
    pipelines,
    accounts,
    out,
    err,
  },
  ctl,
) {
  out(
    `Orchestrate engine (${PREVIEW}): not yet proven on a second Consumer (docs/factory/engine.md).`,
  );
  if (!Number.isFinite(pollMs) || pollMs < MIN_POLL_MS) {
    err(`factory run: the poll interval is at least ${MIN_POLL_MS / 1000} seconds`);
    return 2;
  }
  if (!Number.isFinite(drainMs) || drainMs < 0) {
    err("factory run: --drain is a duration such as 90s or 10m");
    return 2;
  }

  // Secrets: read once, kept in memory, never written anywhere.
  const secrets = readSecrets({ env, runner });
  if (secrets.refused) {
    err(`factory run: refused: ${secrets.refused}`);
    return 2;
  }
  // The Launcher's environment: the model keys and the harness settings, nothing else.
  const stageEnv = {
    ...secrets.modelEnv,
    ...Object.fromEntries(Object.entries(env).filter(([k, v]) => STAGE_SETTING.test(k) && v)),
    ...(env.PATH ? { PATH: env.PATH } : {}),
    ...(env.HOME ? { HOME: env.HOME } : {}),
  };
  // Each Stage the engine runs an agent in (plan, build, review, security, resolve) has its harness
  // resolved the way that Stage resolves it, and its model key checked, before the lock, the
  // lease and the first Claim (#681): a Stage set to a harness whose key is not held is named
  // here, not when it is reached. Names only: no value is ever printed.
  const gaps = stageStartupGaps(stageEnv);
  if (gaps.length) {
    err(`factory run: refused: ${describeStageGaps(gaps)}`);
    return 2;
  }
  // The Sinks' settings and keys: read once, held in these closures only.
  const sinks = readSinks({ env, runner, uploadRaw });
  if (sinks.refused) {
    err(`factory run: refused: ${sinks.refused}`);
    return 2;
  }
  const gh = createGh({ runner, token: secrets.token });
  let slug = repo ?? env.GITHUB_REPOSITORY;
  if (!slug) {
    const view = gh(["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
    if (view.status === 0) slug = view.stdout.trim();
  }
  if (!slug || !SLUG.test(slug)) {
    err(
      `factory run: no repository (pass --repo owner/name or run it in a clone), got ${JSON.stringify(slug)}`,
    );
    return 2;
  }
  const token = checkToken({ gh, repo: slug, token: secrets.token });
  if (token.refused) {
    err(`factory run: refused: ${token.refused}`);
    return 1;
  }
  if (token.notice) out(`notice: ${token.notice}`);
  const identity = token.login;

  // One engine per repository: the local lockfile, then the lease on the tracker.
  const stateDir = stateDirOf(home, slug);
  const lock = acquireLock({ dir: stateDir, fs, pid, host, alive, now: clock });
  if (lock.refused) {
    err(
      `factory run: refused: another engine runs ${slug} on ${lock.refused.host} (process ${lock.refused.pid}); lock ${join(stateDir, "engine.lock")}`,
    );
    return 1;
  }
  const tracker = createGithubTracker({ gh, repo: slug });
  const id = uuid();
  const leaseDeps = { tracker, identity, id, host, now: clock, pollMs };
  let lease;
  try {
    lease = acquireLease(leaseDeps);
  } catch (error) {
    lock.release();
    err(`factory run: the Engine lease could not be taken: ${error.message}`);
    return 1;
  }
  if (lease.missing) {
    lock.release();
    err(`factory run: ${slug} has no Factory control issue: run agent-kit factory setup first`);
    return 1;
  }
  if (lease.refused) {
    lock.release();
    err(
      `factory run: refused: a live Engine lease is held by ${lease.refused.host} until ${lease.refused.expires}; one engine runs a repository`,
    );
    return 1;
  }

  const log = (line) => out(line);
  const awake = createKeepAwake({ runner, platform, log });
  const realLaunch =
    launch ?? createLauncher({ runner, env: stageEnv, cwd, stateDir, hostEnv: env, platform, log });
  const stagePipelines = pipelines ?? createPipelines({}, { factory: realLaunch.factory === true });
  const runsDir = join(stateDir, "runs");
  // A teardown never waits on the network for ever, so a stop at once still ends.
  const boundedFetch = (url, init = {}) =>
    fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(TEARDOWN_FETCH_MS) });
  const s3 = sinks.raw
    ? createS3({
        endpoint: sinks.raw.endpoint,
        bucket: sinks.raw.bucket,
        region: sinks.raw.region,
        accessKeyId: sinks.raw.accessKeyId,
        secretAccessKey: sinks.raw.secretAccessKey,
        fetch: boundedFetch,
        now: () => new Date(clock()),
      })
    : null;
  const teardown = createTeardown({
    fs,
    runsDir,
    slug,
    identity,
    sink: sinks.records,
    s3,
    uploadRaw,
    fetch: boundedFetch,
    now: clock,
    log,
  });
  // A cancel is an `expiry` when the run's Claim has run out, else a plain `cancel`.
  const classifyCancel = ({ claim }) => {
    for (const issue of tracker.readState().issues ?? [])
      for (const c of claimsOf(issue, { name: LOCAL_ENGINE_NAME, identity }))
        if (c.claim === claim) return Date.parse(c.expires) <= clock() ? "expiry" : "cancel";
    return "cancel";
  };
  const bundleEnv = { GITHUB_REPOSITORY: slug, AGENT_KIT_FACTORY_IDENTITY: identity };
  /** Fetches the default branch's remote head anew. It throws when it cannot. */
  const fetchTrusted = () => {
    // The read that names the branch also gives the repository's id, for the audit's eligibility.
    const { defaultBranch: branch, id: repositoryId } = tracker.repository();
    if (!branch) throw new Error("the repository's default branch could not be resolved");
    // The repository is the tracker's, by URL, never the checkout's `origin` (a fork, or none).
    // The token rides in the child's environment (`GIT_CONFIG_*`), never in the repository's
    // config. The fetch adds objects and moves no ref but FETCH_HEAD (`--refmap=` turns off the
    // remote-tracking update), and never touches the checkout, the index or the working tree.
    const fetched = runner(
      "git",
      [
        "fetch",
        "--no-tags",
        "--quiet",
        "--refmap=",
        `https://github.com/${slug}.git`,
        `refs/heads/${branch}`,
      ],
      { cwd, env: gitPushEnv(secrets.token) },
    );
    if (fetched.status !== 0) {
      throw new Error(
        `could not fetch the default branch ${branch}: ${String(fetched.stderr || "git fetch failed").trim()}`,
      );
    }
    const sha = runner("git", ["rev-parse", "--verify", "FETCH_HEAD^{commit}"], { cwd });
    const commit = String(sha.stdout ?? "").trim();
    if (sha.status !== 0 || !commit) {
      throw new Error(`could not resolve the fetched default branch ${branch}`);
    }
    return { branch, commit, repositoryId };
  };
  const confidential = createConfidential({
    runner,
    env,
    stateDir,
    cwd,
    fetchCommit: () => fetchTrusted().commit,
    isRunning: (claim) => engine.running().some((run) => run.claim === claim),
    now: clock,
    log,
    onFailedCheck: ctl.onFailedCheck,
    ...(accounts ? { accounts } : {}),
  });
  const engine = createLocalEngine({
    identity,
    pipelines: stagePipelines,
    context: () => {
      // One Stage run, one fetched commit: the first trusted read fetches the default branch's
      // remote head, the rest reuse it. A fetch that fails throws before the Launcher is called.
      let trustedCommit;
      const trustedRoot = () => {
        trustedCommit ??= fetchTrusted();
        return trustedCommit;
      };
      return {
        repo: slug,
        identity,
        gh,
        tracker,
        env: stageEnv,
        launch: realLaunch,
        confidential,
        git: (args, opts = {}) =>
          runner("git", args, { cwd, ...(opts.push ? { env: gitPushEnv(secrets.token) } : {}) }),
        // A detached worktree at one commit, for a Stage that judges a pull request's code.
        checkout: createCheckouts({
          runner,
          cwd,
          tmpDir: stateDir,
          fetchUrl: `https://github.com/${slug}.git`,
          fetchEnv: gitPushEnv(secrets.token),
          fs,
        }),
        tmpDir: stateDir,
        now: clock,
        sleep,
        runDir: (name) => join(runsDir, String(name).replace(/[^A-Za-z0-9._-]/g, "_")),
        trustedCommit: () => trustedRoot().commit,
        repositoryId: () => trustedRoot().repositoryId,
        readTrusted: (path) => {
          const { branch, commit } = trustedRoot();
          let shown = runner("git", ["show", `${commit}:${path}`], { cwd });
          if (shown.status !== 0) {
            // A path through a link in the tree (Agent-kit's own `.claude/skills`, ADR 0049).
            const real = resolveTreeLinks((args) => runner("git", args, { cwd }), commit, path);
            if (real !== null && real !== path) {
              shown = runner("git", ["show", `${commit}:${real}`], { cwd });
            }
          }
          if (shown.status !== 0) {
            throw new Error(
              `${path} is not on the default branch (${branch}): run init --factory --engine orchestrate and merge it`,
            );
          }
          return shown.stdout;
        },
        writeFile: (path, text, { mode = 0o600 } = {}) => {
          fs.rmSync?.(path, { force: true });
          fs.writeFileSync(path, text, { mode });
        },
        // A Kit script from the default branch, run as a child of this process with the engine's
        // token in the child's environment only (never an argument, a file or a log): the review's
        // publish (`review-threads.mjs`), which shares its code with the Workflow engine's.
        runScript: (file, args, extraEnv = {}) =>
          runner(process.execPath, [file, ...args], {
            cwd,
            env: { GH_TOKEN: secrets.token, GH_PROMPT_DISABLED: "1", ...extraEnv },
          }),
        runId: () => clock(),
        log,
      };
    },
    merge: ({ issue, pull, head, method }) => {
      const args = [
        "--repo",
        slug,
        "--pull",
        String(pull),
        "--head",
        head,
        "--method",
        method,
        "--issue",
        String(issue),
      ];
      const lines = [];
      const io = { gh, env: bundleEnv, args, out: log, err: (l) => lines.push(l) };
      if (runMergeRun(io) !== 0) throw new Error(lines.join(" ").slice(0, 300) || "merge refused");
      // The record needs a merge made by an App; a PAT's merge is a user's, and is not recorded.
      runMergeRecord({ ...io, err: log });
    },
    onRunsChanged: (running) => awake.update(running),
    onTeardown: teardown.teardown,
    classifyCancel,
    log,
  });
  ctl.engine = engine;
  const evidenceHost = evidenceHostOf({ engine, stateDir, env, accounts });
  const claimEngine = { name: LOCAL_ENGINE_NAME, identity };

  const letGo = () => {
    awake.release();
    try {
      releaseLease({ ...leaseDeps, commentId: lease.commentId });
    } catch (error) {
      err(
        `factory run: the Engine lease could not be let go (it expires in ${(5 * pollMs) / 1000}s): ${error.message}`,
      );
    }
    lock.release();
  };
  let lastRenewed = clock();
  /** Asked once, after a failed check: without the lease no Claim is released. */
  const stillHeld = () => {
    try {
      return !renewLease({ ...leaseDeps, commentId: lease.commentId }).lost;
    } catch {
      return false;
    }
  };
  /** Whether the lease has gone unrenewed for so long that the next poll could find it lapsed. */
  const nearLapse = () => clock() - lastRenewed >= leaseMs(pollMs) - pollMs;
  /**
   * Finishes what confidential audits left, and renews the lease meanwhile: its commands can
   * take longer than a lease. The first stop or a lost lease ends it. Returns why the engine
   * must stop, or null.
   */
  const finishLeft = async (call) => {
    if (ctl.stops > 0 || !confidential.hasWork()) return null;
    const ending = new AbortController();
    const done = new AbortController();
    const end = () => ending.abort();
    ctl.stopping.signal.addEventListener("abort", end, { once: true });
    let lost = null;
    const keeping = (async () => {
      while (!done.signal.aborted) {
        await sleep(pollMs, done.signal);
        await new Promise((resolve) => setImmediate(resolve));
        if (done.signal.aborted) return;
        try {
          const renewed = renewLease({ ...leaseDeps, commentId: lease.commentId });
          if (renewed.lost) lost = `is now held by ${renewed.lost.host}`;
          else lastRenewed = clock();
        } catch (error) {
          err(`factory run: the Engine lease could not be renewed: ${error.message}`);
          if (nearLapse()) lost = "is about to lapse";
        }
        if (lost !== null) {
          end();
          return;
        }
      }
    })();
    await call(ending.signal);
    ctl.stopping.signal.removeEventListener("abort", end);
    done.abort();
    await keeping;
    return lost;
  };

  const leftAtStart = confidential.hasWork();
  // Before the general clean-up, which removes a container without its volumes.
  const lostAtStart = await finishLeft(confidential.atStart);
  if (lostAtStart !== null || ctl.stops >= 2) {
    if (lostAtStart !== null) err(`factory run: the Engine lease ${lostAtStart}: stopping`);
    letGo();
    return lostAtStart !== null ? 1 : 130;
  }

  // Start-up clean-up: sandboxes a dead run left, and its own open Claims.
  removeSandboxes({ runner, log, keep: confidential.openSandboxes() });
  const hasRecord = (claim) => hasRunRecord(stateDir, claim);
  const left = releaseOwnClaims({
    tracker,
    engine: claimEngine,
    reason: "engine-restart",
    hasRecord,
    noteRestart: true,
    log,
  });
  for (const r of left) {
    log(
      r.left
        ? `restart: ${r.stage} Claim ${r.claim} on #${r.issue} is left to the sweep`
        : `restart: released ${r.stage} Claim ${r.claim} on #${r.issue} (engine-restart)`,
    );
  }
  // Its run folders are collected too, and each Stage's record written as `no-result`.
  await teardown.restart({ left });

  out(
    `factory run: ${slug} as ${identity} on ${host}; polling every ${pollMs / 1000}s${once ? " (once)" : ""}; raw upload ${uploadRaw ? "on" : "off"}`,
  );
  if (sinks.notice) out(`notice: ${sinks.notice}`);

  let exit = 0;
  let isLeaseLost = false;
  const killSwitch = () => {
    if (env.AGENT_KIT_FACTORY_ENABLED !== undefined) return env.AGENT_KIT_FACTORY_ENABLED;
    const variable = gh([
      "api",
      `repos/${slug}/actions/variables/AGENT_KIT_FACTORY_ENABLED`,
      "--jq",
      ".value",
    ]);
    return variable.status === 0 ? variable.stdout.replace(/\n$/, "") : undefined;
  };
  try {
    // Finishing old audits can take most of a lease, so then its age counts from its last renewal.
    if (!leftAtStart) lastRenewed = clock();
    while (ctl.stops === 0 && !ctl.checkFailed) {
      try {
        let renewed;
        try {
          renewed = renewLease({ ...leaseDeps, commentId: lease.commentId });
          lastRenewed = clock();
        } catch (error) {
          // No claiming without a lease: skip this sweep, and stop before the lease can lapse.
          err(`factory run: the Engine lease could not be renewed: ${error.message}`);
          if (nearLapse()) {
            err("factory run: the Engine lease is about to lapse: stopping");
            isLeaseLost = true;
            exit = 1;
            break;
          }
          if (once) break;
          ctl.nap = new AbortController();
          await sleep(pollMs, ctl.nap.signal);
          continue;
        }
        if (renewed.lost) {
          err(`factory run: the Engine lease is now held by ${renewed.lost.host}: stopping`);
          isLeaseLost = true;
          exit = 1;
          break;
        }
        const lost = await finishLeft(confidential.atSweep);
        if (lost !== null) {
          err(`factory run: the Engine lease ${lost}: stopping`);
          isLeaseLost = true;
          exit = 1;
          break;
        }
        if (ctl.stops > 0 || ctl.checkFailed) break;
        runFromEnvironment({
          gh,
          env: {
            AGENT_KIT_FACTORY_ENABLED: killSwitch(),
            AGENT_KIT_FACTORY_IDENTITY: identity,
          },
          repo: slug,
          identity,
          clock,
          ...(nonce ? { nonce } : {}),
          tracker,
          engine,
          host: evidenceHost,
          out,
          err,
        });
      } catch (error) {
        err(`factory run: a sweep failed: ${error instanceof Error ? error.message : error}`);
      }
      if (once) {
        // Wait for the Stages it started; a Ctrl-C meanwhile drains them as it does anywhere.
        await Promise.race([engine.idle(), ctl.first]);
        break;
      }
      ctl.nap = new AbortController();
      await sleep(pollMs, ctl.nap.signal);
    }
    if (ctl.stops >= 1 || ctl.checkFailed) {
      // Drain: Stages finish up to `--drain`; the second signal cancels them at once.
      if (ctl.stops < 2) {
        // The drain can outlast the lease (10 minutes against 5 sweeps): keep renewing it.
        const keepAlive = new AbortController();
        const keeping = (async () => {
          while (!keepAlive.signal.aborted) {
            await sleep(pollMs, keepAlive.signal);
            await new Promise((resolve) => setImmediate(resolve));
            if (keepAlive.signal.aborted) break;
            // After a failed check a lost lease is not taken up again.
            if (ctl.checkFailed && isLeaseLost) break;
            try {
              const renewed = renewLease({ ...leaseDeps, commentId: lease.commentId });
              if (renewed.lost) isLeaseLost = true;
            } catch (error) {
              err(`factory run: the Engine lease could not be renewed: ${error.message}`);
            }
          }
        })();
        await engine.drain({
          timeoutMs: drainMs,
          wait: (ms, signal) => sleep(ms, signal),
          // Only here: the second signal writes nothing to the tracker.
          beforeCancel: (run) => {
            if (ctl.stops >= 2) return;
            noteStoppedRun({
              tracker,
              engine: claimEngine,
              run,
              // A lost lease is not taken up again just to write a note.
              stillHeld: () => !isLeaseLost && stillHeld(),
              hasRecord,
              log,
            });
          },
        });
        keepAlive.abort();
        await keeping;
      } else {
        await engine.idle();
      }
      // Another engine may hold the Claims of an engine that has lost its lease.
      const kept = ctl.stops < 2 && ctl.checkFailed && (isLeaseLost || !stillHeld());
      if (kept) {
        err("factory run: the Engine lease is lost or cannot be read: no Claim is released");
      }
      if (ctl.stops < 2 && !kept) {
        // Claims of runs the drain cut short: released `stopped`, no Attempt, tasks moved back.
        const cut = releaseOwnClaims({
          tracker,
          engine: claimEngine,
          reason: "stopped",
          only: (c) => !engine.finished.has(c.claim),
          hasRecord,
          log,
        });
        moveBack({ tracker, released: cut.filter((r) => !r.left), log });
        for (const r of cut) {
          log(
            r.left
              ? `drain: ${r.stage} Claim ${r.claim} on #${r.issue} is left to the sweep`
              : `drain: released ${r.stage} Claim ${r.claim} on #${r.issue} (stopped)`,
          );
        }
      }
      if (ctl.checkFailed) exit = 1;
      if (ctl.stops >= 2) exit = 130;
    }
  } finally {
    letGo();
  }
  out("factory run: stopped");
  return exit;
}
