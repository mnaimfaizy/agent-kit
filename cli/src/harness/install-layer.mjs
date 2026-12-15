/** An image reference that ends in a sha256 digest, with nothing else on the line. */
const BY_DIGEST = /^[^\s@]+@sha256:[0-9a-f]{64}$/;

/** The two halves of the musl check's line: its command text never holds it whole. */
const MARKER = ["agent-kit", "musl-image"];

/** The line the musl check prints. */
export const MUSL_MARKER = MARKER.join("-");

/**
 * The build step that fails on a musl image: the harness's CLI and Node are
 * glibc builds. A glibc image answers `getconf GNU_LIBC_VERSION`, even one
 * that also has the musl loader installed.
 */
const MUSL_CHECK = `RUN if ! getconf GNU_LIBC_VERSION >/dev/null 2>&1 && ls /lib/ld-musl-* >/dev/null 2>&1; then printf '%s-%s\\n' ${MARKER.join(" ")} >&2; exit 1; fi`;

export const CUSTOM_BASE =
  "node:24-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4";
const CUSTOM_BASE_PACKAGES = "bash ca-certificates curl git python3 python3-pip python3-venv";

/** Where a Custom harness's npm package goes, off the project's own path. */
const CUSTOM_PREFIX = "/opt/agent-kit/custom";

export const CUSTOM_SANDBOX_BASE =
  "node:24-trixie@sha256:2d5b3bbabeb66d5e7085875cd770003ce5f8cb1fec00843ed6f48546a22cdc85";

export const NPM_REGISTRY = "registry.npmjs.org";

const CUSTOM_PATH = `ENV PATH="${CUSTOM_PREFIX}/bin:\${PATH}"`;

/** The npm command that installs a Custom harness's package. */
const npmInstall = (npm, options = "") =>
  `npm install --global --prefix ${CUSTOM_PREFIX} --no-audit --no-fund ${options}'${npm}'`;

/**
 * @param {string} base
 */
export function sandboxNpmLayer(base) {
  return [`FROM ${base}`, CUSTOM_PATH, ""].join("\n");
}

/**
 * @param {{ npm: string }} installLayer
 */
export function sandboxNpmInstall({ npm }) {
  return [
    "command -v npm >/dev/null 2>&1 || { echo 'agent-kit: a Custom harness is installed with npm, which this image lacks: name an image with Node and npm, or none.' >&2; exit 1; }",
    npmInstall(npm, `--registry=https://${NPM_REGISTRY}/ `),
  ].join("\n");
}

/** The build step that names what a recipe's image lacks for the install. */
const NPM_CHECK =
  "RUN command -v npm >/dev/null 2>&1 || { echo 'agent-kit: a Custom harness is installed with npm, which this image lacks: name an image with Node and npm, or none.' >&2; exit 1; }";

function npmDockerfile(base) {
  return [
    `FROM ${base ?? CUSTOM_BASE}`,
    ...(base === undefined
      ? [
          `RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends ${CUSTOM_BASE_PACKAGES} && rm -rf /var/lib/apt/lists/*`,
          "ENV PIP_BREAK_SYSTEM_PACKAGES=1",
        ]
      : [NPM_CHECK]),
    CUSTOM_PATH,
    "WORKDIR /workspace",
    "",
  ].join("\n");
}

/**
 * @param {import("./claude-code.mjs").LaunchPlan["installLayer"]} installLayer
 * @returns {string}
 */
export function pinnedHarnessImage({ image }) {
  if (typeof image !== "string" || !BY_DIGEST.test(image)) {
    throw new Error(
      `the Harness image must be pinned by digest (name@sha256:<64 hex digits>), got: ${JSON.stringify(image)}`,
    );
  }
  return image;
}

/**
 * Whether the layer's build needs a network: only a Custom harness's layer on
 * the kit's base, whose packages come from Debian's mirrors. Every other
 * layer fetches nothing, and a Custom harness's npm package is installed in
 * the sandbox, never in this build, so no dependency's code runs on the host.
 * @param {string | undefined} base
 * @param {import("./claude-code.mjs").LaunchPlan["installLayer"] | { npm: string }} installLayer
 */
export function layerNeedsNetwork(base, installLayer) {
  return "npm" in installLayer && base === undefined;
}

/**
 * The harness CLI's own `bin` goes first on the path, never the image's Node,
 * so a CLI of the same name in the image never runs in the pinned one's place.
 * @param {string | undefined} base
 * @param {import("./claude-code.mjs").LaunchPlan["installLayer"] | { npm: string }} installLayer
 */
export function layerDockerfile(base, installLayer) {
  if ("npm" in installLayer) return npmDockerfile(base);
  const { env, run } = installLayer;
  return [
    `FROM ${base}`,
    MUSL_CHECK,
    `COPY --from=${pinnedHarnessImage(installLayer)} /opt/agent-kit /opt/agent-kit`,
    'ENV PATH="/opt/agent-kit/bin:${PATH}"',
    ...env.map((v) => `ENV ${v}`),
    `RUN ${run.join("\n")}`,
    "",
  ].join("\n");
}
