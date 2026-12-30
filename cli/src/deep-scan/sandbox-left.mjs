// What a run's sandbox is made of, by name, whether any of it is still there,
// and how to remove what a killed run left. The one place for the names: a part
// a driver creates under another name would never be asked for.
//
// An answer is `confirmed` only when each question was answered in its form and
// showed nothing. A failed, damaged or missing answer is `unconfirmed`, since
// whatever starts after it trusts that no untrusted code still runs.

import { lstatSync, rmSync } from "node:fs";
import { connect } from "node:net";

import { LABEL } from "./docker-driver.mjs";

/** How long one command here may take. */
export const COMMAND_LIMIT_MS = 60_000;

const MAX_LISTING = 16 * 1024 * 1024;
// The name filters match a part of a name, so an id without its form could name another run's.
const ID = /^[0-9a-f]{12}$/;
const DOCKER_ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{7,127}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const IMAGE_ID = /^(?:sha256:)?([0-9a-f]{64})$/;

/**
 * A run's sandbox, as its record names it: what is absent is not known.
 * @typedef {{ runtime: string, id: string, docker?: string, volumes?: string[], template?: string, folder?: string }} Sandbox
 *   `docker` is Docker's own id, `template` the `sbx` template's image id, and
 *   `folder` the `sbx` driver's private host folder.
 * @typedef {(cmd: string, args: string[]) => Promise<{ status: number | null, stdout: Buffer }>} Ask
 */

/** @param {string} id the run's id */
export const sandboxName = (id) => `agent-kit-deep-${id}`;

/** The template's tag, which its image on Docker has too. */
export const sbxTemplate = (id) => `${sandboxName(id)}:sbx`;

/** The name of everything the Docker driver creates. */
export function dockerParts(id) {
  const name = sandboxName(id);
  return {
    sandbox: name,
    relays: { setup: `${name}-relay-setup`, model: `${name}-relay-model` },
    probes: {
      setup: `${name}-probe-setup`,
      cut: `${name}-probe-cut`,
      model: `${name}-probe-model`,
    },
    network: name,
    hostNetwork: `${name}-host`,
    image: name,
    baseImage: `${name}-base`,
    relayImage: `${name}-relay`,
  };
}

/**
 * Runs a command for at most COMMAND_LIMIT_MS, then ends it and does not wait.
 * After the first that takes so long, the same tool is asked nothing more. A
 * command that was ended has the status null, as one that never started.
 * @param {{ runner: import("../exec.mjs").Runner, timers: { setTimeout: Function, clearTimeout: Function }, signal?: AbortSignal }} opts
 *   An abort of `signal` ends the running command, and none starts after it.
 * @returns {Ask}
 */
export function limitedCommands({ runner, timers, signal }) {
  const stuck = new Set();
  const unanswered = { status: null, stdout: Buffer.alloc(0) };
  return async (cmd, args) => {
    if (stuck.has(cmd) || signal?.aborted) return unanswered;
    const ending = new AbortController();
    let end;
    const ended = new Promise((resolve) => {
      end = () => {
        // First, so that what the command said while it was ended never counts.
        resolve(unanswered);
        ending.abort();
      };
    });
    const timer = timers.setTimeout(() => {
      stuck.add(cmd);
      end();
    }, COMMAND_LIMIT_MS);
    signal?.addEventListener("abort", end, { once: true });
    try {
      const running = runner.start(cmd, args, {
        signal: ending.signal,
        killSignal: "SIGKILL",
        maxOutput: MAX_LISTING,
      });
      return await Promise.race([running, ended]);
    } finally {
      timers.clearTimeout(timer);
      signal?.removeEventListener("abort", end);
    }
  };
}

/** The lines of a listing, or null when it failed, was cut short or holds a line without the form. */
function linesOf({ status, stdout }, form) {
  if (status !== 0) return null;
  const text = stdout.toString("utf8");
  if (text === "") return [];
  if (!text.endsWith("\n")) return null;
  const lines = text.slice(0, -1).split("\n");
  return lines.every((line) => form.test(line)) ? lines : null;
}

function jsonOf({ status, stdout }) {
  if (status !== 0) return undefined;
  try {
    return JSON.parse(stdout.toString("utf8"));
  } catch {
    return undefined;
  }
}

const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Docker's own id, or null: an answer about a sandbox counts only from the
 * Docker that made it. The id is a field of the page's sample output.
 * https://docs.docker.com/reference/cli/docker/system/info/
 * @param {Ask} ask
 */
export async function dockerId(ask) {
  const lines = linesOf(await ask("docker", ["info", "--format", "{{.ID}}"]), DOCKER_ID);
  return lines?.length === 1 ? lines[0] : null;
}

/**
 * The arguments that show a container's mounts.
 * https://docs.docker.com/reference/cli/docker/container/inspect/
 */
export const mountsArgs = (container) => [
  "container",
  "inspect",
  "--format",
  "{{json .Mounts}}",
  container,
];

/** The names of the volumes in the answer to `mountsArgs`, or null when it cannot be read whole. */
export function volumeNames(r) {
  const mounts = jsonOf(r);
  if (!Array.isArray(mounts)) return null;
  const names = [];
  for (const mount of mounts) {
    if (mount?.Type === "bind" || mount?.Type === "tmpfs") continue;
    if (mount?.Type !== "volume" || typeof mount.Name !== "string" || !NAME.test(mount.Name)) {
      return null;
    }
    names.push(mount.Name);
  }
  return names;
}

/** The volumes of the run's container, or null: it is gone, or could not be read. */
export async function readVolumes(ask, id) {
  return ID.test(id) ? volumeNames(await ask("docker", mountsArgs(sandboxName(id)))) : null;
}

/**
 * Whether nothing listens at the address any more. Only a refused connection
 * says so: an address that is gone, or no answer, could hide a proxy.
 * @param {{ host: string, port: number }} address
 * @param {{ setTimeout: Function, clearTimeout: Function }} timers
 */
export function isClosed({ host, port }, timers) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const timer = timers.setTimeout(() => answer(false), COMMAND_LIMIT_MS);
    const answer = (closed) => {
      timers.clearTimeout(timer);
      socket.destroy();
      resolve(closed);
    };
    socket.once("connect", () => answer(false));
    socket.once("error", (e) => answer(e.code === "ECONNREFUSED"));
  });
}

/** True when Docker answers a filtered listing with nothing. Any line is a part that is left. */
async function none(ask, args) {
  const { status, stdout } = await ask("docker", args);
  return status === 0 && stdout.length === 0;
}

// https://docs.docker.com/reference/cli/docker/container/ls/
const containersWith = (filter) => [
  "ps",
  "--all",
  "--no-trunc",
  "--filter",
  filter,
  "--format",
  "{{.ID}} {{.Names}}",
];

// https://docs.docker.com/reference/cli/docker/network/ls/
const networksWith = (filter) => [
  "network",
  "ls",
  "--no-trunc",
  "--filter",
  filter,
  "--format",
  "{{.ID}} {{.Name}}",
];

// Without `--all` the untagged images are hidden.
// https://docs.docker.com/reference/cli/docker/image/ls/
const imagesWith = (filter) => [
  "image",
  "ls",
  "--all",
  "--no-trunc",
  "--filter",
  filter,
  "--format",
  "{{.ID}} {{.Repository}}:{{.Tag}}",
];

// Each filter in a command of its own: how two kinds of filter combine is not documented.
// Every part's name starts with the sandbox's, and a name filter matches a part of a name.
const labelled = (id) => `label=${LABEL}=${id}`;
const named = (id) => `name=${sandboxName(id)}`;
const imageQuestions = (id) => [
  imagesWith(labelled(id)),
  imagesWith(`reference=${sandboxName(id)}*:*`),
];

async function noneOfEach(ask, questions) {
  for (const args of questions) if (!(await none(ask, args))) return false;
  return true;
}

async function dockerGone(ask, { id, volumes }) {
  // Volumes carry no label, so without their names nothing can show that they are gone.
  if (!Array.isArray(volumes)) return false;
  const questions = [
    containersWith(labelled(id)),
    containersWith(named(id)),
    networksWith(labelled(id)),
    networksWith(named(id)),
    ...imageQuestions(id),
  ];
  if (!(await noneOfEach(ask, questions))) return false;
  // https://docs.docker.com/reference/cli/docker/volume/ls/
  const listed = linesOf(await ask("docker", ["volume", "ls", "--format", "{{.Name}}"]), NAME);
  return listed !== null && !volumes.some((name) => listed.includes(name));
}

const sbx = (ask, args) => ask("sbx", ["--no-input", ...args]);

/**
 * Every template as `{ id, name }`, or null. Without `--all` the untagged ones
 * are hidden. The page documents no fields: an entry without the three that the
 * driver reads makes the whole list unreadable.
 * https://docs.docker.com/reference/cli/sbx/template/ls/
 */
async function templates(ask) {
  const list = jsonOf(await sbx(ask, ["template", "ls", "--all", "--json"]));
  if (!Array.isArray(list)) return null;
  const found = [];
  for (const entry of list) {
    const id = IMAGE_ID.exec(typeof entry?.id === "string" ? entry.id : "")?.[1];
    if (!id || typeof entry.repository !== "string" || typeof entry.tag !== "string") return null;
    found.push({ id, name: entry.repository.split("/").at(-1) });
  }
  return found;
}

/**
 * The rules that name the sandbox in any field, or null when the list cannot be
 * read. Without a sandbox's name the command lists every policy.
 * https://docs.docker.com/reference/cli/sbx/policy/ls/
 */
async function rulesNaming(ask, name) {
  const parsed = jsonOf(await sbx(ask, ["policy", "ls", "--json", "--include-inactive"]));
  if (!isRecord(parsed) || !Array.isArray(parsed.rules)) return null;
  const form = (rule) =>
    isRecord(rule) && typeof rule.id === "string" && typeof rule.resource_type === "string";
  if (!parsed.rules.every(form)) return null;
  const { rules, ...rest } = parsed;
  if (JSON.stringify(rest).includes(name)) return null;
  return rules.filter((rule) => JSON.stringify(rule).includes(name));
}

const isTemplate = ({ id, template }, entry) =>
  entry.name === sandboxName(id) || entry.id === template;

async function sbxGone(ask, sandbox) {
  const { id, folder } = sandbox;
  const name = sandboxName(id);
  // What it prints with no sandbox is not documented: a sentence is no name, so it counts as unread.
  // https://docs.docker.com/reference/cli/sbx/ls/
  const listed = linesOf(await sbx(ask, ["ls", "--quiet"]), NAME);
  if (listed === null || listed.includes(name)) return false;
  const loaded = await templates(ask);
  if (loaded === null || loaded.some((entry) => isTemplate(sandbox, entry))) return false;
  const rules = await rulesNaming(ask, name);
  if (rules === null || rules.length > 0) return false;
  if (!(await noneOfEach(ask, imageQuestions(id)))) return false;
  return typeof folder === "string" && lstatSync(folder, { throwIfNoEntry: false }) === undefined;
}

/**
 * Asks the sandbox's runtime whether anything of it is left. It never throws.
 * @param {Ask} ask
 * @param {Sandbox} sandbox
 * @returns {Promise<"confirmed" | "unconfirmed">}
 */
export async function askTeardown(ask, sandbox) {
  try {
    if (!ID.test(sandbox.id)) return "unconfirmed";
    const docker = await dockerId(ask);
    if (docker === null || docker !== sandbox.docker) return "unconfirmed";
    const gone = sandbox.runtime === "sbx" ? sbxGone : dockerGone;
    return (await gone(ask, sandbox)) ? "confirmed" : "unconfirmed";
  } catch {
    return "unconfirmed";
  }
}

/**
 * Removes everything of a sandbox whose driver is gone, by its names. It says
 * nothing about what it removed: `askTeardown` does. On another Docker than the
 * sandbox's it removes nothing.
 * @param {Ask} ask
 * @param {Sandbox} sandbox
 * @param {AbortSignal} signal  the one of `ask`: nothing is removed after its abort
 */
export async function removeLeft(ask, sandbox, signal) {
  const { id, runtime, docker, volumes, folder } = sandbox;
  if (!ID.test(id) || docker === undefined || (await dockerId(ask)) !== docker) return;
  if (runtime !== "sbx") {
    const parts = dockerParts(id);
    const containers = [
      parts.sandbox,
      ...Object.values(parts.relays),
      ...Object.values(parts.probes),
    ];
    await ask("docker", ["rm", "--force", "--volumes", ...containers]);
    await ask("docker", ["network", "rm", parts.network, parts.hostNetwork]);
    for (const image of [parts.image, parts.baseImage, parts.relayImage]) {
      await ask("docker", ["image", "rm", "--force", image]);
    }
    if (volumes?.length) await ask("docker", ["volume", "rm", "--force", ...volumes]);
    return;
  }
  const name = sandboxName(id);
  // https://docs.docker.com/reference/cli/sbx/policy/rm/network/
  for (const rule of (await rulesNaming(ask, name)) ?? []) {
    await sbx(ask, ["policy", "rm", "network", "--sandbox", name, "--id", rule.id, "--force"]);
  }
  // https://docs.docker.com/reference/cli/sbx/rm/
  await sbx(ask, ["rm", "--force", name]);
  // By id, which removes every tag: `sbx create` gives the template a second one.
  // https://docs.docker.com/reference/cli/sbx/template/rm/
  const own = ((await templates(ask)) ?? []).filter((entry) => isTemplate(sandbox, entry));
  for (const image of new Set(own.map((entry) => entry.id))) {
    await sbx(ask, ["template", "rm", "--force", image]);
  }
  await ask("docker", ["image", "rm", "--force", sbxTemplate(id)]);
  if (signal.aborted) return;
  try {
    if (folder !== undefined) rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // The question after this finds the folder.
  }
}
