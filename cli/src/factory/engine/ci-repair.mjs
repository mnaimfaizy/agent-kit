// The Orchestrate engine's ci-repair Stage: one bounded repair round of a task's red pull request
// head, as the Workflow engine's factory-ci-repair-reusable.yml runs it, step for step. The trusted
// steps are the same functions (../ci-repair/steps.mjs), run in this process; the sandbox holds no
// GitHub credential, so every write here is the engine's. Contract suite:
// scripts/factory-engine-ci-repair.int.test.mjs. Guide: docs/factory/ci-repair.md.

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { credentialRefusal, harnessRefusal } from "../checks/refusal.mjs";
import { CONFIG_PATH } from "../init/blueprint.mjs";
import { refreshPullRequest } from "../../pull-request/refresh-run.mjs";
import { checkRepairEntry } from "../outbox/check.mjs";
import { EXCERPTS_FILE } from "../ci-repair/excerpts.mjs";
import { SNAPSHOT_FILE, buildRepairSnapshot } from "../snapshot/write.mjs";
import { resolveConfig } from "./resolve-config.mjs";

const TASK_FILE = "repair-task.json";
const EVIDENCE_FILE = "repair-evidence.json";
const VERIFY_FILE = "verify.sh";

export const CI_REPAIR_HARNESSES = Object.freeze(["claude-code", "codex", "gemini", "antigravity"]);

// The reusable's own tables ("Check the harness, model, effort and credential").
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
 * Each setting's variables, the Stage's own first: the Caller reads `vars.AGENT_KIT_FACTORY_CI_REPAIR_*`,
 * then `vars.AGENT_KIT_CI_RECOVERY_*`, then the repository-wide `AGENT_KIT_<name>`, and an empty one is
 * skipped (`||`), so an empty Stage variable falls through to the next.
 */
export const CI_REPAIR_VARS = Object.freeze({
  harness: [
    "AGENT_KIT_FACTORY_CI_REPAIR_HARNESS",
    "AGENT_KIT_CI_RECOVERY_HARNESS",
    "AGENT_KIT_HARNESS",
  ],
  model: ["AGENT_KIT_FACTORY_CI_REPAIR_MODEL", "AGENT_KIT_CI_RECOVERY_MODEL", "AGENT_KIT_MODEL"],
  effort: [
    "AGENT_KIT_FACTORY_CI_REPAIR_EFFORT",
    "AGENT_KIT_CI_RECOVERY_EFFORT",
    "AGENT_KIT_EFFORT",
  ],
});

const firstSet = (env, names) => {
  const name = names.find((n) => env?.[n]);
  return name === undefined ? undefined : String(env[name]);
};

/**
 * What the repair agent runs on: `{ harness, model, effort }`; `{ refused }` (a value of the closed
 * refusal list, which pauses the task) for a harness the Stage is not wired for or a missing model
 * key; or `{ error }`, a failed run.
 * @param {Record<string, string | undefined>} env
 */
export function ciRepairStageSettings(env) {
  const harness = firstSet(env, CI_REPAIR_VARS.harness) ?? "claude-code";
  if (!CI_REPAIR_HARNESSES.includes(harness)) {
    const refused = harnessRefusal(harness, CI_REPAIR_HARNESSES);
    return refused ? { refused } : { error: "the harness is not one the Kit knows" };
  }
  const model = firstSet(env, CI_REPAIR_VARS.model) ?? DEFAULT_MODELS[harness];
  if (!MODEL.test(model)) return { error: "the model is not a plain model id" };
  const effort = firstSet(env, CI_REPAIR_VARS.effort);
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

/**
 * What the sandbox left, as the entry it asks the engine to act on: `push` of its commits,
 * `transient` or `giveup`. A result the engine cannot read is a `push`, which the check refuses.
 */
export function repairEntryOf(resultBytes, { branch, head }) {
  let kind;
  try {
    kind = JSON.parse(String(resultBytes)).result;
  } catch {
    // No readable result: still a push request, which ci-repair-check then refuses.
  }
  if (kind === "transient") return { kind: "transient" };
  if (kind === "unrepairable") return { kind: "giveup" };
  return { kind: "push", branch, base: head, bundle: "branch.bundle" };
}

/** The Launcher takes the turn and token caps and nothing else: the agent's minutes are the Stage's own. */
const repairFlagsOf = ({ turns, tokens }) => ({ "max-turns": turns, "max-tokens": tokens });

// The steps, in the order the reusable's three jobs run them:
//
//   target    the harness, model, effort and key, ci-repair-target, `limits.ci_repair`
//   repair    ci-repair-prepare, the Snapshot, and the Launcher (stage `ci-repair`) on a detached
//             worktree at the pinned head
//   publish   what the sandbox left, as an Outbox entry: ci-repair-check reads it as git objects, the
//             engine's entry check judges it, then ci-repair-push, or ci-repair-note for a stop

/**
 * The ci-repair pipeline. `commands` are the trusted steps, and `step`, `release` and `onHead` are
 * how the engine's pipelines run one, release a Claim and check out a head (../run/pipelines.mjs).
 * `refresh` rewrites the pull request text's managed blocks after a push that landed.
 */
export function createCiRepairStage({
  commands,
  step,
  release,
  onHead,
  refresh = refreshPullRequest,
}) {
  return async function ciRepair(ctx) {
    const say = (line) => ctx.log?.(`#${ctx.issue} ci-repair: ${line}`);
    const claimArgs = ["--claim", ctx.claim, "--attempt", String(ctx.attempt)];
    const issueArgs = ["--issue", String(ctx.issue)];
    let launcherCode = null;
    let usagePath;
    // As the Caller's release job: a Stage that ran to the end and neither pushed nor classified
    // transient is a failure with no Launcher reason of its own.
    const end = (outcome, { refused = "", beforeLauncher = false } = {}) => {
      const code = outcome === "ok" || outcome === "transient" ? 0 : launcherCode || 1;
      release(
        ctx,
        "ci-repair",
        code,
        usagePath,
        commands,
        beforeLauncher || (launcherCode === 0 && code !== 0) ? undefined : launcherCode,
        refused,
      );
      return code === 0 ? { outcome } : { outcome, code };
    };
    const cancelled = () => ({ outcome: "cancelled" });
    /** A stop that spent no model token: the Claim's usage says so. */
    const stoppedEarly = (outcome, dir) => {
      usagePath = join(dir, "usage.json");
      ctx.writeFile(usagePath, `${JSON.stringify({ stopped: null, tokens: 0 })}\n`);
      return end(outcome, { beforeLauncher: true });
    };
    const note = (base64) =>
      step(commands.ciRepairNote, ctx, [
        ...issueArgs,
        ...claimArgs,
        ...(base64 ? ["--note", base64] : []),
      ]);

    const settings = ciRepairStageSettings(ctx.env);
    if (settings.refused || settings.error) {
      say(`${settings.refused ?? settings.error}: held before the Launcher started`);
      return ctx.signal.aborted ? cancelled() : end("failed", { refused: settings.refused });
    }

    const dir = ctx.runDir(ctx.claim);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = (name) => join(dir, name);
    const pathsFile = path("allowed-paths.txt");
    // The opt-in is read from the trusted commit, as every other setting here. A config that cannot
    // be read sends no excerpt; the later read of it says why the run stops.
    let targetConfig = null;
    try {
      targetConfig = ctx.tracker.readFile(CONFIG_PATH, ctx.trustedCommit());
    } catch {
      // Nothing is sent without a readable opt-in.
    }
    const found = step(
      commands.ciRepairTarget,
      ctx,
      [...issueArgs, ...claimArgs, "--paths-out", pathsFile],
      {},
      { writeFile: ctx.writeFile, configText: targetConfig },
    );
    if (found.code !== 0) {
      say("the repair target could not be found");
      return ctx.signal.aborted ? cancelled() : end("failed");
    }
    if (found.outputs.ending === "failed") {
      // The target's own note, then a Claim that spent no model token.
      if (ctx.signal.aborted) return cancelled();
      const posted = note(found.outputs.note).code === 0;
      return stoppedEarly(posted && found.outputs.unknown === "true" ? "unknown" : "failed", dir);
    }
    const { pr_number: pr, branch, head_sha: head, base_ref: baseRef } = found.outputs;
    if (ctx.trace) ctx.trace.head = head;
    if (ctx.signal.aborted) return cancelled();

    const limits = step(commands.limits, ctx, [
      "--stage",
      "ci_repair",
      "--harness",
      settings.harness,
    ]);
    if (limits.code !== 0) return end("failed");

    const resultPath = path("ci-repair.json");
    const bundlePath = path("branch.bundle");
    try {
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
        commands.ciRepairPrepare,
        ctx,
        [
          ...issueArgs,
          ...["--pr", pr, "--head", head, "--branch", branch, "--base-ref", baseRef],
          ...["--paths", pathsFile, "--out", inDir],
          ...(testCommand ? ["--test-command", testCommand] : []),
        ],
        {},
        {
          writeFile: ctx.writeFile,
          makeDir: (made) => mkdirSync(made, { recursive: true, mode: 0o700 }),
        },
      );
      if (prepared.code !== 0) throw new Error("the repair agent's files could not be prepared");
      const snapshotPath = join(inDir, "inputs", SNAPSHOT_FILE);
      const snapshot = buildRepairSnapshot({
        repo: ctx.repo,
        issue: ctx.issue,
        claim: ctx.claim,
        pull: { number: Number(pr), branch, head },
        base: { ref: baseRef },
        allowedPaths: String(bytesOf(ctx, pathsFile)).split("\n").filter(Boolean),
      });
      ctx.writeFile(snapshotPath, snapshot[SNAPSHOT_FILE]);
      const briefPath = join(inDir, "brief.md");
      ctx.writeFile(
        briefPath,
        `${bytesOf(ctx, briefPath)}\nWhat the tracker says about this task is in \`/agent-kit/in/${SNAPSHOT_FILE}\`. You can read nothing else of it.\n`,
      );
      const launched = await onHead(ctx, head, async (co) => {
        const at = co.git(["rev-parse", "HEAD"]);
        if (at.status !== 0 || String(at.stdout).trim() !== head) {
          throw new Error("the checkout is not at the pull request's head");
        }
        // The Launcher writes new files only, and an earlier try's are never this one's.
        rmSync(resultPath, { force: true });
        rmSync(bundlePath, { force: true });
        usagePath = path("usage.json");
        launcherCode = await ctx.launch({
          stage: "ci-repair",
          cwd: co.cwd,
          harness: settings.harness,
          model: settings.model,
          effort: settings.effort,
          briefPath,
          inputPaths: [
            TASK_FILE,
            EVIDENCE_FILE,
            // Prepared only for the opt-in: its presence is the config's, never a log's.
            ...(bytesOf(ctx, join(inDir, "inputs", EXCERPTS_FILE)) === null ? [] : [EXCERPTS_FILE]),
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
          transcriptPath: path("ci-repair-session.log"),
          errorLogPath: path("ci-repair-cli.log"),
          usagePath,
          trustedRef,
          limitFlags: repairFlagsOf(limits.outputs),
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

    const entry = repairEntryOf(bytesOf(ctx, resultPath), { branch, head });
    mkdirSync(path("outbox"), { recursive: true, mode: 0o700 });
    ctx.writeFile(path("outbox/001.json"), `${JSON.stringify(entry)}\n`);
    const verified = step(
      commands.ciRepairCheck,
      ctx,
      [
        ...claimArgs,
        ...["--head", head, "--paths", pathsFile, "--bundle", bundlePath],
        ...["--result", resultPath, "--retried", found.outputs.retried],
      ],
      {},
      { git: (args) => ctx.git(args) },
    );
    const { ending, commit, note: checkNote } = verified.outputs;
    const verdict = checkRepairEntry(entry, { branch, head, ending });
    if (!verdict.ok) {
      say(`the Outbox refused the ${entry.kind}: ${verdict.reason}`);
      // The check's own note says more than the Outbox's, when it has one.
      note(checkNote);
      return end("failed");
    }
    if (entry.kind !== "push") {
      const posted = note(checkNote).code === 0;
      return end(entry.kind === "transient" && posted ? "transient" : "failed");
    }
    // The classification and the push's intent are noted by the push step, which reads the pull
    // request again first: a cancel before it publishes nothing.
    if (ctx.signal.aborted) return cancelled();
    const pushed = step(
      commands.ciRepairPush,
      ctx,
      [
        ...issueArgs,
        ...claimArgs,
        ...["--pr", pr, "--branch", branch, "--head", head, "--commit", commit],
        ...["--class-note", checkNote],
      ],
      {},
      { git: (args, opts) => ctx.git(args, opts) },
    );
    if (pushed.code === 0) {
      try {
        const done = refresh({ gh: ctx.gh, repo: ctx.repo, number: Number(pr) });
        if (done?.result === "refused")
          say(`the pull request text was not refreshed: ${done.reason}`);
      } catch (error) {
        // A refresh that fails leaves text for the old head, which the merge gate holds on.
        say(`the pull request text was not refreshed: ${error.message}`);
      }
      return end("ok");
    }
    // Exit 3: the push may have landed. The push step has noted it; it is never pushed again.
    return end(pushed.code === 3 ? "unknown" : "failed");
  };
}
