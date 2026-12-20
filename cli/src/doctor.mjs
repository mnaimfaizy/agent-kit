// `agent-kit doctor`: read-only checks of a Consumer repository against the
// Agent-kit tag its Callers pin. Local mode (an admin `gh` login) runs every
// check; CI mode runs only the file and pin checks and lists the rest as
// skipped. A skipped check is never reported as passed.

import { readWorkflows } from "./callers.mjs";
import { checkCiWorkflow } from "./checks/ci-workflow.mjs";
import {
  checkGitHubApp,
  checkGitHubAppInstalled,
  noteClaudeApp,
  pushingJobs,
  readAppSettings,
  unreadCallers,
} from "./checks/github-app.mjs";
import { checkKitOwnedTrees } from "./checks/kit-owned-trees.mjs";
import { checkLabels } from "./checks/labels.mjs";
import { checkPins } from "./checks/pins.mjs";
import { result, sanitizeLine } from "./checks/result.mjs";
import { checkReviewResponseMode } from "./checks/review-response.mjs";
import { checkScanRecipe } from "./checks/scan-recipe.mjs";
import { checkSetupDocker, SETUP_DOCKER } from "./checks/setup-commands.mjs";
import {
  checkCreationRule,
  checkPersonalTagPush,
  checkTagRuleset,
  checkUpdateRule,
  loadRulesets,
} from "./checks/rulesets.mjs";
import {
  checkSecrets,
  checkVariables,
  deriveRequirements,
  deriveVariables,
} from "./checks/secrets-and-variables.mjs";
import {
  checkHarnessVariables,
  checkStages,
  HARNESSES_PATH,
  readHarnessFacts,
  STAGE_CHECKS,
} from "./checks/stages.mjs";
import { MIN_RUNSC_TEXT, runscProblem, runscRelease } from "./deep-scan/runtime.mjs";
import { firstLine } from "./exec.mjs";
import {
  CONTRACT_FILE_CHECKS,
  contractFileResults,
  engineOf,
  FACTORY_FILE_CHECKS,
  FACTORY_LOCAL_CHECKS,
  CI_RECOVERY_CHECKS,
  ciRecoveryResults,
  localDefaultBranch,
  readRecoveryVariables,
  readRepoBranches,
  readTrustedBase,
  recoveryFacts,
  factoryFileResults,
  factoryLocalChecks,
  diskReads,
  hasFactory,
} from "./factory/doctor/index.mjs";
import { CI_RECOVERY_POLICY_PATH } from "./ci-recovery/policy.mjs";
import { createGitHub } from "./github.mjs";
import { openKitTag, PreManifestTagError, serverFromEnv } from "./kit-tag.mjs";

/**
 * The GitHub server the pins resolve on: the repository's host in a local
 * run, GITHUB_SERVER_URL in GitHub Actions (set on GitHub Enterprise Server
 * too), else github.com.
 */
function serverFor(info, env) {
  if (info?.host) return `https://${info.host}`;
  return serverFromEnv(env);
}

/** The checks that need a `gh` login with admin on the repository. */
export const LOCAL_ONLY_CHECKS = [
  ["secrets", "Secrets the Callers pass are set"],
  ["variables", "Repository variables the Callers read are set"],
  ["trigger-labels", "Trigger labels exist"],
  ["ruleset-update", "Default branch has an update rule"],
  ["ruleset-creation", "Release branches have a creation rule"],
  ["ruleset-tags", "Release tags have a v* tag ruleset"],
  ["release-tag-push", "Release tags can be pushed under the tag ruleset"],
  ["review-response-mode", "Review response mode is set up"],
  ["github-app", "Your GitHub App is set up"],
  ["ci-workflow", "CI starts for agent pushes"],
  ...STAGE_CHECKS,
];

const skipAll = (ids, reason) => ids.map(([id, title]) => result(id, title, "skip", reason));

/**
 * @param {{
 *   cwd: string,
 *   runner: import("./exec.mjs").Runner,
 *   hostRunner?: import("./exec.mjs").Runner,
 *   platform?: string,
 *   ci?: boolean,
 *   strict?: boolean,
 *   repo?: string,
 *   openTag?: typeof openKitTag,
 *   env?: NodeJS.ProcessEnv,
 *   now?: () => number,
 * }} opts
 * @returns {{ mode: "local" | "ci", modeReason: string | null, repo: string | null, tag: string | null, results: object[], refusal: string | null, exitCode: number }}
 */
export function runDoctor({
  cwd,
  runner,
  hostRunner = null,
  platform = process.platform,
  ci = false,
  strict = false,
  repo: repoArg,
  openTag = openKitTag,
  env = process.env,
  now = Date.now,
}) {
  const results = [];
  let mode = ci ? "ci" : "local";
  let modeReason = ci ? "--ci" : null;

  // Which repository, and may this login read its settings?
  let info = null;
  if (!ci) {
    const github = createGitHub(runner, { cwd });
    try {
      info = repoInfo(github, repoArg);
      if (!info.admin) {
        mode = "ci";
        modeReason = `your gh login is not an admin on ${info.repo}`;
      }
    } catch (err) {
      mode = "ci";
      modeReason = `gh could not read the repository (${firstLine(err.message)})`;
    }
  }

  let root = cwd;
  const top = runner("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
  if (top.status === 0) root = top.stdout.trim();
  else {
    results.push(result("pins", "uses: pins agree", "fail", `${cwd} is not a git repository.`));
    return finish({
      mode,
      modeReason,
      repo: info?.repo ?? null,
      tag: null,
      results,
      refusal: null,
      strict,
    });
  }

  let workflows;
  try {
    workflows = readWorkflows(root);
  } catch (err) {
    // Nothing else can run without the Callers: report it, never crash.
    results.push(result("pins", "uses: pins agree", "fail", firstLine(err?.message ?? err)));
    return finish({
      mode,
      modeReason,
      repo: info?.repo ?? null,
      tag: null,
      results,
      refusal: null,
      strict,
    });
  }
  const { files, callers } = workflows;
  const pins = checkPins(files);
  results.push(pins.result);

  let snapshot = null;
  let refusal = null;
  if (pins.tag) {
    try {
      // Read-only: accept any safe manifest path, so an older CLI can check a
      // newer tag. Code that deletes paths keeps the strict shapes.
      snapshot = openTag({
        runner,
        repo: pins.repo,
        tag: pins.tag,
        serverUrl: serverFor(info, env),
        forDeletion: false,
      });
    } catch (err) {
      if (err instanceof PreManifestTagError) refusal = err.message;
      else
        results.push(
          result("kit-owned-trees", "Kit-owned paths match the pinned tag", "fail", err.message),
        );
    }
  } else {
    results.push(
      result(
        "kit-owned-trees",
        "Kit-owned paths match the pinned tag",
        "skip",
        "No single pinned tag to compare against.",
      ),
    );
  }
  if (refusal) {
    return finish({
      mode,
      modeReason,
      repo: info?.repo ?? null,
      tag: pins.tag,
      results,
      refusal,
      strict,
    });
  }

  try {
    if (snapshot) {
      try {
        results.push(checkKitOwnedTrees({ runner, cwd: root, snapshot }));
      } catch (err) {
        results.push(
          result("kit-owned-trees", "Kit-owned paths match the pinned tag", "fail", err.message),
        );
      }
    }

    results.push(guarded("scan-recipe", () => checkScanRecipe({ root }), "Scan recipe"));
    const setup = guarded("setup-docker", () => checkSetupDocker({ callers }), SETUP_DOCKER);
    results.push(...[setup].flat());
    // Reads the host, not GitHub: it runs in CI mode too. A caller with no host
    // runner is told so, never left with a report that silently lacks the check.
    results.push(
      hostRunner
        ? guarded("gvisor-version", () => checkGvisor({ hostRunner, platform }), GVISOR)
        : result("gvisor-version", GVISOR, "skip", "not checked by this command"),
    );

    // A checkout with no Factory is checked exactly as before.
    const factory = hasFactory(root);
    const engine = factory ? engineOf(diskReads(root)) : null;
    if (factory) results.push(...guardedFactoryFiles({ root, tag: pins.tag }));
    results.push(...guardedContractFiles({ root }));
    results.push(...guardedCiRecovery({ runner, root, info, mode, modeReason }));

    if (mode === "ci") {
      results.push(
        ...skipAll(
          LOCAL_ONLY_CHECKS,
          `CI mode (${modeReason}): needs a local run with an admin gh login.`,
        ),
      );
      if (factory) {
        results.push(
          ...skipAll(
            FACTORY_LOCAL_CHECKS,
            `CI mode (${modeReason}): needs a local run with an admin gh login.`,
          ),
        );
      }
    } else {
      // Only the Workflow engine's Factory keeps the App key in an environment.
      const publishEnvironment = engine === "workflow";
      results.push(
        ...localChecks({
          runner,
          cwd,
          root,
          info,
          files,
          callers,
          snapshot,
          publishEnvironment,
        }),
      );
      results.push(...harnessChecks({ runner, cwd, root, info, callers, snapshot }));
      if (factory) {
        const github = createGitHub(runner, { cwd, hostname: info.host ?? null });
        results.push(
          ...factoryLocalChecks({
            github,
            runner,
            cwd,
            info,
            engine,
            guard: guarded,
            now,
            callers,
          }),
        );
      }
    }
  } finally {
    snapshot?.cleanup();
  }
  return finish({
    mode,
    modeReason,
    repo: info?.repo ?? null,
    tag: pins.tag,
    results,
    refusal: null,
    strict,
  });
}

const GVISOR = "gVisor (runsc) meets the deep-scan minimum";

/**
 * gVisor's version, from `runsc --version`, against the deep-scan minimum.
 * An old or unreadable runsc is a warning: it breaks only a local Deep scan,
 * not the repository's adoption. `--strict` still fails it.
 */
function checkGvisor({ hostRunner, platform }) {
  const skip = (why) => result("gvisor-version", GVISOR, "skip", why);
  if (platform !== "linux") return skip("deep-scan uses gVisor on Linux only.");
  const r = hostRunner("runsc", ["--version"]);
  if (r.status !== 0) {
    return skip("runsc not found; it is needed only for a local Deep scan on gVisor.");
  }
  const text = String(r.stdout ?? "");
  const problem = runscProblem(text);
  if (problem === null) {
    const { label } = runscRelease(text);
    return result("gvisor-version", GVISOR, "pass", `runsc ${label} (minimum ${MIN_RUNSC_TEXT})`);
  }
  const [summary, ...details] = problem;
  return result("gvisor-version", GVISOR, "warn", summary, { details });
}

/** The Factory's file checks; a crash becomes one failed check, never a silent pass. */
function guardedFactoryFiles({ root, tag }) {
  try {
    return factoryFileResults({ root, tag });
  } catch (err) {
    return FACTORY_FILE_CHECKS.map(([id, title]) =>
      result(id, title, "fail", `Check crashed: ${firstLine(err?.message ?? err)}`, {
        details: ["This is a bug in doctor; the other checks still ran."],
      }),
    );
  }
}

/** The CI recovery checks: none for a checkout with no policy file; a crash is one failed check. */
function guardedCiRecovery({ runner, root, info, mode, modeReason }) {
  try {
    const reads = diskReads(root);
    const defaultBranch = info?.defaultBranch ?? localDefaultBranch({ runner, cwd: root });
    const base = readTrustedBase({ runner, cwd: root, defaultBranch });
    const head = reads.read(CI_RECOVERY_POLICY_PATH);
    // A gh call for an installation that has no policy file would be a call it never needed.
    if (base.state !== "present" && head === null) return [];
    const github =
      mode === "local" ? createGitHub(runner, { cwd: root, hostname: info.host ?? null }) : null;
    const skipped = {
      state: "skipped",
      why: `CI mode (${modeReason}): needs an admin gh login`,
    };
    const variables = github
      ? readRecoveryVariables({ github, repo: info.repo })
      : { monitoring: skipped, recovery: skipped };
    const remoteBranches = github ? readRepoBranches({ github, repo: info.repo }) : null;
    return ciRecoveryResults({
      base,
      head,
      defaultBranch,
      remoteBranches,
      variables,
      facts: recoveryFacts(reads),
    });
  } catch (err) {
    return [
      result(
        CI_RECOVERY_CHECKS[0][0],
        CI_RECOVERY_CHECKS[0][1],
        "fail",
        `Check crashed: ${firstLine(err?.message ?? err)}`,
        {
          details: ["This is a bug in doctor; the other checks still ran."],
        },
      ),
    ];
  }
}

/** The versioned-contract checks; a crash fails each of them, never a silent pass. */
function guardedContractFiles({ root }) {
  try {
    return contractFileResults({ root });
  } catch (err) {
    return CONTRACT_FILE_CHECKS.map(([id, title]) =>
      result(id, title, "fail", `Check crashed: ${firstLine(err?.message ?? err)}`, {
        details: ["This is a bug in doctor; the other checks still ran."],
      }),
    );
  }
}

function repoInfo(github, repoArg) {
  return github.repoInfo(repoArg);
}

const TITLES = Object.fromEntries(LOCAL_ONLY_CHECKS);

/** Run one check; an exception becomes a FAIL for that check, never a silent pass. */
export function guarded(id, run, title = TITLES[id] ?? id) {
  try {
    return run();
  } catch (err) {
    return result(id, title, "fail", `Check crashed: ${firstLine(err?.message ?? err)}`, {
      details: ["This is a bug in doctor; the other checks still ran."],
    });
  }
}

function localChecks({ runner, cwd, root, info, files, callers, snapshot, publishEnvironment }) {
  const github = createGitHub(runner, { cwd, hostname: info.host ?? null });
  const { repo, ownerType, defaultBranch } = info;
  const raw = [];
  const out = { push: (...items) => raw.push(...items) };

  if (snapshot) {
    // A tag that publishes its harness facts asks for each Stage's own
    // credential, in the harness checks.
    const perStageCredential = snapshot.readFile(HARNESSES_PATH) !== null;
    let requirements = null;
    out.push(
      guarded("secrets", () => {
        requirements = deriveRequirements(callers, (file) =>
          snapshot.readFile(`.github/workflows/${file}`),
        );
        return checkSecrets({ github, repo, ownerType, requirements, perStageCredential });
      }),
    );
    out.push(
      guarded("variables", () =>
        checkVariables({
          github,
          repo,
          ownerType,
          requirements: requirements ?? { variables: deriveVariables(callers) },
        }),
      ),
    );
  } else {
    out.push(
      ...skipAll(
        LOCAL_ONLY_CHECKS.slice(0, 1),
        "Needs the pinned tag's reusable workflows; fix the pins first.",
      ),
    );
    // Variables come from the Caller files alone.
    out.push(
      guarded("variables", () =>
        checkVariables({
          github,
          repo,
          ownerType,
          requirements: { variables: deriveVariables(callers) },
        }),
      ),
    );
  }

  const readReusable = snapshot ? (file) => snapshot.readFile(`.github/workflows/${file}`) : null;
  if (callers.length) {
    out.push(guarded("trigger-labels", () => checkLabels({ github, repo, callers, readReusable })));
  } else
    out.push(
      result(
        "trigger-labels",
        "Trigger labels exist",
        "skip",
        "No Caller to read Trigger labels from.",
      ),
    );

  let rulesets = null;
  let rulesetError = null;
  try {
    rulesets = loadRulesets(github, repo);
  } catch (err) {
    rulesetError = `Could not read rulesets: ${err.message}`;
  }
  if (rulesets) {
    out.push(guarded("ruleset-update", () => checkUpdateRule(rulesets, { defaultBranch })));
    out.push(guarded("ruleset-creation", () => checkCreationRule(rulesets)));
    out.push(guarded("ruleset-tags", () => checkTagRuleset(rulesets)));
  } else {
    out.push(...skipAll(LOCAL_ONLY_CHECKS.slice(3, 6), rulesetError));
  }
  out.push(guarded("release-tag-push", () => checkPersonalTagPush({ ownerType, files })));
  out.push(
    guarded("review-response-mode", () =>
      checkReviewResponseMode({ github, repo, ownerType, callers }),
    ),
  );
  out.push(...appChecks({ github, root, info, callers, snapshot, publishEnvironment }));
  return raw;
}

/** The Consumer's own GitHub App, and how CI starts without one. */
function appChecks({ github, root, info, callers, snapshot, publishEnvironment }) {
  const { repo, owner, ownerType } = info;
  const readReusable = snapshot ? (file) => snapshot.readFile(`.github/workflows/${file}`) : null;
  let settings = null;
  let jobs = [];
  const unread = unreadCallers(callers);
  const results = [
    guarded("github-app", () => {
      jobs = pushingJobs(callers, readReusable);
      settings = readAppSettings({ github, repo, ownerType, publishEnvironment });
      const tag = snapshot?.tag;
      return checkGitHubApp({ repo, settings, jobs, unread, tag });
    }),
  ];
  const appSet = Boolean(settings?.idSet && settings.keySet);
  if (appSet) {
    const installed = () => checkGitHubAppInstalled({ github, repo, owner, ownerType });
    results.push(guarded("github-app-installed", installed, "Your GitHub App is installed"));
  }
  // Not read: a half doctor cannot see may be set.
  const appUnknown = !settings || Boolean(settings.unknown);
  const ciWorkflow = () => checkCiWorkflow({ root, jobs, unread, appSet, appUnknown });
  results.push(guarded("ci-workflow", ciWorkflow));
  results.push(...noteClaudeApp({ github, owner, ownerType }));
  return results;
}

/** The harness checks, from the pinned tag's cli/harnesses.json. */
function harnessChecks({ runner, cwd, root, info, callers, snapshot }) {
  const skipEach = (reason) => skipAll(STAGE_CHECKS, reason);
  if (!snapshot) return skipEach("Needs the pinned tag's harness facts; fix the pins first.");
  const github = createGitHub(runner, { cwd, hostname: info.host ?? null });
  const { repo, ownerType, defaultBranch } = info;
  const { tag } = snapshot;
  let facts;
  try {
    facts = readHarnessFacts(snapshot);
  } catch (err) {
    const [[id, title], ...rest] = STAGE_CHECKS;
    const reason = `${tag}'s ${HARNESSES_PATH} could not be read: ${firstLine(err.message)}`;
    return [result(id, title, "fail", reason), ...skipAll(rest, reason)];
  }
  if (facts === null) {
    return [
      ...skipEach(`${tag} predates harness choice: it has no ${HARNESSES_PATH}.`),
      ...checkHarnessVariables({ github, repo, ownerType, tag }),
    ];
  }
  try {
    return checkStages({
      github,
      repo,
      ownerType,
      callers,
      facts,
      snapshot,
      root,
      defaultBranch,
    });
  } catch (err) {
    const crash = () => {
      throw err;
    };
    return STAGE_CHECKS.map(([id, title]) => guarded(id, crash, title));
  }
}

function finish({ mode, modeReason, repo, tag, results, refusal, strict }) {
  const final = strict
    ? results.map((r) => (r.status === "warn" ? { ...r, status: "fail", strict: true } : r))
    : results;
  const failed = refusal !== null || final.some((r) => r.status === "fail");
  return { mode, modeReason, repo, tag, results: final, refusal, exitCode: failed ? 1 : 0 };
}

const LABEL = { pass: "PASS", warn: "WARN", fail: "FAIL", skip: "SKIP" };

/** Plain-text report. Every line is sanitized for terminals and CI logs. */
export function formatReport(report, opts = {}) {
  return formatLines(report, opts).map(sanitizeLine).join("\n");
}

function formatLines(report, { version } = {}) {
  const lines = [];
  lines.push(`agent-kit doctor${version ? ` ${version}` : ""}`);
  lines.push(`  repository: ${report.repo ?? "(unknown)"}`);
  lines.push(`  pinned tag: ${report.tag ?? "(none)"}`);
  lines.push(`  mode:       ${report.mode}${report.modeReason ? ` (${report.modeReason})` : ""}`);
  lines.push("");
  if (report.refusal) {
    for (const r of report.results) lines.push(...formatResult(r));
    lines.push(`REFUSED  ${report.refusal}`);
    lines.push("");
    lines.push("Result: refused (exit 1).");
    return lines;
  }
  for (const r of report.results) lines.push(...formatResult(r));
  const count = (s) => report.results.filter((r) => r.status === s).length;
  const skipped = report.results.filter((r) => r.status === "skip");
  lines.push("");
  lines.push(
    `Result: ${count("fail")} failed, ${count("warn")} warning(s), ${skipped.length} skipped, ${count("pass")} passed (exit ${report.exitCode}).`,
  );
  if (skipped.length) {
    lines.push(
      `Skipped checks did not run and are not passes: ${skipped.map((r) => r.id).join(", ")}.`,
    );
  }
  if (report.results.some((r) => r.fix.length)) {
    lines.push(
      "Lines starting with $ are POSIX shell (bash, zsh) commands for you to run; doctor ran none of them.",
    );
  }
  return lines;
}

export function formatResult(r) {
  const out = [
    `${LABEL[r.status]}  ${r.title}: ${r.summary}${r.strict ? " (warning; failed by --strict)" : ""}`,
  ];
  for (const d of r.details) out.push(`      ${d}`);
  for (const f of r.fix) out.push(`      $ ${f}`);
  return out;
}

/** doctor --ci's pin and Kit-owned path checks, against an already-fetched tag. */
export function fileAndPinChecks({ runner, root, snap, factory = false }) {
  let pins;
  try {
    pins = checkPins(readWorkflows(root).files);
  } catch (err) {
    return [result("pins", "uses: pins agree", "fail", firstLine(err?.message ?? err))];
  }
  const results = [pins.result];
  if (pins.tag !== snap.tag) {
    results.push(
      result(
        "kit-owned-trees",
        "Kit-owned paths match the pinned tag",
        "fail",
        `The pins do not all name ${snap.tag}.`,
      ),
    );
    return results;
  }
  try {
    results.push(checkKitOwnedTrees({ runner, cwd: root, snapshot: snap }));
  } catch (err) {
    results.push(
      result("kit-owned-trees", "Kit-owned paths match the pinned tag", "fail", err.message),
    );
  }
  // `upgrade` asks for the Factory's file checks too, when the checkout has a Factory.
  if (factory) results.push(...guardedFactoryFiles({ root, tag: snap.tag }));
  results.push(...guardedContractFiles({ root }));
  return results;
}

/**
 * Print fileAndPinChecks results under a heading, for init and upgrade.
 * Returns true when one failed.
 */
export function printFileAndPinChecks(out, results) {
  out("Checks (as doctor --ci):");
  for (const r of results) for (const line of formatResult(r)) out(line);
  return results.some((r) => r.status === "fail");
}
