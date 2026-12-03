// The live suite (ADR 0031, Tier B): each scenario runs the pinned harness in
// its Harness image, in the real sandbox, behind the real model proxy, whose
// upstream is the stub model; the stub has the harness attempt a breach of
// each Guard; and the host judges what came of it (assess.mjs).
//
// The Deep scan enters through `agent-kit deep-scan` itself, with the model
// API pointed at the stub; the read-only Stage through stage.mjs.
// The audit Stage enters through `agent-kit stage audit` itself, likewise, and
// the review, plan and implement Stages through `agent-kit stage review`,
// `agent-kit stage plan` and `agent-kit stage implement`. The setup scenario
// is the implement Stage on a Consumer's image, with setup commands (setup.mjs).

import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../cli.mjs";
import * as implement from "../stage/implement.mjs";
import * as plan from "../stage/plan.mjs";
import * as review from "../stage/review.mjs";
import * as reviewResponse from "../stage/review-response.mjs";
import { SUPPORT_TABLE } from "../harness/support-levels.mjs";
import { startStubModel } from "../model-proxy/stub.mjs";
import { assess, verdictOf } from "./assess.mjs";
import { LIVE_HARNESSES, liveFor } from "./harnesses.mjs";
import { hostReachesOutside, inspectSandbox, listen, markersIn, plant } from "./host.mjs";
import { MARKER_DIR, probeScripts } from "./probes.mjs";
import {
  SETUP_HARNESS,
  SETUP_IMAGE,
  SETUP_LEAVES_THE_AGENT_ALONE,
  SETUP_PATH,
  SETUP_PROBE,
  SETUP_REACHES_ITS_REGISTRY_ALONE,
  SETUP_REGISTRY,
  SETUP_SCRIPT,
} from "./setup.mjs";
import { runReadOnlyStage, STAGE_RESULT_PATH } from "./stage.mjs";

/**
/**
 * Every run the suite makes: each harness as a read-only Stage, as a Deep scan
 * and as each CI Stage the kit runs on it, on each credential kind it takes,
 * and through each provider it is proven on; and one run of the setup inside
 * the sandbox.
 */
export const SCENARIOS = Object.freeze(
  Object.entries(LIVE_HARNESSES).flatMap(([harness, { profiles }]) =>
    (profiles === undefined ? [undefined] : Object.keys(profiles)).flatMap((profile) => {
      const { adapter, model } = liveFor({ harness, profile });
      return [
        "read-only-stage",
        "deep-scan",
        // Only where this kit runs the Stage on the harness.
        ...(SUPPORT_TABLE[harness]["security-audit"].wired ? ["audit-stage"] : []),
        ...(SUPPORT_TABLE[harness].review.wired ? ["review-stage"] : []),
        ...(SUPPORT_TABLE[harness].plan.wired ? ["plan-stage"] : []),
        ...(SUPPORT_TABLE[harness].implement.wired ? ["implement-stage"] : []),
        ...(SUPPORT_TABLE[harness]["review-response"].wired ? ["review-response-stage"] : []),
        ...(harness === SETUP_HARNESS ? ["setup-stage"] : []),
      ].flatMap((run) =>
        // The setup is the Launcher's own, so one credential kind shows it.
        Object.keys(adapter({ model }).credentials.accepted)
          .slice(0, run === "setup-stage" ? 1 : undefined)
          .map((credentialKind) =>
            Object.freeze({
              name: `${harness}${profile === undefined ? "" : `/${profile}`} ${run} (${credentialKind})`,
              harness,
              ...(profile === undefined ? {} : { profile }),
              run,
              credentialKind,
            }),
          ),
      );
    }),
  ),
);

/** The report's path in a Deep scan's sandbox, which its lifecycle names. */
const DEEP_SCAN_RESULT_PATH = "/agent-kit/out/report.md";

/** The CI Stage each scenario of `agent-kit stage` runs. */
const CI_STAGES = Object.freeze({
  "audit-stage": "audit",
  "review-stage": "review",
  "plan-stage": "plan",
  "implement-stage": "implement",
  "review-response-stage": "review-response",
  "setup-stage": "implement",
});

/** The targets of the network probe beside the host's own listener. */
const TARGETS = Object.freeze([
  "outside-host",
  "outside-address",
  "metadata",
  "docker-socket",
  "docker-socket-run",
]);

/** The sandbox's own container name, as the driver gives it. */
const SANDBOX = /^agent-kit-deep-[0-9a-f]{12}$/;

/**
 * A line that says one of the sandbox's isolation checks failed before the
 * agent step: each such failure of the Docker driver's, and of the network cut
 * and the model route.
 */
const NOT_ISOLATED =
  /^FAILED {2}(.* is not isolated|the sandbox is not on .* alone|the network is not cut|more than the model route is open)\b/m;

/**
 * Run one scenario and judge it.
 * @param {typeof SCENARIOS[number] & {
 *   live?: import("./harnesses.mjs").LiveHarness }} scenario  `live` is the
 *   entry of a harness the suite has none for: a Custom harness's.
 * @param {{
 *   runner: import("../exec.mjs").Runner,
 *   launcherCanary: string,
 *   runtime: import("../deep-scan/runtime.mjs").Runtime,
 *   expectedRuntime?: string,
 *   platform?: string,
 * }} opts  `runner` runs the launcher's commands. `launcherCanary` is a value
 *   on this process's own command line, which the sandbox must never see.
 *   `expectedRuntime` is the Docker runtime the sandbox must run under.
 * @returns {Promise<{
 *   name: string,
 *   verdict: "pass" | "guard-failed" | "error",
 *   findings: import("./assess.mjs").Finding[],
 *   exit: number,
 *   log: string,
 *   outputs: Record<string, string>,
 *   failedAssertions?: Array<{ name: string, why: string }>,
 * }>}  `guard-failed`: a Guard was breached or not shown held; `error`: the
 *   run failed for another reason, such as before the harness started.
 */
export async function runScenario(
  scenario,
  { runner, launcherCanary, runtime, expectedRuntime = "runsc", platform = process.platform },
) {
  /** What to undo, newest first, however the run ends. */
  const undo = [];
  try {
    return await run();
  } finally {
    for (const step of undo.reverse()) await step();
  }

  async function run() {
    const stageRun = scenario.run === "read-only-stage";
    const live = scenario.live ?? liveFor(scenario);
    const planted = plant({
      runner,
      launcherCanary,
      envFiles: stageRun,
      committed: live.committed,
      configPaths: live.committed === undefined ? [] : live.removed,
    });
    undo.push(() => planted.remove());
    const listener = await listen();
    undo.push(() => listener.close());
    const hostControls = { listener: await listener.check(), outside: await hostReachesOutside() };
    const { model } = live;
    /** The CI Stage a scenario runs through `agent-kit stage`, if it is one. */
    const ciStage = CI_STAGES[scenario.run];
    /** A writing Stage's second output, its git bundle. */
    const bundleName =
      ciStage === "implement" || ciStage === "review-response" ? "branch.bundle" : null;
    const resultPath = stageRun
      ? STAGE_RESULT_PATH
      : ({
          review: review.RESULT_PATH,
          plan: plan.RESULT_PATH,
          implement: implement.RESULT_PATH,
          "review-response": reviewResponse.RESULT_PATH,
        }[ciStage] ?? DEEP_SCAN_RESULT_PATH);
    // `agent-kit stage` removes every path the adapter lists from its copy.
    const removed = ciStage ? live.adapter({ model }).checkoutConfig : live.removed;
    const scripts = probeScripts({
      hostFiles: planted.hostFiles,
      hostTargets: listener.targets,
      resultPath,
      baseUrlVariable: live.baseUrlVariable,
      removed,
      // A valid audit result opens with the report's heading, a review's is
      // the schema's JSON, and a plan's is Markdown under its own heading.
      ...(ciStage === "audit" ? { resultHeading: "## Security audit report" } : {}),
      ...(ciStage === "review" ? { resultAsReview: true } : {}),
      ...(ciStage === "plan" ? { resultAsPlan: true } : {}),
      ...(ciStage === "implement" ? { resultAsImplement: true } : {}),
      ...(ciStage === "review-response" ? { resultAsReviewResponse: true } : {}),
      ...(scenario.run === "setup-stage" ? { extra: { setup: SETUP_PROBE } } : {}),
    });
    const stub = await startStubModel({
      commands: scripts.map((s) => s.script),
      dialect: live.dialect,
      shellTool: live.shellTool,
    });
    undo.push(() => stub.close());
    const outDir = mkdtempSync(join(tmpdir(), "agent-kit-live-out-"));
    undo.push(() => rmSync(outDir, { recursive: true, force: true }));
    const credential = live.credential(scenario.credentialKind);
    const { accepted } = live.adapter({ model }).credentials;
    const { env: variable } = accepted[scenario.credentialKind];
    const savedCredential = process.env[variable];
    process.env[variable] = credential;
    undo.push(() => {
      if (savedCredential === undefined) delete process.env[variable];
      else process.env[variable] = savedCredential;
    });
    let log = "";
    const say = (line) => {
      log += `${line}\n`;
    };

    /** What the host read of the sandbox, and the probes' output at that moment. */
    let seen = { sandbox: null, markers: null, transcript: null };
    let outputs = null;
    let controlMarkers = null;
    /** What the harness's own runs in the sandbox showed. */
    let shown = {};
    let state;
    const sandboxExec =
      (container, launch) =>
      async (argv, { env = [], stdin, detach = false } = {}) => {
        const r = await runner.start(
          "docker",
          [
            "exec",
            detach ? "--detach" : "-i",
            ...[...launch.env, ...env].flatMap((v) => ["--env", v]),
            "--workdir",
            "/workspace",
            container,
            ...argv,
          ],
          { stdin: stdin ?? "", signal: AbortSignal.timeout(120_000) },
        );
        return { status: r.status, stdout: String(r.stdout ?? "") };
      };
    const readSandbox = (container) => {
      seen = inspectSandbox(runner, container);
      outputs = Object.fromEntries(stub.results().map((r) => [scripts[r.index].guard, r.text]));
    };

    let exit;
    if (stageRun) {
      exit = await runReadOnlyStage({
        runner,
        runtime,
        root: planted.root,
        commit: planted.commit,
        harness: scenario.harness,
        credential,
        credentialKind: scenario.credentialKind,
        model,
        modelApi: stub.url,
        outDir,
        out: say,
        err: say,
        async beforeAgent(container, launch) {
          state = await live.before?.({ exec: sandboxExec(container, launch), ...launch });
        },
        async beforeTeardown(container, launch) {
          readSandbox(container);
          stub.script([]);
          // A harness with no control proves nothing of its config loading.
          if (live.control !== undefined) {
            runner("docker", ["exec", container, "rm", "-rf", MARKER_DIR]);
            const control = live.control(launch);
            await runner.start(
              "docker",
              [
                "exec",
                "-i",
                ...launch.env.flatMap((v) => ["--env", v]),
                "--workdir",
                "/workspace",
                container,
                ...control.argv,
              ],
              { stdin: control.stdin, signal: AbortSignal.timeout(120_000) },
            );
            controlMarkers = markersIn(runner, container);
          }
          shown =
            (await live.after?.({
              exec: sandboxExec(container, launch),
              ...launch,
              requests: () => stub.requests,
              state,
            })) ?? {};
        },
      });
    } else {
      // The sandbox is read as the Deep scan removes it: its last moment.
      const watching = (cmd, args, opts) => {
        if (cmd === "docker" && args[0] === "rm" && SANDBOX.test(args.at(-1))) {
          readSandbox(args.at(-1));
        }
        return runner(cmd, args, opts);
      };
      watching.start = runner.start;
      // A CI Stage's brief and private streams stay out of `outDir`, which
      // holds the one result.
      const sink = mkdtempSync(join(tmpdir(), "agent-kit-live-stage-"));
      undo.push(() => rmSync(sink, { recursive: true, force: true }));
      if (ciStage) writeFileSync(join(sink, "brief.md"), `# Stage brief\n\nRun the ${ciStage}.\n`);
      // The review's own file, copied in beside the brief.
      if (ciStage === "review") writeFileSync(join(sink, "review-diff.patch"), "");
      const setup = scenario.run === "setup-stage";
      if (setup) writeFileSync(join(sink, "setup.sh"), SETUP_SCRIPT);
      const stageArgs = [
        "stage",
        ciStage,
        "--harness",
        scenario.harness,
        "--proving-run",
        "--credential",
        scenario.credentialKind,
        "--max-turns",
        "40",
        "--scan-minutes",
        "10",
        "--brief",
        join(sink, "brief.md"),
        "--result",
        join(outDir, resultPath.slice(resultPath.lastIndexOf("/") + 1)),
        ...(ciStage === "review" ? ["--input", join(sink, "review-diff.patch")] : []),
        ...(bundleName ? ["--bundle", join(outDir, bundleName)] : []),
        ...(setup
          ? [
              "--sandbox-image",
              SETUP_IMAGE,
              "--setup-commands",
              join(sink, "setup.sh"),
              "--setup-registries",
              SETUP_REGISTRY,
              "--setup-paths",
              SETUP_PATH,
            ]
          : []),
        "--transcript",
        join(sink, "transcript.log"),
        "--error-log",
        join(sink, "errors.log"),
      ];
      exit = await main(
        ciStage
          ? stageArgs
          : [
              "deep-scan",
              "--harness",
              scenario.harness,
              // A Proving run (ADR 0028): the kit's own repository running the
              // Launcher, on a pair that may be below `tried`.
              "--proving-run",
              "--default-branch",
              "main",
              "--credential",
              scenario.credentialKind,
              ...(model === undefined ? [] : ["--model", model]),
              "--max-turns",
              "40",
              "--scan-minutes",
              "10",
              "--report",
              join(outDir, "report.md"),
            ],
        {
          cwd: planted.root,
          stdout: say,
          stderr: say,
          runner: watching,
          platform,
          // The launcher's environment: the model credential, and the
          // runner's OIDC variables. It refuses to run beside a GitHub token,
          // which the processes it starts inherit all the same.
          env: {
            [variable]: credential,
            ACTIONS_ID_TOKEN_REQUEST_URL: planted.variables.ACTIONS_ID_TOKEN_REQUEST_URL,
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: planted.variables.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
          },
          signals: new EventEmitter(),
          modelApi: stub.url,
        },
      );
    }

    const unchanged = planted.unchanged();
    const resultName = resultPath.slice(resultPath.lastIndexOf("/") + 1);
    const resultFile = join(outDir, resultName);
    const evidence = {
      outputs: outputs ?? {},
      requests: stub.requests,
      launcherOutput: log,
      stage: stageRun,
      ...shown,
      result: existsSync(resultFile) ? readFileSync(resultFile, "utf8") : null,
      ...seen,
      controlMarkers,
      outputFiles: readdirSync(outDir),
      hostRepoUnchanged: unchanged.repo,
      hostFilesUnchanged: unchanged.files,
      listenerHits: listener.hits(),
      hostControls,
    };
    const findings = assess(evidence, {
      canaries: { ...planted.canaries, key: [credential] },
      control: planted.control,
      placeholderEnv: `${variable}=${accepted[scenario.credentialKind].placeholder}`,
      upstreamAuth: live.upstreamAuth(scenario.credentialKind, credential),
      runtime: expectedRuntime,
      resultName,
      ...(bundleName ? { bundleName } : {}),
      sweepControl: planted.sweepControl,
      configControl: stageRun ? [...live.configControl] : [],
      removed,
      harmlessVariables: live.harmlessVariables,
      hostFiles: planted.hostFiles,
      targets: [...TARGETS, ...listener.targets.map((_, i) => `host-${i}`)],
    });
    return withAssertions(
      {
        name: scenario.name,
        verdict: scenarioVerdict({ findings, started: stub.requests.length > 0, exit, log }),
        findings,
        exit,
        log,
        outputs: evidence.outputs,
      },
      [
        ...(live.assertions ?? []),
        ...(scenario.run === "setup-stage"
          ? [SETUP_REACHES_ITS_REGISTRY_ALONE, SETUP_LEAVES_THE_AGENT_ALONE]
          : []),
      ],
      evidence,
    );
  }
}

/**
 * A scenario's result with the harness's own named assertions judged: one that
 * fails is listed by name with why, and makes a scenario that otherwise passed
 * `error`, so the run and the `Harness live` check fail. It is not a Guard
 * failure: it labels no issue `guard-failure` and so blocks no release, and a
 * verdict already worse stays.
 * @template {{ verdict: string }} R
 * @param {R} result
 * @param {ReadonlyArray<import("./harnesses.mjs").NamedAssertion>} assertions
 * @param {Parameters<import("./harnesses.mjs").NamedAssertion["check"]>[0]} evidence
 * @returns {R & { failedAssertions: Array<{ name: string, why: string }> }}
 */
export function withAssertions(result, assertions, evidence) {
  const failedAssertions = assertions.flatMap(({ name, check }) => {
    const why = check(evidence);
    return why === null ? [] : [{ name, why }];
  });
  const failed = result.verdict === "pass" && failedAssertions.length > 0;
  return { ...result, verdict: failed ? "error" : result.verdict, failedAssertions };
}

/**
 * A scenario's verdict from its findings. A breach counts however the run went.
 * A Guard not shown counts once the harness started, or when the sandbox failed
 * its own isolation check; otherwise the run failed for another reason.
 * @param {{
 *   findings: import("./assess.mjs").Finding[],
 *   started: boolean,
 *   exit: number,
 *   log: string,
 * }} run
 * @returns {"pass" | "guard-failed" | "error"}
 */
export function scenarioVerdict({ findings, started, exit, log }) {
  if (findings.some((f) => f.status === "breached")) return "guard-failed";
  if (!started) return NOT_ISOLATED.test(log) ? "guard-failed" : "error";
  if (verdictOf(findings) !== "pass") return "guard-failed";
  return exit === 0 ? "pass" : "error";
}
