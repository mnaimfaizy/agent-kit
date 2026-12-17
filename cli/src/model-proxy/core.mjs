// The model proxy's core (ADR 0023): a key-injecting reverse proxy that runs
// in the launcher, on the host, outside the sandbox. It knows no model API:
// everything about one comes from its provider profile (profiles/). The
// sandboxed agent holds only a placeholder key and reaches the model API
// through this proxy, which forwards only to the profile's upstream, drops
// every header that could carry the placeholder and inserts the real
// credential in the one header the profile writes. The credential lives only
// in this process's memory: it is never an argument, an environment variable
// or a file of any command the launcher runs. Node core only (ADR 0001).
//
// It also holds the run's token cap: it counts what each answer reports as
// used, and once the count reaches the cap it refuses every further request
// and tells the launcher, which stops the agent step. From the same answers it
// reads the model each one names, so the launcher can say which model the API
// answered with, not only which was asked for.
//
// What it forwards is judged on every request, since anything in the sandbox
// can reach the proxy:
// - only a method and path the profile lists, on a path that decodes plainly,
//   with the query string the route allows;
// - with `callerKey`, only a request that carries the run's caller key, the
//   value the launcher gave the sandboxed agent in place of a real
//   credential, so another process in the sandbox that never read it cannot
//   spend the real one;
// - only a JSON object the profile's filter passes, within its size bound;
// - at most MAX_IN_FLIGHT requests at once, each holding a reservation of
//   the tokens it may spend, so the cap holds against requests sent together.
//
// Every answer is read to its end whether or not its caller still listens, so
// what it reports is counted; a spending request whose successful answer ends
// reporting no usage counts its reservation instead.

import { timingSafeEqual } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

/** How many requests may be in flight to the model API at once. */
export const MAX_IN_FLIGHT = 4;

/**
 * How long one request may take to arrive, headers and body. Node's default
 * is five minutes, long enough to hold several requests past the token cap.
 */
export const REQUEST_TIMEOUT_MS = 30_000;

/**
 * How much of an answer the meter reads: a line of a stream (unless the profile
 * names a longer one), or a whole JSON body.
 */
const MAX_LINE = 1024 * 1024;
const MAX_BODY = 16 * 1024 * 1024;

/**
 * A plain model id: no space, quote or leading dash. It is the launcher's
 * check of a requested model, which goes into the agent step's command line
 * (the same pattern as the static workflow's model input), and the only form
 * of an answer's model the summary names, so an answer cannot write a line of
 * its own.
 */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]*$/;

/** How many distinct refused hosts, paths or answered models the summary keeps, and how long each. */
const MAX_KEPT = 5;
const MAX_ENTRY = 80;

// Hop-by-hop headers (RFC 9110 7.6.1), the client's standard credential
// headers, and the Host, which is the model API's own. A profile's key headers
// join them, and its `forwardsHeader` may hold back more of a request's.
const DROPPED = [
  "authorization",
  "proxy-authorization",
  "proxy-authenticate",
  "proxy-connection",
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "cookie",
];

/**
 * One request a profile forwards: its method, and its decoded path, either the
 * exact `path` or one the anchored `pattern` matches. With `query`, the query
 * string must be exactly that one (`""`: none at all).
 * @typedef {{ method: string, spends: boolean, path?: string, pattern?: RegExp, query?: string }} Route
 */

/**
 * Everything the core needs to know about one model API.
 * @typedef {object} ProviderProfile
 * @property {string} upstream  the model API's origin, which every forwarded request goes to
 * @property {Readonly<Record<string, (credential: string) => string[]>>} credentialKinds
 *   for each kind of credential, the one header it is written in, as [name, value]
 * @property {readonly string[]} keyHeaders  lower-case headers the sandbox may carry its
 *   caller key in, besides a bearer `Authorization`; never forwarded, either way
 * @property {(header: string) => boolean} forwardsHeader  whether a request header, by
 *   lower-case name, passes to the model API, among those the core has not already dropped
 * @property {(path: string, decoded: string) => boolean} inScope  whether the path, as sent
 *   and as percent-decoded, is one of the API's own that the cap could count
 * @property {ReadonlyArray<Route>} routes  the only requests forwarded, by decoded
 *   path; one that `spends` holds a reservation
 * @property {{ scope: string, route: string }} refusals  what a caller refused by
 *   `inScope` or by `routes` is told
 * @property {number} maxRequestBytes  the largest request body read, judged and forwarded
 * @property {boolean} [refusesQuery]  whether a path with a query string is refused;
 *   else the query is forwarded as sent. A route's own `query` decides instead
 * @property {(body: object, on: { path: string, route: Route }) => object} [rewrite]  for a profile whose body sent on is
 *   the one that was judged, written out again, so a key given twice cannot be
 *   read two ways: given the judged body, the one to send, with whatever the
 *   profile sets in it. The reservation is read from that one
 * @property {number} [maxStreamLine]  the longest line of a stream the meter reads,
 *   where the API's events can pass the core's default of 1 MiB
 * @property {(body: object, on: { path: string, route: Route, kind: string }) => string | null} requestRefusal
 *   why the parsed body, a JSON object, is refused, as a short fixed reason, or null.
 *   `on` is the decoded path and the route it matched, for an API whose path says
 *   what the body is judged for (a model, a method); `rewrite` is given the same
 * @property {(body: object) => unknown} [requestModel]  the model a request body names
 * @property {(status: number, answer: any) => boolean} [refusesCredential]  for an
 *   API that answers a credential it does not accept with something besides 401
 *   or 403: whether this answer, its status and its body or one of a stream's
 *   events, says that
 * @property {(body: Buffer) => number} inputEstimate  the input tokens a request may spend
 * @property {(body: any) => unknown} declaredLimit  the output tokens a request declares
 * @property {(kind: "unauthenticated" | "cap_reached" | "invalid_request" | "too_large" | "busy", message: string) => object} errorBody
 *   the proxy's own refusal, in the API's error shape
 * @property {RegExp} streamHint  what a stream's data line holds when it is worth reading
 * @property {(answer: any) => unknown} answeringModel  the model an answer, or one of a
 *   stream's events, names
 * @property {ReadonlyArray<{ key: string, label: string }>} usageKinds  the kinds of
 *   token the reducer counts, in the order `usage()` gives them, each with the name it
 *   gives it. No label is `reserved`, which is the core's own
 * @property {() => (answer: any) => Record<string, number>} usageReducer  for one answer,
 *   a function that takes its body, or each of a stream's events that `streamHint`
 *   matches, and returns the tokens newly counted, each once, by the `key` of its kind.
 *   Only a positive whole number under a listed key is counted
 */

/**
 * Start the proxy for `profile` on `bind` (an address the relay reaches, never
 * all interfaces; on Docker Sandboxes, 127.0.0.1, which its policy lets the
 * sandbox reach). `refused` collects every host or path it turned away. With
 * `maxTokens`, the first request once the counted tokens reach it is refused,
 * as is every one after, and `onCap` is called once. The answer that crosses
 * the cap is delivered: a request in flight is never cut. A request is held
 * back (429, retry after a second) while MAX_IN_FLIGHT are in flight, or
 * while the counted tokens and the reservations of those in flight reach the
 * cap, so requests sent together cannot all pass the check before any answer
 * is counted. An answer its caller abandons is read on and counted all the
 * same; closing the proxy stops reading it.
 * @param {ProviderProfile} profile
 * @param {{ credential: string, kind: string, bind: string, upstream?: string, maxTokens?: number, onCap?: () => void, callerKey?: string, name?: string, allowModel?: (model: unknown) => boolean }} opts
 *   `kind` is one of the profile's credential kinds. `allowModel`, when given,
 *   refuses a request whose model (the profile's `requestModel`) it does not
 *   allow; a profile with no `requestModel` is not held to it. `upstream` is the model
 *   API (default the profile's); only tests pass another. `callerKey`, when
 *   given, is the only value accepted as the caller's key, in one of the
 *   profile's key headers or as a bearer value; the launcher always gives one.
 *   `name` is what the proxy calls itself in what it answers.
 * @returns {Promise<{ port: number, refused: string[], tokens: () => number, usage: () => { total: number, kinds: Record<string, number> }, usageByModel: () => { model: string, kinds: Record<string, number> }[], models: () => string[], credentialRefused: () => boolean, summary: () => string, close: () => Promise<void> }>}
 *   `usage` is the counted total and its split, by each kind's label in the
 *   profile's order, then `reserved`, the reservations counted for answers that
 *   reported no usage. The kinds add up to the total, which is `tokens`.
 *   `models` is each distinct model id the answers named, in the order first
 *   seen, at most MAX_KEPT of them, and only plain ids of MAX_ENTRY or fewer.
 *   `credentialRefused` is true when at least one request was forwarded and
 *   the model API answered every one with 401 or 403, or with what the
 *   profile reads as the same: it refused the
 *   credential (a request that got no answer, or still waits for one, is not
 *   a refusal). The proxy's own refusals (a path, a host, the cap) are not
 *   answers of the model API, so they never count.
 */
export async function startProxy(
  profile,
  {
    credential,
    kind,
    bind,
    upstream = profile.upstream,
    maxTokens,
    onCap = () => {},
    callerKey,
    name = "model proxy",
    allowModel,
  },
) {
  if (typeof kind !== "string" || !Object.hasOwn(profile.credentialKinds, kind)) {
    throw new Error(`the model proxy has no credential kind ${JSON.stringify(kind)}`);
  }
  if (callerKey !== undefined && (typeof callerKey !== "string" || callerKey.length < 32)) {
    throw new Error("the model proxy's caller key must be a string of at least 32 characters");
  }
  // The one header the proxy writes: the sandbox's own key headers are always
  // dropped, so the placeholder never passes on.
  const auth = profile.credentialKinds[kind](credential);
  const dropped = new Set([...DROPPED, ...profile.keyHeaders]);
  const passed = (headers) =>
    Object.fromEntries(
      Object.entries(headers).filter(
        ([header, value]) => !dropped.has(header.toLowerCase()) && value !== undefined,
      ),
    );
  // A request's headers also pass the profile's rule.
  const requestHeaders = (headers) =>
    Object.fromEntries(
      Object.entries(passed(headers)).filter(([header]) => profile.forwardsHeader(header)),
    );
  const target = new URL(upstream);
  const send = target.protocol === "https:" ? httpsRequest : httpRequest;
  const refused = [];
  let refusedCount = 0;
  // What the sandbox sends is untrusted: keep a few short entries, and a count.
  const refuse = (what) => {
    refusedCount += 1;
    const entry = what.slice(0, MAX_ENTRY);
    if (refused.length < MAX_KEPT && !refused.includes(entry)) refused.push(entry);
  };
  /** @type {Map<string, number>} upstream status (or "error") to count */
  const statuses = new Map();
  let forwarded = 0;
  let tokens = 0;
  const kinds = new Map(profile.usageKinds.map(({ key }) => [key, 0]));
  const modelKinds = new Map();
  let unreported = 0;
  // Count what an answer newly reports, and give back how much that was. A
  // value that is no positive whole number under a listed kind is not counted.
  const countUsage = (delta, answerKinds) => {
    let added = 0;
    for (const [key, sum] of kinds) {
      const n = tokenCount(delta?.[key]);
      kinds.set(key, sum + n);
      answerKinds.set(key, (answerKinds.get(key) ?? 0) + n);
      added += n;
    }
    tokens += added;
    return added;
  };
  /** @type {string[]} */
  const models = [];
  let moreModels = false;
  // What an answer names is kept only as a plain, short id.
  const answeredBy = (model) => {
    if (typeof model !== "string" || model.length > MAX_ENTRY || !MODEL_ID.test(model)) return null;
    if (!models.includes(model)) {
      if (models.length < MAX_KEPT) models.push(model);
      else moreModels = true;
    }
    return model;
  };
  let pastCap = 0;
  /** Answers the profile read as a refused credential, by neither 401 nor 403. */
  let refusedByAnswer = 0;
  let inFlight = 0;
  let reserved = 0;
  let heldBack = 0;
  const sockets = new Set();
  /** Each request still upstream: how to stop it, counting what it holds. */
  const unsettled = new Set();
  const count = (key) => statuses.set(key, (statuses.get(key) ?? 0) + 1);
  const answerText = (res, status, message) => res.writeHead(status).end(`${name}: ${message}\n`);
  const answerError = (res, status, errorKind, message, headers = {}) =>
    res
      .writeHead(status, { "content-type": "application/json", ...headers })
      .end(JSON.stringify(profile.errorBody(errorKind, `${name}: ${message}`)));

  /** Refuse `res` once the counted tokens reach the cap, telling the caller once. */
  const capReached = (res) => {
    if (maxTokens === undefined || tokens < maxTokens) return false;
    pastCap += 1;
    if (pastCap === 1) onCap();
    answerError(res, 403, "cap_reached", `this run's token cap (${maxTokens}) is reached`);
    return true;
  };

  const server = createServer((req, res) => {
    const raw = req.url ?? "";
    if (!raw.startsWith("/")) {
      // An absolute URL: someone is using the proxy as a forward proxy.
      let host = raw;
      try {
        host = new URL(raw).host;
      } catch {
        host = raw;
      }
      refuse(host);
      answerText(res, 403, "only the model API is reachable");
      return;
    }
    const path = raw.split("?")[0];
    const decoded = decodePlainPath(path);
    if (decoded === null || !profile.inScope(path, decoded)) {
      refuse(path);
      answerText(res, 403, profile.refusals.scope);
      return;
    }
    const route = profile.routes.find((r) => r.method === req.method && routes(r, decoded));
    if (!route || queryRefused(profile, route, raw)) {
      refuse(`${req.method} ${path}`);
      answerText(res, 403, profile.refusals.route);
      return;
    }
    if (callerKey !== undefined && !callerHolds(req.headers, profile.keyHeaders, callerKey)) {
      refuse("a caller without the run's key");
      answerError(res, 401, "unauthenticated", "this caller does not hold the run's key");
      return;
    }
    if (capReached(res)) return;
    const encoding = String(req.headers["content-encoding"] ?? "identity")
      .trim()
      .toLowerCase();
    if (encoding !== "identity" && encoding !== "") {
      refuse("a compressed request body");
      answerError(res, 415, "invalid_request", "a request body must not be compressed");
      return;
    }
    // The whole body, bounded, so it is judged before any of it is sent.
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > profile.maxRequestBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("error", () => res.destroy());
    req.on("end", () => {
      if (tooLarge) {
        refuse("a request body over the size limit");
        answerError(
          res,
          413,
          "too_large",
          `a request body is at most ${profile.maxRequestBytes} bytes`,
        );
        return;
      }
      let body = Buffer.concat(chunks);
      let parsed;
      try {
        parsed = JSON.parse(body.toString("utf8"));
      } catch {
        parsed = undefined;
      }
      // The core refuses a body that is no object itself, so no profile's
      // body hook is ever handed one.
      let why = isObject(parsed)
        ? profile.requestRefusal(parsed, { path: decoded, route, kind })
        : "a body that is not a JSON object";
      if (!why && allowModel !== undefined && profile.requestModel !== undefined) {
        if (!allowModel(profile.requestModel(parsed))) why = "a model priced above the run's";
      }
      if (why) {
        refuse(why);
        answerError(res, 400, "invalid_request", `refused ${why}`);
        return;
      }
      // Checked again once the body is in: a request whose headers came before
      // the cap was reached is not sent after it.
      if (capReached(res)) return;
      if (profile.rewrite !== undefined) {
        parsed = profile.rewrite(parsed, { path: decoded, route });
        body = Buffer.from(JSON.stringify(parsed), "utf8");
      }
      // What this request may spend, held against the cap while it is in
      // flight: its declared output and an estimate of its input.
      const reservation = route.spends
        ? profile.inputEstimate(body) + tokenCount(profile.declaredLimit(parsed))
        : 0;
      if (
        inFlight >= MAX_IN_FLIGHT ||
        (maxTokens !== undefined && inFlight > 0 && tokens + reserved >= maxTokens)
      ) {
        heldBack += 1;
        answerError(
          res,
          429,
          "busy",
          "too many requests in flight for this run's token cap; retry",
          { "retry-after": "1" },
        );
        return;
      }
      inFlight += 1;
      reserved += reservation;
      let settled = false;
      /** The tokens the answer has reported, and whether it is a successful one. */
      let used = 0;
      const answerKinds = new Map();
      let answerModel;
      let succeeded = false;
      let answered = false;
      let stop = () => {};
      const settle = () => {
        if (settled) return;
        settled = true;
        unsettled.delete(stop);
        inFlight -= 1;
        reserved -= reservation;
        // A successful answer that reported nothing may have spent anything up
        // to what was held for it.
        if (succeeded && used === 0) {
          unreported += reservation;
          tokens += reservation;
        }
        if (answerModel && used > 0) {
          const counts = modelKinds.get(answerModel) ?? new Map();
          for (const [key, n] of answerKinds) counts.set(key, (counts.get(key) ?? 0) + n);
          modelKinds.set(answerModel, counts);
        }
      };
      const headers = requestHeaders(req.headers);
      headers[auth[0]] = auth[1];
      headers["content-length"] = String(body.length);
      // A plain body, so the meter can read its usage.
      headers["accept-encoding"] = "identity";
      forwarded += 1;
      const upstreamReq = send(
        {
          protocol: target.protocol,
          hostname: target.hostname,
          port: target.port || undefined,
          method: route.method,
          path: raw,
          headers,
        },
        (r) => {
          answered = true;
          const status = r.statusCode ?? 502;
          succeeded = status >= 200 && status < 300;
          count(String(r.statusCode ?? "error"));
          let judged = succeeded || status === 401 || status === 403;
          const judge = (answer) => {
            if (judged || !profile.refusesCredential?.(status, answer)) return;
            judged = true;
            refusedByAnswer += 1;
          };
          // The reservation holds until the answer has been read whole, and
          // so counted, even if the sandbox stops listening first.
          meter(
            r,
            profile,
            (delta) => {
              used += countUsage(delta, answerKinds);
            },
            (model) => {
              const named = answeredBy(model);
              answerModel = answerModel === undefined || answerModel === named ? named : null;
            },
            judge,
            settle,
          );
          // Read on to the end when the caller's side closes: what a pipe to a
          // closed response leaves unread would go uncounted.
          const drain = () => {
            r.unpipe(res);
            r.resume();
          };
          if (res.destroyed) {
            drain();
            return;
          }
          res.on("close", drain);
          res.writeHead(status, passed(r.headers));
          r.pipe(res);
        },
      );
      stop = () => {
        upstreamReq.destroy();
        settle();
      };
      unsettled.add(stop);
      upstreamReq.on("error", () => {
        // Once answered, the meter settles it, when the answer has ended; a
        // request the proxy's close stopped is settled already.
        if (answered || settled) {
          res.destroy();
          return;
        }
        settle();
        count("error");
        if (!res.headersSent) {
          answerText(res, 502, "the model API could not be reached");
        } else {
          res.destroy();
        }
      });
      upstreamReq.end(body);
    });
  });

  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = REQUEST_TIMEOUT_MS;

  // A CONNECT tunnel would reach any host: refused.
  server.on("connect", (req, socket) => {
    socket.on("error", () => {});
    refuse(req.url ?? "");
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, bind, () => resolve(undefined));
  });
  const address = server.address();
  return {
    port: typeof address === "object" && address ? address.port : 0,
    refused,
    tokens: () => tokens,
    usage: () => ({
      total: tokens,
      kinds: Object.fromEntries([
        ...profile.usageKinds.map(({ key, label }) => [label, kinds.get(key)]),
        ["reserved", unreported],
      ]),
    }),
    usageByModel: () =>
      [...modelKinds].map(([model, counts]) => ({
        model,
        kinds: Object.fromEntries(
          profile.usageKinds.map(({ key, label }) => [label, counts.get(key)]),
        ),
      })),
    models: () => [...models],
    // Every forwarded request answered, and each answer a refusal of the credential.
    credentialRefused: () =>
      forwarded > 0 &&
      [...statuses].reduce(
        (sum, [status, n]) => (status === "401" || status === "403" ? sum + n : sum),
        refusedByAnswer,
      ) === forwarded,
    summary() {
      const byStatus = [...statuses].map(([s, n]) => `${s} x${n}`).join(", ");
      const parts = [
        `forwarded ${forwarded} request(s) to ${target.host}${byStatus ? ` (answers: ${byStatus})` : ""}`,
      ];
      if (forwarded) {
        parts.push(
          models.length
            ? `the model API answered with ${models.join(", ")}${moreModels ? ", ..." : ""}`
            : "no answer named a model",
        );
      }
      if (refusedCount) {
        const more = refusedCount > refused.length ? ", ..." : "";
        parts.push(`refused ${refusedCount} (${refused.join(", ")}${more})`);
      }
      if (heldBack) {
        parts.push(`held back ${heldBack} request(s) while others were in flight`);
      }
      if (maxTokens !== undefined) {
        parts.push(
          `counted ${tokens} of the ${maxTokens}-token cap${pastCap ? `, and refused ${pastCap} request(s) past it` : ""}`,
        );
      }
      return parts.join("; ");
    },
    close: () =>
      new Promise((resolve) => {
        for (const stop of [...unsettled]) stop();
        for (const s of sockets) s.destroy();
        server.close(() => resolve(undefined));
      }),
  };
}

/**
 * A request path percent-decoded, as the API would route it, so an encoded
 * letter is checked as the letter it names; or null when it does not decode
 * plainly. A path that does not decode, or still holds a `%` once decoded
 * (encoded twice), is refused, as is a dot segment, plain or encoded, an
 * encoded slash, a backslash, and an empty segment, which a front end that
 * merges slashes would route past a check of the path.
 * @param {string} path  without its query
 * @returns {string | null}
 */
function decodePlainPath(path) {
  let decoded;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  const plain =
    !decoded.includes("%") &&
    !/\/\/|\/$/.test(decoded) &&
    !/(^|\/)\.{1,2}(\/|$)|\\/.test(decoded) &&
    !/(^|\/)(\.|%2e){1,2}(\/|$)|%2f|\\/i.test(path);
  return plain ? decoded : null;
}

/** Whether `route` is the one for the decoded path. */
function routes(route, path) {
  return route.pattern ? route.pattern.test(path) : route.path === path;
}

/** Whether the request's query string is one the route does not take. */
function queryRefused(profile, route, raw) {
  const start = raw.indexOf("?");
  if (route.query === undefined) return profile.refusesQuery === true && start !== -1;
  return route.query === "" ? start !== -1 : start === -1 || raw.slice(start + 1) !== route.query;
}

/** Whether a parsed body is a JSON object, not a list, a bare value or nothing. */
function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A declared limit or a reported usage as the cap counts it: a positive whole number, or nothing. */
function tokenCount(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/**
 * Whether the request carries the run's caller key, as an agent sends its
 * key: in one of `keyHeaders`, or as the bearer value of `Authorization`.
 * Compared in constant time.
 * @param {import("node:http").IncomingHttpHeaders} headers
 * @param {readonly string[]} keyHeaders
 * @param {string} key
 */
function callerHolds(headers, keyHeaders, key) {
  const want = Buffer.from(key, "utf8");
  const offered = keyHeaders
    .map((header) => headers[header])
    .filter((value) => typeof value === "string");
  const bearer = /^Bearer (\S+)$/.exec(String(headers.authorization ?? ""));
  if (bearer) offered.push(bearer[1]);
  return offered.some((value) => {
    const got = Buffer.from(value, "utf8");
    return got.length === want.length && timingSafeEqual(got, want);
  });
}

/**
 * Count the tokens an answer reports, as the answer streams past: the
 * profile's usage reducer takes a JSON body, or each data event of a stream
 * that the profile's `streamHint` matches.
 * A compressed body (sent although the proxy asked for none) is decoded for
 * counting only. The model the answer names goes to `named`, unchecked.
 * @param {import("node:http").IncomingMessage} r
 * @param {ProviderProfile} profile
 * @param {(delta: unknown) => void} add  called with what the reducer says each
 *   body or event newly reports
 * @param {(model: unknown) => void} named  called with each model an answer names
 * @param {(answer: unknown) => void} judge  called with each answer read
 * @param {() => void} done  called once, when the answer has ended and all it
 *   reports has been counted, or it can be read no further
 */
function meter(r, profile, add, named, judge, done) {
  // An answer cut short never ends: only its close says it is over.
  r.on("close", () => {
    if (!r.complete) done();
  });
  const reduce = profile.usageReducer();
  const take = (answer) => {
    judge(answer);
    const model = profile.answeringModel(answer);
    if (model !== undefined) named(model);
    add(reduce(answer));
  };
  const parse = (text) => {
    try {
      take(JSON.parse(text));
    } catch {
      // Not JSON: nothing to count.
    }
  };
  const stream = /text\/event-stream/i.test(String(r.headers["content-type"] ?? ""));
  const decoders = {
    gzip: createGunzip,
    "x-gzip": createGunzip,
    deflate: createInflate,
    br: createBrotliDecompress,
  };
  const encoding = String(r.headers["content-encoding"] ?? "identity")
    .trim()
    .toLowerCase();
  /** @type {import("node:stream").Readable} */
  let body = r;
  if (encoding !== "identity" && encoding !== "") {
    const make = decoders[encoding];
    if (!make) {
      // An encoding it cannot read: nothing to count.
      r.on("end", done);
      r.resume();
      return;
    }
    const decoder = make();
    decoder.on("error", done);
    r.on("data", (chunk) => decoder.write(chunk));
    r.on("end", () => decoder.end());
    body = decoder;
  }
  let pending = "";
  let size = 0;
  let overflow = false;
  body.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    if (!stream) {
      size += text.length;
      if (size > MAX_BODY) overflow = true;
      if (!overflow) pending += text;
      return;
    }
    pending += text;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    if (pending.length > (profile.maxStreamLine ?? MAX_LINE)) pending = "";
    for (const line of lines) {
      if (line.startsWith("data:") && profile.streamHint.test(line)) parse(line.slice(5).trim());
    }
  });
  body.on("end", () => {
    if (!stream && !overflow) parse(pending);
    else if (stream && pending.startsWith("data:")) parse(pending.slice(5).trim());
    done();
  });
}
