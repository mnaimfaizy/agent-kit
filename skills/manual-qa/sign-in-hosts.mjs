// Which hosts `web.mjs` may send a sign-in value to, and whether a request
// carries one (ADAPTER.md "Where a sign-in value may go"; DESIGN.md "A sign-in
// value goes only to a checked host").

import { hostVerdict } from "./adapter.mjs";
import { encodedForms } from "./http.mjs";

/** A shorter value is looked for only as a whole value: `123` is in half of all timestamps. */
const MIN_PART_LENGTH = 4;
/** How many layers of URL-encoding are read: a form field can hold a URL that holds one. */
const LAYERS = 3;
const NETWORK = ["http:", "https:", "ws:", "wss:"];

const hostnameOf = (url) => url.hostname.toLowerCase().replace(/\.$/, "");
const isLocal = (host) => hostVerdict(host).verdict === "local";

/**
 * Whether the driver may take a host given on its command line: the person confirmed it,
 * so only what a confirmation cannot open is refused. Returns the hostname, or why not.
 * @param {string} given
 * @param {"hosted" | "sign-in-service"} kind
 * @returns {{host: string} | {refused: string}}
 */
export function checkedHost(given, kind) {
  const { verdict, host, why } = hostVerdict(given, {
    target: "url",
    confirmed: given,
    testProject: kind === "sign-in-service",
  });
  return (verdict === kind || verdict === "local") && host ? { host } : { refused: why };
}

/** Percent-escapes read one run at a time, so one malformed escape hides no other. */
const unescapeUrl = (text) =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
    Buffer.from(run.replaceAll("%", ""), "hex").toString("utf8"),
  );
const unescapeJson = (text) =>
  text
    .replace(/\\u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\//g, "/");

/** A text as sent, and as each layer of encoding on it reads. */
function readings(text) {
  const all = new Set([text, unescapeJson(text)]);
  let layer = [...all];
  for (let i = 0; i < LAYERS; i += 1) {
    layer = layer.flatMap((t) => [unescapeUrl(t), unescapeUrl(t.replaceAll("+", " "))]);
    layer.push(...layer.map(unescapeJson));
    layer = [...new Set(layer)].filter((t) => !all.has(t));
    if (!layer.length) break;
    for (const t of layer) all.add(t);
  }
  return [...all];
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a text holds a value, by the rule its variable's name sets. */
function holds(texts, { value, exact }) {
  const forms = encodedForms(value);
  if (!exact && value.length >= MIN_PART_LENGTH) {
    const lowered = forms.map((form) => form.toLowerCase());
    return texts.some((text) => lowered.some((form) => text.toLowerCase().includes(form)));
  }
  const whole = new RegExp(
    `(?:^|[=:,;>"'\\s])(?:${forms.map(escapeRegExp).join("|")})(?:$|[&:,;<"'\\s\\]}])`,
    exact ? "" : "i",
  );
  return texts.some((text) => whole.test(text));
}

/**
 * The rule for one run.
 * @param {{base: string, hosts?: string[], held: {value: string, exact: boolean, names: string[]}[]}} given
 *   `base` counts only when the host rule itself lets a run sign in there; `hosts` are the
 *   hostnames `checkedHost` returned
 */
export function signInGuard({ base, hosts = [], held }) {
  const own = checkedHost(new URL(base).hostname, "hosted");
  const allowed = new Set([...hosts, ...("host" in own ? [own.host] : [])]);
  /** @param {string} address */
  const allows = (address) => {
    let url;
    try {
      url = new URL(address);
    } catch {
      return false;
    }
    if (!NETWORK.includes(url.protocol)) return true;
    const host = hostnameOf(url);
    return allowed.has(host) || isLocal(host);
  };
  return {
    allows,
    /**
     * The variables whose value a request to a host this run has not checked carries, or
     * null when it may go. An empty list: its body could not be read, so it may not.
     * @param {{url: string, headers?: Record<string, string>, body?: Buffer | string | null}} request
     *   `body` is null when the request has one that could not be read
     * @returns {string[] | null}
     */
    carried({ url, headers = {}, body = "" }) {
      if (allows(url)) return null;
      const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
      const basic = lines.flatMap((line) => {
        const [, encoded] = /\bBasic\s+([\w+/=-]+)/i.exec(line) ?? [];
        return encoded ? [Buffer.from(encoded, "base64").toString("utf8")] : [];
      });
      const parts = [url, ...lines, ...basic, body?.toString("utf8") ?? ""];
      const texts = parts.filter(Boolean).flatMap(readings);
      const names = held.filter((one) => holds(texts, one)).flatMap((one) => one.names);
      if (names.length) return [...new Set(names)].sort();
      return body === null ? [] : null;
    },
    /**
     * A policy that closes a worker's sockets to any other host: the driver can read what
     * a page's socket sends, but not a worker's.
     */
    workerPolicy: `connect-src http: https: blob: data: ${[
      "localhost",
      "*.localhost",
      "127.0.0.1",
      "*.test",
      ...allowed,
    ]
      .flatMap((host) => [`ws://${host}:*`, `wss://${host}:*`])
      .join(" ")}`,
  };
}
