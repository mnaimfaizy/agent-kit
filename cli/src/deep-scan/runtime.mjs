// Sandbox runtime selection for the Deep scan launcher (#368, ADR 0018).
// The rule: the target never shares a kernel with the host OS or with the
// maintainer's other environments. The launcher chooses the runtime itself,
// from checks made on the host (the runtimes' own CLIs and Docker's runtime
// registry), never from a check inside the sandbox, which the target could
// fake. Preference: Docker Sandboxes (0.55.0 or later), then Kata or Firecracker (Linux), then
// gVisor (Linux, release-20261102 or later), the last two on Docker Engine
// 28.0 or later, whose isolated gateway mode leaves the host no address on a
// sandbox network (#404). A Mac uses Docker Sandboxes: Docker Desktop for macOS has no way
// to keep a container from the host's services. Everything else is refused,
// and there is no override. Every probe here only reads: nothing is started.

import { firstLine } from "../exec.mjs";
import { CLI_VERSION } from "../tags.mjs";

export const RUNTIMES_DOCS_URL = `https://github.com/mnaimfaizy/agent-kit/blob/v${CLI_VERSION}/docs/security-audit.md#sandbox-runtimes`;

/** The lines every runtime refusal ends with: what is accepted, and the CI path. */
export const ACCEPTED_LINES = Object.freeze([
  "Accepted runtimes: Docker Sandboxes (sbx) 0.55.0 or later; Kata Containers or Firecracker on Linux; gVisor (runsc) release-20261102 or later on Linux; the last two on Docker Engine 28.0 or later.",
  "There is no override: on a host without one of them, use the CI path.",
  "CI path: the deep-scan reusable workflow runs the scan in a gVisor container on an ephemeral GitHub-hosted runner.",
]);

const PLATFORMS = { linux: "Linux", darwin: "macOS", win32: "Windows" };

/**
 * The oldest Docker Sandboxes deep-scan runs on. Before 0.55.0, sbx's host-side
 * key injection sent a stored API key to the domains a third-party kit named,
 * not the ones the developer approved (CVE-2026-136998).
 */
export const MIN_SBX = Object.freeze({ major: 0, minor: 55, patch: 0 });
const MIN_SBX_TEXT = `${MIN_SBX.major}.${MIN_SBX.minor}.${MIN_SBX.patch}`;

/**
 * Refusal lines when `sbx version`'s output names a version older than
 * MIN_SBX or none that can be read (as in "sbx version v0.54.0 4bec4a5c"),
 * else null.
 * @param {string} text
 * @returns {string[] | null}
 */
export function sbxProblem(text) {
  const m = /(?:^|\s)v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/.exec(text);
  const upgrade = `Upgrade Docker Sandboxes (sbx) to ${MIN_SBX_TEXT} or later, then run deep-scan again.`;
  if (!m) {
    return [
      `Could not read the Docker Sandboxes version from \`sbx version\` (${JSON.stringify(firstLine(text))}); deep-scan runs it only on ${MIN_SBX_TEXT} or later (CVE-2026-136998).`,
      upgrade,
    ];
  }
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // A pre-release of the minimum (0.55.0-rc.1) sorts before it (semver).
  const pre = m[4];
  const ok =
    major !== MIN_SBX.major
      ? major > MIN_SBX.major
      : minor !== MIN_SBX.minor
        ? minor > MIN_SBX.minor
        : patch > MIN_SBX.patch || (patch === MIN_SBX.patch && !pre);
  if (ok) return null;
  return [
    `Docker Sandboxes (sbx) ${major}.${minor}.${patch}${pre ?? ""} is older than ${MIN_SBX_TEXT}, the oldest deep-scan runs on: before ${MIN_SBX_TEXT} sbx could send a stored API key to domains the developer never approved (CVE-2026-136998).`,
    upgrade,
  ];
}

/**
 * The oldest gVisor (runsc) release deep-scan runs on. An older runsc cannot
 * start a container on Docker Engine 28 or later: it stops with "cannot run
 * with network enabled in root network namespace" (seen with Ubuntu's
 * `runsc` 0.0~20240729 on Docker Engine 29, #435).
 *
 * Source: gVisor's release notes, https://github.com/google/gvisor/releases.
 * No note there could be read when this was set (the build has no network),
 * so none is cited as the fix. The value is release-20261102.0, the oldest
 * release verified on Docker Engine 28 and later (the CI workflows pin it).
 * Lower it only to a release whose note names the fix for that error.
 */
export const MIN_RUNSC = Object.freeze({ release: 20261102 });
export const MIN_RUNSC_TEXT = `release-${MIN_RUNSC.release}`;

/** Where to get a current gVisor: its own apt repository, not the distribution's package. */
const RUNSC_INSTALL = `Install a current gVisor release from gVisor's own apt repository (https://gvisor.dev/docs/user_guide/install/), not your distribution's \`runsc\` package, then run deep-scan again.`;

/**
 * The release `runsc --version` names: the date and the point release, or
 * null. Reads the first line only, in the forms seen in practice:
 * "runsc version release-20261102.0" (gVisor's builds and apt repository) and
 * "runsc version 0.0~20240729" (the Debian and Ubuntu package).
 * @param {string} text
 * @returns {{ date: number, point: number, label: string } | null}
 */
export function runscRelease(text) {
  const line = String(text ?? "").split(/\r\n|\r|\n/, 1)[0];
  const m = /(?:release-|~)(\d{8})(?:\.(\d+))?(?!\d)/.exec(line);
  if (!m) return null;
  return {
    date: Number(m[1]),
    point: Number(m[2] ?? 0),
    label: `release-${m[1]}${m[2] === undefined ? "" : `.${m[2]}`}`,
  };
}

/**
 * Refusal lines when `runsc --version`'s output names a release older than
 * MIN_RUNSC or none that can be read (as in "runsc version VERSION_MISSING",
 * from a source build), else null.
 * @param {string} text
 * @returns {string[] | null}
 */
export function runscProblem(text) {
  const found = runscRelease(text);
  if (!found) {
    return [
      `Could not read the gVisor version from \`runsc --version\` (${JSON.stringify(
        String(text ?? "")
          .split(/\r\n|\r|\n/, 1)[0]
          .trim(),
      )}); deep-scan runs gVisor only on ${MIN_RUNSC_TEXT} or later.`,
      RUNSC_INSTALL,
    ];
  }
  if (found.date >= MIN_RUNSC.release) return null;
  return [
    `gVisor (runsc) ${found.label} is older than ${MIN_RUNSC_TEXT}, the oldest deep-scan runs on: older releases cannot start a container on Docker Engine 28 or later ("cannot run with network enabled in root network namespace").`,
    RUNSC_INSTALL,
  ];
}

/** The oldest Docker Engine deep-scan runs Kata, Firecracker or gVisor on. */
export const MIN_DOCKER_ENGINE = Object.freeze({ major: 28, minor: 0 });

/**
 * @typedef {{ id: "sbx" | "kata" | "firecracker" | "gvisor",
 *   name: string, dockerRuntime?: string }} Runtime
 */

/**
 * Choose the sandbox runtime from the host, or refuse.
 * @param {{ runner: import("../exec.mjs").Runner, platform: string }} opts
 * @returns {{ runtime: Runtime } | { refused: string[] }}
 */
export function selectRuntime({ runner, platform }) {
  const host = PLATFORMS[platform] ?? platform;

  const sbxVersion = runner("sbx", ["version"]);
  let sbxNote = [];
  if (sbxVersion.status === 0) {
    const old = sbxProblem(sbxVersion.stdout.toString("utf8"));
    if (old === null) return { runtime: { id: "sbx", name: "Docker Sandboxes (sbx)" } };
    sbxNote = old;
  }

  const info = dockerInfo(runner);
  // A Mac's one accepted runtime is Docker Sandboxes: say so in every refusal.
  const mac =
    platform === "darwin" && sbxNote.length === 0
      ? [
          "On macOS, deep-scan runs on Docker Sandboxes (sbx), whose per-sandbox policy lets the sandbox reach the model proxy's port alone: install it. Docker Desktop for macOS has no way to keep a container from your machine's other services.",
        ]
      : [];
  const refuse = (...lines) => ({ refused: [...sbxNote, ...lines, ...mac, ...ACCEPTED_LINES] });

  if (platform === "linux" && info.ok) {
    const install =
      "Install one of: gVisor (runsc), Kata Containers or Firecracker, each registered as a Docker runtime, or Docker Sandboxes (sbx).";
    // Refused before any registered runtime is read: a runtime in Desktop's VM
    // does not keep its containers from the host's services.
    if (info.os === "Docker Desktop") {
      if (sbxNote.length) return refuse();
      return refuse(
        "Docker (Docker Desktop) on Linux is not an accepted sandbox runtime: its one VM is shared by every container.",
        install,
      );
    }
    let runscNote = [];
    const viaDocker = (id, label, pattern, cli) => {
      const name = registered(info.runtimes, pattern, id === "kata" ? FIRECRACKER : null);
      if (name === null) return null;
      const probe = runner(cli, ["--version"]);
      if (probe.status !== 0) return null;
      // Only gVisor's version matters: an old runsc cannot start a container
      // on Docker Engine 28 or later. It is not read for Kata or Firecracker.
      if (id === "gvisor") runscNote = runscProblem(String(probe.stdout ?? "")) ?? [];
      return {
        runtime: { id, name: `${label}, as the Docker runtime "${name}"`, dockerRuntime: name },
      };
    };
    const chosen =
      viaDocker("kata", "Kata Containers", KATA, "kata-runtime") ??
      viaDocker("firecracker", "Firecracker", FIRECRACKER, "firecracker") ??
      viaDocker("gvisor", "gVisor (runsc)", RUNSC, "runsc");
    if (chosen) {
      const old = engineTooOld(info.version);
      if (old === null && runscNote.length === 0) return chosen;
      // Both problems at once are both reported, so one run tells the whole story.
      const engineNote =
        old === null
          ? []
          : [
              old === "unknown"
                ? `Docker Engine's version is unknown (docker info shows ${JSON.stringify(info.version)}), and deep-scan runs ${chosen.runtime.name} only on ${MIN} or later: from ${MIN} a sandbox network can leave the host no address on it.`
                : `Docker Engine ${info.version} is older than ${MIN}, the oldest deep-scan runs ${chosen.runtime.name} on: from ${MIN} a sandbox network can leave the host no address on it.`,
              `Upgrade Docker Engine to ${MIN} or later, or use Docker Sandboxes (sbx).`,
            ];
      return refuse(...runscNote, ...engineNote);
    }
    // An old sbx is installed: say to upgrade it, not to install one.
    if (sbxNote.length) return refuse();
    return refuse(
      "Plain Docker on Linux shares the host's kernel with the target, so it is not an accepted sandbox runtime.",
      install,
    );
  }

  if (sbxNote.length) return refuse();

  if (
    platform === "win32" &&
    info.ok &&
    info.os === "Docker Desktop" &&
    /wsl2?\b|microsoft/i.test(info.kernel)
  ) {
    return refuse(
      "Docker Desktop on Windows with the WSL 2 backend is not an accepted sandbox runtime.",
      "Its VM shares one Linux kernel and network namespace with your other WSL distros, so the target would share a kernel with them and could reach their network.",
      "Install Docker Sandboxes (sbx), which gives each sandbox its own microVM.",
    );
  }

  if (info.ok) {
    return refuse(
      `Docker (${info.os || "unknown"}) on ${host} is not an accepted sandbox runtime.`,
    );
  }
  return refuse(
    `No accepted sandbox runtime found on this ${host} host.`,
    ...(info.error ? [`docker info failed: ${info.error}`] : []),
  );
}

const MIN = `${MIN_DOCKER_ENGINE.major}.${MIN_DOCKER_ENGINE.minor}`;

/**
 * Null when Docker Engine `version` (`docker info`'s ServerVersion, such as
 * "28.5.1" or "29.0.0-rc.1") is at least the minimum, "old" when it is
 * older, "unknown" when it cannot be read.
 */
function engineTooOld(version) {
  const m = /^(\d+)\.(\d+)(?:\D|$)/.exec(version);
  if (!m) return "unknown";
  const [major, minor] = [Number(m[1]), Number(m[2])];
  const { major: needMajor, minor: needMinor } = MIN_DOCKER_ENGINE;
  return major > needMajor || (major === needMajor && minor >= needMinor) ? null : "old";
}

// Kata with the Firecracker hypervisor (`kata-fc`) often shares Kata's shim
// path, so a runtime whose name says Firecracker is never counted as Kata.
const FIRECRACKER = /firecracker|kata-fc/i;
const KATA = /kata/i;
const RUNSC = /runsc/i;

/**
 * The first Docker runtime whose name or path matches `pattern`, by name, or
 * null. A runtime whose name matches `exclude` is skipped.
 */
function registered(runtimes, pattern, exclude = null) {
  for (const [name, spec] of Object.entries(runtimes)) {
    if (exclude?.test(name)) continue;
    const path = spec && typeof spec === "object" && typeof spec.path === "string" ? spec.path : "";
    if (pattern.test(name) || pattern.test(path)) return name;
  }
  return null;
}

/**
 * What the host's Docker Engine says about itself: its OS, kernel and
 * registered runtimes. Not installed, failing and unreadable are all "not ok".
 */
function dockerInfo(runner) {
  const r = runner("docker", ["info", "--format", "{{json .}}"]);
  if (r.status === null) return { ok: false, error: null };
  if (r.status !== 0) return { ok: false, error: firstLine(r.stderr) || `exit ${r.status}` };
  let info;
  try {
    info = JSON.parse(r.stdout);
  } catch {
    return { ok: false, error: "its output is not JSON" };
  }
  if (!info || typeof info !== "object") return { ok: false, error: "its output is not an object" };
  const text = (v) => (typeof v === "string" ? v : "");
  // Some Docker versions exit 0 when the daemon is down, and say so here.
  const serverErrors = Array.isArray(info.ServerErrors) ? info.ServerErrors.map(text) : [];
  if (serverErrors.some(Boolean)) {
    return { ok: false, error: firstLine(serverErrors.filter(Boolean).join("\n")) };
  }
  const runtimes = info.Runtimes && typeof info.Runtimes === "object" ? info.Runtimes : {};
  return {
    ok: true,
    os: text(info.OperatingSystem),
    kernel: text(info.KernelVersion),
    version: text(info.ServerVersion),
    runtimes,
  };
}
