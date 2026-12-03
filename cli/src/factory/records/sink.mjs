// The Sink write of a Stage's Run Record (#517): one create-only file in a
// private GitHub repository, with the Caller's secret, over the contents API.
// `fetch` is injected, so the tests never reach a network. The token goes only
// in the Authorization header: no result, error or log line ever holds it.

const API = "https://api.github.com";
const SINK_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

const headers = (token) => ({
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "agent-kit-factory-record",
});

/**
 * Write `text` at `path` in the sink repo, never over anything. A sink that is
 * not private gets nothing (there is no override). Identical bytes already there
 * count as written; different bytes stop the write.
 *
 * @returns {Promise<{status: "created" | "already" | "different" | "not-private" | "error", detail?: string}>}
 */
export async function writeRecord({ sink, path, text, fetch = globalThis.fetch }) {
  if (!SINK_REPO.test(String(sink?.repo ?? "")))
    return { status: "error", detail: "the sink is not an owner/repo name" };
  const base = `${API}/repos/${sink.repo}`;
  const init = { headers: headers(sink.token) };
  try {
    const repo = await fetch(base, init);
    if (!repo.ok) return { status: "error", detail: `the sink could not be read (${repo.status})` };
    if ((await repo.json()).private !== true) return { status: "not-private" };

    const url = `${base}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
    const there = await fetch(url, init);
    if (there.ok) {
      const file = await there.json();
      const old = Buffer.from(String(file.content ?? ""), "base64").toString("utf8");
      return { status: old === text ? "already" : "different" };
    }
    if (there.status !== 404)
      return { status: "error", detail: `the sink path could not be read (${there.status})` };

    const made = await fetch(url, {
      method: "PUT",
      headers: { ...headers(sink.token), "content-type": "application/json" },
      body: JSON.stringify({
        message: `record: ${path.split("/").at(-1)}`,
        content: Buffer.from(text, "utf8").toString("base64"),
      }),
    });
    return made.ok
      ? { status: "created" }
      : { status: "error", detail: `the write was refused (${made.status})` };
  } catch (error) {
    return { status: "error", detail: `the sink was not reachable (${error?.name ?? "error"})` };
  }
}
