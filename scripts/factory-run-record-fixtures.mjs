// A whole `factory run` through the CLI's `main` over stand-ins, recorded: each
// call of a program, each file operation and each line. Nothing reaches GitHub,
// a sandbox, a Launcher or the OS.

import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";

const NOW = Date.parse("2026-12-03T10:00:00Z");
const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
export const ENGINE_ENV = {
  AGENT_KIT_GITHUB_TOKEN: `github_pat_${"a".repeat(30)}`,
  ANTHROPIC_API_KEY: "sk-ant-made-up",
};

/** Answers what the engine asks of GitHub for an enabled, empty repository. */
export function standInRunner(record = () => {}) {
  const comments = [];
  let nextId = 500;
  const runner = (cmd, args) => {
    record(["run", cmd, ...args.map((a) => a.replace(/\/tmp\/[^ ]+/g, "<temp>"))]);
    if (cmd !== "gh") return { status: null, stdout: "", stderr: `${cmd}: ENOENT` };
    const joined = args.join(" ");
    if (joined === "api -i user") {
      return ok(`HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{"login":"dev-user"}`);
    }
    if (joined.includes("collaborators/dev-user/permission")) return ok("write\n");
    if (args[1]?.startsWith("user/repos")) {
      const permissions = { admin: true, push: true, pull: true };
      return ok(JSON.stringify([[{ full_name: "o/r", permissions }]]));
    }
    if (joined.includes("actions/variables?per_page=1")) {
      return ok(JSON.stringify({ total_count: 0, variables: [] }));
    }
    if (joined.includes("issues?state=open")) {
      const control = { number: 1, user: { login: "dev-user" }, body: "<!-- factory:control -->" };
      return ok(JSON.stringify([[control]]));
    }
    if (args[1] === "graphql" && joined.includes("issue(number:")) {
      const nodes = comments.map((c) => ({
        databaseId: c.id,
        author: { login: "dev-user" },
        editor: null,
        body: c.body,
        createdAt: "2026-12-03T09:00:00Z",
      }));
      const page = { pageInfo: { hasNextPage: false, endCursor: null }, nodes };
      return ok(JSON.stringify({ data: { repository: { issue: { comments: page } } } }));
    }
    if (args[1] === "graphql") {
      const repository = {};
      for (const [i] of Array.from({ length: 20 }).entries()) {
        repository[`s${i}`] = { pageInfo: { hasNextPage: false }, nodes: [] };
      }
      return ok(JSON.stringify({ data: { repository } }));
    }
    const file = args[args.indexOf("--input") + 1];
    if (args.includes("--input") && file !== "-") {
      const { body } = JSON.parse(readFileSync(file, "utf8"));
      const at = args.find((a) => /issues\/comments\/\d+$/.test(a));
      if (at) {
        const held = comments.find((c) => c.id === Number(at.split("/").at(-1)));
        if (held) held.body = body;
        return ok("{}");
      }
      const id = nextId++;
      comments.push({ id, body });
      return ok(JSON.stringify({ id, html_url: "u" }));
    }
    if (joined.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED")) return ok("true\n");
    if (joined.includes("contents/")) {
      return { status: 1, stdout: "", stderr: "HTTP 404 Not Found" };
    }
    if (joined.includes("--jq .default_branch")) return ok("main\n");
    if (joined.includes("--jq {default_branch, id}")) {
      return ok(JSON.stringify({ default_branch: "main", id: 515151 }));
    }
    return ok("{}");
  };
  runner.start = async () => ({ status: 0, aborted: false, stdout: Buffer.alloc(0), stderr: "" });
  return runner;
}

/** The engine's state folder, in memory. */
export function memoryFs(record = () => {}) {
  const files = new Map();
  const note = (...what) => record(["fs", ...what]);
  return {
    mkdirSync: (path) => note("mkdir", path),
    writeFileSync(path, body, { flag } = {}) {
      note("write", path);
      if (flag === "wx" && files.has(path)) {
        throw Object.assign(new Error("exists"), { code: "EEXIST" });
      }
      files.set(path, body);
    },
    readFileSync: (path) => files.get(path),
    rmSync: (path) => {
      note("rm", path);
      files.delete(path);
    },
    existsSync: () => false,
    readdirSync: () => [],
    statSync: () => ({ mtimeMs: 0 }),
    chmodSync: (path) => note("chmod", path),
  };
}

/**
 * Runs `factory run` of `main` and gives everything it did. With `stopAt` the
 * run stays up and gets that many SIGINTs at its first wait between sweeps.
 */
export async function recordRun(main, { env = ENGINE_ENV, stopAt } = {}) {
  const record = [];
  const signals = new EventEmitter();
  const note = (entry) => record.push(entry);
  let waits = 0;
  const code = await main(
    ["factory", "run", ...(stopAt === undefined ? ["--once"] : []), "--repo", "o/r"],
    {
      cwd: "/made-up",
      stdout: (s) => note(["out", s]),
      stderr: (s) => note(["err", s]),
      runner: standInRunner(note),
      env,
      clock: () => NOW,
      signals,
      engineHost: {
        host: "alpha",
        home: "/nowhere",
        pid: 4242,
        sleep: async () => {
          for (let i = 0; i < (stopAt ?? 0); i++) signals.emit("SIGINT");
          // A run that no stop ends would sweep without end: end it, and fail.
          if (++waits > 50) {
            signals.emit("SIGINT");
            signals.emit("SIGINT");
          }
        },
        uuid: () => "me",
        fs: memoryFs(note),
        alive: () => true,
        platform: "linux",
      },
    },
  );
  note(["exit", code]);
  note(["listeners", signals.listenerCount("SIGINT"), signals.listenerCount("SIGTERM")]);
  return record.map((entry) => entry.map((part) => String(part).replaceAll("/made-up", "<cwd>")));
}
