// `agent-kit stage <stage>`: the Launcher's path for a CI Stage, which the
// reusable workflows call. It runs the static security audit, `stage audit`, the
// plan, `stage plan`, the review, `stage review`, and a Conflict resolution,
// `stage resolve`, among others.
//
// See ADR 0024.

import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, posix, resolve } from "node:path";
import { agentScript, turnsMarker } from "./deep-scan/agent.mjs";
import {
  acceptedBy,
  credentialKind,
  credentialSource,
  readCredential,
  SUBSCRIPTION,
  withoutCredentials,
} from "./deep-scan/credential.mjs";
import { textFor } from "./deep-scan/harness-text.mjs";
import {
  describeLimits,
  parseLimits,
  STOPPED_EXIT,
  stoppedStatus,
  TOKENS,
  TURNS,
  WALL_CLOCK,
  LimitReached,
} from "./deep-scan/limits.mjs";
import { MODEL_ID } from "./deep-scan/model-proxy.mjs";
import { stageSupport, strayTokens, writeRunSummary } from "./deep-scan/preflight.mjs";
import { RUNTIMES_DOCS_URL, selectRuntime } from "./deep-scan/runtime.mjs";
import { cutNetwork, openModelRoute, runInSandbox } from "./deep-scan/sandbox-run.mjs";
import { indent, StepFailed } from "./deep-scan/steps.mjs";
import { tarOf } from "./deep-scan/tar.mjs";
import { firstLine } from "./exec.mjs";
import { adapterFor } from "./harness/adapters.mjs";
import { effortFor, harnessFacts } from "./harness/facts.mjs";
import { loadHarness, resolveHarness } from "./harness/resolve.mjs";
import { fixPassOn } from "./harness/support-levels.mjs";
import * as audit from "./stage/audit.mjs";
import * as build from "./stage/build.mjs";
import { egressHosts, openEgressRoute, refuseHeldKey } from "./stage/egress-route.mjs";
import { createLiveLink } from "./stage/factory-live.mjs";
import * as implement from "./stage/implement.mjs";
import * as reviewResponse from "./stage/review-response.mjs";
import {
  carryOut,
  commandsError,
  readCommands,
  resolveImage,
  restoreCheckout,
  runCommands,
  sandboxFlags,
  withResolvedImages,
} from "./stage/implement/sandbox.mjs";
import {
  AGENT_FLAGS,
  cutForVerify,
  VERIFY_LIMITS,
  verifyInSandbox,
} from "./stage/implement/verify.mjs";
import * as ciRepair from "./stage/ci-repair.mjs";
import * as plan from "./stage/plan.mjs";
import * as resolveConflicts from "./stage/resolve-conflicts.mjs";
import * as review from "./stage/review.mjs";
import { seedPack, WorkspaceError, workspaceTar } from "./stage/workspace.mjs";
import { checkAuditPath, REFUSED_EXIT, refusalLine } from "./security/audit-gate.mjs";
import { qualifyTransferTool } from "./security/audit-transfer.mjs";
import { executionFits, sealedRun } from "./security/sealed-run.mjs";
import {
  checkStartToken,
  readStartToken,
  startJob,
  startSubjectFits,
} from "./security/start-proof.mjs";
import { CLI_VERSION } from "./tags.mjs";

/** Each Stage the command runs, by the name it takes. */
export const STAGE_COMMANDS = Object.freeze({
  audit,
  plan,
  review,
  implement,
  "review-response": reviewResponse,
  resolve: resolveConflicts,
  "ci-repair": ciRepair,
  build,
});

const DOCS = `https://github.com/mnaimfaizy/agent-kit/blob/v${CLI_VERSION}/docs`;
const HARNESS_DOCS_URL = `${DOCS}/harnesses.md`;
const PROVING_DOCS_URL = `${DOCS}/harnesses.md#proving-runs`;

/** The sandbox's folder for the Launcher, outside the workspace. */
const KIT_DIR = "/agent-kit";
const MAX_BRIEF_BYTES = 8 * 1024 * 1024;
/** The most the trusted step's files may hold together. */
const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const INPUT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** The most of a stream that comes out: past it, its start and its end. */
const MAX_STREAM_BYTES = 20 * 1024 * 1024;
const STREAM_HEAD_BYTES = 2 * 1024 * 1024;
/** How many lines of the harness's error output a failed agent step shows. */
const AGENT_ERROR_LINES = 20;

/** Why a line is withheld from a world-readable log. */
const PUBLIC_LOG = "the Public-log rule: this log is world-readable in GitHub Actions";

/** `a, b or c`. */
const either = (words) => `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;

// How a Stage runs:
//
// Its harness is `--harness`'s, else the Stage setting's
// (harness/resolve.mjs). Before anything runs it refuses a pair below `tried`
// unless the run is a Proving run (`--proving-run`), a GitHub token
// in its environment, and a missing credential for the harness.
// Then the checkout is copied into the Deep scan's sandbox (stage/workspace.mjs:
// no harness config of the checkout's, instruction files from the trusted
// commit), the network is cut and checked from the host, the model proxy is
// opened as the only route out, and the harness runs the brief the trusted
// step built, holding a placeholder key. A wall clock and the proxy's token
// cap bound the run, and the harness's turn limit where its adapter declares
// one.
//
// A Stage that takes them (`--input`) has the trusted step's own files copied
// in beside the brief. A Stage that takes a Sandbox image (implement, the
// Review response) runs the Caller's setup in a setup container of its own,
// then the agent in a fresh one that takes only the workspace, `.git/` from
// the trusted commit and the declared `setup_paths`.
//
// The run is complete when the harness exited cleanly and left a valid Stage
// result, and by nothing else: its raw event stream is copied to a private
// file and never read. Nothing is written to GitHub.

/**
 * @param {{
 *   cwd: string,
 *   runner: import("./exec.mjs").Runner,
 *   stage: string,
 *   harness?: string,
 *   model?: string,
 *   effort?: string,
 *   credential?: string,
 *   credentialFrom?: string,
 *   briefPath?: string,
 *   resultPath?: string,
 *   bundlePath?: string,
 *   transcriptPath?: string,
 *   errorLogPath?: string,
 *   usagePath?: string,
 *   snapshotDir?: string,
 *   outboxDir?: string,
 *   factory?: boolean,
 *   trustedRef?: string,
 *   untracked?: boolean,
 *   inputPaths?: string[],
 *   provingRun?: boolean,
 *   limitFlags?: Record<string, string | undefined>,
 *   sandboxImage?: string,
 *   setupRegistries?: string,
 *   setupPath?: string,
 *   setupPaths?: string,
 *   verifyPath?: string,
 *   reportingKind?: "cli" | "orchestrate",
 *   repositoryId?: number,
 *   startTokenPath?: string,
 *   issue?: string,
 *   claim?: string,
 *   base?: string,
 *   agePath?: string,
 *   sealedPath?: string,
 *   handoverPath?: string,
 *   repository?: string,
 *   onFact?: import("./deep-scan/sandbox-run.mjs").OnFact,
 *   gate?: typeof checkAuditPath,
 *   sealSeams?: { qualify?: typeof qualifyTransferTool, spawnAsync?: Function },
 *   fetch?: typeof globalThis.fetch,
 *   now?: () => number,
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   signals?: { on: Function, off: Function },
 *   modelApi?: string,
 *   timers?: { setTimeout: Function, clearTimeout: Function },
 *   out: (s: string) => void,
 *   err: (s: string) => void,
 * }} opts  `stage` is a name in STAGE_COMMANDS. `snapshotDir` and `outboxDir` are the factory-mode
 *   Stage's (`build`): the engine's folders, the Snapshot copied into the sandbox read-only and the
 *   Outbox copied out live, with `factory` true as the engine says it; no other Stage takes them. `trustedRef` is the commit the
 *   instruction files come from (default: the checked-out one). `untracked`
 *   copies untracked files in too. `inputPaths` are files to copy in beside
 *   the brief, on a Stage that takes them. `bundlePath` is where a writing
 *   Stage's git bundle goes. `sandboxImage`, `setupRegistries` and
 *   `setupPath` (a file of commands) shape the sandbox of a Stage that takes
 *   them, with `setupPaths` the paths outside the workspace that cross from
 *   setup's container to the agent's, and `verifyPath` (a file of commands) makes the run the verify run,
 *   with no agent. `reportingKind` (default `cli`) and `repositoryId` are how
 *   an audit's Reporting eligibility is checked: only the engine passes them, and
 *   no flag or environment value can. `startTokenPath`, `issue`, `claim`,
 *   `base`, `agePath`, `sealedPath` and `handoverPath` go together, on a sealed
 *   audit: the token's file is deleted first, and only a Start proof that holds
 *   lets the audit be checked as a workflow's. An admitted one is run by
 *   `sealedRun` (security/sealed-run.mjs). An engine's sealed audit takes the
 *   same without the token, and with it `repository`, the source's name,
 *   `repositoryId`, and `onFact`, which stores each fact of the run. `platform`, `env`, `signals`,
 *   `timers`, `fetch` and `now` are the host's and `modelApi` the real model API;
 *   only tests pass others, or a `gate` or `sealSeams`.
 * @returns {Promise<number>} exit code: 0 the Stage completed with a valid
 *   result, or an admitted sealed audit ended in any way but an interruption,
 *   1 refused or failed, 2 usage error, 3 a limit stopped the run, 20 an audit
 *   refused by Reporting eligibility before anything ran, 130 or 143 interrupted
 */
export async function runStage({
  cwd,
  runner: hostRunner,
  stage,
  harness: harnessFlag,
  model,
  effort,
  credential,
  credentialFrom,
  briefPath,
  resultPath,
  bundlePath,
  transcriptPath,
  errorLogPath,
  usagePath,
  snapshotDir,
  outboxDir,
  factory,
  trustedRef,
  untracked = false,
  inputPaths = [],
  provingRun = false,
  limitFlags = {},
  sandboxImage,
  setupRegistries,
  setupPath,
  setupPaths,
  verifyPath,
  reportingKind = "cli",
  repositoryId,
  startTokenPath,
  issue,
  claim,
  base,
  agePath,
  sealedPath,
  handoverPath,
  repository: sourceName,
  onFact,
  gate = checkAuditPath,
  sealSeams,
  fetch = globalThis.fetch,
  now = Date.now,
  platform = process.platform,
  env = process.env,
  signals = process,
  modelApi,
  timers = globalThis,
  out,
  err,
}) {
  const startToken = startTokenPath === undefined ? null : takeStartToken(cwd, startTokenPath);
  let stageDocs = HARNESS_DOCS_URL;
  const refuse = (lines, docs = stageDocs) => {
    err([`REFUSED  ${lines[0]}`, ...lines.slice(1), `See ${docs}`].join("\n"));
    return 1;
  };
  const usage = (line) => {
    err(line);
    return 2;
  };

  if (!Object.hasOwn(STAGE_COMMANDS, stage)) {
    return usage(
      `stage runs only ${Object.keys(STAGE_COMMANDS).join(", ")} so far, got: ${JSON.stringify(stage)}`,
    );
  }
  const definition = STAGE_COMMANDS[stage];
  stageDocs = `${DOCS}/${definition.DOCS_PAGE}`;
  const engine = reportingKind === "orchestrate";
  if (engine ? startTokenPath !== undefined : sourceName !== undefined || onFact !== undefined) {
    throw new TypeError("a start token is a workflow's, a repository's name and facts an engine's");
  }
  const together = Object.entries({
    ...(engine ? { repository: sourceName } : { "--start-token-file": startTokenPath }),
    "--issue": issue,
    "--claim": claim,
    "--base": base,
    "--age": agePath,
    "--sealed": sealedPath,
    "--handover": handoverPath,
  });
  const seals = together.some(([, value]) => value !== undefined);
  if (seals) {
    const unfit = sealedUsage({
      stage,
      together,
      trustedRef,
      untracked,
      foreign: {
        "--result": resultPath,
        "--transcript": transcriptPath,
        "--error-log": errorLogPath,
        "--bundle": bundlePath,
        "--usage": usagePath,
      },
      // The head is the checked-out commit, which Git gives in its form.
      subject: { issue, claim, head: base, base },
    });
    if (unfit !== null) return usage(unfit);
    if (engine) {
      if (typeof onFact !== "function") {
        throw new TypeError("an engine's sealed audit needs a function for its facts");
      }
      const key = engineKey(repositoryId, claim);
      if (
        !REPOSITORY_NAME.test(sourceName) ||
        !executionFits({ source: repositoryId, key, head: base, base })
      ) {
        return usage("The source's name or id, or the Claim, does not have its form.");
      }
    }
  } else if (onFact !== undefined) {
    throw new TypeError("only a sealed audit has facts");
  }
  const sandboxGiven = [
    ["--sandbox-image", sandboxImage],
    ["--setup-registries", setupRegistries],
    ["--setup-commands", setupPath],
    ["--setup-paths", setupPaths],
    ["--verify-commands", verifyPath],
  ].find(([, value]) => value !== undefined);
  if (sandboxGiven && !definition.TAKES_SANDBOX) {
    return usage(`stage ${stage} takes no ${sandboxGiven[0]}.`);
  }
  if (verifyPath !== undefined && definition.NO_VERIFY_RUN) {
    return usage(`stage ${stage} takes no --verify-commands.`);
  }
  if (verifyPath !== undefined) {
    // In AGENT_FLAGS' order.
    const given = [
      briefPath,
      resultPath,
      bundlePath,
      transcriptPath,
      errorLogPath,
      inputPaths.length || undefined,
      untracked || undefined,
      model,
      effort,
      credential,
      credentialFrom,
      limitFlags["max-turns"],
      limitFlags["max-tokens"],
      provingRun || undefined,
      trustedRef,
    ];
    const foreign = AGENT_FLAGS.find((_, i) => given[i] !== undefined);
    if (foreign) return usage(`The verify run starts no agent, so it takes no ${foreign}.`);
    if (usagePath !== undefined)
      return usage("The verify run starts no agent, so it takes no --usage.");
  } else if (definition.FACTORY) {
    // The Outbox's `result` entry is this Stage's result: there is no result file.
    if (briefPath === undefined) return usage(`stage ${stage} needs --brief <file>.`);
    if (resultPath !== undefined) {
      return usage(`stage ${stage} takes no --result: its Outbox is its result.`);
    }
    for (const [flag, dir] of [
      ["snapshotDir", snapshotDir],
      ["outboxDir", outboxDir],
    ]) {
      if (dir === undefined) return usage(`stage ${stage} needs ${flag}.`);
      const found = statSync(resolve(cwd, dir), { throwIfNoEntry: false });
      if (!found?.isDirectory()) return usage(`${flag} ${dir} is not a folder that exists.`);
    }
    if (factory !== true) return usage(`stage ${stage} runs in factory mode only.`);
  } else if (seals) {
    if (briefPath === undefined) return usage(`stage ${stage} needs --brief <file>.`);
  } else if (briefPath === undefined || resultPath === undefined) {
    return usage(`stage ${stage} needs --brief <file> and --result <file>.`);
  }
  if (!definition.FACTORY && (snapshotDir !== undefined || outboxDir !== undefined || factory)) {
    return usage(`stage ${stage} takes no Snapshot, Outbox or factory mode.`);
  }
  if (model !== undefined && !MODEL_ID.test(model)) {
    return usage(
      `--model must be a plain model id (letters, digits and . _ : @ / [ ] -), got: ${JSON.stringify(model)}`,
    );
  }

  const resolved = resolveHarness({ stage: definition.STAGE, flag: harnessFlag, env });
  if ("refused" in resolved) {
    if (resolved.unknown && harnessFlag !== undefined) return usage(resolved.refused);
    return refuse([resolved.refused], HARNESS_DOCS_URL);
  }
  const { harness } = resolved;
  // A Custom harness is its file at the trusted commit (ADR 0027).
  const custom = loadHarness({
    harness,
    runner: withoutCredentials(hostRunner, [env, process.env]),
    cwd,
    trustedRef,
    flags: ["--trusted-ref"],
  });
  if (custom.refused !== undefined) return refuse(custom.refused, HARNESS_DOCS_URL);
  const facts = harnessFacts(harness);
  if (effort !== undefined && (effort === "" || "refused" in effortFor(facts, { effort }))) {
    return usage(
      facts.noEffort
        ? `${facts.displayName} has no effort setting: leave --effort out.`
        : `--effort must be one of ${either(facts.effortValues)}, got: ${JSON.stringify(effort)}`,
    );
  }
  const bounds = parseLimits(
    limitFlags,
    verifyPath === undefined ? definition.LIMITS : VERIFY_LIMITS,
  );
  if ("error" in bounds) return usage(bounds.error);
  const { limits } = bounds;
  const sandbox = sandboxFlags({
    image: sandboxImage,
    registries: setupRegistries,
    setupPath: setupPath === undefined ? undefined : resolve(cwd, setupPath),
    paths: setupPaths,
  });
  if ("error" in sandbox) return usage(sandbox.error);
  if (verifyPath !== undefined) {
    const commands = readCommands(resolve(cwd, verifyPath));
    if (commands === null) return usage(commandsError("--verify-commands", verifyPath));
    return runVerify({
      cwd,
      runner: withoutCredentials(hostRunner, [env, process.env]),
      env,
      definition,
      harness,
      limits,
      sandbox,
      commands,
      platform,
      signals,
      timers,
      out,
      err,
      refuse,
    });
  }

  const brief = readBrief(resolve(cwd, briefPath));
  if (brief === null) {
    return usage(
      `--brief ${briefPath}: it must be a file with the Stage's brief, of at most ${MAX_BRIEF_BYTES / 1024 / 1024} MiB.`,
    );
  }
  if (inputPaths.length && !definition.TAKES_INPUTS) {
    return usage(`stage ${stage} takes no --input.`);
  }
  if (untracked && !definition.TAKES_UNTRACKED) {
    return usage(`stage ${stage} takes no --untracked.`);
  }
  if (definition.WRITES_BUNDLE && bundlePath === undefined) {
    return usage(`stage ${stage} needs --bundle <file>, where its git bundle goes.`);
  }
  if (!definition.WRITES_BUNDLE && !definition.TAKES_FIX_PASS && bundlePath !== undefined) {
    return usage(`stage ${stage} takes no --bundle.`);
  }
  const inputs = readInputs(cwd, inputPaths);
  if ("error" in inputs) return usage(inputs.error);
  /** What a Stage reads from its inputs before anything runs: the merge to resolve. */
  const asked = definition.readTask?.(inputs.files) ?? {};
  if ("error" in asked) return usage(asked.error);
  const { task = null } = asked;
  /** The files the run writes: each new, its own, in a folder that exists. */
  const files = {};
  /** The flag that named each file, by the file's identity. */
  const named = new Map();
  let privateDir = null;
  const sealedFiles = [
    ["--sealed", sealedPath],
    ["--handover", handoverPath],
  ];
  const stageFiles = [
    ...(definition.FACTORY ? [] : [["--result", resultPath, definition.RESULT_NAME]]),
    ...(definition.WRITES_BUNDLE || bundlePath !== undefined
      ? [["--bundle", bundlePath, "branch.bundle"]]
      : []),
    ["--transcript", transcriptPath, "transcript.log"],
    ["--error-log", errorLogPath, "errors.log"],
    // Only when asked for: the Factory's trusted step reads it (#515).
    ...(usagePath === undefined ? [] : [["--usage", usagePath, "usage.json"]]),
  ];
  for (const [flag, given, name] of seals ? sealedFiles : stageFiles) {
    if (given === undefined) {
      privateDir ??= mkdtempSync(join(tmpdir(), "agent-kit-stage-"));
      files[flag] = join(privateDir, name);
      continue;
    }
    const file = resolve(cwd, given);
    const folder = dirname(file);
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      return usage(`${flag} ${file}: its folder ${folder} does not exist.`);
    }
    // lstat, so a link counts as taken even when what it names is missing.
    if (lstatSync(file, { throwIfNoEntry: false })) {
      return usage(`${flag} ${file} already exists; name a new file.`);
    }
    // Two flags on one file would lose the report to the stream, after the run.
    const identity = fileIdentity(file);
    if (named.has(identity)) {
      return usage(
        `${named.get(identity)} and ${flag} name the same file, ${file}; give each its own.`,
      );
    }
    named.set(identity, flag);
    files[flag] = file;
  }

  // The credential's kind: the one named; else, on Claude Code, the
  // subscription token when one is set (as the audit workflow prefers it).
  const accepted = acceptedBy(harness);
  const token = accepted[SUBSCRIPTION];
  const chosen = credentialKind(
    credential ??
      (token && credentialFrom === undefined && env[token.env] ? SUBSCRIPTION : undefined),
  );
  if ("error" in chosen) return usage(chosen.error);
  if (!Object.hasOwn(accepted, chosen.kind)) {
    return usage(
      `--credential ${chosen.kind} is not one ${facts.displayName} takes: leave it out for its API key.`,
    );
  }
  const source = credentialSource(credentialFrom, chosen.kind, harness);
  if ("error" in source) return usage(source.error);
  if (seals && !(sealSeams?.qualify ?? qualifyTransferTool)(resolve(cwd, agePath)).ok) {
    return refuse(["--age does not name the pinned age binary."]);
  }

  // The Support Level (ADR 0028), before anything is read or run.
  const support = stageSupport({ harness, stage: definition.STAGE, provingRun });
  out(support.line);
  const unwritten = writeRunSummary(env, support.summary);
  if (unwritten !== null) err(`Could not write the run summary: ${unwritten}`);
  if (support.refused !== undefined) return refuse([support.refused], PROVING_DOCS_URL);
  if (support.warning !== undefined) err(`Warning: ${support.warning}`);
  // The Fix pass (ADR 0055), asked for with --bundle. Its line is the same
  // whatever the audit goes on to find.
  const fixAsked = Boolean(definition.TAKES_FIX_PASS) && bundlePath !== undefined;
  const fixPass = fixAsked && fixPassOn(facts.supportLevels[definition.STAGE], provingRun);
  if (fixAsked) {
    const line = fixPass
      ? `Fix pass: on for ${harness}.`
      : `Fix pass: off for ${harness}, which has no proving run cited for it: an Introduced finding holds the head.`;
    out(line);
    const unsaid = writeRunSummary(env, line);
    if (unsaid !== null) err(`Could not write the run summary: ${unsaid}`);
  }

  const stray = strayTokenRefusal(env);
  if (stray) return refuse(stray);

  // A missing credential fails the run before the agent starts.
  if (source.kind === "env" && !env[source.name]) {
    const secrets = facts.secrets
      .map((s) => `the ${s.name} secret (${s.name.toUpperCase()})`)
      .join(" or ");
    return refuse([
      `No model credential: the ${harness} harness needs ${secrets}, and ${source.name} is not set.`,
    ]);
  }
  const runner = withoutCredentials(
    hostRunner,
    [env, process.env],
    source.kind === "env" ? [source.name] : [],
  );
  const key = readCredential({
    source,
    env,
    runner,
    kind: chosen.kind,
    harness,
    command: `stage ${stage}`,
  });
  if ("refused" in key) return refuse(key.refused);

  const repository = openRepository({ runner, cwd });
  if ("refused" in repository) return refuse(repository.refused);
  const { root, commit, commitOf } = repository;
  const trusted = trustedRef === undefined ? commit : commitOf(trustedRef);
  if (trusted === null) {
    return refuse([
      `The trusted ref ${trustedRef} is not a commit this checkout has: fetch it, or leave --trusted-ref out.`,
    ]);
  }
  /** A folder of the engine's run beside its sealed file, so that it is known after a kill. */
  const beside = (name) => (engine ? join(dirname(files["--sealed"]), name) : undefined);
  /** What `sealedRun` takes, for an admitted audit. */
  let sealing = null;
  if (stage === "audit") {
    let proof;
    if (seals && !engine) {
      const checked = await checkStartToken({
        token: startToken,
        job: startJob(env),
        subject: { issue, claim, head: commit, base },
        fetch,
        now,
        lateStart: true,
      });
      if (!checked.ok) {
        err(refusalLine("start-unproven"));
        return REFUSED_EXIT;
      }
      proof = checked.proof;
    }
    const checked = gate({
      runner,
      root,
      commit: trusted,
      kind: reportingKind,
      repositoryId,
      deepScan: false,
      fixPass: bundlePath !== undefined,
      proof,
      handover: seals && reportingKind === "orchestrate",
    });
    if (checked.refused !== null) {
      err(refusalLine(checked.refused));
      return REFUSED_EXIT;
    }
    if (seals) {
      if (checked.admitted === undefined) {
        err(refusalLine("not-in-force"));
        return REFUSED_EXIT;
      }
      sealing = {
        admitted: checked.admitted,
        ...executionOf(proof, repositoryId, sourceName, claim),
        head: commit,
        base,
        credential: chosen.kind,
        agePath: resolve(cwd, agePath),
        sealedPath: files["--sealed"],
        handoverPath: files["--handover"],
        plainPath: beside("plain"),
        onFact,
        signals,
        now,
        out,
        err,
        seams: sealSeams,
      };
    }
  }

  /** The audit from its copied checkout on; `sealed` is what `sealedRun` gives it. */
  const runAudit = async (sealed = null) => {
    let seen = null;
    let inSandbox = (body) => body;
    if (sealed !== null) {
      // Every line from here on, `refuse`'s too, goes where `sealedRun` says.
      ({ out, err, signals, seen, sandboxed: inSandbox } = sealed);
      files["--transcript"] = join(sealed.folder, "transcript.log");
      files["--error-log"] = join(sealed.folder, "errors.log");
    }
    const request = { stage: definition.STAGE, credentialKind: chosen.kind };
    const shape = adapterFor(harness)(request);
    const copy = {
      runner,
      root,
      commit,
      trusted,
      checkoutConfig: shape.checkoutConfig,
      instructionFiles: shape.instructionFiles,
    };
    let workspace;
    let seed = null;
    try {
      workspace = await workspaceTar({ ...copy, untracked });
      // A writing Stage's agent commits, so its copy is made a git repository.
      // So is the copy a Fix pass patches.
      if (definition.WRITES_BUNDLE || fixPass) seed = await seedPack(copy);
      // A merge needs both sides' history, not the head's files alone.
      if (definition.mergeSeed) {
        seed = {
          ...seed,
          ...(await definition.mergeSeed({ runner, root, commit, task })),
          task,
        };
      }
    } catch (e) {
      if (!(e instanceof WorkspaceError)) throw e;
      return refuse([`Cannot copy the checkout: ${e.message}.`]);
    }

    const choice = selectRuntime({ runner, platform });
    if ("refused" in choice) return refuse(choice.refused, RUNTIMES_DOCS_URL);
    out(`Sandbox runtime: ${choice.runtime.name}.`);
    const turnLimit = shape.stops.turnCap !== null;
    out(describeLimits(limits, { turnLimit }));
    if (!turnLimit && limitFlags["max-turns"] !== undefined) {
      out(`${facts.displayName} has no turn limit, so --max-turns is ignored.`);
    }
    out(
      egressHosts(shape) !== null
        ? `Model credential: an API key from ${key.from}; ${facts.displayName} cannot be fronted by the model proxy, so the key sits in the sandbox (the weaker form, ADR 0025), and a Stage result or bundle holding it is refused.`
        : `Model credential: ${chosen.kind === SUBSCRIPTION ? "a Claude subscription token" : "an API key"} from ${key.from}; it stays in the model proxy, outside the sandbox.`,
    );

    const publicLog = env.GITHUB_ACTIONS === "true";
    /** The images the Launcher has pulled, which the driver need not pull. */
    const resolvedImages = new Set();
    /** Quiet while a Fix pass runs: a limit's line then would say there was something to fix. */
    const limitLog = { quiet: false };
    return runInSandbox(
      {
        runner: withResolvedImages(runner, resolvedImages),
        // The factory-mode build Stage's Snapshot is read-only only to a user that is not root:
        // a Docker driver runs that Stage's steps as uid 1000 (the other Stages stay as they are).
        runtime: definition.FACTORY ? { ...choice.runtime, agentUser: true } : choice.runtime,
        plan: shape,
        signals,
        timers,
        lifetimeMinutes: limits.setupMinutes + limits.scanMinutes,
        ...(sealed !== null && engine ? { onFact, hostFolder: beside("sbx") } : {}),
        out,
        err: (line) => {
          if (!limitLog.quiet) err(line);
        },
      },
      inSandbox(({ driver, clocks }) =>
        launch({
          driver,
          clocks,
          limitLog,
          runner,
          sandbox,
          resolvedImages,
          definition,
          harness,
          facts,
          limits,
          turnLimit,
          model,
          effort,
          credential: key.credential,
          credentialKind: chosen.kind,
          credentialFrom: key.from,
          modelApi,
          commit,
          root,
          brief,
          inputs: inputs.files,
          task,
          shape,
          workspace,
          seed,
          fixPass,
          files,
          live: definition.FACTORY
            ? {
                snapshotDir: resolve(cwd, snapshotDir),
                outboxDir: resolve(cwd, outboxDir),
                timers,
              }
            : null,
          publicLog,
          seen,
          out,
          err,
        }),
      ),
    );
  };
  return sealing === null ? runAudit() : sealedRun(sealing, runAudit);
}

/** The token in the file, which is then gone; null when it was not read or not deleted. */
function takeStartToken(cwd, given) {
  const path = resolve(cwd, given);
  const token = readStartToken(path);
  try {
    unlinkSync(path);
  } catch {
    return null;
  }
  return token;
}

const REPOSITORY_NAME = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/** The execution's key: one Claim of the engine has one audit. */
const engineKey = (source, claim) => `orchestrate:${source}:${claim}`;

/** Whose audit it is: a workflow run's as its proof says, the engine's as its own state does. */
function executionOf(proof, source, repository, claim) {
  if (proof === undefined) return { source, repository, key: engineKey(source, claim) };
  return {
    source: proof.source,
    repository: proof.repository,
    key: `workflow:${proof.source}:${proof.run}`,
  };
}

/** Why the options of a sealed audit do not fit together, or null. No message holds a value. */
function sealedUsage({ stage, together, foreign, untracked, trustedRef, subject }) {
  const given = together.filter(([, value]) => value !== undefined).map(([flag]) => flag);
  if (stage !== "audit") return `stage ${stage} takes no ${given[0]}.`;
  const missing = together.find(([, value]) => value === undefined);
  if (missing)
    return `${given[0]} needs ${missing[0]} too: the sealed audit's options go together.`;
  const other = Object.keys(foreign).find((flag) => foreign[flag] !== undefined);
  if (other) return `A sealed audit takes no ${other}: it writes only --sealed and --handover.`;
  if (untracked) return "A sealed audit takes no --untracked: it audits the proven head alone.";
  if (trustedRef === undefined) return "A sealed audit needs --trusted-ref <ref>.";
  return startSubjectFits(subject)
    ? null
    : "--issue must be a number, --claim a plain nonce and --base a full commit id.";
}

/** Why a run with a GitHub token in `env` is refused, or null. */
function strayTokenRefusal(env) {
  const tokens = strayTokens(env);
  return tokens.length
    ? [
        `${tokens.join(" and ")} ${tokens.length > 1 ? "are" : "is"} set in stage's environment, and a GitHub token must never reach the sandbox.`,
        "Run it in a step whose environment holds no GitHub token.",
      ]
    : null;
}

/** The repository at `cwd` and its checked-out commit, or why there is none. */
function openRepository({ runner, cwd }) {
  const top = runner("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
  if (top.status !== 0) {
    return { refused: [`${cwd} is not a git repository; stage copies the checked-out commit.`] };
  }
  const root = top.stdout.trim();
  const commitOf = (ref) => {
    const r = runner("git", [
      "-C",
      root,
      "rev-parse",
      "--verify",
      "--quiet",
      "--end-of-options",
      `${ref}^{commit}`,
    ]);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const commit = commitOf("HEAD");
  if (commit === null) return { refused: [`${root} has no commit checked out.`] };
  return { root, commit, commitOf };
}

/**
 * The verify run (ADR 0029): the whole checked-out commit in the same sandbox,
 * with the setup's registries and the same cut, and no agent.
 */
async function runVerify({
  cwd,
  runner,
  env,
  definition,
  harness,
  limits,
  sandbox,
  commands,
  platform,
  signals,
  timers,
  out,
  err,
  refuse,
}) {
  const stray = strayTokenRefusal(env);
  if (stray) return refuse(stray);
  const repository = openRepository({ runner, cwd });
  if ("refused" in repository) return refuse(repository.refused);
  const { root, commit } = repository;
  // The image alone is taken from the plan: nothing of the harness runs.
  const shape = adapterFor(harness)({ stage: definition.STAGE, credentialKind: "api-key" });
  // No agent reads this copy, so it leaves nothing of the commit out.
  const copy = { runner, root, commit, trusted: commit, checkoutConfig: [], instructionFiles: [] };
  let workspace;
  let seed;
  try {
    workspace = await workspaceTar(copy);
    seed = await seedPack(copy);
  } catch (e) {
    if (!(e instanceof WorkspaceError)) throw e;
    return refuse([`Cannot copy the checkout: ${e.message}.`]);
  }
  const choice = selectRuntime({ runner, platform });
  if ("refused" in choice) return refuse(choice.refused, RUNTIMES_DOCS_URL);
  out(`Sandbox runtime: ${choice.runtime.name}.`);
  out(
    `Verify: no agent runs. Limits: setup ${limits.setupMinutes} min, verify ${limits.scanMinutes} min.`,
  );
  const resolvedImages = new Set();
  return runInSandbox(
    {
      runner: withResolvedImages(runner, resolvedImages),
      runtime: choice.runtime,
      plan: shape,
      signals,
      timers,
      lifetimeMinutes: limits.setupMinutes + limits.scanMinutes,
      out,
      err,
    },
    async ({ driver, clocks }) => {
      clocks.begin("setup", limits.setupMinutes);
      await buildSandbox({
        driver,
        clocks,
        runner,
        definition,
        commit,
        workspace,
        seed,
        sandbox,
        resolvedImages,
        installAgent: false,
        // The copy left nothing out, so nothing is cleared but the checkout put back.
        shape: { checkoutConfig: [], instructionFiles: [] },
        cut: () => cutForVerify(driver, out),
        out,
      });
      return verifyInSandbox({
        driver,
        clocks,
        commands,
        minutes: limits.scanMinutes,
        out,
      });
    },
  );
}

/**
 * The sandbox of a run, from its image to the network cut. Where the Caller's
 * setup runs, it runs in a setup container of its own (ADR 0047): what crosses
 * is taken out and checked, the network is cut, that container is removed with
 * every process setup left, and a fresh one from the same image takes the
 * workspace and the declared paths, the checkout put back and `.git/` made
 * again from the trusted commit. The harness is the image's, so setup never
 * touched the copy the agent runs.
 */
async function buildSandbox({
  driver,
  clocks,
  runner,
  definition,
  commit,
  workspace,
  seed,
  sandbox,
  resolvedImages,
  installAgent = true,
  shape,
  cut,
  out,
}) {
  const short = commit.slice(0, 12);
  // A registry is opened only for setup commands that can use it.
  const registries = sandbox.setup === null ? [] : sandbox.registries;
  const steps = { setup: [], start: [], ready: [], seed: [], registries, grounding: [] };
  if (sandbox.image !== null) {
    steps.image = await resolveImage({
      docker: async (args) => {
        const signal = clocks.signal();
        if (signal.aborted) throw clocks.reason();
        const r = await runner.start("docker", args, { signal });
        if (r.aborted || signal.aborted) throw clocks.reason();
        return r;
      },
      image: sandbox.image,
      out,
    });
    resolvedImages.add(steps.image);
  }
  try {
    await driver.prepare(steps, {
      out,
      branch: "HEAD",
      short,
      why: definition.TAKES_SANDBOX ? "no sandbox_image is named" : "a CI Stage names no image",
    });
  } catch (e) {
    if (!(e instanceof StepFailed)) throw e;
    // The driver's words are the Scan recipe's; here a Caller named the image.
    throw new StepFailed(
      e.lines.map((line) =>
        line
          .replace("The recipe's image", "The sandbox_image")
          .replace("leave image and dockerfile out", "leave sandbox_image empty"),
      ),
    );
  }
  out(`Sandbox: starting ${driver.container}.`);
  const started = await driver.start(steps);
  if (started?.isolation) out(started.isolation);
  await driver.copyIn(workspace.tar, "copying the repository in");
  out(
    `Copied in: ${workspace.files} files of ${short} to ${definition.WORKSPACE}; ${workspace.left} left out as the checkout's harness config or untrusted instructions${workspace.skipped ? `, ${workspace.skipped} untracked entries skipped` : ""}.`,
  );
  if (seed) await seedRepository({ driver, definition, commit, seed, sandbox, out });
  if (sandbox.setup === null) {
    if (installAgent) await driver.installAgent(out);
    await cut();
    return;
  }
  const egress = await driver.openSetupEgress(steps.registries);
  out(`Setup: running setup_commands in a setup container of their own; ${egress.note}.`);
  await runCommands({
    driver,
    name: "setup",
    commands: sandbox.setup,
    env: [...egress.env, "CI=true"],
    out,
  });
  const carried = await carryOut({ driver, paths: sandbox.paths, out });
  await cut();
  await driver.renew();
  out(
    `Sandbox: the setup container is removed, with every process setup left; ${installAgent ? "the agent runs" : "verify_commands run"} in a fresh ${driver.container} from the same image.`,
  );
  await driver.copyIn(carried, "carrying setup's files over");
  await restoreCheckout({ driver, shape, workspace, root: definition.WORKSPACE });
  const leftOut = shape.checkoutConfig.length + shape.instructionFiles.length > 0;
  out(
    `Restored: the checkout from ${short}${leftOut ? ", its harness config and untrusted instructions left out" : ""}; .git/ is made again from it.`,
  );
  if (seed) await seedRepository({ driver, definition, commit, seed, sandbox, out });
  if (installAgent) await driver.installAgent(out);
}

/**
 * The factory-mode Stage's Snapshot is a read-only copy (`chmod a-w`), which holds against
 * every user but root. So the Stage refuses to start the agent as root, or as a user it
 * cannot read (ADR 0039).
 */
async function requireNonRootHarness(driver) {
  const made = await driver.exec("id -u", { workdir: null });
  const uid = made.status === 0 ? made.stdout.toString("utf8").trim() : "";
  if (/^\d+$/.test(uid) && Number(uid) !== 0) return;
  throw new StepFailed([
    uid === "0"
      ? "REFUSED  the harness runs as root in the sandbox, so the Snapshot would not be read-only to it."
      : "REFUSED  the sandbox's harness user could not be read, so the Snapshot is not known to be read-only to it.",
    "The factory-mode Stage runs the Chief of Staff only as a user that is not root: use a sandbox image whose user is not root.",
  ]);
}

/** The Stage in the sandbox, from the image to what comes out. */
async function launch({
  driver,
  clocks,
  limitLog,
  runner,
  sandbox,
  resolvedImages,
  definition,
  harness,
  facts,
  limits,
  turnLimit,
  model,
  effort,
  credential,
  credentialKind: kind,
  credentialFrom,
  modelApi,
  commit,
  root,
  brief,
  inputs,
  task,
  shape,
  workspace,
  seed,
  fixPass,
  files,
  live,
  publicLog,
  seen,
  out,
  err,
}) {
  clocks.begin("setup", limits.setupMinutes);
  await buildSandbox({
    driver,
    clocks,
    runner,
    definition,
    commit,
    workspace,
    // A Fix pass seeds its repository after the audit, not before it.
    seed: definition.WRITES_BUNDLE ? seed : null,
    sandbox,
    resolvedImages,
    shape,
    cut: () => cutNetwork(driver, out),
    out,
  });
  const hosts = egressHosts(shape);
  // Cursor CLI: no model proxy; the key itself is what the sandbox holds.
  const { callerKey, route, proxy } =
    hosts === null
      ? await openModelRoute({
          driver,
          clocks,
          harness,
          model,
          credential,
          credentialKind: kind,
          maxTokens: limits.tokens,
          modelApi,
        })
      : { callerKey: credential, ...(await openEgressRoute({ driver, hosts })) };
  if (seen) seen.counted = () => (hosts === null ? countedBy(proxy) : null);
  if (route.isolation) out(route.isolation);
  out(
    hosts === null
      ? `Model route: only the model proxy (${route.note}), which forwards to the model API alone.`
      : `Egress route: only the Launcher's allowlist proxy (${route.note}), which forwards to ${hosts.join(", ")} on port 443 alone.`,
  );

  const names = inputs.map((input) => input.name);
  const preamble = definition.briefPreamble(shape, names, { setup: sandbox.setup !== null });
  const text = `${preamble}${live === null ? brief : definition.sandboxBrief(brief, live)}`;
  await driver.copyIn(
    tarOf([
      { path: "agent-kit", dir: true },
      { path: definition.IN_DIR.slice(1), dir: true },
      { path: definition.BRIEF_PATH.slice(1), data: Buffer.from(text, "utf8") },
      { path: definition.PROMPT_PATH.slice(1), data: Buffer.from(definition.PROMPT, "utf8") },
      ...inputs.map(({ name, data }) => ({ path: `${definition.IN_DIR.slice(1)}/${name}`, data })),
    ]),
    "copying the brief in",
  );
  // The part of the work that is the kit's, not the agent's: starting a merge.
  if (definition.prepareScript) {
    const made = await driver.exec(definition.prepareScript(shape, task), { workdir: null });
    if (made.status !== 0) throw new StepFailed([definition.PREPARE_FAILED]);
  }
  const planFor = (briefPath) =>
    adapterFor(harness)({
      stage: definition.STAGE,
      proxyUrl: route.url,
      briefPath,
      kitDir: KIT_DIR,
      workspace: definition.WORKSPACE,
      maxTurns: turnLimit ? limits.turns : undefined,
      model,
      effort,
      credentialKind: kind,
      callerKey,
    });
  const plan = planFor(definition.PROMPT_PATH);
  const { displayName, version } = plan.identity;
  const unasked = `${displayName}'s default`;
  out(
    `Agent step: ${displayName} ${version} (${textFor(harness, model).agentStep(kind)}, ${turnLimit ? `at most ${limits.turns} turns` : "no turn limit"}; requested model: ${model ?? unasked}, effort: ${effort ?? unasked}).`,
  );
  clocks.end();
  clocks.begin("scan", limits.scanMinutes);
  /** @type {import("./exec.mjs").StartResult | null} null when a limit stopped it */
  let agent = null;
  let linked = false;
  /** What the Fix pass left, when one is on. */
  let fixed = null;
  // The factory-mode Stage's Snapshot goes in read-only before the agent starts, and is
  // re-copied, with the Outbox copied out, while it runs and once more after it.
  const link = live === null ? null : createLiveLink({ driver, out, ...live });
  try {
    // The Snapshot is read-only only to a user that is not root: check the harness's user
    // before the agent starts, and refuse (the sandbox is torn down) when it is root or unknown.
    if (link) await requireNonRootHarness(driver);
    if (link) await link.prepare();
    linked = true;
    link?.start();
    agent = await driver.exec(
      agentScript({ plan, report: definition.RESULT_PATH, workspace: definition.WORKSPACE }),
      { env: plan.launch.env },
    );
    // In the same sandbox, on the same clock and token cap.
    if (fixPass && agent.status === 0 && !hitTurnLimit(agent, plan) && !clocks.stopped()) {
      limitLog.quiet = true;
      fixed = await runFixPass({
        driver,
        clocks,
        definition,
        commit,
        workspace,
        seed,
        sandbox,
        plan: planFor(definition.FIX_PROMPT_PATH),
        turns: limits.turns,
      });
    }
  } catch (e) {
    if (!(e instanceof LimitReached)) throw e;
  } finally {
    // Only a link that was prepared has an Outbox to read.
    if (linked) await link?.finish();
  }
  clocks.end();
  limitLog.quiet = false;
  if (agent && !fixed?.ran && hitTurnLimit(agent, plan)) {
    clocks.stop(TURNS, `${displayName}'s ${limits.turns}-turn limit`);
  }
  if (seen) seen.status = agent?.status;
  // The Stage is over: no route out is left open while anything comes out.
  await driver.close();
  out(
    publicLog
      ? `Model proxy: ${proxy ? "closed" : "not started"} (${PUBLIC_LOG}).`
      : `Model proxy: ${proxy?.summary() ?? "not started"}.`,
  );
  // Public-log safe: only numbers the kit's own proxy counted, nothing the agent
  // wrote. A harness the proxy cannot front has no count.
  if (hosts === null && proxy) out(tokensLine(proxy.usage(), limits.tokens));
  if (!publicLog && proxy?.credentialRefused()) {
    err(
      `The model API refused the credential from ${credentialFrom}: every answer was ${textFor(harness, model).refusedAs ?? "401 or 403"}. ${textFor(harness, model).keyRefused}.`,
    );
  }

  if (fixed?.ran) await joinTranscripts(driver, plan);
  // The raw stream and the error output, to their private files, never read.
  await copyStream(driver, plan.transcript.path, files["--transcript"], "transcript", {
    publicLog,
    out,
    err,
  });
  await copyStream(driver, `${KIT_DIR}/logs/agent.err`, files["--error-log"], "error output", {
    publicLog,
    out,
    err,
  });

  // The audit completed before a Fix pass began, so a limit hit during one
  // stops the patch alone, never the report.
  const stopped = fixed?.ran ? null : clocks.stopped();
  if (fixPass) out("Fix pass: finished. Nothing was pushed.");
  // The run's usage, for the Factory's trusted step: numbers from the kit's own
  // proxy and clocks, written before anything that can fail below. A harness the
  // proxy cannot front has no count, so it writes none. Beside the total it carries
  // the Token split, the model and the credential kind (`usageText`), so a reader
  // can tell where the tokens went; the total stays the figure everything reads.
  // The credential itself is never written, only its kind.
  if (files["--usage"] !== undefined && hosts === null && proxy) {
    const named = { [TURNS]: "turns", [TOKENS]: "tokens", [WALL_CLOCK]: "minutes" };
    const limit = stopped ? (named[stopped.limit] ?? null) : null;
    writeFileSync(files["--usage"], usageText(proxy, limit, kind), { mode: 0o600, flag: "wx" });
  }
  const failed = agent !== null && agent.status !== 0;
  if (stopped) {
    out(`${stoppedStatus(stopped)} Copying out what result the agent left.`);
  } else if (failed) {
    const lines = agent.stderr
      .trimEnd()
      .split(/\r\n|\r|\n/)
      .filter(Boolean);
    err(
      publicLog
        ? `The agent step exited ${agent.status ?? "abnormally"}. ${displayName}'s error output stays out of the log (${PUBLIC_LOG}).`
        : [
            `The agent step exited ${agent.status ?? "abnormally"}.`,
            ...indent(lines.slice(-AGENT_ERROR_LINES).join("\n")),
          ].join("\n"),
    );
  }

  if (live !== null) {
    // The Outbox is the result and the engine has read it live: nothing is left to copy out.
    out(
      "Outbox: copied out to the engine's folder as it was written. Nothing was filed or posted.",
    );
    if (stopped) return STOPPED_EXIT;
    return failed ? 1 : 0;
  }
  if (seen) {
    // `sealedRun` judges the run, from the bytes as they came out.
    seen.report = await driver.copyOut(definition.RESULT_PATH, {
      maxBytes: definition.MAX_RESULT_BYTES,
    });
    if (hosts !== null && seen.report.data?.length) {
      const result = seen.report.data;
      try {
        await refuseHeldKey({ runner, definition, root, commit, credential, result, bundle: null });
      } catch {
        seen.held = true;
      }
    }
    return 0;
  }
  // After a Fix pass the report is the one taken before it started.
  const file = fixed?.report
    ? { data: fixed.report }
    : await driver.copyOut(definition.RESULT_PATH, {
        maxBytes: definition.MAX_COPY_BYTES ?? definition.MAX_RESULT_BYTES,
      });
  const why =
    "missing" in file
      ? `no file at ${definition.RESULT_PATH}`
      : "error" in file
        ? publicLog
          ? `it was not copied out (why stays out of the log: ${PUBLIC_LOG})`
          : `it was not copied out: ${file.error}`
        : definition.invalid(file.data);
  // A stopped writing Stage may have left half its work: nothing is taken.
  if (stopped && definition.WRITES_BUNDLE) {
    out(`${stoppedStatus(stopped)} Nothing is taken from a stopped ${definition.STAGE} run.`);
    return STOPPED_EXIT;
  }
  if (why !== null) {
    if (stopped) {
      out(`${stoppedStatus(stopped)} No Stage result came out.`);
      return STOPPED_EXIT;
    }
    throw new StepFailed([`FAILED  no valid Stage result: ${why}.`]);
  }
  const bundle = definition.WRITES_BUNDLE
    ? await copyBundle({ driver, definition, commit, task, publicLog })
    : (fixed?.patch ?? null);
  if (hosts !== null) {
    // On the host, from the bytes that came out: the sandbox's git is not trusted.
    await refuseHeldKey({
      runner,
      definition,
      root,
      commit,
      credential,
      result: file.data,
      bundle,
    });
  }
  if (bundle) writeFileSync(files["--bundle"], bundle, { mode: 0o600, flag: "wx" });
  writeFileSync(files["--result"], definition.markStopped(file.data, stopped?.limit ?? null), {
    mode: 0o600,
    flag: "wx",
  });
  out(
    `Stage result: ${files["--result"]}${stopped ? `, ${definition.stoppedNote(stopped.limit)}` : ""}. Nothing was filed or posted.`,
  );
  // A Fix pass's patch is not announced: whether there is one says what was found.
  if (bundle && definition.WRITES_BUNDLE) {
    out(`Git bundle: ${files["--bundle"]}. Nothing was pushed.`);
  } else if (definition.WRITES_BUNDLE && !bundle) {
    out("The agent made no commit, so there is no bundle.");
  }
  if (stopped) return STOPPED_EXIT;
  return failed ? 1 : 0;
}

/** Did the harness say it reached its turn limit? */
const hitTurnLimit = (agent, plan) =>
  agent.stdout.toString("utf8").split(/\r?\n/).includes(turnsMarker(plan));

/**
 * The Fix pass (ADR 0055), when the report places every finding and holds an
 * Introduced one: the checkout is put back, made a git repository, and the
 * harness runs a second time to patch it. Nothing here prints: whether it ran
 * says what the audit found.
 *
 * `ran` says the second step started, and `report` is the audit's, taken
 * before it, so nothing the Fix pass does can change it. `patch` is the git
 * bundle of its one commit, or null: a limit, a failure or no change leaves
 * none.
 * @returns {Promise<{ ran: boolean, report: Buffer | null, patch: Buffer | null }>}
 */
async function runFixPass({
  driver,
  clocks,
  definition,
  commit,
  workspace,
  seed,
  sandbox,
  plan,
  turns,
}) {
  const done = { ran: false, report: null, patch: null };
  try {
    const found = await driver.copyOut(definition.RESULT_PATH, {
      maxBytes: definition.MAX_RESULT_BYTES,
    });
    if (!("data" in found) || definition.invalid(found.data) !== null) return done;
    if (definition.placeFindings(found.data.toString("utf8")) !== "fix") return done;
    done.report = found.data;
    done.ran = true;
    const logs = `${KIT_DIR}/logs`;
    await driver.exec(
      `cp -f ${plan.transcript.path} ${plan.transcript.path}.audit; cp -f ${logs}/agent.err ${logs}/agent.err.audit`,
      { workdir: null },
    );
    // Nothing the audit left in the workspace goes into the patch.
    const root = definition.WORKSPACE;
    const cleared = await driver.exec(
      `if [ -L ${root} ]; then rm -f ${root} && mkdir ${root}; fi; find ${root} -mindepth 1 -delete`,
      { workdir: null },
    );
    if (cleared.status !== 0) return done;
    await driver.copyIn(workspace.tar, "putting the checkout back for the Fix pass");
    await seedRepository({ driver, definition, commit, seed, sandbox, out: () => {} });
    await driver.copyIn(
      tarOf([
        { path: "agent-kit", dir: true },
        { path: definition.IN_DIR.slice(1), dir: true },
        { path: definition.FIX_REPORT_PATH.slice(1), data: found.data },
        { path: definition.FIX_BRIEF_PATH.slice(1), data: Buffer.from(definition.FIX_BRIEF) },
        { path: definition.FIX_PROMPT_PATH.slice(1), data: Buffer.from(definition.FIX_PROMPT) },
      ]),
      "copying the Fix pass brief in",
    );
    const agent = await driver.exec(
      agentScript({ plan, report: definition.RESULT_PATH, workspace: definition.WORKSPACE }),
      { env: plan.launch.env },
    );
    if (hitTurnLimit(agent, plan)) clocks.stop(TURNS, `the harness's ${turns}-turn limit`);
    if (agent.status !== 0 || clocks.stopped()) return done;
    const made = await driver.exec(definition.fixBundleScript(commit), { workdir: null });
    if (made.status !== 0) return done;
    const bundle = await driver.copyOut(definition.BUNDLE_PATH, {
      maxBytes: definition.MAX_BUNDLE_BYTES,
    });
    if ("data" in bundle && definition.invalidBundle(bundle.data) === null) {
      done.patch = bundle.data;
    }
    return done;
  } catch (e) {
    // The audit itself is complete: it is delivered, with no patch.
    if (e instanceof LimitReached || e instanceof StepFailed) return done;
    throw e;
  }
}

/** The audit's stream and error output go before the Fix pass's, in the same files. */
async function joinTranscripts(driver, plan) {
  for (const path of [plan.transcript.path, `${KIT_DIR}/logs/agent.err`]) {
    await driver.exec(
      `cat ${path}.audit ${path} > ${path}.joined && mv -f ${path}.joined ${path}`,
      { workdir: null },
    );
  }
}

/** Make the copy in the sandbox a git repository holding `commit` alone. */
async function seedRepository({ driver, definition, commit, seed, sandbox, out }) {
  await driver.copyIn(
    tarOf([
      { path: "agent-kit", dir: true },
      { path: posix.dirname(definition.PACK_PATH).slice(1), dir: true },
      ...definition.seedFiles(seed),
    ]),
    "copying the base commit in",
  );
  const made = await driver.exec(definition.seedScript(commit, seed), { workdir: null });
  if (made.status !== 0) {
    throw new StepFailed([
      "FAILED  the sandbox's git repository could not be made.",
      ...(sandbox.image === null
        ? []
        : [
            "A sandbox_image needs git and bash, and its user must be able to write the workspace.",
          ]),
    ]);
  }
  out(
    definition.seededNote?.(commit, seed) ??
      `The copy is a git repository holding ${commit.slice(0, 12)} alone.`,
  );
}

/**
 * The git bundle of the agent's commits, made in the sandbox. It is data: the
 * trusted step that pushes it validates those commits.
 */
async function copyBundle({ driver, definition, commit, task, publicLog }) {
  const fail = (why) => new StepFailed([`FAILED  no git bundle: ${why}.`]);
  const made = await driver.exec(definition.bundleScript(commit, task), { workdir: null });
  if (made.status === 4) {
    // A Stage whose work may be replies alone (the Review response) takes a
    // run with no commit; every other writing Stage fails it.
    if (definition.BUNDLE_OPTIONAL) return null;
    throw fail("the agent made no commit");
  }
  if (made.status !== 0) throw fail("git could not bundle the agent's commits");
  const file = await driver.copyOut(definition.BUNDLE_PATH, {
    maxBytes: definition.MAX_BUNDLE_BYTES,
  });
  if ("missing" in file) throw fail(`no bundle at ${definition.BUNDLE_PATH}`);
  if ("error" in file) {
    throw fail(
      publicLog
        ? `it was not copied out (why stays out of the log: ${PUBLIC_LOG})`
        : `it was not copied out: ${file.error}`,
    );
  }
  const why = definition.invalidBundle(file.data);
  if (why !== null) throw fail(why);
  return file.data;
}

/**
 * Copy the stream at `path` in the sandbox to `file`, byte for byte (its start
 * and end alone past the cap). Nothing here reads it, and a stream that cannot
 * come out only says so.
 */
async function copyStream(driver, path, file, what, { publicLog, out, err }) {
  // Cut in the sandbox, so a long stream is not lost whole.
  await driver.exec(
    `p=${path}; if [ -f "$p" ] && [ ! -L "$p" ] && [ "$(wc -c < "$p")" -gt ${MAX_STREAM_BYTES} ]; then { head -c ${STREAM_HEAD_BYTES} "$p"; tail -c ${MAX_STREAM_BYTES - STREAM_HEAD_BYTES} "$p"; } > "$p.cut" && mv -f "$p.cut" "$p"; fi`,
    { workdir: null },
  );
  const found = await driver.copyOut(path, { maxBytes: MAX_STREAM_BYTES });
  if ("data" in found) {
    writeFileSync(file, found.data, { mode: 0o600, flag: "wx" });
    out(`The ${what}: ${file}.`);
    return;
  }
  const why = publicLog
    ? PUBLIC_LOG
    : "error" in found
      ? found.error
      : firstLine(found.missing.stderr) || "there is none";
  err(`The ${what} did not come out (${why}).`);
}

/**
 * What tells whether two new files are one: the folder's real path and the
 * name, in any letter case where the host's filesystem usually ignores it.
 */
function fileIdentity(file) {
  const path = join(realpathSync(dirname(file)), basename(file));
  return process.platform === "linux" ? path : path.toLowerCase();
}

/**
 * The files to copy in beside the brief, each a regular file of a plain name
 * of its own, or why one cannot be.
 * @returns {{ files: Array<{ name: string, data: Buffer }> } | { error: string }}
 */
function readInputs(cwd, paths) {
  const files = [];
  let size = 0;
  for (const given of paths) {
    const file = resolve(cwd, given);
    const name = basename(file);
    // The brief and the prompt are the Launcher's own.
    if (!INPUT_NAME.test(name) || ["brief.md", "prompt.md"].includes(name)) {
      return {
        error: `--input ${given}: its name must be letters, digits and . _ -, and neither brief.md nor prompt.md.`,
      };
    }
    if (files.some((f) => f.name === name)) {
      return { error: `--input ${given}: another input is already named ${name}.` };
    }
    const stat = statSync(file, { throwIfNoEntry: false });
    size += stat?.size ?? 0;
    if (!stat?.isFile() || size > MAX_INPUT_BYTES) {
      return {
        error: `--input ${given}: it must be a file, and the inputs hold at most ${MAX_INPUT_BYTES / 1024 / 1024} MiB together.`,
      };
    }
    files.push({ name, data: readFileSync(file) });
  }
  return { files };
}

/** The brief's text, or null when `file` is not a brief that can be handed in. */
function readBrief(file) {
  try {
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > MAX_BRIEF_BYTES) return null;
    const text = readFileSync(file, "utf8");
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}

const SPLIT_KEYS = Object.freeze({
  input: "input",
  "cache write": "cache_write",
  "cache read": "cache_read",
  output: "output",
});

function tokenSplit(proxy, credential) {
  const models = [];
  let attributed = 0;
  for (const { model, kinds } of proxy.usageByModel()) {
    const split = {};
    for (const [label, n] of Object.entries(kinds)) {
      if (!Object.hasOwn(SPLIT_KEYS, label)) return {};
      split[SPLIT_KEYS[label]] = n;
      attributed += n;
    }
    models.push({ model, split });
  }
  if (models.length === 0 || attributed !== proxy.tokens()) return {};
  return models.length === 1 ? { ...models[0], credential } : { models, credential };
}

/** The proxy's total for a hand-over, with each model's split when they add up to it. */
function countedBy(proxy) {
  const { model, split, models = split && [{ model, split }] } = tokenSplit(proxy);
  return { tokens: proxy.tokens(), ...(models ? { models } : {}) };
}

/** The usage file's text: the total, the limit that stopped the run, and the Token split when it has one. */
function usageText(proxy, stopped, credential) {
  const split = tokenSplit(proxy, credential);
  return `${JSON.stringify({ tokens: proxy.tokens(), stopped, ...split })}\n`;
}

/**
 * The model proxy's count as one log line: the total, against the run's cap when
 * it has one, and its split by kind. `reserved` is left out when there is none.
 * @param {{ total: number, kinds: Record<string, number> }} usage
 * @param {number | undefined} cap
 */
function tokensLine({ total, kinds }, cap) {
  const split = Object.entries(kinds)
    .filter(([kind, n]) => kind !== "reserved" || n > 0)
    .map(([kind, n]) => `${kind} ${n}`)
    .join(", ");
  const of = cap === undefined ? "" : ` of the ${cap}-token cap`;
  return `Tokens counted: ${total}${of} (${split}).`;
}
