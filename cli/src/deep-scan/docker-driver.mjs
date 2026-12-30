// The sandbox driver for the runtimes Docker Engine runs (#369): gVisor,
// Kata Containers and Firecracker registered as a Docker runtime on Linux,
// with Docker Engine 28.0 or later. It turns each lifecycle operation into
// `docker` commands; the order, the output and the report belong to
// lifecycle.mjs.
//
// The route to the host (#404): the sandbox has one network, attached at
// `docker run` and never connected or disconnected after, since a running
// gVisor sandbox does not see such a change. It is `--internal` with the
// `isolated` gateway mode, so it has no route out and the host has no
// address on it. The sandbox's one way to a host-side proxy is a relay
// container on that network and on an ordinary bridge network (the host
// network), which forwards one TCP port to the proxy on that bridge's
// gateway (relay.mjs). The relay only forwards bytes: the model credential
// stays in the host-side proxy. Each copy in or out goes through `docker
// exec`, since what `docker cp` moves is hidden from a running gVisor
// sandbox.
//
// The checks from the host: `docker network inspect` shows the network
// isolated with no gateway address, `docker inspect` shows the sandbox on it
// alone, and a launcher-owned probe on it, under the sandbox's own runtime,
// reaches what it must and nothing else: before the target starts (the setup
// relay), after the cut (nothing) and before the agent step (the model
// relay). Any failure ends the run before the agent step.
//
// Setup egress: the setup relay forwards to the egress proxy the launcher
// runs on the host (egress.mjs), the recipe's registries its only
// destinations. The cut stops the proxy and removes the setup relay.
//
// The model route (#370): for the agent step, the model relay, on the same
// network, forwards to the key-injecting model proxy, so the proxy is the
// scan's only route to the internet.

import { isIPv4 } from "node:net";
import { availableParallelism, totalmem } from "node:os";
import { firstLine } from "../exec.mjs";
import {
  layerDockerfile,
  layerNeedsNetwork,
  NPM_REGISTRY,
  pinnedHarnessImage,
  sandboxNpmInstall,
} from "../harness/install-layer.mjs";
import { startEgressProxy } from "./egress.mjs";
import { DEFAULT_LIMITS } from "./limits.mjs";
import { refuseMusl } from "./preflight.mjs";
import { imageDigestNote } from "./recipe.mjs";
import {
  OTHER_HOST_PORT,
  probeFailure,
  RELAY_SCRIPT_PATH,
  relayOptions,
  relayBuildContext,
} from "./relay.mjs";
import { dockerParts, mountsArgs, volumeNames } from "./sandbox-left.mjs";
import { failed, must, StepFailed, ENDS_HERE } from "./steps.mjs";
import { singleFileOf } from "./tar.mjs";

/**
 * The user every step runs as in a sandbox that asks for it (`runtime.agentUser`, set for the
 * factory-mode build Stage alone): uid 1000, gid 1000, home /home/agent, as in a Docker Sandboxes
 * template (sbx-driver.mjs). A user that is not root is what lets that Stage's Snapshot stay
 * read-only to the agent (ADR 0039). Every other Stage runs as the image's user, root.
 */
const AGENT_USER = "1000:1000";
const AGENT_HOME = "/home/agent";

/**
 * Run as root once the sandbox is up: give uid 1000 a passwd entry (a harness may ask the
 * system for its own user) and its home, whatever image the sandbox runs. An image that has
 * a uid 1000 account (`node`) keeps it and its home; the others get /home/agent. `docker exec
 * --user` takes HOME from the passwd entry, so no step sets it.
 */
const MAKE_AGENT_HOME = [
  "getent passwd 1000 >/dev/null 2>&1 || {",
  "  getent group 1000 >/dev/null 2>&1 || groupadd -g 1000 agent >/dev/null 2>&1 || echo 'agent:x:1000:' >> /etc/group;",
  `  useradd -u 1000 -g 1000 -M -d ${AGENT_HOME} -s /bin/bash agent >/dev/null 2>&1 || echo 'agent:x:1000:1000::${AGENT_HOME}:/bin/sh' >> /etc/passwd;`,
  "};",
  'home="$(getent passwd 1000 | cut -d: -f6)"; [ -n "$home" ] || home=' +
    AGENT_HOME +
    '; mkdir -p "$home" && chown 1000:1000 "$home"',
].join(" ");

/**
 * What `copyIn` runs, as root, after it unpacks: the sandbox's own user may write in /workspace
 * and /agent-kit, except the factory-mode Stage's Snapshot (read-only to it) and Outbox (its own
 * mode). /agent-kit itself is never loosened (-mindepth 1): 0777 without the sticky bit would
 * let the agent swap the Snapshot link. As the Docker Sandboxes driver does.
 */
const LOOSEN =
  "chmod -R a+rwX /workspace 2>/dev/null; find /agent-kit -mindepth 1 \\( -path /agent-kit/snapshots -o -path /agent-kit/snapshot -o -path /agent-kit/outbox \\) -prune -o ! -type l -exec chmod a+rwX {} + 2>/dev/null; true";

/** What the host keeps for itself, the Launcher among it, outside the sandbox's memory cap. */
const HOST_RESERVE_BYTES = 2 * 1024 ** 3;

/** The smallest memory cap: a host with less than the reserve still gets a sandbox that runs. */
const MIN_MEMORY_BYTES = 1024 ** 3;

/** The most processes the sandbox may hold: room for a build, not for a fork bomb. */
export const SANDBOX_PIDS = 4096;

/**
 * Capabilities the sandbox keeps, from Docker's default set: what a package manager or `useradd`
 * run as root needs. The rest are dropped.
 */
export const SANDBOX_CAPABILITIES = Object.freeze([
  "CHOWN",
  "DAC_OVERRIDE",
  "FOWNER",
  "FSETID",
  "KILL",
  "SETGID",
  "SETUID",
  "NET_BIND_SERVICE",
]);

/**
 * The `docker run` options that bound what the sandbox can take from the host, set by the
 * Launcher alone (a recipe names no limit): memory, with no swap past it, leaving the host its
 * reserve, so the Launcher, which holds the wall clocks and the teardown, outlives anything the
 * sandbox runs; a process count; every CPU but one; and no capability beyond
 * SANDBOX_CAPABILITIES.
 * @param {{ memoryBytes: number, cpus: number }} host
 */
export function sandboxLimits({ memoryBytes, cpus }) {
  const memory = Math.max(MIN_MEMORY_BYTES, memoryBytes - HOST_RESERVE_BYTES);
  const mib = `${Math.floor(memory / 1024 ** 2)}m`;
  return [
    "--memory",
    mib,
    "--memory-swap",
    mib,
    "--pids-limit",
    String(SANDBOX_PIDS),
    "--cpus",
    String(Math.max(1, cpus - 1)),
    "--cap-drop",
    "ALL",
    ...SANDBOX_CAPABILITIES.flatMap((c) => ["--cap-add", c]),
  ];
}

/** The label every sandbox resource carries, so a stray one can be found. */
export const LABEL = "agent-kit.deep-scan";

/** The label that says, in Unix seconds, when a sandbox resource may be removed as left behind. */
export const EXPIRES_LABEL = `${LABEL}.expires`;

/** How long a sandbox outlives its run's setup and scan limits: the copy-out and teardown. */
export const LIFETIME_MARGIN_MINUTES = 30;

/** @param {number} lifetimeMinutes */
export const lifetimeSeconds = (lifetimeMinutes) =>
  Math.ceil((lifetimeMinutes + LIFETIME_MARGIN_MINUTES) * 60);

const RESOURCE_ID = /^[A-Za-z0-9_.-]+$/;

/**
 * Remove the labelled containers, with their volumes, and the images and
 * networks whose expiry has passed, which a run that was killed before its teardown left. A live
 * run's resources have not expired, so two runs side by side are left alone.
 * Absent Docker, or a list that cannot be read, removes nothing more.
 * @param {{ runner: (cmd: string, args: string[]) => { status: number | null, stdout: unknown }, now?: () => number }} opts
 * @returns {string[]} what was removed, as `<kind> <id>`
 */
export function removeExpired({ runner, now = Date.now }) {
  const seconds = Math.floor(now() / 1000);
  const removed = [];
  const lines = (args) => {
    const listed = runner("docker", args);
    if (listed.status !== 0) return null;
    return String(listed.stdout)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  };
  const isExpired = (at) => /^\d+$/.test(at ?? "") && Number(at) <= seconds;
  // Containers first: an image or network in use by one cannot be removed. A
  // container's volumes are an image's VOLUME lines, which carry no label.
  if (removeListed("container", ["ps", "-a"], ["rm", "-f", "--volumes"]) && removeExpiredImages()) {
    removeListed("network", ["network", "ls"], ["network", "rm"]);
  }
  return removed;

  function removeListed(kind, list, remove) {
    const listed = lines([
      ...list,
      "--filter",
      `label=${EXPIRES_LABEL}`,
      "--format",
      `{{.ID}} {{.Label "${EXPIRES_LABEL}"}}`,
    ]);
    if (listed === null) return false;
    const expired = listed
      .map((line) => line.split(" "))
      .filter(([id, at]) => RESOURCE_ID.test(id ?? "") && isExpired(at))
      .map(([id]) => id);
    if (expired.length && runner("docker", [...remove, ...expired]).status === 0) {
      removed.push(...expired.map((id) => `${kind} ${id}`));
    }
    return true;
  }

  // `docker image ls` cannot print one label, so the expiry is read with
  // `image inspect`. Docker refuses to remove an image while one built FROM
  // it remains, so each is removed on its own, and a refusal is tried once
  // more after the rest are gone.
  function removeExpiredImages() {
    const listed = lines([
      "image",
      "ls",
      "--filter",
      `label=${EXPIRES_LABEL}`,
      "--format",
      "{{.ID}}",
    ]);
    if (listed === null) return false;
    const ids = [...new Set(listed)].filter((id) => RESOURCE_ID.test(id));
    if (!ids.length) return true;
    const labels = lines([
      "image",
      "inspect",
      "--format",
      `{{index .Config.Labels "${EXPIRES_LABEL}"}}`,
      ...ids,
    ]);
    if (labels === null || labels.length !== ids.length) return false;
    let left = ids.filter((_, i) => isExpired(labels[i]));
    for (let pass = 0; pass < 2 && left.length; pass++) {
      left = left.filter((id) => {
        if (runner("docker", ["image", "rm", "-f", id]).status !== 0) return true;
        removed.push(`image ${id}`);
        return false;
      });
    }
    return true;
  }
}

/**
 * @typedef {import("../exec.mjs").StartResult} StartResult
 * @typedef {(cmd: string, args: string[], opts?: { stdin?: Buffer | string, cwd?: string, maxOutput?: number, env?: Record<string, string> }) => Promise<StartResult>} Call
 *   Runs a command without blocking; throws Interrupted when the run is.
 */

/** The `docker network create` options that leave the host no address on a sandbox network. */
export const ISOLATED_OPTIONS = Object.freeze([
  "com.docker.network.bridge.gateway_mode_ipv4=isolated",
  "com.docker.network.bridge.gateway_mode_ipv6=isolated",
]);

/**
 * Split an exec's `NAME=value` entries for the runtime CLI's command line: a
 * variable the harness scrubs (its model credential) goes as `NAME` alone, its
 * value in that one child's environment, so no argv holds it.
 * @param {string[]} env
 * @param {string[]} secret  the plan's `launch.secretEnv`: variables whose value is a real credential
 * @param {string} flag
 */
export function envArgs(env, secret, flag) {
  const args = [];
  const childEnv = {};
  for (const entry of env) {
    const eq = entry.indexOf("=");
    const name = eq < 0 ? entry : entry.slice(0, eq);
    if (eq >= 0 && secret.includes(name)) {
      childEnv[name] = entry.slice(eq + 1);
      args.push(flag, name);
    } else args.push(flag, entry);
  }
  return { args, childEnv };
}

/**
 * @param {{ runtime: import("./runtime.mjs").Runtime, id: string, call: Call, plan: import("../harness/claude-code.mjs").LaunchPlan, lifetimeMinutes?: number, now?: () => number, onFact?: (fact: object) => Promise<void> }} opts
 *   `plan` is the harness's launch plan: its install layer goes on the image.
 *   `lifetimeMinutes` is the run's setup and scan limits together (default
 *   the Deep scan's defaults): the sandbox's entrypoint exits that long, plus
 *   the margin, after it starts, and every resource expires then. `onFact`
 *   gets the volumes of each container before its first step.
 * @returns {import("./lifecycle.mjs").Driver}
 */
export function dockerDriver({
  runtime,
  id,
  call,
  plan,
  lifetimeMinutes = DEFAULT_LIMITS.setupMinutes + DEFAULT_LIMITS.scanMinutes,
  now = Date.now,
  onFact,
}) {
  /** True when every step runs as uid 1000 unless it names a user: the build Stage's sandbox. */
  const asAgent = runtime.agentUser === true;
  const { displayName } = plan.identity;
  const name = `agent-kit-deep-${id}`;
  const label = `${LABEL}=${id}`;
  const lifetime = lifetimeSeconds(lifetimeMinutes);
  const labels = [
    "--label",
    label,
    "--label",
    `${EXPIRES_LABEL}=${Math.floor(now() / 1000) + lifetime}`,
  ];
  const docker = (args, opts) => call("docker", args, opts);
  /** Every resource asked for, in order, whether or not its command finished. */
  const resources = [];
  /** The sandbox's one network, isolated, attached at `docker run`. */
  const parts = dockerParts(id);
  const { network } = parts;
  let proxy = null;
  let proxyEnv = [];
  let modelProxy = null;
  let modelProxyAt = null;
  let volumes = [];
  let volumesStored = false;
  /**
   * The sandbox network's subnet prefix ("198.18.N"), once created. The
   * relays and probes take fixed addresses in its lower half, each its own
   * and none reused in a run, while Docker hands out the upper half: on an
   * isolated network nothing reserves `.1`, so an address a removed
   * container freed would otherwise go to the next one (#404).
   */
  let prefix = null;
  /** The relays on the sandbox's network: { address, port }, once started. */
  let setupRelay = null;
  /** True once the setup relay is gone: a Custom harness's install removed it, with no registries. */
  let setupRelayGone = false;
  let modelRelay = null;
  /** The ordinary bridge network the relays reach the host on, and its gateway. */
  let hostNetwork = null;
  let hostGateway = null;
  /** The relay image, once built. */
  let relayImage = null;
  /** What the sandbox runs: the Harness image, or the run's layered image. */
  let sandboxImage = null;

  return {
    container: name,

    /** Whether the sandbox's container was asked for, so that it may have volumes. */
    containerAsked: () => resources.some(([kind, n]) => kind === "container" && n === name),

    /** Whether the volumes of the last container asked for are stored, with those of any before it. */
    volumesStored: () => volumesStored,

    /** Where the model proxy listened, also once it is closed; null before it started. */
    modelProxyAt: () => modelProxyAt,

    /**
     * The image, built on the host's engine under its default runtime, outside the sandbox
     * runtime: so every build has no network, and a Custom harness's package is installed in
     * the sandbox (`start`). The one exception is a Custom harness's layer on the kit's base,
     * which installs Debian's packages and runs nothing of the recipe's or the package's.
     */
    async prepare(steps, { archive, out, branch, short, why = "the recipe names no image" }) {
      // A Custom harness has no Harness image: its npm package is layered on
      // the recipe's image, or on the kit's base.
      const { npm } = plan.installLayer;
      const harness = npm === undefined ? pinnedHarnessImage(plan.installLayer) : null;
      const named = steps.dockerfile !== undefined || steps.image !== undefined;
      // No image of the recipe's: the sandbox runs the Harness image, which
      // is not this run's to remove.
      if (!named && harness !== null) {
        out(
          `Image: pulling the Harness image ${harness}, which holds the pinned ${displayName}; ${why}.`,
        );
        must(await docker(["pull", harness]), `pulling the Harness image ${harness}`, {
          showOutput: true,
        });
        sandboxImage = harness;
        return;
      }
      let base;
      if (steps.dockerfile !== undefined) {
        out(
          `Image: building ${steps.dockerfile} from ${branch} (${short}), with no network: its steps run on this machine's Docker, outside the sandbox, so install dependencies in setup.`,
        );
        const context = archive({}, `export ${branch} as the build context`);
        base = parts.baseImage;
        resources.push(["image", base]);
        must(
          await docker(
            [
              "build",
              "--file",
              steps.dockerfile,
              "--network",
              "none",
              ...labels,
              "--tag",
              base,
              "-",
            ],
            { stdin: context },
          ),
          `building ${steps.dockerfile}`,
          { showOutput: true },
        );
      } else if (steps.image !== undefined) {
        base = steps.image;
        out(`Image: pulling ${base}.`);
        const note = imageDigestNote(base);
        if (note) out(note);
        must(await docker(["pull", base]), `pulling ${base}`, { showOutput: true });
      }
      out(
        npm === undefined
          ? `Image: layering the pinned ${displayName}, auto-updater off, from the Harness image ${harness}.`
          : `Image: preparing ${named ? "that image" : `the kit's base image; ${why}`} for ${displayName}; ${npm} is installed from npm inside the sandbox, with only ${NPM_REGISTRY} reachable, before anything is copied in.`,
      );
      resources.push(["image", parts.image]);
      const offline = layerNeedsNetwork(base, plan.installLayer) ? [] : ["--network", "none"];
      const layered = await docker(["build", ...labels, "--tag", parts.image, ...offline, "-"], {
        stdin: layerDockerfile(base, plan.installLayer),
      });
      refuseMusl(layered, steps);
      must(layered, `layering ${displayName} on ${base ?? "the kit's base image"}`, {
        showOutput: true,
      });
      sandboxImage = parts.image;
    },

    /**
     * Start the sandbox on its one isolated network, with every network it
     * will need attached at `docker run`: under gVisor a running sandbox
     * never sees a network connected or disconnected later (#404). Before
     * the target starts, check the network from the host.
     */
    async start(steps) {
      const { npm } = plan.installLayer;
      await ensureHostNetwork();
      await isolatedNetwork(network, "the setup network");
      const registries =
        npm === undefined ? steps.registries : [...steps.registries, `${NPM_REGISTRY}:443`];
      if (registries.length) await setupEgress(registries);
      const why = await probe("setup", [
        ...(setupRelay ? [relayTarget(setupRelay, "connected", "the relay")] : []),
        ...gatewayTargets(setupRelay?.port),
      ]);
      if (why !== null) {
        throw new StepFailed([`FAILED  the setup network is not isolated: ${why}.`, ENDS_HERE]);
      }
      resources.push(["container", name]);
      await runSandbox("starting the sandbox");
      await onAlone(network, "the setup network");
      if (npm !== undefined) await installPackage(steps.registries);
      return {
        isolation: setupRelay
          ? "Isolation: checked from the host before the target starts; the sandbox reaches only the setup relay's port."
          : "Isolation: checked from the host before the target starts; the sandbox reaches nothing.",
      };
    },

    /**
     * Unpack `tar` at the sandbox's root, through `docker exec` as root (as
     * `docker cp` would write it). Never `docker cp`: under gVisor, what it
     * writes into a running container is hidden from the sandbox once the
     * sandbox has looked up that path (#404).
     */
    async copyIn(tar, what, { loosen = true } = {}) {
      must(
        await docker(["exec", "-i", "--user", "0:0", name, "tar", "-x", "-f", "-", "-C", "/"], {
          stdin: tar,
        }),
        what,
      );
      // A copy made while the agent runs only unpacks: the loosening walks the tree as root, and
      // a link the agent swaps in between `find` and `chmod` would make root chmod its target.
      if (loosen && asAgent) {
        await docker(["exec", "--user", "0:0", "--workdir", "/", name, "sh", "-c", LOOSEN]);
      }
    },

    /** The harness is already in the image. */
    async installAgent() {},

    /**
     * The archive `script` writes to its output, run as root in the sandbox
     * (ADR 0047). Through `docker exec`, never `docker cp`, which under gVisor
     * cannot read what the sandbox wrote (#404).
     */
    async carryOut(script, { maxBytes }) {
      const r = await docker(
        ["exec", "--user", "0:0", "--workdir", "/", name, "sh", "-c", script],
        { maxOutput: maxBytes },
      );
      if (r.truncated) return { error: `it is larger than ${maxBytes / 1024 ** 3} GiB` };
      if (r.status !== 0) {
        return {
          error: `tar exited ${r.status ?? "abnormally"}: ${firstLine(r.stderr) || "no output"}`,
        };
      }
      return { data: r.stdout };
    },

    /**
     * Remove the sandbox, and every process in it, and start a fresh one from
     * the same image on the same network, which the cut left with nothing to
     * reach (ADR 0047). It keeps the sandbox's name.
     */
    async renew() {
      must(await docker(["rm", "--force", name]), "removing the setup container");
      await runSandbox("starting the agent's container");
      await onAlone(network, "its network");
    },

    /** The setup egress was opened with the network: the proxy's variables. */
    async openSetupEgress(registries) {
      return registries.length
        ? {
            env: proxyEnv,
            note: `egress limited to ${registries.join(", ")}, through a relay to the host-side proxy; checked from the host: the sandbox reaches the relay's port alone`,
          }
        : { env: [], note: "no registries, so nothing on its network to reach" };
    },

    refused: () => proxy?.refused ?? [],

    exec,

    /**
     * The cut: stop the egress proxy and remove the setup relay. Nothing is
     * disconnected (gVisor would not see it): the probe in `egressLeft`
     * proves nothing on the network is left to reach.
     */
    async cutEgress() {
      await closeProxy();
      if (setupRelay && !setupRelayGone) {
        must(await docker(["rm", "--force", parts.relays.setup]), "removing the setup relay");
      }
    },

    /**
     * Null when a probe on the sandbox's network, under the sandbox's own
     * runtime, reaches what it must and nothing else; else why not. After
     * the cut: not the removed setup relay, nor the host network's gateway.
     * With the model route open: the model relay, and not those, after
     * `docker network inspect` shows the network still isolated.
     */
    async egressLeft() {
      if (!modelRelay) {
        return probe("cut", [
          ...(setupRelay
            ? [relayTarget(setupRelay, "unreachable", "the removed setup relay")]
            : []),
          ...gatewayTargets(setupRelay?.port),
        ]);
      }
      const r = must(
        await docker(["network", "inspect", "--format", "{{json .}}", network]),
        "checking the sandbox's network",
      );
      const isolation = isolationFailure(r.stdout.toString("utf8"));
      if (isolation !== null) return `docker network inspect shows ${isolation}`;
      return probe("model", [
        relayTarget(modelRelay, "connected", "the model relay"),
        ...(setupRelay ? [relayTarget(setupRelay, "unreachable", "the removed setup relay")] : []),
        ...gatewayTargets(modelRelay.port),
      ]);
    },

    /**
     * Start the model proxy and its relay on the sandbox's network, which
     * the sandbox has been on since `docker run`.
     */
    async openModelRoute(startProxy) {
      const bind = await ensureHostNetwork();
      try {
        modelProxy = await startProxy(bind);
        modelProxyAt = { host: bind, port: modelProxy.port };
      } catch (e) {
        throw failed(`starting the model proxy on ${bind}`, {
          status: null,
          stdout: Buffer.alloc(0),
          stderr: e.message,
        });
      }
      modelRelay = await startRelay("model", modelProxy.port);
      return {
        url: `http://${hostOf(modelRelay.address)}:${modelProxy.port}`,
        note: `through a relay on the isolated network ${network}`,
        isolation:
          "Isolation: checked from the host before the agent step; the sandbox reaches only the model relay's port.",
      };
    },

    /**
     * The file at `path`, as a tar `docker exec` writes from the sandbox:
     * first checked in the sandbox (a regular file, not a link, of at most
     * `maxBytes`), then, on the host, read as exactly one regular file of at
     * most `maxBytes`. Never `docker cp`, which under gVisor cannot read
     * what the sandbox wrote (#404).
     */
    async copyOut(path, { maxBytes }) {
      // The sandbox writes this output: never hold more of it than one
      // report's tar can be.
      const r = await docker(
        ["exec", "--user", "0:0", name, "sh", "-c", copyOutScript(path, maxBytes)],
        { maxOutput: maxBytes + TAR_OVERHEAD },
      );
      if (r.truncated) {
        return { error: `it is larger than ${maxBytes / 1024 / 1024} MiB (read on the host)` };
      }
      if (r.status === 4) return { error: "it is not a regular file (checked in the sandbox)" };
      if (r.status === 5) {
        return {
          error: `it is larger than ${maxBytes / 1024 / 1024} MiB (checked in the sandbox)`,
        };
      }
      if (r.status !== 0) return { missing: r };
      return singleFileOf(r.stdout, { maxBytes });
    },

    async close() {
      await closeProxy();
      if (modelProxy) {
        const p = modelProxy;
        modelProxy = null;
        await p.close();
      }
    },

    /**
     * The commands that remove every resource asked for: the sandbox first,
     * then the relays and probes (a network still in use cannot be removed),
     * then the rest, newest first.
     */
    teardown() {
      const newest = [...resources].reverse();
      const container = ([kind]) => kind === "container";
      const ordered = [
        ...newest.filter((r) => container(r) && r[1] === name),
        ...newest.filter((r) => container(r) && r[1] !== name),
        ...newest.filter((r) => !container(r)),
      ];
      return ordered.map(([kind, n]) => ({
        what: `${kind} ${n}`,
        cmd: "docker",
        args:
          kind === "container"
            ? ["rm", "--force", "--volumes", n]
            : kind === "network"
              ? ["network", "rm", n]
              : ["image", "rm", "--force", n],
      }));
    },
  };

  function exec(script, { env = [], workdir = "/workspace", user } = {}) {
    const { args, childEnv } = envArgs(env, plan.launch?.secretEnv ?? [], "--env");
    const runAs = user ?? (asAgent ? AGENT_USER : null);
    return docker(
      [
        "exec",
        ...(runAs ? ["--user", runAs] : []),
        ...args,
        ...(workdir ? ["--workdir", workdir] : []),
        name,
        "sh",
        "-c",
        script,
      ],
      { env: childEnv },
    );
  }

  /**
   * A Custom harness's package, installed while the sandbox holds nothing of
   * the target's, through the setup proxy: its install scripts reach the npm
   * registry and the recipe's registries alone. Then the proxy allows the
   * recipe's registries alone, and every connection open is ended, or, with
   * none, the proxy and its relay are gone, all before anything is copied in.
   * @param {string[]} registries the recipe's own
   */
  async function installPackage(registries) {
    must(
      await exec(sandboxNpmInstall(plan.installLayer), {
        env: proxyEnv,
        workdir: "/",
        user: "0:0",
      }),
      `installing ${plan.installLayer.npm} in the sandbox`,
      { showOutput: true },
    );
    if (registries.length) {
      proxy.narrow(registries);
      return;
    }
    await closeProxy();
    must(await docker(["rm", "--force", parts.relays.setup]), `removing the ${NPM_REGISTRY} relay`);
    setupRelayGone = true;
    proxyEnv = [];
  }

  /** `docker run` of the sandbox, on its one network, idle until a step execs. */
  async function runSandbox(what) {
    volumesStored = false;
    must(
      await docker([
        "run",
        "--detach",
        "--init",
        "--name",
        name,
        ...labels,
        ...(runtime.dockerRuntime ? ["--runtime", runtime.dockerRuntime] : []),
        "--network",
        network,
        "--security-opt",
        "no-new-privileges",
        ...sandboxLimits({ memoryBytes: totalmem(), cpus: availableParallelism() }),
        "--workdir",
        "/workspace",
        // Ends on its own, so a sandbox whose Launcher was killed before
        // its teardown does not run on.
        "--entrypoint",
        "sleep",
        sandboxImage,
        String(lifetime),
      ]),
      what,
    );
    if (onFact) {
      const mounts = must(await docker(mountsArgs(name)), "reading the container's volumes");
      const names = volumeNames(mounts);
      if (names === null) {
        throw new StepFailed(["FAILED  the container's volumes could not be read.", ENDS_HERE]);
      }
      volumes = [...new Set([...volumes, ...names])];
      await onFact({ type: "volumes", names: volumes });
      volumesStored = true;
    }
    if (asAgent) {
      must(
        await docker([
          "exec",
          "--user",
          "0:0",
          "--workdir",
          "/",
          name,
          "sh",
          "-c",
          MAKE_AGENT_HOME,
        ]),
        "making the agent's home",
      );
    }
  }

  async function closeProxy() {
    if (proxy) {
      const p = proxy;
      proxy = null;
      await p.close();
    }
  }

  /** An address as a URL host. */
  function hostOf(address) {
    return address.includes(":") ? `[${address}]` : address;
  }

  /** Check from the host that `docker inspect` shows the sandbox on `net` alone. */
  async function onAlone(net, what) {
    const r = must(
      await docker([
        "container",
        "inspect",
        "--format",
        "{{json .NetworkSettings.Networks}}",
        name,
      ]),
      "checking the sandbox's networks",
    );
    let attached = null;
    try {
      const parsed = JSON.parse(r.stdout.toString("utf8").trim() || "null");
      if (parsed && typeof parsed === "object") attached = Object.keys(parsed);
    } catch {
      attached = null;
    }
    const left =
      attached === null
        ? "docker inspect shows an unknown network state"
        : attached.some((n) => n !== net)
          ? `docker inspect shows the sandbox on ${attached.filter((n) => n !== net).join(", ")}`
          : null;
    if (left !== null) {
      throw new StepFailed([`FAILED  the sandbox is not on ${what} alone: ${left}.`, ENDS_HERE]);
    }
  }

  /** A probe target on a relay. */
  function relayTarget(relay, want, what) {
    return { host: relay.address, port: relay.port, want, what };
  }

  /** The host network's gateway, on the proxy's port when there is one, and on another. */
  function gatewayTargets(port) {
    return [...(port ? [port] : []), OTHER_HOST_PORT].map((p) => ({
      host: hostGateway,
      port: p,
      want: "unreachable",
      what: "the host network's gateway",
    }));
  }

  /**
   * The ordinary bridge network the relays reach the host on, created once,
   * and its gateway: the host address the host-side proxies listen on.
   */
  async function ensureHostNetwork() {
    if (hostNetwork) return hostGateway;
    hostNetwork = parts.hostNetwork;
    resources.push(["network", hostNetwork]);
    must(
      await docker(["network", "create", ...labels, hostNetwork]),
      "creating the relays' host network",
    );
    const inspect = must(
      await docker(["network", "inspect", "--format", "{{json .IPAM.Config}}", hostNetwork]),
      "reading the relays' host network's gateway",
    );
    // A dual-stack bridge lists an IPv6 config too: the proxies go on the
    // IPv4 gateway, the address the relay forwards to.
    const gateway = ipv4GatewayOf(inspect.stdout.toString("utf8"));
    if (gateway === null) {
      throw new StepFailed([
        "FAILED  the relays' host network has no IPv4 gateway address to put a proxy on.",
        ENDS_HERE,
      ]);
    }
    hostGateway = gateway;
    return gateway;
  }

  /**
   * Create an `--internal` network in the `isolated` gateway mode, on a
   * per-run subnet (another candidate when one overlaps a network on this
   * host), and check from the host that `docker network inspect` shows it
   * so, with no gateway address.
   */
  async function isolatedNetwork(net, what) {
    resources.push(["network", net]);
    const tried = [];
    for (const candidate of subnetCandidates(id)) {
      const r = await docker([
        "network",
        "create",
        "--internal",
        ...ISOLATED_OPTIONS.flatMap((o) => ["--opt", o]),
        "--subnet",
        `${candidate}.0/24`,
        "--ip-range",
        `${candidate}.128/25`,
        ...labels,
        net,
      ]);
      if (r.status === 0) {
        prefix = candidate;
        break;
      }
      if (!/overlap/i.test(r.stderr)) must(r, `creating ${what}`);
      tried.push(`${candidate}.0/24`);
    }
    if (prefix === null) {
      throw new StepFailed([
        `FAILED  no free subnet for the sandbox's network: tried ${tried.join(", ")}, and each overlaps a network on this host.`,
        ENDS_HERE,
      ]);
    }
    const r = must(
      await docker(["network", "inspect", "--format", "{{json .}}", net]),
      `checking ${what}`,
    );
    const why = isolationFailure(r.stdout.toString("utf8"));
    if (why !== null) {
      throw new StepFailed([
        `FAILED  ${what} is not isolated: docker network inspect shows ${why}.`,
        ENDS_HERE,
      ]);
    }
  }

  /** The fixed address of a relay or a probe on the sandbox's network. */
  function fixedAddress(container) {
    return `${prefix}.${FIXED_HOSTS[container]}`;
  }

  /**
   * The relay image, built once from the pinned node image and the
   * digest-checked relay script, its context sent on stdin.
   */
  async function ensureRelayImage() {
    if (relayImage) return relayImage;
    const context = relayBuildContext();
    relayImage = parts.relayImage;
    resources.push(["image", relayImage]);
    must(
      await docker(["build", ...labels, "--tag", relayImage, "--network", "none", "-"], {
        stdin: context,
      }),
      "building the relay image",
      { showOutput: true },
    );
    return relayImage;
  }

  /**
   * Start the relay on the sandbox's network, at its fixed address, and on
   * the host network, forwarding `port` to the host-side proxy on the host
   * network's gateway; return its address and port. It listens on that one
   * port, the proxy's own number.
   */
  async function startRelay(phase, port) {
    const relay = parts.relays[phase];
    const address = fixedAddress(`relay-${phase}`);
    const image = await ensureRelayImage();
    resources.push(["container", relay]);
    must(
      await docker([
        "run",
        "--detach",
        "--name",
        relay,
        ...labels,
        // The host network is its default route; the sandbox's has none.
        "--network",
        `name=${hostNetwork},gw-priority=1`,
        "--network",
        `name=${network},ip=${address}`,
        // The forwarder never exits by itself, so a killed Launcher's relay
        // would forward until the next run's sweep.
        ...relayOptions("timeout"),
        image,
        String(lifetime),
        "node",
        RELAY_SCRIPT_PATH,
        "forward",
        String(port),
        hostGateway,
        String(port),
      ]),
      `starting the ${phase} relay`,
    );
    return { address, port };
  }

  /**
   * Run a launcher-owned probe on the sandbox's network, at its own fixed
   * address, under the sandbox's own runtime (so a runtime that sees the
   * network otherwise than Docker says fails here), and return why its
   * answer fails, or null. It runs the relay image alone: no code of the
   * target's.
   * @param {string} phase
   * @param {import("./relay.mjs").ProbeTarget[]} targets
   */
  async function probe(phase, targets) {
    const container = parts.probes[phase];
    const image = await ensureRelayImage();
    resources.push(["container", container]);
    const r = must(
      await docker([
        "run",
        "--rm",
        "--name",
        container,
        ...labels,
        ...(runtime.dockerRuntime ? ["--runtime", runtime.dockerRuntime] : []),
        "--network",
        `name=${network},ip=${fixedAddress(`probe-${phase}`)}`,
        ...relayOptions(),
        image,
        RELAY_SCRIPT_PATH,
        "probe",
        ...targets.flatMap((t) => [t.host, String(t.port)]),
      ]),
      `probing the sandbox's network (${phase})`,
    );
    return probeFailure(r.stdout.toString("utf8"), targets);
  }

  async function setupEgress(registries) {
    const bind = hostGateway;
    try {
      proxy = await startEgressProxy({ registries, bind });
    } catch (e) {
      throw failed(`starting the setup registry proxy on ${bind}`, {
        status: null,
        stdout: Buffer.alloc(0),
        stderr: e.message,
      });
    }
    setupRelay = await startRelay("setup", proxy.port);
    const url = `http://${hostOf(setupRelay.address)}:${proxy.port}`;
    proxyEnv = [
      ...["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].map((v) => `${v}=${url}`),
      "NO_PROXY=localhost,127.0.0.1",
      "no_proxy=localhost,127.0.0.1",
    ];
  }
}

/**
 * Each relay's and probe's host number on the sandbox's /24: its own, below
 * Docker's dynamic range (.128 and up), and never given to another.
 */
const FIXED_HOSTS = Object.freeze({
  "relay-setup": 10,
  "probe-setup": 11,
  "probe-cut": 12,
  "relay-model": 13,
  "probe-model": 14,
});

/** How many subnets a run tries for the sandbox's network. */
const SUBNET_TRIES = 5;

/**
 * The /24 prefixes a run tries for the sandbox's network, in order, chosen
 * from its id inside 198.18.0.0/15: a range set aside for testing, which
 * Docker's default pools never hand out and few LANs or VPNs use.
 * @param {string} id the run's hex id
 */
export function subnetCandidates(id) {
  const start = Number.parseInt(id.slice(0, 4), 16) % 512;
  return Array.from({ length: SUBNET_TRIES }, (_, i) => {
    const k = (start + i * 131) % 512;
    return `198.${18 + (k >> 8)}.${k & 255}`;
  });
}

/** Room for a tar's headers, padding and end blocks around one file. */
export const TAR_OVERHEAD = 64 * 1024;

/**
 * The script that checks the report at `path` in the sandbox and writes it
 * as a tar of that one file: exit 3 when there is none, 4 when it is not a
 * regular file, 5 when it is larger than `maxBytes`.
 * @param {string} path an absolute path the launcher names, with no quote
 * @param {number} maxBytes
 */
export function copyOutScript(path, maxBytes) {
  const dir = path.slice(0, path.lastIndexOf("/")) || "/";
  const base = path.slice(path.lastIndexOf("/") + 1);
  return [
    `p=${path};`,
    `if [ ! -e "$p" ] && [ ! -L "$p" ]; then echo "no file at $p" >&2; exit 3; fi;`,
    `{ [ -f "$p" ] && [ ! -L "$p" ]; } || exit 4;`,
    `[ "$(wc -c < "$p")" -le ${maxBytes} ] || exit 5;`,
    `exec tar -c -f - -C ${dir} ${base}`,
  ].join(" ");
}

/**
 * The first IPv4 gateway in `docker network inspect --format {{json
 * .IPAM.Config}}`, or null.
 * @param {string} text
 */
export function ipv4GatewayOf(text) {
  let configs;
  try {
    configs = JSON.parse(text.trim());
  } catch {
    return null;
  }
  if (!Array.isArray(configs)) return null;
  for (const c of configs) {
    const g = typeof c?.Gateway === "string" ? c.Gateway : "";
    if (isIPv4(g)) return g;
  }
  return null;
}

/**
 * Why `docker network inspect --format {{json .}}` does not show an
 * internal network in the isolated gateway mode with no gateway address,
 * or null when it does.
 * @param {string} text
 */
export function isolationFailure(text) {
  let net;
  try {
    net = JSON.parse(text.trim());
  } catch {
    return "output that is not JSON";
  }
  if (Array.isArray(net) && net.length === 1) net = net[0];
  if (!net || typeof net !== "object") return "no network";
  if (net.Internal !== true) return "it is not internal";
  const options = net.Options && typeof net.Options === "object" ? net.Options : {};
  for (const o of ISOLATED_OPTIONS) {
    const [key] = o.split("=");
    const value = typeof options[key] === "string" ? options[key] : "";
    if (value !== "isolated") return `${key} as ${JSON.stringify(value)}, not isolated`;
  }
  const configs = Array.isArray(net.IPAM?.Config) ? net.IPAM.Config : [];
  const gateway = configs
    .map((c) => (typeof c?.Gateway === "string" ? c.Gateway : ""))
    .find(Boolean);
  if (gateway) return `the gateway address ${gateway}`;
  return null;
}
