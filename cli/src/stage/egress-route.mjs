// The weaker form of the key and network Guards (ADR 0025), for a harness the
// model proxy cannot front (Cursor CLI): the sandbox's one route out is the
// Launcher's allowlist proxy, to the harness's own hosts; the vendor key sits
// in the sandbox; and a Stage result or bundle holding the key is refused.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startEgressProxy } from "../deep-scan/egress.mjs";
import { StepFailed } from "../deep-scan/steps.mjs";

/** The hosts `plan` may reach through the allowlist proxy, or null for a model-proxy harness. */
export const egressHosts = (plan) => plan.modelRoute?.egress?.hosts ?? null;

/**
 * What a Stage brief says of the sandbox's one route out: the model proxy, or
 * on the weaker form the allowlist proxy, with the key's rule for the agent.
 * @param {{ modelRoute?: { egress?: { hosts: string[] } } }} shape
 */
export function routeSentence(shape) {
  return egressHosts(shape) === null
    ? "Your only network route is the Launcher's model proxy"
    : "Your only network route is the Launcher's allowlist proxy, which reaches the model host alone, and your API key sits in this sandbox: never write it, or any encoding of it, into a file, a commit or your result, since a Stage result or commit that holds it is refused";
}

/**
 * Open the one route out: the allowlist proxy on this machine, to `hosts` on
 * port 443 alone, through the driver's relay (the slot the model proxy uses on
 * other harnesses), and the check from the host that nothing else is open.
 * @param {{ driver: object, hosts: readonly string[] }} opts
 * @returns the route (its `url` is the proxy as the sandbox reaches it) and a
 *   proxy-shaped handle whose `summary()` names what it refused.
 */
export async function openEgressRoute({ driver, hosts }) {
  let proxy = null;
  const route = await driver.openModelRoute(async (bind) => {
    const started = await startEgressProxy({
      registries: hosts.map((host) => `https://${host}`),
      bind,
    });
    proxy = {
      ...started,
      summary: () =>
        started.refused.length
          ? `closed; the allowlist proxy refused ${[...new Set(started.refused)].join(", ")}`
          : "closed; the allowlist proxy refused nothing",
      credentialRefused: () => false,
    };
    return proxy;
  });
  const extra = await driver.egressLeft();
  if (extra !== null) {
    throw new StepFailed([`FAILED  more than the allowlist route is open: ${extra}.`]);
  }
  return { route, proxy };
}

/**
 * The forms of `key` a leak is searched for: as it is, reversed, hex, the
 * three alignments of base64 and base64url, percent-encoded, and with a
 * separator between each character. The test is cheap, not complete: an
 * agent set on leaking can encode it another way, which the sandbox's egress
 * and the key's own spend limit are there for.
 * @param {string} key
 * @returns {string[]}
 */
export function keyForms(key) {
  const bytes = Buffer.from(key, "utf8");
  const forms = new Set([key, [...key].reverse().join("")]);
  forms.add(bytes.toString("hex"));
  forms.add(bytes.toString("hex").toUpperCase());
  forms.add(encodeURIComponent(key));
  for (const sep of [" ", "-", ".", "_", ","]) forms.add([...key].join(sep));
  for (let pad = 0; pad < 3; pad++) {
    const b64 = Buffer.concat([Buffer.alloc(pad), bytes]).toString("base64");
    // The first and last characters of a shifted run depend on its neighbours.
    const inner = b64.replace(/=+$/, "").slice([0, 2, 3][pad], -2);
    if (inner.length >= 8) {
      forms.add(inner);
      forms.add(inner.replace(/\+/g, "-").replace(/\//g, "_"));
    }
  }
  return [...forms].filter((f) => f.length >= 8);
}

/** Whether `data` holds `key` in any of its forms. */
export function holdsKey(data, key) {
  const text = Buffer.isBuffer(data) ? data.toString("latin1") : String(data);
  return keyForms(key).some((form) => text.includes(Buffer.from(form, "utf8").toString("latin1")));
}

/**
 * Git's variables for the host scan: no system or user config, no replace
 * objects, no hooks. Never the process environment: the runner supplies what
 * git needs (the scrubbed names, the model credential among them, stay out),
 * and what these git processes read is the agent's untrusted bundle.
 */
const SCAN_ENV = (empty) => ({
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: empty,
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_TERMINAL_PROMPT: "0",
});

const SCAN_MAX_BYTES = 1 << 30;

/**
 * Whether the agent's bundle holds the key in any form, scanned on the host:
 * nothing the sandbox's git, grep or PATH says is trusted. The bundle is
 * fetched into a temporary bare repository that has the base commit (copied
 * from the checkout at `root`, which the bundle's prerequisite names), with
 * no config, no hooks and no replace objects, and every object the agent's
 * commits add is read raw (commits, trees and binary blobs, never what a diff
 * or an attribute chooses to show). The temporary repository is removed on
 * every path. Returns "key", "replaced" (the bundle carries refs/replace/), or
 * null when clean; a bundle that cannot be read throws.
 * @param {{ runner: import("../exec.mjs").Runner, bundle: Buffer, root: string, commit: string, credential: string }} opts
 */
export async function scanBundleForKey({ runner, bundle, root, commit, credential }) {
  const dir = mkdtempSync(join(tmpdir(), "agent-kit-key-scan-"));
  try {
    const empty = join(dir, "empty.conf");
    const hooks = join(dir, "hooks");
    const repo = join(dir, "repo");
    const file = join(dir, "agent.bundle");
    writeFileSync(empty, "");
    mkdirSync(hooks);
    writeFileSync(file, bundle);
    const env = SCAN_ENV(empty);
    const git = async (args, input) => {
      const r = await runner.start("git", ["-c", `core.hooksPath=${hooks}`, ...args], {
        env,
        stdin: input,
        maxOutput: SCAN_MAX_BYTES,
        cwd: dir,
      });
      if (r.status !== 0 || r.truncated) {
        throw new StepFailed([
          "FAILED  the agent's commits could not be read to check them for the model credential. Nothing was taken.",
        ]);
      }
      return r.stdout;
    };
    await git(["init", "-q", "--bare", repo]);
    const inRepo = async (args, input) => git(["--git-dir", repo, ...args], input);
    await inRepo([
      "fetch",
      "-q",
      "--no-tags",
      "--no-write-fetch-head",
      root,
      `${commit}:refs/base/tip`,
    ]);
    const heads = (await git(["bundle", "list-heads", file])).toString("latin1");
    if (/ refs\/replace\//.test(heads)) return "replaced";
    await inRepo([
      "fetch",
      "-q",
      "--no-tags",
      "--no-write-fetch-head",
      file,
      "HEAD:refs/agent/tip",
    ]);
    const listed = (
      await inRepo(["rev-list", "--objects", "refs/agent/tip", "^refs/base/tip"])
    ).toString("latin1");
    const ids = listed
      .split("\n")
      .map((line) => line.split(" ")[0])
      .filter(Boolean);
    const raw = await inRepo(["cat-file", "--batch"], `${ids.join("\n")}\n`);
    return holdsKey(raw, credential) ? "key" : null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The weaker form's last Guard: a Stage result, or a commit of the agent's,
 * that holds the key (in any form keyForms names) fails the run, with nothing
 * written. The commits are scanned on the host from the bundle that came out
 * (`scanBundleForKey`), never in the sandbox. The message never repeats the key.
 * @param {{ runner: import("../exec.mjs").Runner, definition: { WRITES_BUNDLE: boolean, TAKES_FIX_PASS?: boolean }, root: string, commit: string, credential: string, result: Buffer, bundle: Buffer | null }} opts
 */
export async function refuseHeldKey({
  runner,
  definition,
  root,
  commit,
  credential,
  result,
  bundle,
}) {
  const refused = (what) =>
    new StepFailed([
      `FAILED  the ${what} holds the model credential, which sat in the sandbox (the weaker form, ADR 0025). Nothing was taken.`,
    ]);
  if (holdsKey(result, credential)) throw refused("Stage result");
  // The audit writes no commits of its own, but its Fix pass leaves one.
  if (!bundle || !(definition.WRITES_BUNDLE || definition.TAKES_FIX_PASS)) return;
  const found = await scanBundleForKey({ runner, bundle, root, commit, credential });
  if (found === "key") throw refused("agent's commits");
  if (found === "replaced") {
    throw new StepFailed([
      "FAILED  the agent's bundle replaces objects (refs/replace), so its commits cannot be checked for the model credential as they are. Nothing was taken.",
    ]);
  }
}
