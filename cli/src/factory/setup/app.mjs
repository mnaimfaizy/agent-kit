// The GitHub App by the manifest flow (ADR 0043). The App holds Contents and
// Pull requests write and nothing else: Workflows is not in its manifest, so a
// factory branch cannot edit a workflow. The flow needs a person signed in to
// GitHub to click Create: this module serves one local page on 127.0.0.1 that
// posts the manifest to GitHub, and waits for GitHub's redirect back with the
// one-time code. `convertManifest` (writes.mjs) trades the code for the key.

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

export const APP_PERMISSIONS = Object.freeze({ contents: "write", pull_requests: "write" });
export const FLOW_TIMEOUT_MS = 10 * 60 * 1000;

/** The manifest GitHub is sent. No webhook, no events, no `workflows` permission. */
export function buildManifest({ repo, url, redirectUrl }) {
  const name = `${repo.split("/")[1]}-factory`.slice(0, 34);
  return {
    name,
    url,
    redirect_url: redirectUrl,
    public: false,
    hook_attributes: { url, active: false },
    default_events: [],
    default_permissions: { ...APP_PERMISSIONS },
  };
}

/** Where the form posts: the user's, or the organization's, App settings. */
export function createUrl({ host, owner, inOrganization, state }) {
  const base = `https://${host}`;
  return inOrganization
    ? `${base}/organizations/${owner}/settings/apps/new?state=${state}`
    : `${base}/settings/apps/new?state=${state}`;
}

const escapeHtml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

const page = (action, manifest) =>
  `<!doctype html><meta charset="utf-8"><title>Create the Factory App</title>` +
  `<p>Sending the App manifest to GitHub. If nothing happens, press the button.</p>` +
  `<form id="f" method="post" action="${escapeHtml(action)}">` +
  `<input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}">` +
  `<button>Continue to GitHub</button></form><script>document.getElementById("f").submit()</script>`;

/**
 * Serve the form, wait for GitHub's redirect, and resolve `{ code }`. Rejects
 * on a redirect with the wrong `state`, on a timeout, and on `signal`.
 *
 * @param {{
 *   repoInfo: { repo: string, url: string, host: string, owner: string, inOrganization: boolean },
 *   announce: (url: string) => void,
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 * }} opts
 */
export function runManifestFlow({ repoInfo, announce, signal, timeoutMs = FLOW_TIMEOUT_MS }) {
  const state = randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    let finished = false;
    let timer;
    const server = createServer((req, res) => {
      const url = new URL(req.url, "http://127.0.0.1");
      if (url.pathname === "/callback") {
        const ok =
          url.searchParams.get("state") === state &&
          /^[A-Za-z0-9]{10,}$/.test(url.searchParams.get("code") ?? "");
        res.writeHead(ok ? 200 : 400, { "content-type": "text/plain; charset=utf-8" });
        res.end(
          ok
            ? "The App was created. Return to the terminal."
            : "Not the redirect this command waits for.",
        );
        if (ok) finish(null, { code: url.searchParams.get("code") });
        return;
      }
      if (url.pathname === "/" && req.method === "GET") {
        const { port } = server.address();
        const manifest = buildManifest({
          repo: repoInfo.repo,
          url: repoInfo.url,
          redirectUrl: `http://127.0.0.1:${port}/callback`,
        });
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
        });
        res.end(page(createUrl({ ...repoInfo, state }), manifest));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    function finish(err, value) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      server.close();
      server.closeAllConnections?.();
      if (err) reject(err);
      else resolve(value);
    }
    const onAbort = () => finish(new Error("the App flow was interrupted"));
    server.on("error", (e) => finish(e));
    server.listen(0, "127.0.0.1", () => {
      timer = setTimeout(
        () => finish(new Error("the App flow timed out: nobody clicked Create")),
        timeoutMs,
      );
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      announce(`http://127.0.0.1:${server.address().port}/`);
    });
  });
}

/** The installation page for a new App, where the person picks this repository. */
export const installUrl = ({ host, slug }) => `https://${host}/apps/${slug}/installations/new`;
