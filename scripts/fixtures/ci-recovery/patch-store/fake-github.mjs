// A fake GitHub for the artifact patch store: the three calls it makes, with the permission each
// needs, and a stand-in for the `actions/upload-artifact` step that `put` leaves to a workflow.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

/**
 * @param {{ repo: string, permissions: Record<string, string>, clock: () => number }} opts
 *   `permissions` is the job token's, as in a workflow's `permissions:` block.
 */
export function fakeGithub({ repo, permissions, clock }) {
  const artifacts = [];
  const calls = [];
  let nextId = 1000;
  const refuse = (what) => ({
    status: 1,
    stdout: "",
    stderr: `HTTP 403: Resource not accessible by integration (${what}) token=SECRET`,
  });
  const allows = (scope, level) =>
    permissions[scope] === "write" || (level === "read" && permissions[scope] === "read");
  const fake = {
    artifacts,
    calls,
    unreachable: false,
    /** What the upload step does: keep the file at `path` as `name`, for `retentionDays`. */
    upload({ runId, name, path, retentionDays }) {
      artifacts.push({
        id: nextId++,
        name,
        runId: String(runId),
        file: basename(path),
        content: readFileSync(path, "utf8"),
        expiresAt: clock() + retentionDays * 86_400_000,
        expired: false,
      });
    },
    runner(command, args) {
      calls.push([command, ...args]);
      if (fake.unreachable) return { status: 1, stdout: "", stderr: "connection refused" };
      if (command !== "gh") return { status: 127, stdout: "", stderr: "" };
      const text = args.join(" ");
      let m =
        /^api repos\/([^/]+\/[^/]+)\/actions\/runs\/(\d+)\/artifacts\?name=([^&]+)&per_page=100$/.exec(
          text,
        );
      if (m) {
        if (m[1] !== repo) return { status: 1, stdout: "", stderr: "HTTP 404" };
        if (!allows("actions", "read")) return refuse("actions: read");
        const found = artifacts
          .filter((a) => a.runId === m[2] && a.name === m[3])
          .map((a) => ({
            id: a.id,
            name: a.name,
            expired: a.expired,
            expires_at: new Date(a.expiresAt).toISOString(),
            workflow_run: { id: Number(a.runId) },
          }));
        return {
          status: 0,
          stdout: JSON.stringify({ total_count: found.length, artifacts: found }),
          stderr: "",
        };
      }
      m = /^run download (\d+) -R (\S+) -n (\S+) -D (.+)$/.exec(text);
      if (m) {
        if (!allows("actions", "read")) return refuse("actions: read");
        const a = artifacts.find((x) => x.runId === m[1] && x.name === m[3] && !x.expired);
        if (!a) return { status: 1, stdout: "", stderr: "no valid artifacts found to download" };
        mkdirSync(m[4], { recursive: true });
        writeFileSync(join(m[4], a.file), a.content);
        return { status: 0, stdout: "", stderr: "" };
      }
      m = /^api -X DELETE repos\/([^/]+\/[^/]+)\/actions\/artifacts\/(\d+)$/.exec(text);
      if (m) {
        if (!allows("actions", "write")) return refuse("actions: write");
        const at = artifacts.findIndex((a) => a.id === Number(m[2]));
        if (at < 0) return { status: 1, stdout: "", stderr: "HTTP 404: Not Found" };
        artifacts.splice(at, 1);
        return { status: 0, stdout: "", stderr: "" };
      }
      return { status: 1, stdout: "", stderr: "unexpected call" };
    },
  };
  return fake;
}
