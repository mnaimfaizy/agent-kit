// The Orchestrate engine's resolve Stage: one Conflict resolution of a task the
// sweep claimed in `factory:resolving`. The trusted steps are the Workflow
// engine's own (../build/resolve.mjs), run in this process, then the Claim's
// release comment. The sandbox holds no GitHub credential: every write here is
// the engine's. Contract suite: scripts/factory-engine-resolve.int.test.mjs.

import { mkdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

import { IN_DIR, SKILL_FILES, TASK_FILE, VERIFY_FILE } from "../../stage/resolve-conflicts.mjs";
import { limitFlagsOf } from "../build/factory.mjs";
import { credentialRefusal, harnessRefusal } from "../checks/refusal.mjs";
import { CONFIG_PATH } from "../init/blueprint.mjs";
import { checkResolveEntry } from "../outbox/check.mjs";
import { STAGE_WIRED_HARNESSES, stageHarness } from "../run/secrets.mjs";
import { SNAPSHOT_FILE, buildResolveSnapshot } from "../snapshot/write.mjs";
import { renderResolveFailure } from "../sweep/resolve-notes.mjs";
import { resolveConfig } from "./resolve-config.mjs";

/** The skill on the default branch: a Kit-owned path, where `init --factory` puts it. */
const SKILL_DIR = ".agents/skills/resolve-merge-conflicts";
export const RESOLVE_TRUSTED_READS = Object.freeze(
  SKILL_FILES.map((name) => `${SKILL_DIR}/${name}`),
);

// The Workflow reusable's own tables (factory-resolve-reusable.yml, "Check the harness, model,
// effort and credential"). Unlike the review, an inherited value a harness cannot use is not dropped.
const DEFAULT_MODELS = {
  "claude-code": "claude-opus-5-5",
  codex: "gpt-6.2-sol",
  gemini: "auto",
  antigravity: "gemini-3.1-pro",
};
const MODEL = /^[A-Za-z0-9][\]A-Za-z0-9._:@/[-]*$/;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const HARNESS_EFFORTS = {
  "claude-code": EFFORTS,
  codex: [...EFFORTS, "ultra"],
  gemini: [],
  antigravity: EFFORTS,
};

/**
 * What the resolver runs on: `{ harness, model, effort }`; `{ refused }` (a value of the closed
 * refusal list, which pauses the task) for a harness the Stage is not wired for or a missing
 * model key; or `{ error }`, a failed run.
 * @param {Record<string, string | undefined>} env
 */
export function resolveStageSettings(env) {
  const harness = stageHarness(env, "resolve");
  const wired = STAGE_WIRED_HARNESSES.resolve;
  if (!wired.includes(harness)) {
    const refused = harnessRefusal(harness, wired);
    return refused ? { refused } : { error: "the harness is not one the Kit knows" };
  }
  const model = env.AGENT_KIT_RESOLVE_MODEL || env.AGENT_KIT_MODEL || DEFAULT_MODELS[harness];
  if (!MODEL.test(model)) return { error: "the model is not a plain model id" };
  const effort = env.AGENT_KIT_RESOLVE_EFFORT || env.AGENT_KIT_EFFORT || undefined;
  if (effort && !HARNESS_EFFORTS[harness].includes(effort)) {
    return { error: `the effort is not one the ${harness} harness accepts` };
  }
  const refused = credentialRefusal(env, harness);
  return refused ? { refused } : { harness, model, effort };
}

const bytesOf = (ctx, path) => {
  try {
    return (ctx.readFile ?? readFileSync)(path);
  } catch {
    return null;
  }
};

/** What the sandbox left, as the entry it asks the engine to act on. */
function outboxEntry(ctx, { resultPath, branch, head }) {
  let kind;
  try {
    kind = JSON.parse(String(bytesOf(ctx, resultPath))).result;
  } catch {
    // No readable result: still a push request, which resolve-check then refuses.
  }
  return kind === "needs-decision" || kind === "wider-paths"
    ? { kind: "decision" }
    : { kind: "push", branch, base: head, bundle: "branch.bundle" };
}

/** The base commit in the engine's clone: the merge and its checks need it. */
function haveBase(ctx, sha) {
  const has = () => ctx.git(["cat-file", "-e", `${sha}^{commit}`]).status === 0;
  if (has()) return;
  const url = `https://github.com/${ctx.repo}.git`;
  ctx.git(["fetch", "--no-tags", "--quiet", "--refmap=", url, sha], { push: true });
  if (!has()) throw new Error("the base branch's commit could not be fetched");
}

// The steps, in the order the Workflow reusable's three jobs run them:
//
//   target    the harness, model, effort and key, `limits.resolve`, resolve-target
//   resolve   the skill from the default branch, resolve-prepare, the Snapshot, and the Launcher
//             (stage `resolve`) on a detached worktree at the pull request's head
//   publish   what the sandbox left, as an Outbox entry: resolve-check reads it as git objects,
//             the Outbox checker judges it, then resolve-push or resolve-failed

/**
 * The resolve pipeline. `commands` are the trusted steps, and `step`, `release` and `onHead`
 * are how the engine's pipelines run one, release a Claim and check out a head
 * (../run/pipelines.mjs).
 */
export function createResolveStage({ commands, step, release, onHead }) {
  return async function resolve(ctx) {
    const say = (line) => ctx.log?.(`#${ctx.issue} resolve: ${line}`);
    const claimArgs = ["--claim", ctx.claim, "--attempt", String(ctx.attempt)];
    const issueArgs = ["--issue", String(ctx.issue)];
    // The Launcher's exit code once it has run; null before.
    let launcherCode = null;
    let usagePath;
    // As the Workflow Caller's release job: a run that completed and neither pushed nor asked
    // is a failure with no Launcher reason of its own.
    const end = (outcome, refused = "") => {
      const code = outcome === "done" || outcome === "asked" ? 0 : launcherCode || 1;
      release(
        ctx,
        "resolve",
        code,
        usagePath,
        commands,
        launcherCode === 0 && code !== 0 ? undefined : launcherCode,
        refused,
      );
      return code === 0 ? { outcome } : { outcome, code };
    };
    const cancelled = () => ({ outcome: "cancelled" });
    /** The note of a run that pushed nothing: the Decision Request, or one failed Attempt. */
    const note = (base64) =>
      step(commands.resolveFailed, ctx, [
        ...issueArgs,
        ...claimArgs,
        ...(base64 ? ["--note", base64] : []),
      ]);

    const settings = resolveStageSettings(ctx.env);
    if (settings.refused || settings.error) {
      say(`${settings.refused ?? settings.error}: held before the Launcher started`);
      return ctx.signal.aborted ? cancelled() : end("failed", settings.refused);
    }
    const limits = step(commands.limits, ctx, [
      "--stage",
      "resolve",
      "--harness",
      settings.harness,
    ]);
    if (limits.code !== 0) return end("failed");

    const dir = ctx.runDir(ctx.claim);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = (name) => join(dir, name);
    const pathsFile = path("allowed-paths.txt");
    const found = step(
      commands.resolveTarget,
      ctx,
      [...issueArgs, "--claim", ctx.claim, "--paths-out", pathsFile],
      {},
      { writeFile: ctx.writeFile },
    );
    if (found.code !== 0) return end("failed");
    if (found.outputs.ending === "question") {
      // Asked before the Launcher: no model token was spent.
      usagePath = path("usage.json");
      ctx.writeFile(usagePath, `${JSON.stringify({ stopped: null, tokens: 0 })}\n`);
      return end(note(found.outputs.note).code === 0 ? "asked" : "failed");
    }
    const { pr_number: pr, branch, head_sha: head, base_ref: baseRef } = found.outputs;
    const base = found.outputs.base_sha;
    if (ctx.trace) ctx.trace.head = head;
    if (ctx.signal.aborted) return cancelled();

    const resultPath = path("resolve.json");
    const bundlePath = path("branch.bundle");
    const mergeArgs = ["--head", head, "--base", base, "--base-ref", baseRef, "--branch", branch];
    let skillDir;
    try {
      mkdirSync(path("skill"), { recursive: true, mode: 0o700 });
      // The real path: the skill's script does nothing when it is run through a link.
      skillDir = realpathSync(path("skill"));
      for (const name of SKILL_FILES) {
        ctx.writeFile(join(skillDir, name), ctx.readTrusted(`${SKILL_DIR}/${name}`));
      }
      const trustedRef = ctx.trustedCommit();
      if (!trustedRef) throw new Error("the default branch's commit is not known");
      const configText = ctx.tracker.readFile(CONFIG_PATH, trustedRef);
      let config;
      try {
        config = configText === null ? {} : JSON.parse(configText);
      } catch {
        throw new Error(`${CONFIG_PATH} is not JSON`);
      }
      const { settings: checks, error } = resolveConfig(config);
      if (error) throw new Error(`${CONFIG_PATH}: ${error}`);
      const testCommand = checks.test_command?.trim();
      const setupCommands = checks.setup_commands?.replaceAll("\r\n", "\n");
      const setupPath = setupCommands?.trim() ? path("setup-commands.sh") : undefined;
      if (setupPath) {
        ctx.writeFile(
          setupPath,
          `export npm_config_ignore_scripts=true YARN_ENABLE_SCRIPTS=false\n${setupCommands}\n`,
        );
      }
      const inDir = path("in");
      const prepared = step(
        commands.resolvePrepare,
        ctx,
        [
          ...issueArgs,
          ...["--pr", pr, "--base", base, "--base-ref", baseRef, "--branch", branch],
          ...["--paths", pathsFile, "--skill-dir", skillDir, "--out", inDir],
          ...(testCommand ? ["--test-command", testCommand] : []),
        ],
        {},
        {
          writeFile: ctx.writeFile,
          makeDir: (made) => mkdirSync(made, { recursive: true, mode: 0o700 }),
        },
      );
      if (prepared.code !== 0) throw new Error("the resolver's files could not be prepared");
      const snapshot = buildResolveSnapshot({
        repo: ctx.repo,
        issue: ctx.issue,
        claim: ctx.claim,
        pull: { number: Number(pr), branch, head },
        base: { ref: baseRef, sha: base },
        allowedPaths: String(bytesOf(ctx, pathsFile)).split("\n").filter(Boolean),
      });
      const snapshotPath = join(inDir, "inputs", SNAPSHOT_FILE);
      ctx.writeFile(snapshotPath, snapshot[SNAPSHOT_FILE]);
      const briefPath = join(inDir, "brief.md");
      ctx.writeFile(
        briefPath,
        `${bytesOf(ctx, briefPath)}\nWhat the tracker says about this task is in \`${IN_DIR}/${SNAPSHOT_FILE}\`. You can read nothing else of it.\n`,
      );
      haveBase(ctx, base);
      const launched = await onHead(ctx, head, async (co) => {
        // The Launcher copies the checkout's commit in: it is the branch to resolve.
        const at = co.git(["rev-parse", "HEAD"]);
        if (at.status !== 0 || String(at.stdout).trim() !== head) {
          throw new Error("the checkout is not at the pull request's head");
        }
        // The Launcher writes new files only, and an earlier try's are never this one's.
        rmSync(resultPath, { force: true });
        rmSync(bundlePath, { force: true });
        usagePath = path("usage.json");
        launcherCode = await ctx.launch({
          stage: "resolve",
          cwd: co.cwd,
          harness: settings.harness,
          model: settings.model,
          effort: settings.effort,
          briefPath,
          inputPaths: [
            ...SKILL_FILES,
            TASK_FILE,
            SNAPSHOT_FILE,
            ...(testCommand ? [VERIFY_FILE] : []),
          ].map((name) => join(inDir, "inputs", name)),
          ...(setupPath && {
            setupPath,
            setupRegistries: checks.setup_registries,
            setupPaths: checks.setup_paths,
          }),
          resultPath,
          bundlePath,
          transcriptPath: path("resolve-session.log"),
          errorLogPath: path("resolve-cli.log"),
          usagePath,
          trustedRef,
          limitFlags: limitFlagsOf(limits.outputs.flags),
          signal: ctx.signal,
        });
        if (ctx.trace) ctx.trace.launcherCode = launcherCode;
        return {};
      });
      if (launched.checkoutError) {
        throw new Error(`no checkout of the head: ${launched.checkoutError}`);
      }
    } catch (error) {
      if (ctx.signal.aborted) return cancelled();
      say(`${error.message}: nothing pushed`);
      note();
      return end("failed");
    }
    // A cancelled run publishes nothing: its Claim is released by the sweep or the drain.
    if (ctx.signal.aborted) return cancelled();
    if (launcherCode !== 0) {
      say(`the Launcher exited ${launcherCode}: nothing pushed`);
      note();
      return end("failed");
    }

    const entry = outboxEntry(ctx, { resultPath, branch, head });
    mkdirSync(path("outbox"), { recursive: true, mode: 0o700 });
    ctx.writeFile(path("outbox/001.json"), `${JSON.stringify(entry)}\n`);
    const commentPath = path("resolve-comment.md");
    const checked = step(
      commands.resolveCheck,
      ctx,
      [
        ...claimArgs,
        ...mergeArgs,
        ...["--paths", pathsFile, "--bundle", bundlePath, "--result", resultPath],
        ...["--skill-dir", skillDir, "--comment-out", commentPath],
      ],
      {},
      {
        git: (args) => ctx.git(args),
        // The skill's script needs no token, so it is given none.
        node: ([script, ...args]) => ctx.runScript(script, args, { GH_TOKEN: "" }),
        writeFile: ctx.writeFile,
      },
    );
    const { ending, commit, note: checkNote } = checked.outputs;
    const verdict = checkResolveEntry(entry, { issue: ctx.issue, branch, head, ending });
    if (!verdict.ok) {
      say(`the Outbox refused the ${entry.kind}: ${verdict.reason}`);
      const refusal = () =>
        renderResolveFailure({
          claim: ctx.claim,
          attempt: ctx.attempt,
          reasons: [verdict.reason],
        });
      // The check's own note says more than the Outbox's, when it has one.
      note(ending === "failed" ? checkNote : Buffer.from(refusal(), "utf8").toString("base64"));
      return end("failed");
    }
    if (entry.kind === "decision") {
      return end(note(checkNote).code === 0 ? "asked" : "failed");
    }
    if (ctx.signal.aborted) return cancelled();
    const pushed = step(
      commands.resolvePush,
      ctx,
      [
        ...issueArgs,
        ...claimArgs,
        ...["--pr", pr, "--branch", branch, "--head", head, "--base", base],
        ...["--commit", commit, "--comment", commentPath],
      ],
      {},
      { git: (args, opts) => ctx.git(args, opts) },
    );
    return end(pushed.code === 0 ? "done" : "failed");
  };
}
