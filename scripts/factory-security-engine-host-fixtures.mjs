// What `agent-kit factory run` asks of GitHub for one task in `checking` with a
// given security Claim, for the engine host suite and the recorded comparison.

import { readFileSync } from "node:fs";

import { STATES } from "../cli/src/factory/sweep/states.mjs";

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const NOT_FOUND = { status: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)" };
export const REPOSITORY_ID = 515151;
/**
 * The writes of the engine's sweep that need no answer of their own, by endpoint: a comment
 * edited, a comment written and a label added.
 */
const KNOWN_WRITES =
  /^api repos\/o\/r\/issues\/(?:comments\/\d+ -X PATCH -f body=|\d+\/comments -X POST -f body=|\d+\/labels -X POST -f labels\[\]=)/;

/** A runner that plays GitHub for one task in `checking` with the given Claim comment. */
export function githubWith(body, { contents = () => NOT_FOUND, id = REPOSITORY_ID } = {}) {
  /** The control issue's comments: the engine writes its lease there and reads it back. */
  const control = new Map();
  /** The calls that no line below knows, as one string each. */
  const unknown = [];
  const runner = (cmd, args) => {
    const joined = args.join(" ");
    if (cmd !== "gh") {
      // Named exception: a start looks for containers a scan left behind.
      if (`${cmd} ${joined}` !== "docker ps -aq --filter label=agent-kit.deep-scan")
        unknown.push(`${cmd} ${joined}`);
      return { status: null, stdout: "", stderr: `${cmd}: ENOENT` };
    }
    if (joined === "api -i user") {
      return ok(`HTTP/2.0 200 OK\r\n\r\n{"login":"dev-user"}`);
    }
    if (joined.includes("collaborators/dev-user/permission")) return ok("write\n");
    if (args[1]?.startsWith("user/repos")) {
      return ok(JSON.stringify([[{ full_name: "o/r", permissions: { push: true } }]]));
    }
    if (joined.includes("actions/variables?per_page=1")) return ok('{"total_count":0}');
    if (joined.includes("issues?state=open")) {
      return ok(
        JSON.stringify([
          [{ number: 1, user: { login: "dev-user" }, body: "<!-- factory:control -->" }],
        ]),
      );
    }
    if (args[1] === "graphql" && joined.includes("issue(number:")) {
      if (!args.includes("number=1")) unknown.push(joined);
      return ok(
        JSON.stringify({
          data: {
            repository: {
              issue: {
                comments: {
                  pageInfo: { hasNextPage: false },
                  nodes: [...control].map(([databaseId, text]) => ({
                    databaseId,
                    author: { login: "dev-user" },
                    editor: null,
                    body: text,
                    createdAt: "2026-12-03T09:00:00Z",
                  })),
                },
              },
            },
          },
        }),
      );
    }
    const input = args[args.indexOf("--input") + 1];
    if (args.includes("--input") && input !== "-") {
      if (!args.some((a) => /issues\/(\d+\/comments|comments\/\d+)$/.test(a))) unknown.push(joined);
      const edited = args.find((a) => /issues\/comments\/\d+$/.test(a));
      const id = edited ? Number(edited.split("/").at(-1)) : 500 + control.size;
      control.set(id, JSON.parse(readFileSync(input, "utf8")).body);
      return ok(JSON.stringify({ id, html_url: "u" }));
    }
    if (args[1] === "graphql") {
      if (!joined.includes("closedByPullRequestsReferences")) unknown.push(joined);
      const comment = {
        databaseId: 2,
        author: { login: "dev-user" },
        editor: null,
        body,
        createdAt: "2026-12-03T08:00:00Z",
      };
      const repository = Object.fromEntries(
        STATES.map((state, i) => [
          `s${i}`,
          {
            pageInfo: { hasNextPage: false },
            nodes:
              state === "checking"
                ? [
                    {
                      number: 7,
                      title: "t",
                      labels: { nodes: [{ name: "factory:checking" }] },
                      comments: { nodes: [comment] },
                      closedByPullRequestsReferences: { nodes: [] },
                    },
                  ]
                : [],
          },
        ]),
      );
      return ok(JSON.stringify({ data: { repository } }));
    }
    if (joined.includes("actions/variables/AGENT_KIT_FACTORY_ENABLED")) return ok("true\n");
    if (/contents\/|git\/blobs\//.test(joined)) return contents(args.at(-1));
    if (joined.includes("--jq .default_branch")) return ok("main\n");
    if (joined.includes("--jq {default_branch, id}")) {
      return ok(JSON.stringify({ default_branch: "main", id }));
    }
    // The two reads that an empty object answers: one comment by its id, which is
    // the read back of a write, and the variable of the Daily cap.
    if (/issues\/comments\/\d+$|actions\/variables\/AGENT_KIT_FACTORY_DAILY_TOKENS$/.test(joined))
      return ok("{}");
    if (KNOWN_WRITES.test(joined)) return ok("{}");
    unknown.push(joined);
    return ok("{}");
  };
  runner.unknown = unknown;
  return runner;
}
