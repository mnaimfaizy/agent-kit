/**
 * Contract test: an `orchestrate` run's Base branch, and the check of every
 * Ready to Merge row against that branch as it now is. The skill is prose, so
 * these tests pin the sentences a run relies on. What a sentence means is for
 * review; these only keep it from being dropped.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const SKILL_DIR = "skills/orchestrate";
const SKILL = read(`${SKILL_DIR}/SKILL.md`);
const RUN = read(`${SKILL_DIR}/RUN.md`);
const SPEC = read(`${SKILL_DIR}/SPEC.md`);
const DESIGN = read(`${SKILL_DIR}/DESIGN.md`);
const GLOSSARY = read("GLOSSARY.md");
const CHANGELOG = read("CHANGELOG.md");
const DOCS = read("docs/orchestrate.md");
const CONFIG = read(`${SKILL_DIR}/CONFIG.md`);

/** The text of a `## `, `### ` or `#### ` section, from its heading to the next of the same depth or higher. */
function section(text, heading) {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `section ${heading} exists`);
  const depth = heading.match(/^#+/)[0].length;
  const rest = text.slice(start + heading.length + 2);
  const next = rest.search(new RegExp(`^#{1,${depth}} `, "m"));
  return next < 0 ? rest : rest.slice(0, next);
}

/** One line of a Markdown table, by the backticked name in its first cell. */
function row(table, name) {
  const line = table.split("\n").find((l) => l.startsWith(`| \`${name}\``));
  assert.ok(line, `row ${name} exists`);
  return line;
}

const BASE_BRANCH_CHECK = section(SKILL, "#### The base-branch check");
const STEP8 = section(SKILL, "### 8. Find conflicts between finished branches");
const STEP9 = section(SKILL, "### 9. QA each finished head");
const STEP10 = section(SKILL, "### 10. Close out");
const READY_CLAUSE =
  "merges cleanly into the base branch as it now is, and is not behind it where the repository requires branches to be up to date, unless the human chose to merge it as it is";

describe("SKILL.md: when the base-branch check runs", () => {
  it("step 10 runs it on each Ready to Merge row before the list is printed", () => {
    const before = STEP10.slice(0, STEP10.indexOf("Then print the Ready to Merge list"));
    assert.match(before, /\[base-branch check\]\(#the-base-branch-check\)/);
  });

  it('runs on `--status`, `--resume` and "merged <pr>", with no heartbeat armed for it', () => {
    assert.match(BASE_BRANCH_CHECK, /`--status`/);
    assert.match(BASE_BRANCH_CHECK, /`--resume`/);
    assert.match(BASE_BRANCH_CHECK, /"merged <pr>"/);
    assert.match(BASE_BRANCH_CHECK, /No heartbeat is armed for it/);
  });

  it("step 8 and step 9 list no row the check has not passed", () => {
    for (const [name, step] of [
      ["step 8", STEP8],
      ["step 9", STEP9],
    ])
      assert.match(
        step,
        /only once it has passed the \[base-branch check\]\(#the-base-branch-check\)/,
        `${name} defers Ready to Merge to the check`,
      );
  });

  it("step 8 writes the board's Base branch line once, and later only the check moves it", () => {
    assert.match(STEP8, /`Base branch` line reads `none yet`, write it/);
    assert.match(STEP8, /only the base-branch check rewrites it/);
    assert.match(
      STEP8,
      /naming as passed, each with its head, only a verified branch whose head already contains that tip \(`git merge-base --is-ancestor <tip> <head>`\)/,
    );
    assert.ok(
      !STEP8.includes("naming as passed every verified branch that merged cleanly into it"),
      "step 8 names no branch whose merge result was never re-gated",
    );
  });

  it('"merged <pr>" confirms the merge, marks the row and checks the rest before naming the next', () => {
    assert.match(
      STEP10,
      /When the human says "merged <pr>", check that the pull request is merged[^\n]*mark its row `merged`, and run the base-branch check on each row still Ready to Merge before naming the next one/,
    );
  });

  it("the integration-branch run checks the `<integration>` row, not landed tickets", () => {
    assert.match(BASE_BRANCH_CHECK, /`<integration>` row/);
    assert.match(section(SPEC, "### On an integration branch"), /base-branch check/);
  });
});

describe("SKILL.md: what the check reads and what each outcome does", () => {
  it("reads the merge state through `pull-merge-state`, test-merges against the current tip, and reads the checks", () => {
    assert.match(BASE_BRANCH_CHECK, /`pull-merge-state`/);
    assert.match(BASE_BRANCH_CHECK, /`git merge-tree --write-tree <tip> <head>`/);
    assert.match(BASE_BRANCH_CHECK, /`pull-checks`/);
  });

  it('a failing check sends the row back to step 7; a pending one keeps it off the list as "checks running"', () => {
    assert.match(BASE_BRANCH_CHECK, /failing check[^.]*back to step 7[^\n]*it is `reported` again/);
    assert.match(
      BASE_BRANCH_CHECK,
      /pending keeps the row off the list, set back to `reported` and shown as "checks running"/,
    );
  });

  it("a `BEHIND` row or a failed re-gate is a Decision Request, and the row is `waiting`", () => {
    assert.match(
      BASE_BRANCH_CHECK,
      /A row that is `BEHIND`, or whose re-gate fails, is a Decision Request, and the row is `waiting`/,
    );
  });

  it("re-gates the merge result in a detached worktree whenever the tip moved, strict rule or not", () => {
    assert.match(BASE_BRANCH_CHECK, /moved since the board's `Base branch` line/);
  });

  it("re-gates a row the Base branch line does not name as passed, so a row taken off the list is re-gated when it comes back", () => {
    assert.match(
      BASE_BRANCH_CHECK,
      /or when the line does not name the row, at its current head, as passed at that tip/,
    );
    assert.match(
      BASE_BRANCH_CHECK,
      /naming as passed only the rows that passed this check, each with the head it passed at/,
    );
    assert.match(BASE_BRANCH_CHECK, /`git commit-tree <tree> -p <tip> -p <head>`/);
    assert.match(BASE_BRANCH_CHECK, /detached worktree/);
    assert.match(BASE_BRANCH_CHECK, /strict rule or not/);
  });

  it("writes the Base branch line at each check", () => {
    assert.match(BASE_BRANCH_CHECK, /rewrite the board's `Base branch` line/);
  });
});

describe("SKILL.md: the Decision Request for a row behind or failing its re-gate", () => {
  it("offers merge as it is with the admin bypass, or the Delegation merges the base branch in", () => {
    assert.match(BASE_BRANCH_CHECK, /\*\*Merge it as it is\*\*[^\n]*admin bypass/);
    assert.match(BASE_BRANCH_CHECK, /\*\*The Delegation merges the base branch in\*\*/);
    assert.match(BASE_BRANCH_CHECK, /new head[^\n]*step 7[^\n]*`void`/);
  });

  it("recommends (i) only when the re-gate passed, and gives a conflict no second question", () => {
    assert.match(
      BASE_BRANCH_CHECK,
      /Recommend 1 when the re-gate passed \(or did not need to run\); otherwise 2/,
    );
    assert.match(BASE_BRANCH_CHECK, /That is the row's one question from this check/);
  });

  it("in an autonomous run, only option 2 can be a Ruling; option 1 stays the human's", () => {
    assert.match(
      BASE_BRANCH_CHECK,
      /autonomous run, option 2 may be a Ruling, when the re-gate failed/,
    );
    assert.match(BASE_BRANCH_CHECK, /option 1 is always the human's/);
    const auto = section(SKILL, "## Autonomous runs");
    assert.match(
      auto,
      /merging the base branch into a row's branch \(step 10\), when its re-gate on the merge result failed;/,
    );
    assert.match(auto, /merging a row as it is with the admin bypass/);
  });
});

describe("SKILL.md: the merge order", () => {
  it('says merge one at a time and say "merged <pr>" after each, whenever more than one row is listed', () => {
    assert.match(STEP10, /merge one at a time, and say "merged <pr>" after each/);
    assert.match(STEP10, /When the list has more than one row[^\n]*merge one at a time/);
    assert.ok(
      !STEP10.includes("When any row was `BEHIND` at a check in this run"),
      "the instruction does not wait for a row to be `BEHIND` first",
    );
  });
});

describe("RUN.md", () => {
  // The board's example opens with a `# Run` heading inside its fence, which ends `section`.
  const board = RUN.slice(RUN.indexOf("\n## Board\n"), RUN.indexOf("\n## States\n"));
  const states = section(RUN, "## States");

  it("the board form has the Base branch line straight under Heartbeat", () => {
    assert.match(
      board,
      /^Heartbeat: .+\n\nBase branch: <name>, from <the default branch, the spec, or --base>, at <SHA>, checked <time>; passed: <Delegation>@<head>, …, or none\.$/m,
    );
    assert.match(board, /^The `Base branch` line/m);
  });

  it("`ready to merge` carries the clause, and a `BEHIND` row is `waiting`", () => {
    assert.ok(
      row(states, "ready to merge").includes(READY_CLAUSE),
      "ready to merge has the clause",
    );
    assert.match(row(states, "waiting"), /`BEHIND`/);
  });

  it("`--resume` runs the check before it lists a row", () => {
    assert.match(section(RUN, "## Resume"), /base-branch check/);
  });

  it("`--status` runs the check and prints its result, but writes nothing, so it never races a live session", () => {
    const status = section(RUN, "## Status");
    assert.match(status, /base-branch check/);
    assert.match(
      status,
      /It writes nothing: not the board, its `Base branch` line or any row's state, and no other file in the run folder/,
    );
    assert.match(status, /a live Chief of Staff session may still hold the run/);
    assert.match(status, /the run in `run_dir` whose board was written last/);
    assert.match(status, /`--resume` step 4 runs the check again/);
    assert.ok(!status.includes("the only thing it writes"), "`--status` writes no board line");
    assert.match(BASE_BRANCH_CHECK, /On `--status`, the check acts on nothing and writes nothing/);
    assert.match(BASE_BRANCH_CHECK, /Once every row is checked, except on `--status`, rewrite/);
    assert.ok(
      !BASE_BRANCH_CHECK.includes("left out of the passed rows"),
      "`--status` does not edit the passed list",
    );
  });
});

describe("the glossary and DESIGN.md", () => {
  it("GLOSSARY's **Ready to Merge** has the clause", () => {
    const entry = GLOSSARY.split("\n**Ready to Merge**:\n")[1].split("\n")[0];
    assert.ok(entry.includes(READY_CLAUSE), entry);
  });

  it("DESIGN.md says why the check runs on the human's return, not on a heartbeat", () => {
    const why = section(DESIGN, "## The base branch, checked on the human's return");
    assert.match(why, /heartbeat/);
    assert.match(why, /`mergeStateStatus`/);
  });
});

describe("docs/orchestrate.md and CONFIG.md", () => {
  it("re-gates the merge result under either verification route, since no CI runs on it", () => {
    for (const [name, text] of [
      ["SKILL.md", BASE_BRANCH_CHECK],
      ["CONFIG.md", section(CONFIG, "### `verification`")],
    ])
      assert.match(
        text,
        /merge commit is built locally and never pushed, so no CI runs on it/,
        name,
      );
  });

  it("the guide's `--status` row says it runs the check and writes nothing", () => {
    const line = DOCS.split("\n").find((l) => l.startsWith("| `/orchestrate --status [<run>]`"));
    assert.ok(line, "the `--status` row exists");
    assert.match(line, /base-branch check/);
    assert.match(line, /prints what it finds and writes nothing/);
    assert.ok(
      !line.includes("writes only the board's"),
      "the guide no longer says it writes the board",
    );
    assert.ok(!line.includes("changes nothing."), "the old read-only rule is gone");
  });

  it("the guide's close-out and run-state sections name the check and the one-at-a-time order", () => {
    assert.match(DOCS, /merge one at a time, and say "merged <pr>" after each/);
    const runState = DOCS.split("\n").find((l) => l.startsWith("`--status` prints the board"));
    assert.ok(runState, "the run-state `--status` line exists");
    assert.match(runState, /base-branch check/);
  });

  it("the guide's Ready to Merge sentence and CONFIG.md's carry the clause", () => {
    assert.ok(DOCS.includes(READY_CLAUSE), "docs/orchestrate.md has the clause");
    assert.match(
      section(CONFIG, "### `ready_to_merge`"),
      /merges cleanly into the base branch as it now is/,
    );
    assert.ok(
      !CONFIG.includes("beyond green CI and a clean merge."),
      "the config table names the base branch too",
    );
  });
});

describe("CHANGELOG.md", () => {
  it("has a line for the change, in [Unreleased] or the release that shipped it", () => {
    assert.match(CHANGELOG, /^- .*\[#288\]/m);
  });
});

describe("a Base branch other than the default branch (ADR 0078)", () => {
  const BASE = section(SKILL, "#### The base branch");
  const CLOSING = section(SKILL, "#### Closing what merged");
  const TEAM = read(`${SKILL_DIR}/TEAM.md`);
  const BRIEF = read(`${SKILL_DIR}/BRIEF.md`);

  it("is settled by the script, and a disagreement or a missing branch is asked", () => {
    assert.match(BASE, /config\.mjs" base --default <default>/);
    assert.match(BASE, /disagree[^\n]*Decision Request before anything else: never pick one/);
    assert.match(BASE, /`needs` not empty:[^\n]*no `<base>`/);
    assert.match(BASE, /Not on the remote:[^\n]*Only on that yes/);
  });

  it("is never moved by the run, is fixed at go, and no open pull request is retargeted", () => {
    assert.match(BASE, /never merges the default branch into it/);
    assert.match(BASE, /fixed at "go"[^\n]*before each `spawn` and on `--resume`/);
    assert.match(BASE, /Until it is answered, spawn nothing new\. Never retarget/);
    assert.match(section(RUN, "## Resume"), /Its Base branch is the board's too/);
  });

  it("holds a blocker closed on another branch as open, on a default-branch run too", () => {
    assert.match(BASE, /the default branch included[^\n]*counts as an open blocker/);
    assert.match(read(`${SKILL_DIR}/FACTORY.md`), /The Base branch is always the default branch/);
  });

  it("closes an issue only on a merge into it that was read, never a spec", () => {
    assert.match(CLOSING, /Only when the Base branch is not the default branch/);
    assert.match(
      CLOSING,
      /`pull-state` gives its state as merged[^\n]*its target branch still `<base>`/,
    );
    assert.match(CLOSING, /Never close one whose pull request was closed unmerged/);
    assert.match(CLOSING, /cleared by the merge, never by the close/);
  });

  it("reaches the brief: the filled route, and where the branch is cut from", () => {
    assert.match(BRIEF, /with `<base>` filled in/);
    assert.match(BRIEF, /cuts it from `<remote>\/<base>`/);
  });

  it("offers one pull request to the default branch, and stops there", () => {
    const own = section(SPEC, "### The Base branch's own pull request");
    assert.match(own, /When there is one, say its link, and offer nothing/);
    assert.match(own, /closes nothing/);
    assert.match(own, /On a yes, look again/);
    assert.match(own, /Add the Base branch as the head \(`--head <base>`/);
    assert.match(own, /never `--fill`, and leave out the route's closing lines/);
    assert.match(own, /The run stops there/);
  });

  it("is on each Shared Board row, and only the assignee's run closes a ticket", () => {
    assert.match(TEAM, /^- \*\*Base branch:\*\* `<base>`$/m);
    const closing = section(TEAM, "### Closing a merged ticket");
    assert.match(closing, /only while the ticket's single assignee is this teammate/);
  });

  it("finds a merge without the tracker's own link, in each tracker file", () => {
    const github = section(read(`${SKILL_DIR}/trackers/github.md`), "### `merged`");
    assert.match(github, /gh pr list --base "<base>" --state all/);
    const gitlab = section(read(`${SKILL_DIR}/trackers/gitlab.md`), "### `merged`");
    assert.match(gitlab, /merge_requests\?target_branch=<base>&state=all/);
  });

  it("each shipped pull request route takes `<base>`", () => {
    for (const file of ["orchestrate.config.yml", "examples/orchestrate.config.yml"])
      assert.match(read(file), /pull_request: "[^"\n]*--base <base>/, file);
  });
});

describe("SKILL.md: a merge request is checked through tracker operations, not commands", () => {
  const STEP7 = section(SKILL, "### 7. Verify each report");
  const STEP6 = section(SKILL, "### 6. Run the loop");

  it("the base-branch check names `pull-state` and `pull-merge-state`, and no `gh pr view`", () => {
    assert.match(BASE_BRANCH_CHECK, /`pull-state`/);
    assert.ok(!BASE_BRANCH_CHECK.includes("gh pr view"));
  });

  it("states what each `pull-merge-state` result does", () => {
    assert.match(BASE_BRANCH_CHECK, /`behind`/);
    assert.match(BASE_BRANCH_CHECK, /`not-known`[^\n]*merge state unknown/);
    assert.match(BASE_BRANCH_CHECK, /`no-change`/);
    assert.match(BASE_BRANCH_CHECK, /`unrecognised`[^\n]*(held|holds)[^\n]*shown/);
  });

  it('"merged <pr>" reads the state through `pull-state`', () => {
    assert.match(STEP10, /"merged <pr>"[^\n]*`pull-state`/);
    assert.ok(!STEP10.includes("gh pr view"));
  });

  it("step 7 verifies the tracker claim through `pull-state`, `pull-closes` and `pull-threads`", () => {
    assert.match(STEP7, /`pull-state`/);
    assert.match(STEP7, /`pull-closes`/);
    assert.match(STEP7, /`pull-threads`/);
    assert.ok(!STEP7.includes("gh pr view"));
  });

  it("step 7 does not verify a pull request whose target is not the base branch", () => {
    assert.match(STEP7, /target is not the base branch[^\n]*not verified/i);
  });

  it("sets a row whose target is not the base branch back to `reported`", () => {
    assert.match(BASE_BRANCH_CHECK, /not the base branch is not verified[^\n]*`reported`/);
  });

  it("step 6 finds a push by the head `pull-state` gives", () => {
    assert.match(STEP6, /A push to a branch that has passed step 7[^\n]*`pull-state`/);
  });
});
