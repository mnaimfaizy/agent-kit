// The build Stage on the Orchestrate engine (spec #500, ADRs 0039 and 0040): one
// Chief of Staff per build Stage run, in a Launcher sandbox, reading a Snapshot the
// engine rewrites every pump and writing only an Outbox the engine checks.
//
//   1. limits, the plan and the Attempt's branch
//   2. the Snapshot is written, then the Chief of Staff is launched
//      (`/orchestrate --factory <snapshot dir>`; `ctx.launch`, no GitHub credential)
//   3. every pump (while the Chief of Staff runs, and once after it exits) the engine
//      reads each new Outbox entry, checks it (outbox/check.mjs) and acts on the ones
//      it accepts: a Delegation is a sibling sandbox the engine starts (`ctx.launch`),
//      a push is a bundle the engine reads as git objects, checks against the plan's
//      Allowed paths and pushes, the pull request gets `Closes #n` and the Rulings
//      block, a reply goes to a review thread. A refused entry comes back in the next
//      Snapshot with its reason and is never an Attempt. The pull request is written
//      through the Kit-owned runner (ADR 0050), whose refusal comes back the same way.
//      A failed `gh` call is tried again on every pump; any other refusal after a new push.
//   4. the Stage ends on the `result` entry:
//        done       a verified head: pushed, a pull request that closes the issue, green
//                   CI on that head, the re-gate passed (the engine re-reads it all), and no
//                   pull request write refused or held back is pending
//        questions  a Decision Request tagged with the Claim; the sweep releases the
//                   Claim `question`, which is not an Attempt
//        failed, or no result at all    a build-failed note: one failed Attempt
//
// Every effect goes through `host`, so a test drives the whole Stage over fakes
// (scripts/factory-build-factory.test.mjs). Nothing here holds a token.

import { join } from "node:path";

import { checkPlanHeader } from "../checks/plan-header.mjs";
import { credentialRefusal } from "../checks/refusal.mjs";
import { stageHarness } from "../run/secrets.mjs";
import { checkOutbox } from "../outbox/check.mjs";
import { renderBuildFailure, renderBuildQuestions } from "./notes.mjs";
import { factoryPullRequestText } from "./pull-request.mjs";
import { buildSnapshot } from "../snapshot/write.mjs";
import { PullRequestRefusal } from "../../pull-request/runner.mjs";

export const BUILD_PUMP_MS = 15_000;
/** A refusal stays in the Snapshot for this many sweeps, so a Chief of Staff that reads between two writes still sees it. */
export const REFUSAL_SWEEPS = 5;
/** How long the engine lets the Chief of Staff exit on its own once it has ended the Stage. */
export const EXIT_GRACE_MS = 30_000;

export { attemptOfBranch, isAnyAttemptBranch, isAttemptBranch } from "./attempt-branch.mjs";
export const buildBranchOf = (issue, attempt) => `factory/${issue}/attempt-${attempt}`;

const FACTORY_BRIEF = (snapshotDir, outboxDir) =>
  [
    `/orchestrate --factory ${snapshotDir}`,
    "",
    `Your Outbox is ${outboxDir}. Write one JSON file per entry, named <sequence>-<kind>.json.`,
    "",
  ].join("\n");

const sleepOf = (ctx) =>
  ctx.sleep ??
  ((ms, signal) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    }));

/**
 * @param {{
 *   commands: { limits: Function, release: Function },
 *   makeHost: (ctx: object) => object,
 *   step: Function,
 *   pumpMs?: number,
 * }} deps `step(command, ctx, args)` runs one bundle command: `{ code, outputs, lines }`
 */
export function createFactoryBuild({ commands, makeHost, step, pumpMs = BUILD_PUMP_MS }) {
  return async function build(ctx) {
    const host = makeHost(ctx);
    const sleep = sleepOf(ctx);
    const issueNumber = ctx.issue;
    const branch = buildBranchOf(issueNumber, ctx.attempt);
    const dir = ctx.runDir(ctx.claim);
    const snapshotDir = join(dir, "snapshot");
    const outboxDir = join(dir, "outbox");
    const delegationsDir = join(dir, "delegations");
    for (const d of [snapshotDir, outboxDir, delegationsDir]) host.fs.mkdir(d);

    const harness = stageHarness(ctx.env, "build");
    const usagePath = join(dir, "usage.json");
    // `launcher` is what the release's reason line is told: `null` when the Launcher never ran,
    // its exit code when it ran and gave one, and nothing when the engine cannot say.
    const release = (code, launcher, refused = "") =>
      step(commands.release, ctx, [
        "--issue",
        String(issueNumber),
        "--claim",
        ctx.claim,
        "--attempt",
        String(ctx.attempt),
        "--stage",
        "build",
        ...(launcher === undefined
          ? []
          : ["--launcher-code", launcher === null ? "none" : String(launcher)]),
        "--exit-code",
        String(code),
        ...(host.fs.read(usagePath) !== null ? ["--usage", usagePath] : []),
        ...(refused ? ["--refused", refused] : []),
      ]);
    const failed = (reasons, code = 1, launcher = undefined) => {
      host.postComment(renderBuildFailure({ claim: ctx.claim, attempt: ctx.attempt, reasons }));
      release(code, launcher);
      return { outcome: "failed", code };
    };

    const limits = step(commands.limits, ctx, ["--stage", "build", "--harness", harness]);
    if (limits.code !== 0) return { outcome: "failed", code: limits.code };
    // A model key the engine does not hold: refused before the Launcher (#687). The build Stage has
    // no check, so the release comment carries it, and the sweep pauses the task: no failure note.
    const refused = credentialRefusal(ctx.env, harness);
    if (refused) {
      ctx.log?.(`#${issueNumber} build: ${refused}: refused before the Launcher started`);
      release(1, null, refused);
      return { outcome: "failed", code: 1 };
    }

    const plan = host.readPlan();
    const checkedPlan = plan ? checkPlanHeader(plan.header, { trusted: true }) : { ok: false };
    if (!plan || !checkedPlan.ok)
      return failed(["the issue has no valid plan of the engine's"], 1, null);
    const allowedPaths = plan.header.allowed_paths;
    const base = host.base();
    const issue = host.readIssue();
    const findings = host.findings();

    const state = {
      sweep: 0,
      seen: new Set(),
      refusals: [],
      rulings: [],
      delegations: new Map(),
      pushedHead: null,
      written: false,
      // The pull request write refused or held back, until one holds: `{ from, record, passing, head }`.
      unwritten: null,
      result: null,
      regate: "",
    };
    const live = () => [...state.delegations.values()];
    // The Run Record's view of this run: each Delegation (its id and Launcher exit code)
    // is the build run's child, whatever ends the Stage.
    const trace = ctx.trace ?? {};
    trace.delegations = [];

    const readPull = () => {
      const pull = host.pull(branch);
      return pull
        ? { ...pull, closes: new RegExp(`^Closes #${issueNumber}$`, "m").test(pull.body ?? "") }
        : null;
    };

    const writeSnapshot = () => {
      state.sweep += 1;
      const pull = readPull();
      const files = buildSnapshot({
        sweep: { number: state.sweep, at: new Date(ctx.now?.() ?? Date.now()).toISOString() },
        task: {
          repo: ctx.repo,
          issue: issueNumber,
          stage: "build",
          attempt: ctx.attempt,
          claim: ctx.claim,
          branch,
          baseSha: base.sha,
        },
        issue,
        plan,
        pull,
        threads: pull ? host.threads(pull.number) : [],
        findings,
        rulings: state.rulings,
        delegations: live().map((d) => ({ id: d.id, state: d.state, report: d.report })),
        refusals: state.refusals.filter((r) => r.sweep > state.sweep - REFUSAL_SWEEPS).slice(-20),
        progress: {
          pushed: state.pushedHead !== null,
          resulted: state.result !== null,
          regate: state.regate,
        },
      });
      host.fs.writeFiles(snapshotDir, files);
      return pull;
    };

    const startDelegation = (id, brief) => {
      const d = join(delegationsDir, id);
      host.fs.mkdir(d);
      host.fs.writeFiles(d, { "brief.md": brief });
      const controller = new AbortController();
      ctx.signal.addEventListener("abort", () => controller.abort(), { once: true });
      const entry = { id, state: "running", report: "", controller, inbox: 0 };
      const traced = { id, code: null };
      trace.delegations.push(traced);
      entry.done = Promise.resolve()
        .then(() =>
          ctx.launch({
            stage: "implement",
            harness,
            model: ctx.env.AGENT_KIT_BUILD_MODEL || ctx.env.AGENT_KIT_MODEL || undefined,
            effort: ctx.env.AGENT_KIT_BUILD_EFFORT || ctx.env.AGENT_KIT_EFFORT || undefined,
            briefPath: join(d, "brief.md"),
            resultPath: join(d, "result.json"),
            bundlePath: join(d, "work.bundle"),
            transcriptPath: join(d, "session.log"),
            errorLogPath: join(d, "cli.log"),
            usagePath: join(d, "usage.json"),
            limitFlags: {},
            signal: controller.signal,
          }),
        )
        .then(
          (code) => {
            traced.code = code;
            if (entry.state === "cancelled") return;
            entry.state = code === 0 ? "done" : "failed";
            entry.report = host.fs.read(join(d, "result.json")) ?? `exit ${code}`;
            if (host.fs.read(join(d, "work.bundle")) !== null) {
              host.fs.copy(
                join(d, "work.bundle"),
                join(snapshotDir, "delegations", `${id}.bundle`),
              );
            }
          },
          () => {
            if (entry.state !== "cancelled") entry.state = "failed";
          },
        );
      state.delegations.set(id, entry);
    };

    // Opens the pull request or rewrites it. `from` is the Outbox entry that asked for it.
    const syncPullBody = ({ title, body }, from) => {
      const text = factoryPullRequestText({
        issue: issueNumber,
        result: { title, body },
        rulings: state.rulings,
        head: state.pushedHead ?? undefined,
      });
      state.pullText = { title, body };
      // The body on GitHub may lack a Ruling while a write is held back, so no head verifies until
      // one holds. A retry that fails the same way keeps its entry's record; a new entry gets its own.
      const hold = (why, passing) => {
        const when = passing ? "on its next pump" : "after a new push or `pr` entry";
        const reason = `${why}; the engine tries again ${when}`;
        const listed = state.unwritten?.from === from ? state.unwritten.record : null;
        const record = listed?.reason === reason ? listed : refuse(from, reason);
        record.sweep = state.sweep;
        state.unwritten = { from, record, passing, head: state.pushedHead };
      };
      // A rewrite waits for its pull request: closed or retargeted, the runner would open another.
      if (state.written && readPull()?.base !== base.branch) {
        return hold("the pull request is closed or has another base", true);
      }
      try {
        host.writePull({
          branch,
          base: base.branch,
          baseSha: base.sha,
          head: state.pushedHead,
          ...text,
        });
        state.unwritten = null;
        state.written = true;
      } catch (error) {
        if (!(error instanceof PullRequestRefusal)) throw error;
        // Only a failed `gh` call can clear with nothing changed.
        hold(error.message, error.message.startsWith("gh "));
      }
    };

    const retryPullWrite = () => {
      const pending = state.unwritten;
      if (!pending) return;
      // One record, listed for as long as the write is pending.
      pending.record.sweep = state.sweep;
      if (!pending.passing && pending.head === state.pushedHead) return;
      syncPullBody(state.pullText, pending.from);
    };

    const refuse = ({ index, kind, file }, reason) => {
      const record = { index, kind, reason, sweep: state.sweep, file };
      state.refusals.push(record);
      ctx.log?.(`#${issueNumber} outbox ${file} refused: ${reason}`);
      return record;
    };

    /** Reads each new Outbox entry, checks it and acts on what it accepts. */
    const pump = () => {
      const names = host.fs
        .list(outboxDir)
        .filter((n) => n.endsWith(".json") && !state.seen.has(n));
      const entries = [];
      const origin = [];
      for (const name of names.sort()) {
        state.seen.add(name);
        let parsed;
        try {
          parsed = JSON.parse(host.fs.read(join(outboxDir, name)) ?? "");
        } catch {
          parsed = { kind: "unreadable" };
        }
        entries.push(parsed);
        origin.push(name);
      }
      if (entries.length === 0) return retryPullWrite();
      const pull = readPull();
      const bundlePaths = {};
      for (const e of entries) {
        if (e?.kind === "push" && typeof e.bundle === "string" && !(e.bundle in bundlePaths)) {
          bundlePaths[e.bundle] = host.bundlePaths(join(outboxDir, e.bundle), base.sha);
        }
      }
      const { accepted, refused } = checkOutbox(entries, {
        issue: issueNumber,
        repo: ctx.repo,
        branch,
        baseSha: base.sha,
        allowedPaths,
        pull,
        pushedHead: state.pushedHead,
        delegations: live().map((d) => ({ id: d.id, state: d.state })),
        threads: pull ? host.threads(pull.number).map((t) => t.id) : [],
        rulings: state.rulings.map((r) => r.id),
        bundlePaths,
        resulted: state.result !== null,
      });
      for (const r of refused) {
        refuse({ index: r.index, kind: r.kind, file: origin[r.index] }, r.reason);
      }
      let ruled = null;
      let prText = null;
      let ending = null;
      for (const { entry, index } of accepted) {
        switch (entry.kind) {
          case "delegate":
            startDelegation(entry.id, entry.brief);
            break;
          case "message": {
            const d = state.delegations.get(entry.to);
            d.inbox += 1;
            host.fs.writeFiles(join(delegationsDir, entry.to, "inbox"), {
              [`${d.inbox}.md`]: entry.text,
            });
            break;
          }
          case "cancel": {
            const d = state.delegations.get(entry.id);
            d.state = "cancelled";
            d.controller.abort();
            break;
          }
          case "push": {
            if (
              host.push({
                bundle: join(outboxDir, entry.bundle),
                base: base.sha,
                head: entry.head,
                branch,
                allowedPaths,
              })
            ) {
              state.pushedHead = entry.head;
            } else {
              refuse(
                { index, kind: "push", file: origin[index] },
                "the bundle failed its checks at push time, or git refused it",
              );
            }
            break;
          }
          case "pr":
            prText = {
              text: { title: entry.title, body: entry.body },
              from: { index, kind: "pr", file: origin[index] },
            };
            break;
          case "reply": {
            const p = readPull();
            if (p) host.reply({ pull: p.number, thread: entry.thread, text: entry.text });
            break;
          }
          case "ruling":
            state.rulings.push({
              id: entry.id,
              question: entry.question,
              options: entry.options,
              choice: entry.choice,
              reason: entry.reason,
              evidence: entry.evidence,
            });
            ruled = { index, kind: "ruling", file: origin[index] };
            break;
          case "result":
            ending = { entry, from: { index, kind: "result", file: origin[index] } };
            break;
        }
      }
      // The pull request: opened by a `pr` entry, and rewritten (title, and the body with
      // Closes #n and the Rulings block) on a later one or a Ruling.
      if (prText && state.pushedHead !== null) syncPullBody(prText.text, prText.from);
      else if (ruled && state.pullText) syncPullBody(state.pullText, ruled);
      else retryPullWrite();
      // Judged after this pump's writes: a `done` while one is pending comes back like any other.
      if (ending?.entry.result === "done" && state.unwritten) {
        refuse(ending.from, "done waits: a pull request write is pending; write it again after");
      } else if (ending) {
        state.result = ending.entry;
        state.regate = ending.entry.regate === "passed" ? "passed" : state.regate;
      }
    };

    // ── run the Chief of Staff ────────────────────────────────────────────────────
    writeSnapshot();
    host.fs.writeFiles(dir, { "chief-brief.md": FACTORY_BRIEF(snapshotDir, outboxDir) });
    const chiefCtl = new AbortController();
    ctx.signal.addEventListener("abort", () => chiefCtl.abort(), { once: true });
    let exited = false;
    let exitCode = 1;
    // Whether the Launcher gave a code: a launch that threw gave none, so no reason is told.
    let launcherGave = false;
    const chief = Promise.resolve()
      .then(() =>
        ctx.launch({
          stage: "build",
          factory: true,
          harness,
          model: ctx.env.AGENT_KIT_BUILD_MODEL || ctx.env.AGENT_KIT_MODEL || undefined,
          effort: ctx.env.AGENT_KIT_BUILD_EFFORT || ctx.env.AGENT_KIT_EFFORT || undefined,
          briefPath: join(dir, "chief-brief.md"),
          snapshotDir,
          outboxDir,
          transcriptPath: join(dir, "session.log"),
          errorLogPath: join(dir, "cli.log"),
          usagePath,
          limitFlags: limitFlagsOf(limits.outputs.flags),
          signal: chiefCtl.signal,
        }),
      )
      .then(
        (code) => {
          exitCode = code;
          launcherGave = true;
        },
        () => {
          exitCode = 1;
        },
      )
      .finally(() => {
        exited = true;
      });

    while (!exited && !ctx.signal.aborted && state.result === null) {
      const tick = new AbortController();
      await Promise.race([chief.then(() => tick.abort()), sleep(pumpMs, tick.signal)]);
      tick.abort();
      if (ctx.signal.aborted) break;
      pump();
      writeSnapshot();
    }
    if (state.result !== null && !exited) {
      // The Stage has its result: the Chief of Staff gets a short grace, then is stopped.
      const grace = new AbortController();
      await Promise.race([chief, sleep(ctx.graceMs ?? EXIT_GRACE_MS, grace.signal)]);
      grace.abort();
      chiefCtl.abort();
    }
    await chief;
    // The Launcher's own exit, as the Run Record reads it: a fired limit (3) stays; a Chief of
    // Staff stopped after it had ended the Stage did not fail.
    if (!ctx.signal.aborted)
      trace.launcherCode = exitCode === 3 ? 3 : state.result !== null ? 0 : exitCode;
    if (!ctx.signal.aborted) pump();
    // Every Delegation is a sibling sandbox: torn down with the Stage that started it.
    for (const d of live()) if (d.state === "running") d.controller.abort();
    await Promise.allSettled(live().map((d) => d.done));
    if (ctx.signal.aborted) return { outcome: "cancelled" };

    // ── the ending ────────────────────────────────────────────────────────────────
    const result = state.result;
    if (result?.result === "questions") {
      host.postComment(
        renderBuildQuestions({
          claim: ctx.claim,
          attempt: ctx.attempt,
          plan: plan.n,
          questions: result.questions,
        }),
      );
      release(0);
      return { outcome: "questions" };
    }
    if (result?.result === "done") {
      // The engine re-reads GitHub itself: a verified head, or one failed Attempt.
      const pull = readPull();
      const verified =
        pull !== null &&
        pull.state === "OPEN" &&
        pull.head === result.head &&
        pull.head === state.pushedHead &&
        pull.closes &&
        !state.unwritten &&
        pull.ci === "SUCCESS" &&
        state.regate === "passed";
      if (verified) {
        release(0);
        trace.head = pull.head;
        return { outcome: "done", head: pull.head };
      }
      return failed(["the head the Chief of Staff named is not a verified head on GitHub"]);
    }
    if (result?.result === "failed")
      return failed(["the Chief of Staff ended the Stage as failed"]);
    return failed(
      [
        exitCode === 0
          ? "the Chief of Staff ended without a result"
          : "the Chief of Staff's sandbox failed",
      ],
      exitCode === 0 ? 1 : exitCode,
      launcherGave ? exitCode : undefined,
    );
  };
}

/** `--max-turns 5 --max-tokens 9` as the Launcher's `limitFlags` record. */
export function limitFlagsOf(text) {
  const words = String(text ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const flags = {};
  for (let i = 0; i + 1 < words.length; i += 2) {
    if (words[i].startsWith("--")) flags[words[i].slice(2)] = words[i + 1];
  }
  return flags;
}
