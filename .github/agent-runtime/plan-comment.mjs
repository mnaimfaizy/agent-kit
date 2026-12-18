#!/usr/bin/env node
/**
 * Trusted writes of the issue-triggered plan Stage. The result is the agent's
 * text: data, published with no mention that can ping anyone and no HTML
 * comment that could pose as a marker. Nothing of it reaches the log. One
 * summary stays current: ./plan-evaluate.mjs, built from the CLI's own modules,
 * decides eligibility and labels.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { planRuntime } from "./plan-evaluate.mjs";

/** The most a published plan holds. Past any of these, nothing is published. */
export const CAPS = Object.freeze({
  bytes: 256 * 1024,
  characters: 60_000,
  lines: 2000,
  /** The whole comment, which GitHub caps at 65536 characters. */
  comment: 65_536,
});

/** Why nothing is published, in the kit's own words: never the agent's. */
export class Unpublishable extends Error {}

const HEADING = /^## Agent plan(?:: (questions))?[ \t]*$/;
const QUESTIONS_MARKER = "<!-- agent-kit-plan-questions -->";
/** Any control character but a tab, a line feed and a carriage return. */
const CONTROL = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/;

/**
 * The plan `data` holds, from its heading on, with plain line ends. The shape is
 * the one cli/src/stage/plan.mjs `invalid` holds, and the caps are this step's.
 * @param {Buffer} data
 * @returns {string}
 */
export function parsePlan(data) {
  if (data.length > CAPS.bytes) {
    throw new Unpublishable(`the result is over the size cap of ${CAPS.bytes / 1024} KiB`);
  }
  const bad = (what) => {
    throw new Unpublishable(`the result is not a plan: ${what}`);
  };
  let text;
  try {
    // A leading byte order mark is dropped by the decoder.
    text = new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    bad("it is not UTF-8");
  }
  if (CONTROL.test(text)) bad("it holds a control character");
  // A lone carriage return is a line end to GitHub, so it counts as one.
  const all = text.split(/\r\n|\r|\n/);
  const first = all.findIndex((line) => line.trim() !== "");
  if (first === -1 || !HEADING.test(all[first]))
    bad("its first line is not a plan or questions heading");
  const lines = all.slice(first);
  while (lines.at(-1).trim() === "") lines.pop();
  if (lines.length < 2) bad("nothing follows its heading");
  if (lines.length > CAPS.lines) {
    throw new Unpublishable(`the plan is over the cap of ${CAPS.lines} lines`);
  }
  const plan = `${lines.join("\n")}\n`;
  if (plan.length > CAPS.characters) {
    throw new Unpublishable(`the plan is over the cap of ${CAPS.characters} characters`);
  }
  return plan;
}

/**
 * Agent text that GitHub shows as text: no mention notifies anyone, no HTML
 * comment can pass for one of the kit's markers, and no image or HTML tag
 * renders. GitHub fetches an image's URL for whoever views the page, outside
 * any sandbox. Some workflows stage a publisher's file alone, so each keeps
 * these rules itself; scripts/agent-text.test.mjs holds every copy equal.
 */
const neutralised = (text) =>
  String(text)
    .replace(/@(?=[A-Za-z0-9])/g, "@\u200b")
    .replace(/<!--/g, "&lt;!--")
    .replace(/!(?=\[)/g, "!\u200b")
    .replace(/<(?=[A-Za-z/!?])/g, "<\u200b");

/** The plan comment: the marker the kit writes, then the plan. */
export function planComment(plan, marker) {
  const body = `${marker}\n\n${neutralised(plan)}`;
  if (body.length > CAPS.comment) {
    throw new Unpublishable(`the plan comment would be over ${CAPS.comment} characters`);
  }
  return body;
}

/** The whole fenced Plan header block of a result, or "". */
const HEADER_BLOCK = /^```agent-kit-plan[ \t]*\n[\s\S]*?\n```[ \t]*$/m;

/** Every comment on the issue, oldest first. */
/**
 * The default branch's implementation policy, from the file the workflow's trusted checkout holds.
 * No file, or none named, is restricted mode: a workflow that forgets it gets the safe default.
 */
function readPolicyText() {
  const file = process.env.IMPLEMENTATION_POLICY_FILE;
  if (!file) return null;
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw new Error("the implementation policy file could not be read");
  }
}

function listComments(path) {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = api(`${path}/comments?per_page=100&page=${page}`);
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

/** The kit's own comments (the plan and the questions kinds), oldest first. */
function ownComments(comments, author, marker) {
  return comments
    .filter((c) => c.user?.login === author)
    .map((c) => {
      const body = String(c.body ?? "");
      const kind = body.startsWith(`${QUESTIONS_MARKER}\n`)
        ? "questions"
        : body.startsWith(`${marker}\n`)
          ? "plan"
          : null;
      return { id: c.id, body, kind };
    })
    .filter((c) => c.kind);
}

/** The kit's own lead line; the planner's prose sits after the first fold and cannot reach it. */
const HUMAN_WORK = /^\*\*Next action\*\* — A person implements this work/m;
const kitLead = (body) => body.split("\n<details>")[0];
const SUPERSEDED = "<!-- agent-kit-plan-superseded -->";

/** The roles the labels inputs name; `ready-for-human` and `wontfix` also protect a person's choice. */
function rolesOf(args) {
  return {
    "needs-triage": given(args, "needs-triage"),
    "needs-info": given(args, "needs-info"),
    "needs-decision": given(args, "needs-decision"),
    "ready-for-agent": given(args, "ready-for-agent"),
    "ready-for-human": given(args, "ready-for-human"),
    wontfix: given(args, "wontfix"),
  };
}

function publish(args) {
  const issue = numberOf(args, "issue");
  const marker = option(args, "marker");
  if (/[\r\n]/.test(marker)) throw new Error("--marker must be one line");
  if (marker === QUESTIONS_MARKER) throw new Error("--marker is reserved for questions");
  const file = option(args, "result");
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Unpublishable("there is no result file");
  if (stat.size > CAPS.bytes) {
    throw new Unpublishable(`the result is over the size cap of ${CAPS.bytes / 1024} KiB`);
  }
  const result = parsePlan(readFileSync(file));
  const asksQuestions = Boolean(HEADING.exec(result.split("\n", 1)[0])[1]);
  const kind = asksQuestions ? "questions" : "plan";
  const roles = rolesOf(args);
  // A human-controlled label with no input still protects: the defaults the workflow passes.
  const protectedRoles = {
    "ready-for-human": given(args, "ready-for-human", "ready-for-human"),
    wontfix: given(args, "wontfix", "wontfix"),
  };
  let protectedNames = planRuntime.protectedLabels(protectedRoles);
  const refused = planRuntime.refuseRoles(roles);
  if (refused) throw new Unpublishable(refused);
  const added = ["needs-triage", "needs-info", "needs-decision", "ready-for-agent"]
    .map((r) => roles[r])
    .filter(Boolean)
    .map(foldLabel);
  if (added.some((label) => protectedNames.includes(label))) {
    throw new Unpublishable(
      "the triage label inputs must name distinct labels outside the human-controlled states",
    );
  }

  const path = `repos/${repository()}/issues/${issue}`;
  const author = given(args, "author", "github-actions[bot]");
  const runUrl = given(args, "run-url");
  if (runUrl && !/^https:\/\/[A-Za-z0-9.-]+\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/.test(runUrl)) {
    throw new Error("--run-url is not a workflow run's url");
  }

  // The same evaluator the Factory asks, over the same result.
  const bytes = Buffer.from(result);
  // The issue's own acceptance criteria, as the Factory reads them: each needs a test_plan entry.
  const criteria = asksQuestions
    ? []
    : planRuntime.acceptanceCriteria(String(api(path)?.body ?? ""));
  const evaluation = asksQuestions
    ? null
    : planRuntime.evaluatePlanResult(bytes, { criteria, policyText: readPolicyText() });
  let body;
  let change;
  let built;
  let n = 1;
  const own = (() => {
    try {
      return ownComments(listComments(path), author, marker);
    } catch {
      throw new Error("GitHub could not list the comments. Check the job token's issue access.");
    }
  })();
  const latest = own.at(-1);
  const lastPlan = own.findLast((c) => c.kind === "plan");
  if (asksQuestions) {
    const text = neutralised(result.replace(/^## Agent plan: questions[ \t]*\n/, "").trim());
    body = `${QUESTIONS_MARKER}\n\n${planRuntime.renderQuestionsSummary({ questions: text, runUrl })}`;
    change = planRuntime.triageChange({ questions: true }, roles);
  } else {
    const headerBlock = HEADER_BLOCK.exec(result)?.[0];
    const prose = evaluation.header
      ? result
          .replace(HEADER_BLOCK, "")
          .replace(/\n{3,}/g, "\n\n")
          .trim()
      : result;
    n = (lastPlan ? planRuntime.revisionOf(lastPlan.body) : 0) + 1;
    built = {
      n,
      evaluation,
      prose: neutralised(prose).replace(/^([ \t]*)```agent-kit-plan/gm, "$1``` agent-kit-plan"),
      history: lastPlan ? planRuntime.historyOf(lastPlan.body) : [],
      runUrl: runUrl || undefined,
      headerBlock: headerBlock && evaluation.header ? neutralised(headerBlock) : undefined,
    };
    body = `${marker}\n\n${planRuntime.renderSummary(built)}`;
    change = planRuntime.triageChange(evaluation, roles);
  }
  // A ready-for-human the last plan's own lead asked for is the kit's, not a person's choice:
  // only an eligible plan clears it, and every other result leaves the issue's labels as a person set them.
  const clearsHuman =
    Boolean(lastPlan && HUMAN_WORK.test(kitLead(lastPlan.body))) &&
    evaluation?.outcome === "eligible" &&
    roles["ready-for-human"];
  if (clearsHuman) {
    protectedNames = protectedNames.filter((l) => l !== foldLabel(roles["ready-for-human"]));
    change = { ...change, remove: [...change.remove, roles["ready-for-human"]] };
  }
  if (body.length > CAPS.comment) {
    throw new Unpublishable(`the ${kind} comment would be over ${CAPS.comment} characters`);
  }

  // The same kind as the newest comment is edited in place; a change of kind is a new comment.
  try {
    if (latest?.kind === kind) {
      api(`repos/${repository()}/issues/comments/${latest.id}`, "PATCH", { body });
    } else {
      const posted = api(`${path}/comments`, "POST", { body });
      if (kind === "plan" && lastPlan) markSuperseded(lastPlan, n, posted?.html_url);
    }
  } catch {
    throw new Error("GitHub could not post the comment. Check the job token's issue access.");
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `kind=${kind}\n`);
  console.log(asksQuestions ? "Planner questions published." : "Plan comment published.");
  try {
    updateTriage(path, { ...change, protectedLabels: protectedNames });
  } catch {
    console.log(
      "::error title=Triage labels not updated::The comment is on the issue. Check the label configuration and the job token's issue access.",
    );
    process.exitCode = 1;
  }
}

/** The plan this one replaces becomes a link: Implement reads only the newest plan, and the issue shows one. */
function markSuperseded(previous, n, url) {
  const link = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+#issuecomment-\d+$/.test(
    String(url),
  )
    ? `[plan ${n}](${url})`
    : `plan ${n}`;
  try {
    api(`repos/${repository()}/issues/comments/${previous.id}`, "PATCH", {
      body: `${SUPERSEDED}\nSuperseded by ${link}.`,
    });
  } catch {
    // The new plan stands first; the old comment is only a stale copy.
  }
}

/** Set one stage of the current summary: `progress --stage implementation --state done --url <github url>`. */
function progress(args) {
  const issue = numberOf(args, "issue");
  const marker = option(args, "marker");
  const stage = option(args, "stage");
  const state = option(args, "state");
  const at = args.indexOf("--url");
  const url = at === -1 ? undefined : args[at + 1] || undefined;
  const path = `repos/${repository()}/issues/${issue}`;
  const current = ownComments(
    listComments(path),
    given(args, "author", "github-actions[bot]"),
    marker,
  ).findLast((c) => c.kind === "plan");
  const next = current ? planRuntime.withProgress(current.body, stage, state, url) : null;
  if (next === null) {
    console.log("::notice title=No summary to update::The issue has no current plan summary.");
    return;
  }
  if (next !== current.body) {
    api(`repos/${repository()}/issues/comments/${current.id}`, "PATCH", { body: next });
  }
  console.log(`Progress: ${stage} is ${state}.`);
}

const foldLabel = (label) => label.toLowerCase();

function updateTriage(path, { add, remove, protectedLabels }) {
  if (!add && !remove.some(Boolean)) return;
  const { labels } = api(path);
  const current = new Map(labels.map(({ name }) => [foldLabel(name), name]));
  if (protectedLabels.some((label) => current.has(label))) return;

  if (add && !current.has(foldLabel(add))) {
    const updated = api(`${path}/labels`, "POST", { labels: [add] });
    if (!updated.some(({ name }) => foldLabel(name) === foldLabel(add))) {
      throw new Error("GitHub did not apply the requested label");
    }
  }
  for (const label of remove.filter(Boolean)) {
    const name = current.get(foldLabel(label));
    if (!name) continue;
    try {
      api(`${path}/labels/${encodeURIComponent(name)}`, "DELETE");
    } catch (error) {
      if (!/\(HTTP 404\)/.test(error.stderr ?? "")) throw error;
    }
  }
}

/** What the status comment says at the end. */
function outcome({ published, code, kind }) {
  if (published === "failure" && kind)
    return "comment published. The triage label update failed. See the run.";
  if (kind === "questions") return "waiting for maintainer answers. See the questions comment.";
  if (published === "success") return "completed. See the plan comment.";
  if (published === "failure") return "failed: the plan could not be published. See the run.";
  if (code === "3") {
    return "stopped at a limit before it completed; nothing was published. See the run.";
  }
  return "failed: nothing was published. See the run.";
}

/** An option's value written `--name=value`, which may be empty. */
const given = (args, name, fallback = "") =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

/**
 * The run's one status comment: the kit writes every word of it, and nothing
 * reads it. A comment that cannot be written fails nothing.
 */
function status([step, ...args]) {
  const harness = option(args, "harness");
  if (!/^(claude-code|codex|gemini|antigravity|opencode|cursor)$/.test(harness)) {
    throw new Error("--harness is not a known harness");
  }
  const runUrl = option(args, "run-url");
  if (!/^https:\/\/[A-Za-z0-9.-]+\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+$/.test(runUrl)) {
    throw new Error("--run-url is not a workflow run's url");
  }
  const slug = repository();
  const body = (state) =>
    `**Agent-kit plan** · harness \`${harness}\` · [run](${runUrl})\n\nStatus: ${state}`;
  if (step === "start") {
    const path = `repos/${slug}/issues/${numberOf(args, "issue")}/comments`;
    try {
      const { id } = api(path, "POST", { body: body("running.") });
      appendFileSync(process.env.GITHUB_OUTPUT, `comment_id=${Number(id)}\n`);
    } catch {
      console.log(
        "::notice title=No status comment::The status comment could not be posted; the plan goes on.",
      );
    }
  } else if (step === "finish") {
    const id = numberOf(args, "comment");
    const state = outcome({
      published: given(args, "published"),
      code: given(args, "stage-code"),
      kind: given(args, "kind"),
    });
    try {
      api(`repos/${slug}/issues/comments/${id}`, "PATCH", { body: body(state) });
    } catch {
      console.log(
        "::notice title=Status comment not updated::The status comment could not be edited to the outcome.",
      );
    }
  } else {
    throw new Error("usage: status start|finish");
  }
}

/** Send request bodies on stdin so they never appear in command arguments. */
function api(path, method = "GET", body) {
  const args = ["api", "-X", method, path];
  if (body !== undefined) args.push("--input", "-");
  const output = execFileSync("gh", args, { encoding: "utf8", input: JSON.stringify(body) });
  return output ? JSON.parse(output) : null;
}

function repository() {
  const slug = process.env.GITHUB_REPOSITORY ?? "";
  if (!/^[\w.-]+\/[\w.-]+$/.test(slug)) throw new Error("GITHUB_REPOSITORY is not set");
  return slug;
}

function option(args, name) {
  const at = args.indexOf(`--${name}`);
  const value = at === -1 ? undefined : args[at + 1];
  if (!value) throw new Error(`missing --${name}`);
  return value;
}

function numberOf(args, name) {
  const value = option(args, name);
  if (!/^[1-9][0-9]*$/.test(value)) throw new Error(`--${name} must be a number`);
  return Number(value);
}

function main([command, ...args]) {
  switch (command) {
    case "publish":
      try {
        publish(args);
      } catch (e) {
        const why = e instanceof Unpublishable ? `${e.message}. Nothing was published.` : e.message;
        console.log(`::error title=Plan not published::${why.replace(/\s+/g, " ")}`);
        process.exitCode = 1;
      }
      break;
    case "progress":
      try {
        progress(args);
      } catch (e) {
        console.log(
          `::error title=Progress not updated::${String(e.message).replace(/\s+/g, " ")}`,
        );
        process.exitCode = 1;
      }
      break;
    case "status":
      status(args);
      break;
    default:
      throw new Error(`unknown command: ${command ?? "(none)"}`);
  }
}

/** Run as a script, also through a symlinked path (macOS's /var is one). */
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main(process.argv.slice(2));
}
