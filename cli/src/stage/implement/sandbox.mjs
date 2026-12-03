// The Sandbox image and the setup of a Stage that takes them, implement
// (ADRs 0025, 0029 and 0047): the Caller's `sandbox_image` resolved to the
// digest the run logs and layers the harness on, and `setup_commands` run in
// a setup container of their own before the network cut, with egress to
// `setup_registries` alone. Only the workspace and the `setup_paths` cross to
// the fresh container the agent then runs in. The verify run uses the same
// steps.

import { readFileSync, statSync } from "node:fs";
import { StepFailed } from "../../deep-scan/steps.mjs";
import { tarOf } from "../../deep-scan/tar.mjs";
import { firstLine } from "../../exec.mjs";
import { carryScript, checkCarry, MAX_CARRY_BYTES, pathsIn, setupPathsOf } from "./carry.mjs";

/** Where the sandbox holds the Caller's commands. */
const FOLDER = "/agent-kit/setup";
/** The most a commands file holds. */
const MAX_COMMANDS_BYTES = 1024 * 1024;
/** The end of a command run's output that comes out to the log. */
const MAX_LOG_BYTES = 200_000;

// One reference, never an option of docker's or a second Dockerfile line.
const IMAGE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/;
// A host name, with the port where it is not 80 or 443.
const REGISTRY = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(:\d{1,5})?$/;

/**
 * What the flags ask of the sandbox, or why one is wrong. An empty
 * `--sandbox-image` or `--setup-registries` counts as left out.
 * @param {{ image?: string, registries?: string, setupPath?: string, paths?: string }} flags
 * @returns {{ image: string | null, registries: string[], setup: string | null, paths: string[] } | { error: string }}
 */
export function sandboxFlags({ image, registries = "", setupPath, paths: pathsText }) {
  const named = image?.trim() ?? "";
  if (named && !IMAGE.test(named)) {
    return {
      error: `--sandbox-image must be one image reference, such as node:22-bookworm, got: ${JSON.stringify(image)}`,
    };
  }
  const hosts = registries.split(/[\s,]+/).filter(Boolean);
  const bad = hosts.find((host) => !REGISTRY.test(host));
  if (bad !== undefined) {
    return {
      error: `--setup-registries takes host names, such as registry.npmjs.org, got: ${JSON.stringify(bad)}`,
    };
  }
  const declared = setupPathsOf(pathsText);
  if ("error" in declared) return declared;
  let setup = null;
  if (setupPath !== undefined) {
    setup = readCommands(setupPath);
    if (setup === null) return { error: commandsError("--setup-commands", setupPath) };
  }
  return { image: named || null, registries: [...new Set(hosts)], setup, paths: declared.paths };
}

/** The commands in `file`, or null when it is no file of commands. */
export function readCommands(file) {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > MAX_COMMANDS_BYTES) return null;
    // A Caller's block from a Windows checkout still runs in bash.
    const text = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}

export const commandsError = (flag, path) =>
  `${flag} ${path}: it must be a file of shell commands, of at most ${MAX_COMMANDS_BYTES / 1024 / 1024} MiB.`;

/**
 * Pull `image` and resolve it to its registry digest, which the run logs and
 * builds on. A pull the registry refuses falls back to the copy a trusted step
 * pulled onto this machine: the Launcher holds no GitHub token (ADR 0029).
 * @param {{ docker: (args: string[]) => Promise<import("../../exec.mjs").StartResult>, image: string, out: (s: string) => void }} opts
 * @returns {Promise<string>} the reference to build on
 */
export async function resolveImage({ docker, image, out }) {
  out(`Image: pulling the Sandbox image ${image}.`);
  const pulled = await docker(["pull", image]);
  const found = await docker(["image", "inspect", "--format", "{{json .RepoDigests}}", image]);
  if (pulled.status !== 0) {
    if (found.status !== 0) {
      throw new StepFailed([
        `FAILED  the Sandbox image ${image} could not be pulled: ${firstLine(pulled.stderr) || `exit ${pulled.status}`}.`,
        "A private image is pulled from GHCR by a step before the Launcher.",
      ]);
    }
    out(`The pull was refused, so the copy of ${image} already on this machine is used.`);
  }
  const resolved = digestOf(image, found);
  out(
    resolved === null
      ? `Sandbox image: ${image} has no registry digest (it was built on this machine).`
      : `Sandbox image: ${image} resolved to ${resolved}.`,
  );
  return resolved ?? image;
}

/** The `name@sha256:` of `image` in `docker image inspect`'s digests, or null. */
function digestOf(image, found) {
  if (/@sha256:[0-9a-f]{64}$/.test(image)) return image;
  if (found.status !== 0) return null;
  let digests;
  try {
    digests = JSON.parse(found.stdout.toString("utf8"));
  } catch {
    return null;
  }
  if (!Array.isArray(digests)) return null;
  // The name without its tag; a registry's port is not one.
  const name = image.replace(/:[^/:]*$/, "");
  return (
    digests.find((d) => typeof d === "string" && d.startsWith(`${name}@`)) ??
    digests.find((d) => typeof d === "string") ??
    null
  );
}

/**
 * `runner`, with a `docker pull` of a reference in `resolved` answered at once:
 * the Launcher has it already, and a private one cannot be pulled again.
 * @param {import("../../exec.mjs").Runner} runner
 * @param {Set<string>} resolved
 */
export function withResolvedImages(runner, resolved) {
  return Object.assign((...args) => runner(...args), runner, {
    start: (cmd, args, opts) =>
      cmd === "docker" && args.length === 2 && args[0] === "pull" && resolved.has(args[1])
        ? Promise.resolve({
            status: 0,
            signal: null,
            aborted: false,
            stdout: Buffer.alloc(0),
            stderr: "",
          })
        : runner.start(cmd, args, opts),
  });
}

/**
 * Run the Caller's commands in the sandbox, in the workspace, and print the end
 * of their output. A non-zero exit fails the run.
 * @param {{
 *   driver: import("../../deep-scan/lifecycle.mjs").Driver,
 *   name: "setup" | "verify",
 *   commands: string,
 *   env: string[],
 *   out: (s: string) => void,
 * }} opts  `out` neutralizes a line that reads as a workflow command, as every
 *   line the CLI prints.
 */
export async function runCommands({ driver, name, commands, env, out }) {
  const input = `${name}_commands`;
  const script = `${FOLDER}/${name}.sh`;
  const log = `${FOLDER}/${name}.log`;
  await driver.copyIn(
    tarOf([
      { path: "agent-kit", dir: true },
      { path: FOLDER.slice(1), dir: true },
      { path: script.slice(1), data: Buffer.from(commands, "utf8") },
    ]),
    `copying ${input} in`,
  );
  // As the runner's `shell: bash` runs them: setup stops at the first failing
  // command, verify at the Caller's own `set -e`. The log is kept outside the
  // folder, which only root may write.
  const shell = name === "setup" ? "bash -eo pipefail" : "bash";
  const r = await driver.exec(
    [
      "log=$(mktemp)",
      `${shell} ${script} > "$log" 2>&1 < /dev/null`,
      "code=$?",
      `tail -c ${MAX_LOG_BYTES} "$log"`,
      "exit $code",
    ].join("\n"),
    { env },
  );
  const shown = r.stdout.toString("utf8").trimEnd();
  if (shown) out(shown);
  if (r.status !== 0) {
    throw new StepFailed([`FAILED  ${input} exited ${r.status ?? "abnormally"}.`]);
  }
}

/**
 * Take what crosses out of the setup container (ADR 0047): the workspace
 * without `.git/`, and each declared path setup made, as one archive checked
 * on the host before any of it goes in.
 * @param {{
 *   driver: import("../../deep-scan/lifecycle.mjs").Driver,
 *   paths: readonly string[],
 *   out: (s: string) => void,
 * }} opts
 * @returns {Promise<Buffer>} the checked archive
 */
export async function carryOut({ driver, paths, out }) {
  const taken = await driver.carryOut(carryScript(paths), { maxBytes: MAX_CARRY_BYTES });
  const checked = "error" in taken ? taken : checkCarry(taken.data, paths);
  if ("error" in checked) {
    throw new StepFailed([
      `FAILED  setup's files could not be carried to the agent's container: ${checked.error}.`,
    ]);
  }
  for (const path of checked.missing)
    out(`Setup made nothing at ${path}, so nothing of it crosses.`);
  const kept = paths.filter((p) => !checked.missing.includes(p));
  out(
    `Carried over: ${checked.entries} entries of the workspace${kept.length ? ` and ${kept.join(", ")}` : ""}, checked on the host; nothing else setup wrote crosses.`,
  );
  return checked.tar;
}

/**
 * Put the repository's copy back as it was made, in the agent's container:
 * setup ran dependency code in the workspace that crossed, so the copy holds
 * no config it left out and no instructions but the trusted commit's. What
 * setup installed beside them stays.
 * @param {{
 *   driver: import("../../deep-scan/lifecycle.mjs").Driver,
 *   shape: { checkoutConfig: readonly string[], instructionFiles: readonly string[] },
 *   workspace: { tar: Buffer },
 *   root: string,
 * }} opts
 */
export async function restoreCheckout({ driver, shape, workspace, root }) {
  const quote = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
  const matches = [...shape.checkoutConfig, ...shape.instructionFiles]
    .flatMap((path) => [`-path ${quote(`./${path}`)}`, `-path ${quote(`*/${path}`)}`])
    .join(" -o ");
  if (matches) {
    const r = await driver.exec(
      `cd ${root} && find . -path ./.git -prune -o \\( ${matches} \\) -prune -exec rm -rf {} +`,
      { workdir: null },
    );
    if (r.status !== 0) {
      throw new StepFailed(["FAILED  the sandbox's copy could not be cleared after setup."]);
    }
  }
  // A link setup left where the checkout has a file or a folder would have
  // the copy written through it, as root, to wherever it points; and one on a
  // harness config or instruction file's path, or a folder above one, at any
  // depth, would hand the agent what the clearing above never reached, since
  // `find` does not follow it. Each goes.
  const shaped = [...shape.checkoutConfig, ...shape.instructionFiles].flatMap((path) => {
    const parts = path.split("/");
    return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
  });
  const named = (rel) => shaped.some((p) => rel === p || rel.endsWith(`/${p}`));
  const links = await driver.exec(
    `if [ -L ${root} ]; then printf '%s\\0' ${root}; fi; find ${root} -path ${root}/.git -prune -o -type l -print0`,
    { workdir: null },
  );
  if (links.status !== 0) {
    throw new StepFailed(["FAILED  the sandbox's copy could not be checked after setup."]);
  }
  const written = pathsIn(workspace.tar);
  const through = links.stdout
    .toString("utf8")
    .split("\0")
    .filter((path) => path && (written.has(path.slice(1)) || named(path.slice(root.length + 1))));
  if (through.length) {
    const r = await driver.exec(`rm -f -- ${through.map(quote).join(" ")}`, { workdir: null });
    if (r.status !== 0) {
      throw new StepFailed(["FAILED  the sandbox's copy could not be cleared after setup."]);
    }
  }
  await driver.copyIn(workspace.tar, "putting the checkout back after setup");
}
