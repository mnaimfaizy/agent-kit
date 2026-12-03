// The S3 raw-folder Sink's client (#523): SigV4-signed, path-style requests over an
// injected `fetch`, mirroring the orchestrate skill's `signRequest` and `s3Sink`
// (.claude/skills/orchestrate/records.mjs), which the published CLI cannot import.
// It reads the bucket's privacy and lifecycle and creates objects, never over an
// existing one, and never writes bucket configuration. The key pair is held in this
// closure only: it is never in a log line, an error, a result or a record.

import { createHash, createHmac } from "node:crypto";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const uriEncode = (text) =>
  encodeURIComponent(text).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );

/** One request signed with AWS Signature Version 4; returns the headers to send (never `host`). */
export function signRequest({
  method,
  url,
  headers = {},
  body = "",
  region,
  service = "s3",
  accessKeyId,
  secretAccessKey,
  now,
}) {
  const target = new URL(url);
  const stamp = now.toISOString().replace(/[-:]|\.\d+/g, "");
  const day = stamp.slice(0, 8);
  const payload = sha256(body);
  const all = { host: target.host, "x-amz-date": stamp, "x-amz-content-sha256": payload };
  for (const [name, value] of Object.entries(headers))
    all[name.toLowerCase()] = String(value).trim().replace(/\s+/g, " ");
  const names = Object.keys(all).sort();
  const path = target.pathname
    .split("/")
    .map((segment) => uriEncode(decodeURIComponent(segment)))
    .join("/");
  const query = [...target.searchParams]
    .map(([k, v]) => [uriEncode(k), uriEncode(v)])
    .sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
  const signedHeaders = names.join(";");
  const canonicalRequest = [
    method,
    path,
    query,
    ...names.map((name) => `${name}:${all[name]}`),
    "",
    signedHeaders,
    payload,
  ].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", stamp, scope, sha256(canonicalRequest)].join("\n");
  const key = [day, region, service, "aws4_request"].reduce(
    (k, part) => hmac(k, part),
    `AWS4${secretAccessKey}`,
  );
  const signature = createHmac("sha256", key).update(stringToSign).digest("hex");
  const { host: _host, ...send } = all;
  return {
    headers: {
      ...send,
      authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

const RAW_ROOT = "raw/";
const xmlText = (text) =>
  text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
const s3Code = (text) => /<Code>([A-Za-z0-9]+)<\/Code>/.exec(text)?.[1] ?? null;

/**
 * The days after which the bucket's own lifecycle deletes everything under `raw/`; null
 * when no rule does. A rule counts only when it is enabled, expires by age, and covers
 * all of `raw/` (no prefix, or one `raw/` starts with); a tag or size filter reaches only
 * some objects and does not count. Of several covering rules the shortest is quoted.
 */
export function rawExpiry(xml) {
  let days = null;
  for (const [, rule] of String(xml).matchAll(/<Rule>([\s\S]*?)<\/Rule>/g)) {
    if (!/<Status>\s*Enabled\s*<\/Status>/.test(rule)) continue;
    const after = /<Expiration>[\s\S]*?<Days>\s*(\d+)\s*<\/Days>[\s\S]*?<\/Expiration>/.exec(rule);
    const n = after ? Number(after[1]) : 0;
    if (!(n >= 1)) continue;
    const filter = /<Filter>([\s\S]*?)<\/Filter>/.exec(rule)?.[1] ?? null;
    if (filter !== null && /<Tag>|<ObjectSize/.test(filter)) continue;
    const prefix =
      /<Prefix>([\s\S]*?)<\/Prefix>/.exec(
        filter ?? rule.replace(/<Expiration>[\s\S]*?<\/Expiration>/, ""),
      )?.[1] ?? "";
    if (!RAW_ROOT.startsWith(xmlText(prefix))) continue;
    days = days === null ? n : Math.min(days, n);
  }
  return days === null ? null : { days };
}

/**
 * @param {{ endpoint: string, bucket: string, region: string, accessKeyId: string, secretAccessKey: string,
 *   fetch: Function, now?: () => Date }} deps
 */
export function createS3({
  endpoint,
  bucket,
  region,
  accessKeyId,
  secretAccessKey,
  fetch,
  now = () => new Date(),
}) {
  const base = String(endpoint).replace(/\/+$/, "");
  const url = (key, query = {}) => {
    const path = `/${[bucket, ...(key ? key.split("/") : [])].map(uriEncode).join("/")}`;
    const text = Object.entries(query)
      .map(([k, v]) => `${uriEncode(k)}=${uriEncode(String(v))}`)
      .join("&");
    return `${base}${path}${text ? `?${text}` : ""}`;
  };
  const request = async (method, key, { query, headers = {}, body = "", signed = true } = {}) => {
    const target = url(key, query);
    const send = signed
      ? signRequest({
          method,
          url: target,
          headers,
          body,
          region,
          accessKeyId,
          secretAccessKey,
          now: now(),
        }).headers
      : { ...headers };
    try {
      const response = await fetch(target, {
        method,
        headers: send,
        ...(body === "" ? {} : { body }),
      });
      return { status: response.status, text: await response.text() };
    } catch (error) {
      return { status: 0, text: "", detail: error?.name ?? "error" };
    }
  };
  const detail = (r) =>
    r.status === 0
      ? `the request failed (${r.detail})`
      : `HTTP ${r.status}${s3Code(r.text) ? ` ${s3Code(r.text)}` : ""}`;
  return {
    /** Private when a signed HEAD answers and an unsigned listing is refused. */
    async privacy() {
      const head = await request("HEAD", "");
      if (head.status !== 200) return { private: null };
      const stranger = await request("GET", "", {
        query: { "list-type": 2, "max-keys": 1 },
        signed: false,
      });
      if (stranger.status === 200) return { private: false };
      return { private: stranger.status === 401 || stranger.status === 403 ? true : null };
    },
    async lifecycle() {
      const r = await request("GET", "", { query: { lifecycle: "" } });
      if (r.status === 200) return { status: "found", xml: r.text };
      return r.status === 404 ? { status: "missing" } : { status: "error", detail: detail(r) };
    },
    /** Creates the object, never over one: identical bytes there are `already`, different stop. */
    async createOnly(key, text) {
      const there = await request("GET", key);
      if (there.status === 200) return { status: there.text === text ? "already" : "different" };
      if (there.status !== 404) return { status: "error", detail: detail(there) };
      const made = await request("PUT", key, {
        headers: { "content-type": "application/octet-stream", "if-none-match": "*" },
        body: text,
      });
      if (made.status >= 200 && made.status < 300) return { status: "created" };
      if (made.status === 412) {
        // Someone created it between the read and the write: the bytes there decide.
        const again = await request("GET", key);
        if (again.status === 200) return { status: again.text === text ? "already" : "different" };
      }
      return { status: "error", detail: detail(made) };
    },
  };
}
