// The process that runs one confidential audit for the Orchestrate engine.
// `exec.mjs` starts it, and no other module may import it. It prints nothing: it
// sends the name of a line, never a text, and each fact of its run, and goes on
// only when the engine has stored the fact. When the engine is gone it stops as
// on a SIGTERM, so that its sandbox is removed all the same.

import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

import { runnerFor } from "../../exec.mjs";
import { runStage } from "../../stage.mjs";
import { CHILD_LINES } from "./confidential-audit.mjs";

const NAMES = new Map(Object.entries(CHILD_LINES).map(([name, text]) => [text, name]));
const STOPPED_EXIT = 143;

/**
 * The signals that the Launcher listens to. A stop that comes before it listens
 * waits for its first listener. `uncaughtException` is the process's own.
 */
function stopSignals(host) {
  const stops = new EventEmitter();
  let waiting = false;
  return {
    stop() {
      if (!stops.emit("SIGTERM")) waiting = true;
    },
    on(name, handler) {
      if (name === "uncaughtException") {
        host.on(name, handler);
        return;
      }
      stops.on(name, handler);
      if (name !== "SIGTERM" || !waiting) return;
      waiting = false;
      handler();
    },
    off(name, handler) {
      (name === "uncaughtException" ? host : stops).off(name, handler);
    },
  };
}

/**
 * Waits on `host` for the options, runs the audit and ends the process.
 * @param {NodeJS.Process} host
 * @param {object} [seams] `runStage` options that only the suites' own child passes
 */
export function confidentialChild(host, seams = {}) {
  const signals = stopSignals(host);
  /** The facts that wait for their answer, by number, and those whose wait a stop ended. */
  const waits = new Map();
  const given = new Set();
  let last = 0;
  let begun = false;
  let admitted = false;
  /** The last message, once it is on its way: an exit before that would lose it. */
  let sent = Promise.resolve();

  const stop = () => {
    // Nothing has started, so nothing is left to remove.
    if (!begun) host.exit(STOPPED_EXIT);
    for (const [n, resolve] of waits) {
      given.add(n);
      resolve(false);
    }
    waits.clear();
    signals.stop();
  };

  const send = (message) => {
    last += 1;
    sent = new Promise((resolve) => host.send({ ...message, n: last }, resolve));
  };
  const tell = (fact) => {
    if (!host.connected) return Promise.resolve(false);
    if (fact.type === "admitted") admitted = true;
    return new Promise((resolve) => {
      waits.set(last + 1, resolve);
      send(fact);
    });
  };

  async function run(options) {
    const print = (text) => {
      const line = NAMES.get(text);
      if (line !== undefined) send({ type: "line", line });
    };
    let code = 1;
    try {
      code = await runStage({
        ...options,
        runner: runnerFor("deep-scan"),
        env: host.env,
        signals,
        onFact: tell,
        out: print,
        err: print,
        ...seams,
      });
    } catch {
      // Before the admission alone, and the engine has its own line for that.
    }
    if (admitted) await tell({ type: "end", ended: code === 0 });
    await sent;
    if (host.connected) host.disconnect();
    host.exit(code);
  }

  host.on("SIGTERM", stop);
  host.on("SIGINT", stop);
  host.on("disconnect", stop);
  host.on("message", (message) => {
    const { type, n, options } = message ?? {};
    if (!begun) {
      if (type !== "options" || n !== 0) stop();
      begun = true;
      run(options);
      return;
    }
    const resolve = waits.get(n);
    if (type === "stored" && (resolve !== undefined || given.delete(n))) {
      waits.delete(n);
      resolve?.(true);
      return;
    }
    // An answer to nothing: what is stored is not known any more.
    if (host.connected) host.disconnect();
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) confidentialChild(process);
