// What every run in the Launcher's sandbox shares, a Deep scan's and a CI
// Stage's alike (ADR 0024): the driver for the chosen runtime, the phase wall
// clocks and the interrupts that stop a step, the network cut and the model
// route with their checks from the host, and the teardown on every exit path.

import { randomBytes } from "node:crypto";
import { firstLine } from "../exec.mjs";
import { adapterFor } from "../harness/adapters.mjs";
import { callerKeyFor } from "./credential.mjs";
import { dockerDriver, LABEL, removeExpired } from "./docker-driver.mjs";
import { LimitReached, STOPPED_EXIT, stoppedStatus, TOKENS, WALL_CLOCK } from "./limits.mjs";
import { startModelProxy } from "./model-proxy.mjs";
import { sbxDriver } from "./sbx-driver.mjs";
import { ENDS_HERE, Interrupted, StepFailed } from "./steps.mjs";

/**
 * The run's clocks: a phase's wall clock, which stops only that phase's steps,
 * and `stop`, which a limit seen elsewhere calls.
 * @typedef {{
 *   begin: (name: string, minutes: number) => void,
 *   end: () => void,
 *   stop: (limit: string, detail: string) => void,
 *   stopped: () => { limit: string, detail: string } | null,
 *   signal: () => AbortSignal,
 *   reason: () => Error,
 * }} Clocks
 */

/**
 * Run `body` with the sandbox driver of `runtime` and the run's clocks, then
 * close the driver and tear the sandbox down, however the run ended. Returns
 * `body`'s exit code, or 1 when a step failed (or teardown could not finish),
 * 3 when a limit stopped the run before `body` could say, 130 or 143 when
 * interrupted by SIGINT or SIGTERM.
 *
 * @param {{
 *   runner: import("../exec.mjs").Runner,
 *   runtime: import("./runtime.mjs").Runtime,
 *   plan: import("../harness/claude-code.mjs").LaunchPlan,
 *   signals: { on: Function, off: Function },
 *   timers: { setTimeout: Function, clearTimeout: Function },
 *   out: (s: string) => void,
 *   err: (s: string) => void,
 *   lifetimeMinutes?: number,
 * }} opts  `plan`'s install layer goes on the sandbox's image. `lifetimeMinutes`
 *   is the run's setup and scan limits together: on Docker Engine, the
 *   sandbox's entrypoint exits that long (plus a margin) after it starts.
 * @param {(sandbox: { driver: import("./lifecycle.mjs").Driver, clocks: Clocks }) => Promise<number>} body
 * @returns {Promise<number>}
 */
export async function runInSandbox(
  { runner, runtime, plan, signals, timers, out, err, lifetimeMinutes },
  body,
) {
  const controller = new AbortController();
  const { signal } = controller;
  const handlers = Object.fromEntries(
    ["SIGINT", "SIGTERM"].map((sig) => [
      sig,
      () => {
        if (signal.aborted) return;
        err(`Interrupted (${sig}): stopping the current step and destroying the sandbox.`);
        controller.abort(sig);
      },
    ]),
  );
  for (const [sig, handler] of Object.entries(handlers)) signals.on(sig, handler);

  const interrupted = () => new Interrupted(String(signal.reason ?? "SIGINT"));

  // The phase clocks. A limit aborts only the phase's own controller, so the
  // steps after it (the copy-out, the teardown) still run.
  /** @type {{ controller: AbortController, timer: unknown } | null} */
  let phase = null;
  /** @type {{ limit: string, detail: string } | null} */
  let stopped = null;
  const stop = (limit, detail) => {
    if (stopped || signal.aborted) return;
    stopped = { limit, detail };
    err(`${stoppedStatus(stopped)} Stopping the current step.`);
    phase?.controller.abort(stopped);
  };
  /** @type {Clocks} */
  const clocks = {
    begin(name, minutes) {
      const controller = new AbortController();
      const timer = timers.setTimeout(
        () => stop(WALL_CLOCK, `the ${name} phase's ${minutes}-minute limit`),
        minutes * 60_000,
      );
      phase = { controller, timer };
      if (stopped) controller.abort(stopped);
    },
    end() {
      if (phase) timers.clearTimeout(phase.timer);
      phase = null;
    },
    stop,
    stopped: () => stopped,
    /** The signal a step stops on: an interrupt, or its phase's limit. */
    signal: () => (phase ? AbortSignal.any([signal, phase.controller.signal]) : signal),
    /** What a step stopped by `clocks.signal()` throws. */
    reason: () => (signal.aborted ? interrupted() : new LimitReached(stopped)),
  };

  /** @type {import("./docker-driver.mjs").Call} */
  const call = async (cmd, args, { stdin, cwd, maxOutput, env } = {}) => {
    const stepSignal = clocks.signal();
    if (stepSignal.aborted) throw clocks.reason();
    const r = await runner.start(cmd, args, { stdin, cwd, maxOutput, env, signal: stepSignal });
    if (r.aborted || stepSignal.aborted) throw clocks.reason();
    if (r.truncated) return r;
    // Ctrl+C in a terminal reaches the runtime's child too, and can end it
    // before the handler above runs: that is an interrupt, not a failure.
    if (r.signal === "SIGINT" || r.signal === "SIGTERM") throw new Interrupted(r.signal);
    return r;
  };
  const id = randomBytes(6).toString("hex");
  if (runtime.id !== "sbx") {
    const removed = removeExpired({ runner });
    if (removed.length) {
      out(`Removed ${removed.length} expired sandbox resources a killed run left behind.`);
    }
  }
  const driver =
    runtime.id === "sbx"
      ? sbxDriver({ id, call, plan })
      : dockerDriver({ runtime, id, call, plan, lifetimeMinutes });

  let code;
  let thrown = null;
  try {
    code = await body({ driver, clocks });
  } catch (e) {
    if (e instanceof LimitReached) {
      // A limit before the agent step: there is no report to deliver.
      out(`${stoppedStatus(e.stop)} No report came out: nothing was written, filed or posted.`);
      code = STOPPED_EXIT;
    } else if (e instanceof Interrupted) {
      code = e.signal === "SIGTERM" ? 143 : 130;
    } else if (e instanceof StepFailed) {
      err(e.lines.join("\n"));
      code = 1;
    } else {
      thrown = e;
    }
  }
  clocks.end();
  await driver.close();
  const tornDown = teardown(runner, driver.teardown(), out, err);
  driver.cleanup?.();
  for (const [sig, handler] of Object.entries(handlers)) signals.off(sig, handler);
  if (thrown) throw thrown;
  return (code === 0 || code === STOPPED_EXIT) && !tornDown ? 1 : code;
}

/** Cut the sandbox's network, and check from the host that it is cut. */
export async function cutNetwork(driver, out) {
  await driver.cutEgress();
  const left = await driver.egressLeft();
  if (left !== null) {
    throw new StepFailed([`FAILED  the network is not cut: ${left}.`, ENDS_HERE]);
  }
  out("Network: cut (checked from the host); the agent step has no network.");
}

/**
 * Open the model route: the key-injecting model proxy on this machine, the
 * sandbox's only way out, and the check from the host that nothing else is.
 * It makes the run's caller key: the sandboxed harness holds it, and the proxy
 * forwards only a request that carries it.
 * @param {{
 *   driver: import("./lifecycle.mjs").Driver,
 *   clocks: Clocks,
 *   harness: string,
 *   model?: string,
 *   credential: string,
 *   credentialKind: "api-key" | "subscription",
 *   maxTokens: number,
 *   modelApi?: string,
 * }} opts  `modelApi` is the proxy's upstream; only tests pass another. On
 *   opencode, `model` picks the provider, so the profile.
 * @returns the caller key, the route, and the proxy.
 */
export async function openModelRoute({
  driver,
  clocks,
  harness,
  model,
  credential,
  credentialKind,
  maxTokens,
  modelApi,
}) {
  const callerKey = callerKeyFor(credentialKind, harness, model);
  let proxy = null;
  const route = await driver.openModelRoute(async (bind) => {
    proxy = await startModelProxy({
      profile: adapterFor(harness)({ model }).modelRoute.profile,
      credential,
      kind: credentialKind,
      bind,
      callerKey,
      model: model ?? adapterFor(harness).defaultModel,
      maxTokens,
      onCap: () => clocks.stop(TOKENS, `the run's ${maxTokens}-token cap`),
      ...(modelApi !== undefined ? { upstream: modelApi } : {}),
    });
    return proxy;
  });
  const extra = await driver.egressLeft();
  if (extra !== null) {
    throw new StepFailed([`FAILED  more than the model route is open: ${extra}.`, ENDS_HERE]);
  }
  // Read when asked: the driver starts the proxy while it opens the route.
  return { callerKey, route, proxy };
}

/**
 * Run each teardown command, whatever happened before. Synchronous, so it
 * finishes even while an interrupt is pending.
 * @returns {boolean} whether nothing was left behind
 */
function teardown(runner, commands, out, err) {
  if (!commands.length) return true;
  const left = [];
  for (const { what, cmd, args } of commands) {
    const r = runner(cmd, args);
    if (r.status !== 0 && !/no such|not found/i.test(r.stderr)) {
      left.push(`${what}: ${firstLine(r.stderr) || `exit ${r.status}`}`);
    }
  }
  if (left.length) {
    err(
      [
        "TEARDOWN  could not remove:",
        ...left.map((l) => `  - ${l}`),
        `Remove them by hand; every Docker resource carries the label ${LABEL}, and every sandbox's name starts with agent-kit-deep-.`,
      ].join("\n"),
    );
    return false;
  }
  out(`Teardown: removed ${commands.map((c) => c.what).join(", ")}.`);
  return true;
}
