// The Factory dashboard's local server: 127.0.0.1 only, `GET` and `HEAD` only, no CORS header,
// Server-Sent Events for each change. It reads the tracker through `read()` every `intervalMs`,
// one read at a time (the next is scheduled only when a read ends). A failed read keeps the last
// good model, marks it stale with the error and polls again. It holds no token and accepts none:
// the one thing a request can ask for is the page, the state or the event stream.
//
// Modelled on `.claude/skills/orchestrate/records.mjs serve`, and never importing it.

import { createServer } from "node:http";

import { renderPage } from "./page.mjs";

export const HOST = "127.0.0.1";
const HEARTBEAT_MS = 25_000;

/**
 * @param {{
 *   read: () => object | Promise<object>,
 *   intervalMs: number,
 *   repo?: string,
 *   port?: number,
 *   redact?: (text: string) => string,
 *   log?: (line: string) => void,
 * }} deps
 * @returns {Promise<{ port: number, url: string, state: () => object, refresh: () => Promise<void>, close: () => Promise<void> }>}
 */
export async function startDashboardServer({
  read,
  intervalMs,
  repo,
  port = 0,
  redact = (t) => t,
  log = () => {},
}) {
  let state = { model: null, stale: false, error: null };
  const clients = new Set();
  let timer = null;
  let reading = null;
  let closed = false;

  const push = () => {
    const frame = `event: state\ndata: ${redact(JSON.stringify(state))}\n\n`;
    for (const res of clients) res.write(frame);
  };

  // One read at a time: a refresh while one runs waits for it.
  const refresh = () => {
    reading ??= (async () => {
      try {
        state = { model: await read(), stale: false, error: null };
      } catch (error) {
        const text = redact(error instanceof Error ? error.message : String(error));
        state = { model: state.model, stale: true, error: text };
        log(`read failed: ${text}`);
      }
      push();
    })().finally(() => {
      reading = null;
    });
    return reading;
  };
  const schedule = () => {
    if (closed) return;
    timer = setTimeout(async () => {
      await refresh();
      schedule();
    }, intervalMs);
  };

  const server = createServer((req, res) => {
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    // A page on another origin that points a name at 127.0.0.1 still sends its own Host.
    const host = String(req.headers.host ?? "");
    const here = server.address();
    if (host !== `127.0.0.1:${here.port}` && host !== `localhost:${here.port}`) {
      res.writeHead(421, headers).end("wrong host\n");
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { ...headers, Allow: "GET, HEAD" }).end("method not allowed\n");
      return;
    }
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    const send = (type, body) => {
      res.writeHead(200, {
        ...headers,
        "Content-Type": type,
        "Content-Length": Buffer.byteLength(body),
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    if (path === "/")
      return send(
        "text/html; charset=utf-8",
        redact(renderPage({ state, mode: "live", intervalMs, repo })),
      );
    if (path === "/state.json")
      return send("application/json; charset=utf-8", redact(JSON.stringify(state)));
    if (path === "/events") {
      res.writeHead(200, {
        ...headers,
        "Content-Type": "text/event-stream",
        Connection: "keep-alive",
      });
      if (req.method === "HEAD") return res.end();
      res.write(`event: state\ndata: ${redact(JSON.stringify(state))}\n\n`);
      clients.add(res);
      const beat = setInterval(() => res.write(": keep-alive\n\n"), HEARTBEAT_MS);
      beat.unref();
      req.on("close", () => {
        clearInterval(beat);
        clients.delete(res);
      });
      return;
    }
    res.writeHead(404, headers).end("not found\n");
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, resolve);
  });
  const bound = server.address().port;
  await refresh();
  schedule();
  return {
    port: bound,
    url: `http://${HOST}:${bound}/`,
    state: () => state,
    refresh,
    async close() {
      closed = true;
      clearTimeout(timer);
      for (const res of clients) res.end();
      clients.clear();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
