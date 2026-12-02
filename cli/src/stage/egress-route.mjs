// The weaker form of the key and network Guards (ADR 0025), for a harness the
// model proxy cannot front (Cursor CLI): the sandbox's one route out is the
// Launcher's allowlist proxy, to the harness's own hosts; the vendor key sits
// in the sandbox; and a Stage result or bundle holding the key is refused.

import { startEgressProxy } from "../deep-scan/egress.mjs";
import { StepFailed } from "../deep-scan/steps.mjs";
import { tarOf } from "../deep-scan/tar.mjs";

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

/** The exit status of `bundleKeyScript` when the commits hold the key. */
export const KEY_FOUND = 7;

/** The exit status of `bundleKeyScript` when the repository replaces objects. */
export const REPLACED = 8;

/**
 * The sandbox script that exits `KEY_FOUND` when the agent's commits hold the
 * key in any form: their messages, authors and every object they add (binary files included).
 * `forms` is the file in the sandbox that holds the forms, one per line.
 * @param {string} commit  the base commit
 * @param {string} workspace
 * @param {string} forms
 */
export function bundleKeyScript(commit, workspace, forms) {
  return [
    "set -e",
    `cd ${workspace}`,
    // Config and attributes are the agent's: none is read (no textconv, no
    // external diff, no .gitattributes), and every object the commits add is
    // read raw, binary included, not what a diff chooses to show.
    "export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_NO_REPLACE_OBJECTS=1",
    // `git bundle` ships the real objects whatever refs/replace or a graft
    // says, so a repository that has either was not scanned as it is bundled.
    `if [ -n "$(git for-each-ref refs/replace)" ] || [ -e "$(git rev-parse --git-path info/grafts)" ]; then rm -f ${forms}; exit ${REPLACED}; fi`,
    `if { git -c core.hooksPath=/dev/null log --format=fuller --no-color --no-textconv --no-ext-diff ${commit}..HEAD; git -c core.hooksPath=/dev/null rev-list --objects ${commit}..HEAD | cut -d' ' -f1 | git cat-file --batch; } | grep -aqF -f ${forms}; then rm -f ${forms}; exit ${KEY_FOUND}; fi`,
    `rm -f ${forms}`,
  ].join("\n");
}

/**
 * The weaker form's last Guard: a Stage result, or a commit of the agent's,
 * that holds the key (in any form keyForms names) fails the run, with nothing
 * written. The message never repeats the key.
 */
export async function refuseHeldKey({ driver, definition, commit, credential, result }) {
  const refused = (what) =>
    new StepFailed([
      `FAILED  the ${what} holds the model credential, which sat in the sandbox (the weaker form, ADR 0025). Nothing was taken.`,
    ]);
  if (holdsKey(result, credential)) throw refused("Stage result");
  if (!definition.WRITES_BUNDLE) return;
  const forms = "/agent-kit/key-forms.txt";
  await driver.copyIn(
    tarOf([
      { path: "agent-kit", dir: true },
      { path: forms.slice(1), data: Buffer.from(`${keyForms(credential).join("\n")}\n`, "utf8") },
    ]),
    "checking the commits for the key",
  );
  const found = await driver.exec(bundleKeyScript(commit, definition.WORKSPACE, forms), {
    workdir: null,
  });
  if (found.status === KEY_FOUND) throw refused("agent's commits");
  if (found.status === REPLACED) {
    throw new StepFailed([
      "FAILED  the agent's repository replaces objects (refs/replace or info/grafts), so its commits cannot be checked for the model credential as they are bundled. Nothing was taken.",
    ]);
  }
}
