// A Caller's setup that calls `docker` fails on every run, since the sandbox
// has none (docs/plan-implement-review.md), so doctor warns before it does.

import { result } from "./result.mjs";

const ID = "setup-docker";
export const SETUP_DOCKER = "Setup commands call no Docker";

// Command position only, so prose and package names such as
// `pip install docker` are not taken for a call.
const DOCKER = /(?:^|[;&|(`])\s*(?:sudo\s+(?:-\S+\s+)*)?docker(?:-compose)?(?=$|[\s;&|)`])/;

/** Whether a script calls docker on a line that is not a comment. */
export function callsDocker(script) {
  return String(script)
    .split("\n")
    .some((line) => !line.trimStart().startsWith("#") && DOCKER.test(line));
}

/**
 * @param {{ callers: { path: string, jobs: { name: string, with: object }[] }[] }} opts
 * @returns {object[]} none when no Caller job sets `setup_commands`
 */
export function checkSetupDocker({ callers }) {
  const set = callers.flatMap((caller) =>
    caller.jobs
      .filter((job) => typeof job.with?.setup_commands === "string")
      .map((job) => ({ where: `${caller.path}:${job.name}`, script: job.with.setup_commands })),
  );
  if (set.length === 0) return [];
  const docker = set.filter((job) => callsDocker(job.script));
  if (docker.length === 0) {
    return [
      result(
        ID,
        SETUP_DOCKER,
        "pass",
        `${set.length} Caller job(s) set setup_commands, and none calls docker.`,
      ),
    ];
  }
  return [
    result(
      ID,
      SETUP_DOCKER,
      "warn",
      `${docker.length} Caller job(s) call docker in setup_commands.`,
      {
        details: [
          ...docker.map(({ where }) => `${where}: setup_commands call docker.`),
          "The sandbox has no Docker, so these runs fail: put a service in your sandbox_image " +
            "and start it in setup_commands.",
        ],
      },
    ),
  ];
}
