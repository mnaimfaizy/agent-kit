/**
 * Contract test: the tracker seam of an `orchestrate` Team Run (spec #314,
 * ADR 0014). The Team Run's parts of the skill speak only of the operations
 * `TRACKERS.md` names; each tracker's mapping file under `trackers/`
 * says how each one is done there. An operation with no mapping would leave a
 * run on that tracker with a step it cannot take, so this test holds every
 * mapping file to every operation, and to the header a run reads its Support
 * Level from. What each command returns is a fact for a run to check, not for
 * this test.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { SUPPORT_LEVELS, TRACKERS } from "../skills/orchestrate/config.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const SKILL_DIR = join(root, "skills/orchestrate");
const DIR = join(SKILL_DIR, "trackers");
const read = (name) => readFileSync(join(DIR, name), "utf8");
const LIST = readFileSync(join(SKILL_DIR, "TRACKERS.md"), "utf8");

/** The operation ids: the first cell of each row of TRACKERS.md's operations table. */
const OPERATIONS = [...LIST.matchAll(/^\| `([a-z][a-z-]*)` +\|/gm)].map((m) => m[1]);
/** The Kind cell of one operation's row. */
const kind = (id) => new RegExp(`^\\| \`${id}\` +\\| ([^|]+?) +\\|`, "m").exec(LIST)?.[1] ?? "";
const MAPPINGS = readdirSync(DIR)
  .filter((name) => name.endsWith(".md"))
  .sort();

/** The `### \`<id>\`` headings of a mapping file. */
const mapped = (text) => [...text.matchAll(/^### `([a-z][a-z-]*)`$/gm)].map((m) => m[1]);

/** The text of operation `<id>`'s `### \`<id>\`` section in mapping file `<name>`. */
const section = (name, id) => {
  const text = read(name);
  const start = text.indexOf(`\n### \`${id}\`\n`);
  assert.ok(start >= 0, `section for \`${id}\``);
  const body = text.slice(text.indexOf("\n", start + 1) + 1);
  const next = body.search(/^#{2,3} /m);
  return next < 0 ? body : body.slice(0, next);
};

/** A text's lines, each line that ends in `\` joined to the next. */
const joinedLines = (text) => text.replace(/\\\n\s*/g, " ").split("\n");

describe("TRACKERS.md", () => {
  it("names the operations a Team Run's Dispatch Plan reads, each once", () => {
    for (const id of ["viewer", "spec-tickets", "blockers", "merged", "public", "labels"])
      assert.ok(OPERATIONS.includes(id), `operation \`${id}\` is listed`);
    assert.equal(new Set(OPERATIONS).size, OPERATIONS.length, "no operation is listed twice");
  });

  it("names the Shared Board's operations: find a ticket's row, write it, and set its state label", () => {
    for (const id of ["row", "write-row", "set-state", "pull-head"])
      assert.ok(OPERATIONS.includes(id), `operation \`${id}\` is listed`);
  });

  it('makes the row and label writes routine, approved once at "go", and creating a label never routine', () => {
    for (const id of ["write-row", "set-state"])
      assert.match(kind(id), /^routine write$/, `\`${id}\` is a routine write`);
    assert.match(kind("create-label"), /^write as the human/);
  });

  it("has a mapping file for GitHub and one for GitLab", () => {
    assert.ok(MAPPINGS.includes("github.md"));
    assert.ok(MAPPINGS.includes("gitlab.md"));
  });

  it("names only trackers the config's `tracker` key can pin", () => {
    for (const name of MAPPINGS) assert.ok(TRACKERS.includes(name.slice(0, -3)), name);
  });
});

for (const name of MAPPINGS) {
  describe(`trackers/${name}`, () => {
    const text = read(name);
    const line = (label) => new RegExp(`^- \\*\\*${label}:\\*\\* (.*)$`, "m").exec(text)?.[1];

    it("opens with its Id, Support Level and Facts from lines", () => {
      assert.equal(line("Id"), `\`${name.slice(0, -3)}\``);
      const level = /^`([a-z]+)`/.exec(line("Support Level") ?? "")?.[1];
      assert.ok(SUPPORT_LEVELS.includes(level), `Support Level is one of ${SUPPORT_LEVELS}`);
      assert.ok(line("Facts from"), "Facts from line");
    });

    it("never gives `gh api --slurp` with `--jq`, which `gh` refuses", () => {
      for (const line of joinedLines(text))
        if (/^gh api /.test(line)) assert.ok(!(/--slurp/.test(line) && /--jq/.test(line)), line);
    });

    it("never gives `glab api` a `--jq`, which it does not have", () => {
      for (const line of joinedLines(text))
        if (/^glab api /.test(line)) assert.ok(!/--jq/.test(line), line);
    });

    it("maps every operation TRACKERS.md names, and no other", () => {
      const ids = mapped(text);
      assert.deepEqual(
        OPERATIONS.filter((id) => !ids.includes(id)),
        [],
        "operations with no mapping",
      );
      assert.deepEqual(
        ids.filter((id) => !OPERATIONS.includes(id)),
        [],
        "mappings for no listed operation",
      );
    });
  });
}

describe("trackers/github.md", () => {
  it("starts at Support Level `documented`, until a Team Run on GitHub passes", () => {
    assert.match(read("github.md"), /^- \*\*Support Level:\*\* `documented`/m);
  });

  const op = (id) => section("github.md", id);

  it("finds a row by its hidden marker, and edits it by its comment id", () => {
    assert.match(op("row"), /orchestrate:shared-board-row/);
    assert.match(op("row"), /issues\/<n>\/comments/);
    assert.match(op("write-row"), /-X PATCH repos\/<owner>\/<repo>\/issues\/comments\/<id>/);
    assert.match(op("write-row"), /repos\/<owner>\/<repo>\/issues\/<n>\/comments/);
  });

  it("sets one state label via REST POST, removes the others via REST DELETE, and reads it back, since GitHub can drop it silently", () => {
    const set = op("set-state");
    assert.match(set, /-X POST repos\/<owner>\/<repo>\/issues\/<n>\/labels/);
    assert.match(set, /encodeURIComponent/);
    assert.match(set, /\[ -n "\$encoded" \]/);
    assert.match(set, /-X DELETE "repos\/<owner>\/<repo>\/issues\/<n>\/labels\/\$encoded"/);
    assert.match(set, /404/);
    assert.match(set, /silently/);
    assert.match(set, /row comment stays the record/);
  });

  it("saves the check runs of one commit, paginated, for `relay.mjs` to read", () => {
    assert.match(kind("commit-checks"), /^read$/);
    assert.match(
      op("commit-checks"),
      /gh api "repos\/<owner>\/<repo>\/commits\/<sha>\/check-runs\?per_page=100" --paginate > "<file>"/,
    );
  });
});

describe("trackers/gitlab.md", () => {
  const text = read("gitlab.md");

  const op = (id) => section("gitlab.md", id);
  /** The shell commands in the file's ```bash blocks, one per line, continuations joined. */
  const commands = [...text.matchAll(/^```bash\n([\s\S]*?)^```$/gm)]
    .flatMap((m) => joinedLines(m[1]))
    .filter((line) => line.trim() !== "");

  it("starts at Support Level `documented`, until a Team Run on GitLab passes", () => {
    assert.match(text, /^- \*\*Support Level:\*\* `documented`/m);
  });

  it("dates its facts, and marks the research's unconfirmed points to check before use", () => {
    assert.match(/^- \*\*Facts from:\*\* (.*)$/m.exec(text)?.[1] ?? "", /\d{4}-\d{2}-\d{2}/);
    const at = text.indexOf("\n## Check before use\n");
    assert.ok(at >= 0, "a Check before use section");
    const check = text.slice(at);
    for (const point of [/is_blocked_by/, /quick action/i, /closed_by/, /Planner/])
      assert.match(check, point);
  });

  it("saves the jobs of every pipeline of one commit, child pipelines through their bridges, retried jobs included", () => {
    const save = op("commit-checks");
    assert.match(kind("commit-checks"), /^read$/);
    assert.match(save, /projects\/:id\/pipelines\?sha=\$1/);
    assert.match(save, /commit_checks <sha> "<file>"/);
    assert.match(save, /pipelines\/\$1\/jobs\?include_retried=true/);
    assert.match(save, /pipelines\/\$1\/bridges/);
    assert.match(save, /downstream_pipeline\.id/);
    for (const field of [
      "id",
      "name",
      "status",
      "web_url",
      "allow_failure",
      "pipeline_id",
      "source",
    ])
      assert.match(save, new RegExp(`\\b${field}\\b`), field);
    for (const fact of [
      /allow_failure[^.]*does not fail/,
      /`manual` and `skipped` did not fail/,
      /`canceled` is not a failure/,
      /newest/,
      /no pipeline/i,
      /merge request pipeline/,
    ])
      assert.match(save, fact);
  });

  it("works with `glab` alone, never `gh`", () => {
    for (const line of commands) assert.ok(!/(^|[|;&]\s*)gh /.test(line), line);
    assert.ok(commands.some((line) => /^glab api /.test(line)));
  });

  it("needs no Premium feature: no scoped label, epic, Status or custom field", () => {
    for (const line of commands) {
      assert.ok(!/::/.test(line.replace(/projects\/:id/g, "")), `no scoped label: ${line}`);
      assert.ok(!/epics|statusWidget|customFields|work_items/.test(line), line);
    }
  });

  it("keeps the row in one note per ticket: found by its marker, edited by its note id", () => {
    assert.match(op("row"), /projects\/:id\/issues\/<n>\/notes/);
    assert.match(op("row"), /orchestrate:shared-board-row/);
    assert.match(op("row"), /system/, "system notes are skipped");
    assert.match(op("write-row"), /-X PUT projects\/:id\/issues\/<n>\/notes\/<id>/);
    assert.match(op("write-row"), /glab api projects\/:id\/issues\/<n>\/notes /);
  });

  it("refuses to write a row with a line starting with `/`, which GitLab runs as a quick action", () => {
    assert.match(op("write-row"), /grep -nE '\^\[\[:space:\]\]\*\/' <file>/);
    assert.match(op("write-row"), /quick action/);
  });

  it("reads blockers from native `is_blocked_by` links, and else a `Blocked by:` line atop the description", () => {
    const blockers = op("blockers");
    assert.match(blockers, /projects\/:id\/issues\/<n>\/links/);
    assert.match(blockers, /is_blocked_by/);
    assert.match(blockers, /Blocked by: #<n>, #<n>/);
    assert.match(blockers, /Premium/);
  });

  it("clears a blocker only on a merged merge request, read through `closed_by`, not the issue closing", () => {
    const merged = op("merged");
    assert.match(merged, /projects\/:id\/issues\/<n>\/closed_by/);
    assert.match(merged, /`merged`/);
    assert.match(merged, /not (from )?the issue clos/);
  });

  it("sets one plain state label with add and remove, and reads it back", () => {
    const set = op("set-state");
    assert.match(set, /add_labels/);
    assert.match(set, /remove_labels/);
    assert.match(set, /plain label/);
    assert.match(set, /row (note|comment) stays the record/);
  });
});

const PULL_OPERATIONS = ["pull-state", "pull-closes", "pull-merge-state", "pull-threads"];

/** An unlisted value would reach the Chief of Staff with no stated result, so the list is held to GitLab's own. */
const DETAILED_MERGE_STATUS = [
  "approvals_syncing",
  "checking",
  "ci_must_pass",
  "ci_still_running",
  "commits_status",
  "conflict",
  "discussions_not_resolved",
  "draft_status",
  "jira_association_missing",
  "mergeable",
  "merge_request_blocked",
  "merge_time",
  "need_rebase",
  "not_approved",
  "not_open",
  "preparing",
  "requested_changes",
  "security_policy_pipeline_check",
  "security_policy_violations",
  "status_checks_must_pass",
  "unchecked",
  "locked_paths",
  "locked_lfs_files",
  "title_regex",
];
const MERGE_RESULTS = ["behind", "not-known", "no-change"];

const resultRows = (text) =>
  [...text.matchAll(/^\| `([A-Za-z_]+)` +\| `?([a-z-]+)`?[^|]*\|/gm)].map((m) => [m[1], m[2]]);

describe("the merge request operations", () => {
  it("are four reads, each named in TRACKERS.md", () => {
    for (const id of PULL_OPERATIONS) {
      assert.ok(OPERATIONS.includes(id), `operation \`${id}\` is listed`);
      assert.equal(kind(id), "read");
    }
  });

  it("do not make TRACKERS.md say the rest of the skill is bound to `gh`", () => {
    assert.ok(!LIST.includes("stays bound to `gh`"));
  });

  it("say the three results of `pull-merge-state`, and that an unrecognised value holds", () => {
    for (const word of ["behind", "not-known", "no-change", "unrecognised"])
      assert.ok(LIST.includes(`\`${word}\``), word);
  });
});

describe("trackers/github.md: the merge request operations", () => {
  const op = (id) => section("github.md", id);

  it("reads state, target branch and head commit in one call", () => {
    assert.match(op("pull-state"), /gh pr view <pr> --json state,baseRefName,headRefOid/);
  });

  it("reads whether the body closes the ticket", () => {
    assert.match(op("pull-closes"), /gh pr view <pr> --json body/);
    assert.match(op("pull-closes"), /#<n>/);
  });

  it("maps `mergeStateStatus`: BEHIND is behind, UNKNOWN is not known, no other value changes anything", () => {
    const merge = op("pull-merge-state");
    assert.match(merge, /gh pr view <pr> --json mergeStateStatus/);
    assert.deepEqual(
      resultRows(merge).filter(([value]) => ["BEHIND", "UNKNOWN"].includes(value)),
      [
        ["BEHIND", "behind"],
        ["UNKNOWN", "not-known"],
      ],
    );
    assert.match(merge, /No other value changes anything/);
  });

  it("reads review threads from the review comments", () => {
    assert.match(op("pull-threads"), /reviewThreads|pulls\/<pr>\/comments/);
  });
});

describe("trackers/gitlab.md: the merge request operations", () => {
  const text = read("gitlab.md");
  const op = (id) => section("gitlab.md", id);

  it("reads state, target branch and head commit with `glab`", () => {
    assert.match(op("pull-state"), /glab api projects\/:id\/merge_requests\/<mr>/);
    assert.match(op("pull-state"), /target_branch/);
    assert.match(op("pull-state"), /\bsha\b/);
  });

  it("reads whether the description closes the ticket, for any target branch", () => {
    assert.match(op("pull-closes"), /description/);
    assert.match(op("pull-closes"), /#<n>/);
  });

  it("maps each documented `detailed_merge_status` value to exactly one stated result", () => {
    const rows = resultRows(op("pull-merge-state"));
    for (const value of DETAILED_MERGE_STATUS) {
      const hits = rows.filter(([v]) => v === value);
      assert.equal(hits.length, 1, `\`${value}\` has one row`);
      assert.ok(MERGE_RESULTS.includes(hits[0][1]), `\`${value}\` maps to ${hits[0][1]}`);
    }
    assert.deepEqual(
      rows.map(([v]) => v).filter((v) => !DETAILED_MERGE_STATUS.includes(v)),
      [],
      "no row for a value GitLab does not document",
    );
  });

  it("reads `need_rebase` as behind, and the checks not yet done as not known", () => {
    const rows = Object.fromEntries(resultRows(op("pull-merge-state")));
    assert.equal(rows.need_rebase, "behind");
    for (const value of ["checking", "unchecked", "preparing"])
      assert.equal(rows[value], "not-known", value);
    for (const value of ["mergeable", "conflict", "ci_still_running", "discussions_not_resolved"])
      assert.equal(rows[value], "no-change", value);
  });

  it("does not let `draft_status` hide a branch that is behind", () => {
    const merge = op("pull-merge-state");
    assert.match(merge, /draft_status/);
    assert.match(merge, /merge_method/);
    assert.match(merge, /git merge-base --is-ancestor <tip> <head>/);
  });

  it("holds the row on a value it does not know, and shows it to the person", () => {
    const merge = op("pull-merge-state");
    assert.match(merge, /unrecognised/);
    assert.match(merge, /held[^\n]*shown|shown[^\n]*held|holds[^\n]*shown/i);
  });

  it("counts every open thread, an automatic reviewer's too", () => {
    const threads = op("pull-threads");
    assert.match(threads, /merge_requests\/<mr>\/discussions/);
    assert.match(threads, /resolvable/);
    assert.match(threads, /automatic reviewer/);
  });

  it("moves the facts confirmed on 2026-12-31 out of Check before use", () => {
    const head = text.slice(0, text.indexOf("\n## Check before use\n"));
    const check = text.slice(text.indexOf("\n## Check before use\n"));
    assert.match(/^- \*\*Facts from:\*\* (.*)$/m.exec(head)?.[1] ?? "", /2026-12-31/);
    assert.ok(!check.includes("Nothing here has been run against GitLab"));
    assert.ok(!head.includes("no command below has been run against a GitLab instance"));
    assert.ok(!/\*\*`closed_by` after the merge\.\*\* That `closed_by` still lists/.test(check));
  });
});

describe("`pull-comments`: the posted QA Report comment step 9 reads", () => {
  const skill = readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8");

  it("is a read, and step 9 reads the QA comment through it, not through `gh`", () => {
    assert.equal(kind("pull-comments"), "read");
    assert.match(skill, /reads the posted comment itself \(operation `pull-comments`/);
    assert.ok(!skill.includes("reads the posted comment itself (`gh`)"));
    assert.ok(!LIST.includes("the QA steps among them, still uses `gh`"));
  });

  it("gives `{id, body, user}` on GitHub from the pull request's comments", () => {
    const github = section("github.md", "pull-comments");
    assert.match(github, /issues\/<pr>\/comments/);
    assert.match(github, /\{id, body, user: \.user\.login\}/);
    assert.match(github, /<!-- qa-report -->/);
  });

  it("gives `{id, body, user}` on GitLab from the merge request's notes, system notes out, and a failed read no list", () => {
    const gitlab = section("gitlab.md", "pull-comments");
    assert.match(gitlab, /set -o pipefail/);
    assert.match(gitlab, /merge_requests\/<mr>\/notes/);
    assert.match(gitlab, /select\(\.system \| not\)/);
    assert.match(gitlab, /\{id, body, user: \.author\.username\}/);
    assert.match(gitlab, /A command that fails is no list/);
  });
});
