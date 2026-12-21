import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { AGENT_COMMIT_IDENTITY } from "../../../../cli/src/factory/checks/bundle-paths.mjs";
import { createProposal, decideProposal } from "../../../../cli/src/ci-recovery/proposal.mjs";
import { renderPreset, resolveRecoveryPolicy } from "../../../../cli/src/ci-recovery/policy.mjs";
import { emptyState } from "../../../../cli/src/ci-recovery/route.mjs";
import { createGit } from "../../../../cli/src/ci-recovery/publish-git.mjs";
import { runnerFor } from "../../../../cli/src/exec.mjs";
import { emptyBudget } from "../../../../cli/src/ci-recovery/budget.mjs";
import { memoryStore } from "../../../../cli/src/ci-recovery/budget-store.mjs";
import { memoryPatchStore } from "../../../../cli/src/ci-recovery/patch-store.mjs";

export const T0 = Date.parse("2026-12-19T00:00:00Z");
export const HUMAN = { name: "Alice", email: "alice@example.com" };
export const BRANCH = "feature";
export const RULES = JSON.stringify({
  rules: [
    { id: "workflows", tier: "high", when: { paths: [".github/**"] } },
    { id: "auth", tier: "high", when: { paths: ["**/auth/**"] } },
  ],
});

const identityEnv = ({ name, email }) => ({
  GIT_AUTHOR_NAME: name,
  GIT_AUTHOR_EMAIL: email,
  GIT_COMMITTER_NAME: name,
  GIT_COMMITTER_EMAIL: email,
});

export function git(dir, args, { env = {}, input } = {}) {
  return execFileSync("git", args, {
    cwd: dir,
    input,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env },
  }).trim();
}

const SEED = {
  "src/a.js": "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n",
  "src/b.js": "export const x = 1;\n",
  "src/auth/z.js": "export const z = 1;\n",
  "README.md": "# demo\n",
  ".github/workflows/ci.yml": "name: CI\n",
};

/** A bare remote, a person's clone, and the publisher's own checkout. */
export function makeWorld() {
  const root = mkdtempSync(join(tmpdir(), "agent-kit-publish-test-"));
  const remote = join(root, "remote.git");
  git(root, ["init", "--bare", "--quiet", "-b", "main", remote]);
  const person = join(root, "person");
  git(root, ["clone", "--quiet", remote, person]);
  git(person, ["checkout", "--quiet", "-b", "main"]);
  const world = { root, remote, person, pub: join(root, "pub"), people: [] };

  const human = (path, content, message = `edit ${path}`) => {
    write(person, path, content);
    git(person, ["add", path]);
    git(person, ["commit", "--quiet", "-m", message], { env: identityEnv(HUMAN) });
    const sha = git(person, ["rev-parse", "HEAD"]);
    world.people.push(sha);
    return sha;
  };
  const unattributed = (path, content, message = `edit ${path}`) => {
    write(person, path, content);
    git(person, ["add", path]);
    git(person, ["commit", "--quiet", "-m", message], { env: identityEnv(HUMAN) });
    return git(person, ["rev-parse", "HEAD"]);
  };
  const agent = (path, content, message = `fix: edit ${path}`) => {
    write(person, path, content);
    git(person, ["add", path]);
    git(person, ["commit", "--quiet", "-m", message], { env: identityEnv(AGENT_COMMIT_IDENTITY) });
    return git(person, ["rev-parse", "HEAD"]);
  };
  for (const [path, content] of Object.entries(SEED)) {
    write(person, path, content);
    git(person, ["add", path]);
  }
  git(person, ["commit", "--quiet", "-m", "seed"], { env: identityEnv(HUMAN) });
  git(person, ["push", "--quiet", "origin", "main"]);
  world.base = git(person, ["rev-parse", "HEAD"]);
  git(person, ["checkout", "--quiet", "-b", BRANCH]);
  Object.assign(world, {
    human,
    unattributed,
    agent,
    push() {
      git(person, ["push", "--quiet", "origin", `HEAD:refs/heads/${BRANCH}`]);
      return git(person, ["rev-parse", "HEAD"]);
    },
    /** A person's force push of the branch to an older commit. */
    reset(sha) {
      git(person, ["push", "--quiet", "origin", `+${sha}:refs/heads/${BRANCH}`]);
    },
    tip: () => git(root, ["--git-dir", remote, "rev-parse", `refs/heads/${BRANCH}`]),
    count: () => Number(git(root, ["--git-dir", remote, "rev-list", "--count", `main..${BRANCH}`])),
    log: () => git(root, ["--git-dir", remote, "log", "--format=%an|%ae|%P|%s", `main..${BRANCH}`]),
    show: (path, rev = world.tip()) => git(root, ["--git-dir", remote, "show", `${rev}:${path}`]),
    /** A patch of `changes` (path to new content) against the person's checkout, left unchanged. */
    patchOf(changes) {
      for (const [path, content] of Object.entries(changes)) write(person, path, content);
      const patch = execFileSync("git", ["diff", "--no-color", "--binary"], {
        cwd: person,
        encoding: "utf8",
      });
      git(person, ["checkout", "--", "."]);
      git(person, ["clean", "-fdq"]);
      return patch;
    },
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  });
  world.human("src/a.js", "export const a = 1;\nexport const b = 20;\nexport const c = 3;\n");
  world.push();
  git(root, ["clone", "--quiet", remote, world.pub]);
  return world;
}

function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
}

export const WRITER = { login: "alice", id: 1001, permission: "write" };
export const PULL_REQUEST = { kind: "pull-request", pr: 7 };
export const BRANCH_TARGET = { kind: "branch", issue: 5, branch: BRANCH };

export function memory() {
  const map = new Map();
  const store = {
    secure: true,
    conditional: true,
    map,
    puts: 0,
    async get(id) {
      return structuredClone(map.get(id));
    },
    async put(id, value, { expect } = {}) {
      store.puts += 1;
      await Promise.resolve();
      if ((map.get(id)?.revision ?? null) !== expect) return false;
      map.set(id, structuredClone(value));
      return true;
    },
  };
  return store;
}

const PATCH_CHANGE = {
  "src/a.js": "export const a = 1;\nexport const b = 21;\nexport const c = 3;\n",
};

/**
 * A proposal stored and approved at the branch's current head, and everything a publisher is
 * handed: injected storage, git, clock, live state, permission, refresh and CI request.
 */
export async function makeScenario(world, options = {}) {
  const storage = options.storage ?? memory();
  const patches = options.patches ?? memoryPatchStore();
  const id = options.id ?? "prop-1";
  const head = world.tip();
  const patch = options.patch ?? world.patchOf(options.change ?? PATCH_CHANGE);
  const resolved = () =>
    resolveRecoveryPolicy({
      base: scenario.policyText ?? renderPreset("supervised", { workflows: ["CI"] }),
      repo: { defaultBranch: "main", branches: ["main"] },
      env: { AGENT_KIT_CI_RECOVERY_ENABLED: scenario.switchOn ? "true" : "false" },
    });
  const allowedPaths = options.allowedPaths ?? ["src/**"];
  const policy = { workflows: ["CI"] };
  const budgetStore = memoryStore(emptyBudget());
  await budgetStore.write(0, {
    version: 1,
    reservations: {
      "repair-1": {
        id: "repair-1",
        operation: "repair",
        day: "2026-12-19",
        tokens: 1000,
        state: "settled",
        outcome: "done",
        started: true,
        measured: 900,
        charged: 900,
      },
    },
  });
  const target = options.target ?? PULL_REQUEST;
  const thread = target.kind === "branch" ? target.issue : target.pr;
  const made = await createProposal({
    storage,
    patches,
    target,
    head,
    patch,
    allowedPaths,
    policy,
    verification: { status: "verified", approvals: [] },
    now: T0,
    id,
  });
  if (made.status !== "stored") throw new Error(`proposal not stored: ${JSON.stringify(made)}`);
  const current = {
    target: target.kind === "branch" ? { ...target, pullRequest: null } : target,
    head,
    policy,
    allowedPaths,
  };
  const approved = await decideProposal({
    storage,
    patches,
    id,
    command: "approve",
    actor: WRITER,
    comment: 11,
    now: T0 + 1000,
    current,
  });
  if (approved.decision !== "approve") throw new Error(`not approved: ${JSON.stringify(approved)}`);

  const scenario = {
    target,
    pullRequest: null,
    comments: new Map([
      [
        11,
        {
          id: 11,
          issue: thread,
          body: `/agent approve-ci ${id}`,
          author: { id: WRITER.id, login: WRITER.login, type: "User" },
          createdAt: "2026-12-19T00:00:01Z",
          updatedAt: "2026-12-19T00:00:01Z",
        },
      ],
    ]),
    readCalls: 0,
    storage,
    patches,
    head,
    patch,
    switchOn: true,
    state: emptyState(),
    fork: false,
    tier: options.tier ?? "low",
    permissionOf: { alice: "write" },
    time: T0 + 60_000,
    pushes: [],
    refreshCalls: 0,
    ciCalls: [],
    ciTargets: [],
    policyText: null,
    refreshFails: 0,
    ciFails: 0,
    liveCalls: 0,
    onLive: null,
    budgetStore,
    budgetCap: 1_000_000,
    reservation: "repair-1",
    refreshHead: null,
    resolved,
  };
  const real = runnerFor("factory-run");
  const recorded = (cmd, args, o) => {
    if (args[0] === "push") scenario.pushes.push(args);
    return real(cmd, args, o);
  };
  scenario.rawGit = createGit({ runner: recorded, cwd: world.pub });
  scenario.git = scenario.rawGit;
  scenario.input = () => ({
    storage: scenario.storage,
    patches: scenario.patches,
    id,
    target,
    branch: BRANCH,
    git: scenario.git,
    clock: () => scenario.time,
    live: async () => {
      scenario.liveCalls += 1;
      if (scenario.onLive) await scenario.onLive(scenario.liveCalls);
      return {
        target:
          target.kind === "branch" ? { ...target, pullRequest: scenario.pullRequest } : target,
        head: world.tip(),
        baseSha: world.base,
        policy,
        allowedPaths,
        resolved: resolved(),
        workflow: "CI",
        state: scenario.state,
        fork: scenario.fork,
        budget: { store: scenario.budgetStore, id: scenario.reservation, cap: scenario.budgetCap },
        personCommits: scenario.evidence === undefined ? world.people : scenario.evidence,
        risk: { tier: scenario.tier, rulesText: scenario.rules ?? RULES },
      };
    },
    permission: async (login) => scenario.permissionOf[login] ?? "read",
    readComment: async (commentId) => {
      scenario.readCalls += 1;
      return structuredClone(scenario.comments.get(commentId) ?? null);
    },
    refresh: async () => {
      scenario.refreshCalls += 1;
      if (scenario.refreshFails > 0) {
        scenario.refreshFails -= 1;
        throw new Error("GitHub said no");
      }
      return { result: "refreshed", head: scenario.refreshHead ?? world.tip() };
    },
    requestCi: async ({ head: sha, target: asked }) => {
      scenario.ciCalls.push(sha);
      scenario.ciTargets.push(asked);
      if (scenario.ciFails > 0) {
        scenario.ciFails -= 1;
        return false;
      }
      return true;
    },
  });
  return scenario;
}
