// The Launcher's side of a launch plan's install layer (ADR 0027, ADR 0029):
// the Harness image, by digest only, and the Dockerfile that puts the
// harness on another image, by copying `/opt/agent-kit` from it. Both Deep
// scan drivers build that with Docker: the Docker driver as its runtime's
// image, the Docker Sandboxes driver as the template it loads into sbx
// (#375). Nothing is installed from a registry at run time, except a Custom
// harness (ADR 0029), which has no Harness image: its npm package is installed
// at its exact version, by the Docker driver as the image is built, and on
// Docker Sandboxes inside the empty sandbox, where the host's Docker neither
// installs nor runs it.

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

/**
 * The base a Custom harness is installed on where no image is named, pinned by
 * digest: Node and npm. The packages add the tools a Stage and its sandbox
 * need, as the kit's Harness images hold them.
 */
export const CUSTOM_BASE =
  "node:24-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4";
const CUSTOM_BASE_PACKAGES = "bash ca-certificates curl git python3 python3-pip python3-venv";

/** Where a Custom harness's npm package goes, off the project's own path. */
const CUSTOM_PREFIX = "/opt/agent-kit/custom";

/**
 * The base a Custom harness gets on Docker Sandboxes where no image is named,
 * pinned by digest: the full Node image, which already holds what a template
 * needs (curl, git, CA certificates, bash and the shadow tools), so the build
 * on the host installs nothing.
 */
export const CUSTOM_SANDBOX_BASE =
  "node:24-trixie@sha256:2d5b3bbabeb66d5e7085875cd770003ce5f8cb1fec00843ed6f48546a22cdc85";

/** The npm registry, the one host the install inside a sandbox needs. */
export const NPM_REGISTRY = "registry.npmjs.org";

/** Puts the installed package's commands first on the sandbox's path. */
const CUSTOM_PATH = `ENV PATH="${CUSTOM_PREFIX}/bin:\${PATH}"`;

/** The npm command that installs a Custom harness's package. */
const npmInstall = (npm, options = "") =>
  `npm install --global --prefix ${CUSTOM_PREFIX} --no-audit --no-fund ${options}'${npm}'`;

/**
 * The Docker Sandboxes template layer for a Custom harness on `base`: its path
 * alone. Nothing of the file's goes into a build on the host.
 * @param {string} base
 */
export function sandboxNpmLayer(base) {
  return [`FROM ${base}`, CUSTOM_PATH, ""].join("\n");
}

/**
 * The script that installs a Custom harness's package inside a sandbox, from
 * the npm registry alone.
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

/**
 * The Dockerfile for a Custom harness (ADR 0029: it has no Harness image): its
 * npm package at the exact version, on `base`, or on the kit's own base.
 */
function npmDockerfile(base, { npm }) {
  return [
    `FROM ${base ?? CUSTOM_BASE}`,
    ...(base === undefined
      ? [
          `RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends ${CUSTOM_BASE_PACKAGES} && rm -rf /var/lib/apt/lists/*`,
          "ENV PIP_BREAK_SYSTEM_PACKAGES=1",
        ]
      : [NPM_CHECK]),
    `RUN ${npmInstall(npm)}`,
    CUSTOM_PATH,
    "WORKDIR /workspace",
    "",
  ].join("\n");
}

/**
 * The plan's Harness image. Throws unless it is named by digest: a tag alone
 * can come to mean another image.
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
 * The Dockerfile that layers a plan's `installLayer` on `base`, which must be
 * glibc Linux: the musl check, then `/opt/agent-kit` from the Harness image,
 * its `bin` (the harness's CLI alone, never its Node) first on the path, so a
 * CLI of the same name in the image never runs in the pinned one's place.
 * A Custom harness's layer installs its npm package instead, and needs no
 * `base`.
 * @param {string | undefined} base
 * @param {import("./claude-code.mjs").LaunchPlan["installLayer"] | { npm: string }} installLayer
 */
export function layerDockerfile(base, installLayer) {
  if ("npm" in installLayer) return npmDockerfile(base, installLayer);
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
