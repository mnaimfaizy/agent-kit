/**
 * A bare repository (one commit, a GitHub origin, no Kit files) and a fake `gh` that answers
 * GET requests from JSON files and logs every call, so a test can prove what was asked.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const SKILL = join(HERE, "..", "..", "..", "skills", "fix-ci");
export const SHA = "a".repeat(40);

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.test",
  GIT_COMMITTER_NAME: "Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.test",
};

export const git = (cwd, ...args) => {
  const run = spawnSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
  return run.stdout.trim();
};

const answerFile = (path) => `${path.replace(/[/?&=]/g, "_")}.json`;

/** @returns {{ repo, dir, log: () => string[][], answer: (path, body) => void, run: (args) => object, bin }} */
export function makeWorld(
  t,
  { branch = "feature", remote = "https://github.com/octo/app.git" } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "fix-ci-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  const answers = join(root, "answers");
  const bin = join(root, "bin");
  const calls = join(root, "calls.log");
  for (const dir of [repo, answers, bin]) mkdirSync(dir);
  writeFileSync(calls, "");
  git(repo, "init", "-q", "-b", branch);
  writeFileSync(join(repo, "README.md"), "# bare\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-q", "-m", "init");
  if (remote) git(repo, "remote", "add", "origin", remote);

  // gh answers `api <path>` from a file, and any other shape of call fails loudly.
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/bin/sh",
      `echo "$@" >> "${calls}"`,
      '[ "$1" = api ] && [ "$#" = 2 ] || exit 9',
      `f="${answers}/$(printf %s "$2" | tr '/?&=' '____').json"`,
      'if [ -f "$f" ]; then cat "$f"; else echo "no answer for $2" >&2; exit 1; fi',
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "gh"), 0o755);
  for (const model of ["claude", "codex", "gemini"]) {
    writeFileSync(join(bin, model), `#!/bin/sh\necho ${model} >> "${calls}"\nexit 9\n`);
    chmodSync(join(bin, model), 0o755);
  }

  const dir = join(root, "out");
  const env = { ...GIT_ENV, PATH: `${bin}:${process.env.PATH}` };
  return {
    repo,
    dir,
    answer: (path, body) => writeFileSync(join(answers, answerFile(path)), JSON.stringify(body)),
    calls: () => readFileSync(calls, "utf8").split("\n").filter(Boolean),
    run(args, script = "diagnose.mjs") {
      const run = spawnSync(process.execPath, [join(SKILL, script), ...args], {
        cwd: repo,
        env,
        encoding: "utf8",
      });
      return {
        status: run.status,
        stderr: run.stderr,
        json: run.status === 0 && run.stdout.startsWith("{") ? JSON.parse(run.stdout) : null,
        stdout: run.stdout,
      };
    },
  };
}

/** A pull request in the shape GitHub returns it. */
export const pull = (
  number,
  { ref = "feature", repo = "octo/app", sha = SHA, state = "open" } = {},
) => ({
  number,
  state,
  draft: false,
  head: { ref, sha, repo: { full_name: repo } },
  base: { ref: "main" },
});

export const run = (id, name, conclusion, extra = {}) => ({
  id,
  name,
  status: "completed",
  conclusion,
  head_sha: SHA,
  head_branch: "feature",
  run_attempt: 1,
  pull_requests: [],
  ...extra,
});

export const jobs = (...list) => ({
  total_count: list.length,
  jobs: list.map(([name, conclusion, steps = []], i) => ({
    id: 900 + i,
    name,
    conclusion,
    html_url: `https://github.com/octo/app/actions/runs/1/job/${900 + i}`,
    steps: steps.map(([step, result]) => ({ name: step, conclusion: result })),
  })),
});
