// `agent-kit init --factory [--engine workflow|orchestrate]` (ADR 0043): the
// Factory blueprint as a reviewable diff. It writes only local files: the
// blueprint Callers (Workflow engine), the factory config with Phase 1's
// values, the risk rules, `CODEOWNERS` lines for the Guarded paths, a ruleset
// JSON, and the Kit-owned paths (the bundle `.github/agent-factory/` among
// them, on both engines: the Orchestrate engine reads its prompt files). The GitHub side is `factory setup`; no
// command sets the Kill switch, which is the last step printed.
//
// Plan first, then write, as `init` does: every file is read and every
// refusal checked before anything on disk changes.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { command } from "../../checks/result.mjs";
import { DEFAULT_KIT_REPO } from "../../callers.mjs";
import { fileAndPinChecks, printFileAndPinChecks } from "../../doctor.mjs";
import { firstLine } from "../../exec.mjs";
import { PreManifestTagError, serverFromEnv } from "../../kit-tag.mjs";
import {
  applyPlan,
  checkLocalPath,
  listed,
  lstatOrNull,
  Refusal,
  reportRefusal,
  stageFileModes,
} from "../../local-writes.mjs";
import { patPermissionsSummary } from "../setup/command.mjs";
import {
  FACTORY_THREAT_PACK,
  fillInLine,
  keptLine,
  noStartersNote,
  SECURITY_CALLER_EXAMPLE,
  THREAT_MODEL,
  threatPackPathsFromCaller,
} from "../security/threat-pack.mjs";
import { caseCollisions } from "../../safe-paths.mjs";
import { isReleaseTag } from "../../tags.mjs";
import {
  addCodeowners,
  BlueprintError,
  CALLERS_DIR,
  callerNames,
  checkRiskRules,
  CONFIG_EXAMPLE,
  CONFIG_PATH,
  parseCiChecks,
  parseOwners,
  pinCaller,
  renderConfig,
  renderRuleset,
  RISK_RULES_EXAMPLE,
  RISK_RULES_PATH,
  RULESET_PATH,
} from "./blueprint.mjs";

export const ENGINES = ["workflow", "orchestrate"];
const CODEOWNERS_FILES = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"];

/** The answers `init --factory` asks for, as flags name them. */
export const FACTORY_QUESTIONS = [
  { key: "tag", flag: "--tag <vX>", ask: "Agent-kit tag to adopt (for example v1.0.0)" },
  {
    key: "codeowners",
    flag: "--codeowners <@login,...>",
    ask: "CODEOWNERS: who approves changes to the Guarded paths (@login or @org/team)",
  },
  {
    key: "ciChecks",
    flag: "--ci-checks <name,...>",
    ask: "Your CI's check names, which the ruleset requires (comma-separated)",
  },
];

/** Check and normalise one answer. Returns { value } or { error }. */
export function parseFactoryAnswer(key, raw) {
  const s = String(raw ?? "");
  if (key === "tag") {
    return isReleaseTag(s)
      ? { value: s }
      : {
          error: `--tag must be a Release-line tag (vX.Y.Z or vX.Y.Z-stage.N), got ${JSON.stringify(s)}`,
        };
  }
  if (key === "codeowners") return parseOwners(s);
  if (key === "ciChecks") return parseCiChecks(s);
  throw new Error(`unknown answer ${key}`);
}

async function collect({ flags, prompt, yes }) {
  const interactive = Boolean(prompt) && !yes;
  const answers = {};
  const missing = [];
  for (const q of FACTORY_QUESTIONS) {
    let raw = flags[q.key];
    if (raw === undefined && interactive) {
      raw = await prompt(`${q.ask}: `);
      if (raw === "") return { error: `${q.ask} is required (${q.flag}).` };
    }
    if (raw === undefined || raw === "") {
      missing.push(q.flag);
      continue;
    }
    const parsed = parseFactoryAnswer(q.key, raw);
    if (parsed.error) return { error: parsed.error };
    answers[q.key] = parsed.value;
  }
  return missing.length ? { missing } : { answers };
}

/**
 * Everything `init --factory` would write, or a Refusal. Touches nothing on disk.
 * @param {{ runner: any, root: string, snap: any, answers: any, engine: string, force: boolean, planKitOwned: Function, skillsFor?: string[] }} opts
 */
export function planFactoryInit({
  runner,
  root,
  snap,
  answers,
  engine,
  force,
  planKitOwned,
  skillsFor,
}) {
  const { tag } = snap;
  const text = (path) => {
    const t = snap.readFile(path);
    if (t === null) throw new Refusal(`${tag} has no ${path}.`);
    if (/[\r\ufffd\u0085]|[\p{Cc}\p{Zl}\p{Zp}]/u.test(t.replace(/[\n\t]/g, ""))) {
      throw new Refusal(`${path} at ${tag} is not plain UTF-8 text with LF line endings.`);
    }
    return t;
  };
  const writes = [];
  const conflicts = [];
  const overwrites = [];
  const fileTarget = (rel, what) => {
    checkLocalPath(root, rel);
    const st = lstatOrNull(join(root, rel));
    if (st && !st.isFile()) {
      throw new Refusal(`${rel} exists and is not a file, so init cannot write the ${what} there.`);
    }
    if (st) {
      conflicts.push(`${rel} (${what})`);
      overwrites.push(rel);
    }
  };
  const add = (path, what, content) => {
    fileTarget(path, what);
    writes.push({ path, bytes: Buffer.from(content, "utf8") });
  };

  try {
    // Both engines get every Kit-owned path, the bundle folder included: the Orchestrate engine
    // runs the sweep from the CLI, but it reads `planner-header-prompt.md` (and the other files
    // of `.github/agent-factory/`) from the default branch's remote head, so a Consumer cannot plan
    // without them once they are merged. `upgrade` replaces the same folder whole.
    const kit = planKitOwned({ runner, root, snap, force, skillsFor });
    conflicts.push(...kit.conflicts);
    writes.push(...kit.writes);

    if (engine === "workflow") {
      const names = callerNames(snap.listFiles(CALLERS_DIR).map((f) => f.path));
      if (!names.length) throw new Refusal(`${tag} ships no Factory Callers in ${CALLERS_DIR}.`);
      for (const name of names) {
        add(`.github/workflows/${name}`, "Caller", pinCaller(text(`${CALLERS_DIR}${name}`), tag));
      }
    }
    const mention = answers.codeowners.filter((o) => !o.includes("/"));
    add(CONFIG_PATH, "factory config", renderConfig(text(CONFIG_EXAMPLE), { notify: mention }));
    add(RISK_RULES_PATH, "risk rules", checkRiskRules(text(RISK_RULES_EXAMPLE)));
    add(RULESET_PATH, "ruleset", renderRuleset(answers));

    // The Threat pack the security Stage reads from the default branch (#804). It is the
    // Consumer's data (the ledger may hold findings): an existing file is kept, even with --force.
    const kept = [];
    const notes = [];
    if (engine === "workflow") {
      const caller = snap.readFile(SECURITY_CALLER_EXAMPLE);
      const named = caller === null ? null : threatPackPathsFromCaller(caller);
      if (
        named &&
        (named.threatModel !== THREAT_MODEL || named.findingsLedger !== FACTORY_THREAT_PACK[1].path)
      ) {
        throw new Refusal(
          `${tag}'s ${SECURITY_CALLER_EXAMPLE} names ${named.threatModel} and ${named.findingsLedger}, ` +
            `but this agent-kit writes the Threat pack at ${FACTORY_THREAT_PACK.map((f) => f.path).join(" and ")}. ` +
            "Use the agent-kit release that matches that tag.",
        );
      }
    }
    const starters = FACTORY_THREAT_PACK.map((f) => ({ ...f, text: snap.readFile(f.example) }));
    if (starters.some((f) => f.text === null)) {
      notes.push(
        noStartersNote(
          tag,
          starters.map((f) => f.path),
        ),
      );
    } else {
      for (const f of starters) {
        checkLocalPath(root, f.path);
        const existing = lstatOrNull(join(root, f.path));
        if (existing && !existing.isFile()) {
          throw new Refusal(
            `${f.path} exists and is not a file, so init cannot write the Threat pack there.`,
          );
        }
        if (existing) kept.push(f.path);
        else writes.push({ path: f.path, bytes: Buffer.from(text(f.example), "utf8") });
      }
    }

    const codeowners = CODEOWNERS_FILES.find((p) => lstatOrNull(join(root, p)) !== null);
    const target = codeowners ?? CODEOWNERS_FILES[0];
    checkLocalPath(root, target);
    const st = lstatOrNull(join(root, target));
    if (st && !st.isFile()) throw new Refusal(`${target} exists and is not a file.`);
    const current = st ? readFileSync(join(root, target), "utf8") : "";
    const next = addCodeowners(current, answers.codeowners);
    const rewrites = next === null ? [] : [{ path: target, bytes: Buffer.from(next, "utf8") }];

    if (kept.length) notes.push(keptLine(kept));
    if (conflicts.length && !force) {
      throw new Refusal(
        `${conflicts.length} path(s) init --factory would write already exist, and init does not overwrite them ` +
          "(they are yours after the first copy). Move to another tag with " +
          `\`npx @mnaimfaizy/agent-kit upgrade --tag ${tag}\`, or run init --factory again with --force.`,
        listed(conflicts),
      );
    }
    const clash = caseCollisions(writes.map((w) => w.path));
    if (clash.length)
      throw new Refusal(`Two files differ only in case: ${clash[0].join(" and ")}.`);
    return {
      deletes: kit.deletes,
      writes,
      rewrites,
      conflicts,
      kept,
      notes,
      unchanged: kit.unchanged,
      links: kit.links ?? [],
      unlinks: kit.unlinks ?? [],
      skillsFor: kit.skillsFor ?? [],
    };
  } catch (e) {
    if (e instanceof BlueprintError) throw new Refusal(e.message);
    throw e;
  }
}

/** The steps init leaves, as POSIX-shell commands built with `command()`. */
export function factorySteps({ engine, tag, kitRepo, serverUrl }) {
  const docs = `${serverUrl}/${kitRepo}/blob/${tag}/docs/factory`;
  const orchestrate = engine === "orchestrate";
  const steps = [
    `1. Review \`git status\` and \`git diff\`, then commit and push these files to the default branch (through a pull request if it is protected).`,
    `2. The GitHub side (${orchestrate ? "labels, the control issue, the ruleset" : "labels, the control issue, the App, the ruleset"}), with an admin \`gh\` login, in a terminal:`,
    `  $ ${command("npx", "@mnaimfaizy/agent-kit", "factory", "setup", "--engine", engine)}`,
    `3. Read ${docs}/setup.md, then the Rollout phases.`,
  ];
  if (orchestrate) {
    steps.push(
      `4. The Orchestrate engine runs from your machine with a fine-grained PAT for this one repository: ${patPermissionsSummary()} (the security audit files its draft advisory with the advisories permission). \`factory setup\` prints the steps. Give it to the engine as AGENT_KIT_GITHUB_TOKEN (a value or an op:// reference), never \`gh auth token\`.`,
      `5. Run it unattended from the host recipe (Linux, systemd, the proven one; Windows and macOS are unproven): ${docs}/host.md`,
    );
  }
  steps.push(
    `Last, only when you have reviewed and pushed ${orchestrate ? "these files" : "the Callers"}, turn the Factory on (the Kill switch; no agent-kit command ever sets it):`,
    `  $ ${command("gh", "variable", "set", "AGENT_KIT_FACTORY_ENABLED", "--body", "true")}`,
  );
  return steps;
}

/**
 * @param {{
 *   cwd: string, runner: any, flags: Record<string, string | undefined>, engine?: string,
 *   force?: boolean, yes?: boolean, prompt?: Function | null, confirm?: Function | null,
 *   out: Function, err: Function, openTag: Function, env?: NodeJS.ProcessEnv, planKitOwned: Function, skillsFor?: string[],
 * }} opts
 * @returns {Promise<number>} exit code
 */
export async function runFactoryInit({
  cwd,
  runner,
  flags,
  engine = "workflow",
  force = false,
  yes = false,
  prompt = null,
  confirm = null,
  out,
  err,
  openTag,
  env = process.env,
  planKitOwned,
  skillsFor,
}) {
  const refuse = (e) => reportRefusal(out, e);
  if (!ENGINES.includes(engine)) {
    err(`--engine takes workflow or orchestrate, got ${JSON.stringify(engine)}`);
    return 2;
  }
  const collected = await collect({ flags, prompt, yes });
  if (collected.error) {
    err(collected.error);
    return 2;
  }
  if (collected.missing) {
    const why = prompt && yes ? "--yes asks nothing" : "there is no terminal to ask on";
    const needed = [...collected.missing, ...(prompt || yes ? [] : ["--yes"])];
    err(`agent-kit init --factory: ${why}, so pass ${needed.join(" and ")}.`);
    return 2;
  }
  if (!prompt && !yes) {
    err("agent-kit init --factory: there is no terminal to confirm on, so pass --yes.");
    return 2;
  }
  const { answers } = collected;
  const top = runner("git", ["-C", cwd, "rev-parse", "--show-toplevel"]);
  if (top.status !== 0) return refuse(new Refusal(`${cwd} is not a git repository.`));
  const root = top.stdout.trim();
  const serverUrl = serverFromEnv(env);
  out(
    `Adopting the Factory (${engine} engine) from ${DEFAULT_KIT_REPO}@${answers.tag} in ${root}.`,
  );

  let snap;
  try {
    snap = openTag({
      runner,
      repo: DEFAULT_KIT_REPO,
      tag: answers.tag,
      serverUrl,
      forDeletion: true,
    });
  } catch (e) {
    if (e instanceof PreManifestTagError) return refuse(e);
    return refuse(new Refusal(firstLine(e?.message ?? e)));
  }
  try {
    let plan;
    try {
      plan = planFactoryInit({
        runner,
        root,
        snap,
        answers,
        engine,
        force,
        planKitOwned,
        skillsFor,
      });
    } catch (e) {
      if (e instanceof Refusal) return refuse(e);
      return refuse(new Refusal(firstLine(e?.message ?? e)));
    }
    out("");
    out(`Write (from ${answers.tag}):`);
    const kitPaths = snap.kitOwnedPaths.filter(
      (p) => !plan.unchanged.includes(p) && plan.writes.some((w) => w.path.startsWith(p)),
    );
    for (const p of kitPaths) {
      const n = plan.writes.filter((w) => w.path.startsWith(p)).length;
      out(`  ${p} (${n} file${n === 1 ? "" : "s"})`);
    }
    for (const w of plan.writes.filter(
      (x) => !snap.kitOwnedPaths.some((p) => x.path.startsWith(p)),
    )) {
      out(`  ${w.path}`);
    }
    for (const w of plan.rewrites) out(`  ${w.path} (Guarded-path lines added)`);
    for (const l of plan.links) out(`  ${l.path} -> ${l.target} (skill link)`);
    for (const l of plan.unlinks) out(`  ${l} (skill link removed)`);
    out(
      `Portable skills for: ${plan.skillsFor.length ? plan.skillsFor.join(", ") : "(none)"} (--skills-for to change).`,
    );
    if (plan.conflicts.length) {
      out(`--force: overwriting ${plan.conflicts.length} existing path(s):`);
      for (const c of listed(plan.conflicts)) out(`  ${c}`);
    }
    out("");
    if (!yes && !(confirm && (await confirm("Go ahead? [y/N] ")))) {
      out("Stopped. Nothing was changed.");
      return 1;
    }
    try {
      applyPlan(root, plan);
    } catch (e) {
      if (e instanceof Refusal) return refuse(e);
      out(`FAILED  init stopped part-way: ${firstLine(e?.message ?? e)}`);
      out("      See `git status`; remove what was written and run init --factory again.");
      return 1;
    }
    out(`Wrote ${plan.writes.length + plan.rewrites.length} file(s).`);
    const note = stageFileModes({ runner, root, writes: plan.writes });
    if (note) out(note);
    for (const n of plan.notes) out(n);
    if (plan.writes.some((w) => w.path === THREAT_MODEL)) {
      out("");
      out(fillInLine(THREAT_MODEL));
    }
    out("");
    const failed =
      engine === "workflow"
        ? printFileAndPinChecks(out, fileAndPinChecks({ runner, root, snap }))
        : false;
    out("");
    out(
      "Still to do (init changed nothing on GitHub). Lines starting with $ are POSIX shell commands for you to run:",
    );
    for (const line of factorySteps({
      engine,
      tag: answers.tag,
      kitRepo: DEFAULT_KIT_REPO,
      serverUrl,
    })) {
      out(line);
    }
    out("");
    out(failed ? "Result: a check failed (exit 1)." : "Result: done.");
    return failed ? 1 : 0;
  } finally {
    snap.cleanup();
  }
}
