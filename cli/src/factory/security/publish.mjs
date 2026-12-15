// The trusted publish of a Fix pass patch (ADR 0055, ADR 0026), for both engines:
// push it, mark the findings fixed in the private draft advisory, or post it as
// review suggestions a person applies. No agent runs where this runs.
//
// The patch is the agent's: it is read as git objects, and the only text of it
// that leaves is the code inside a review suggestion. Nothing here prints a
// finding, a path of the patch or a line of an advisory.

import { readBundle } from "../build/command.mjs";
import { refusedBundlePath } from "../checks/bundle-paths.mjs";
import { securityFixMarker, securitySuggestMarker } from "../checks/security.mjs";

const SECURITY_PATCH_REF = "refs/agent-factory/build";
const DESCRIPTION_CAP = 65_000;
/** The most suggestions one review carries. */
export const MAX_SUGGESTIONS = 50;

/**
 * The first line of the draft advisory of a `fixed` run, by which the step that pushes the patch
 * for `head` finds it (docs/security-audit.md). `publish-draft-advisory.sh` writes the same.
 * @param {string} head
 */
export const fixPassMarker = (head) => `<!-- agent-kit:security-fix-pending head=${head} -->`;

export const FIXED_ADVISORY_LINE = "- **Fixed:** before merge, by the Fix pass";

export const SUGGESTION_REVIEW_BODY =
  "The security Stage has a change for this pull request that agent-kit does not push, " +
  "because it touches a file only a person may change. Read each suggestion before you apply it. " +
  "A change GitHub cannot show as a suggestion is not here: it is only in the patch the run left " +
  "(the `security-fix-patch` artifact, kept for one day, or the run's folder on the Orchestrate engine).";

export const SUGGESTION_COMMENT_BODY = "Suggested by the security Stage.";

/** The note on the task's issue before a push: the head being replaced, and the new one. */
export const fixNote = ({ pr, head, next }) =>
  `${securityFixMarker(head, next)}\nThe security Stage is pushing a fix to pull request #${pr} as a new head. Every check runs again on it.`;

/** The note on the task's issue beside review suggestions. */
export const suggestNote = ({ pr, head }) =>
  `${securitySuggestMarker(head)}\nThe security Stage has a change for pull request #${pr} that a person has to apply.`;

/** The patch's one commit on `head`, fetched as git objects. Throws when it is anything else. */
export function patchTip({ git, bundle, head }) {
  return readPatch({ git, bundle, head }).tip;
}

/**
 * The patch's one commit on `head` and the paths it changes. A patch to be pushed is held to
 * the paths a build bundle may change; one posted as suggestions is not, since a change to a
 * file only a person may change is what suggestions are for.
 * @returns {{ tip: string, paths: string[] }}
 */
export function readPatch({ git, bundle, head }) {
  const { commits, paths } = readBundle({ git, bundle, baseSha: head });
  const parents = git(["rev-list", "--parents", "-n", "1", SECURITY_PATCH_REF]);
  const [tip, ...above] = String(parents.stdout).trim().split(" ");
  if (parents.status !== 0 || commits !== 1 || above.length !== 1 || above[0] !== head) {
    throw new Error("the patch is not one commit on the audited head");
  }
  return { tip, paths };
}

/** The tip of a patch that may be pushed: as `readPatch`, and no path a build bundle may not change. */
export function pushableTip({ git, bundle, head }) {
  const { tip, paths } = readPatch({ git, bundle, head });
  if (paths.some((path) => refusedBundlePath(path))) {
    throw new Error("the patch changes a path only a person may change");
  }
  return tip;
}

/**
 * Pushes the patch to the pull request's branch. A plain push of a child of `head`, so a
 * branch that moved on refuses it. `git(args, { push })` holds the token only when `push` is set.
 * @returns {string} the new head
 */
export function pushFix({ git, repo, branch, head, bundle, announce }) {
  const tip = pushableTip({ git, bundle, head });
  // The note before the push: the sweep knows a fix head from it alone, so a head
  // pushed without one would get no review and cost no Attempt. A note whose push
  // then fails names a commit no pull request has, and counts for nothing.
  if (!announce(tip)) throw new Error("the patch is not pushed: its note could not be written");
  const pushed = git(["push", `https://github.com/${repo}.git`, `${tip}:refs/heads/${branch}`], {
    push: true,
  });
  if (pushed.status !== 0) throw new Error("GitHub refused the push: the branch may have moved");
  return tip;
}

/**
 * The environment of one git command of the publish job: `env` without APP_TOKEN, which no
 * git command is handed. A push gets the token as an HTTP header, in git's config variables.
 */
export function gitEnvironment(env, { push = false } = {}) {
  const { APP_TOKEN: token, ...base } = env;
  if (!push || !token) return base;
  return {
    ...base,
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `http.${env.GITHUB_SERVER_URL ?? "https://github.com"}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
  };
}

/** Posts a comment on an issue, three tries: the sweep reads it, so a lost one costs the task. */
export function postNote({ gh, repo, issue, body }) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = gh(
      ["api", `repos/${repo}/issues/${issue}/comments`, "--input", "-"],
      JSON.stringify({ body }),
    );
    if (res.status === 0) return true;
  }
  return false;
}

/** `description` with the fixed line under each Introduced finding that has none yet. */
export function markFixedDescription(description) {
  const lines = String(description).replace(/\r\n/g, "\n").split("\n");
  return lines
    .flatMap((line, at) =>
      /^- \*\*Introduced:\*\*[ \t]*yes[ \t]*$/i.test(line) && lines[at + 1] !== FIXED_ADVISORY_LINE
        ? [line, FIXED_ADVISORY_LINE]
        : [line],
    )
    .join("\n");
}

/**
 * Marks the findings fixed in each draft advisory whose description starts with the marker of
 * `head`. Only ever after a push that succeeded.
 * @returns {{ found: number, marked: number }}
 */
export function markAdvisoriesFixed({ gh, repo, head }) {
  const listed = gh([
    "api",
    "--paginate",
    "--slurp",
    `repos/${repo}/security-advisories?state=draft&per_page=100`,
  ]);
  if (listed.status !== 0) throw new Error("the draft advisories could not be listed");
  const drafts = JSON.parse(listed.stdout || "[]")
    .flat()
    .filter((a) =>
      String(a?.description ?? "")
        .replace(/\r\n/g, "\n")
        .startsWith(`${fixPassMarker(head)}\n`),
    );
  let marked = 0;
  for (const draft of drafts) {
    if (!/^GHSA(?:-[0-9a-z]{4}){3}$/i.test(draft.ghsa_id ?? "")) continue;
    const description = Buffer.from(markFixedDescription(draft.description))
      .subarray(0, DESCRIPTION_CAP)
      .toString("utf8");
    const res = gh(
      [
        "api",
        "--method",
        "PATCH",
        `repos/${repo}/security-advisories/${draft.ghsa_id}`,
        "--input",
        "-",
      ],
      JSON.stringify({ description }),
    );
    if (res.status === 0) marked += 1;
  }
  return { found: drafts.length, marked };
}

/** A unified diff as `[{ path, hunks: [{ oldStart, oldCount, newStart, newCount, added }] }]`, changed files only. */
export function parseDiff(text) {
  const files = [];
  let file = null;
  let hunk = null;
  let from = null;
  for (const line of String(text).split("\n")) {
    if (line.startsWith("diff --git ")) {
      file = hunk = from = null;
    } else if (!hunk && line.startsWith("--- ")) {
      from = line.slice(4);
    } else if (!hunk && line.startsWith("+++ ")) {
      const to = line.slice(4).replace(/\t$/, "");
      // A new or deleted file has no line a suggestion could stand on.
      if (to.startsWith("b/") && from !== "/dev/null") {
        file = { path: to.slice(2), hunks: [] };
        files.push(file);
      }
    } else if (line.startsWith("@@ ")) {
      const at = /^@@ -([0-9]+)(?:,([0-9]+))? \+([0-9]+)(?:,([0-9]+))? @@/.exec(line);
      if (!at || !file) continue;
      hunk = {
        oldStart: Number(at[1]),
        oldCount: Number(at[2] ?? 1),
        newStart: Number(at[3]),
        newCount: Number(at[4] ?? 1),
        added: [],
      };
      file.hunks.push(hunk);
    } else if (hunk && line.startsWith("+")) {
      hunk.added.push(line.slice(1));
    }
  }
  return files;
}

function suggestionBlock(lines) {
  const longest = Math.max(
    2,
    ...lines.flatMap((l) => (l.match(/`+/g) ?? []).map((run) => run.length)),
  );
  const fence = "`".repeat(longest + 1);
  return [SUGGESTION_COMMENT_BODY, "", `${fence}suggestion`, ...lines, fence].join("\n");
}

/**
 * Review comments that carry the patch: one suggestion per hunk GitHub can hold, which is one
 * whose lines are all inside one hunk of the pull request's own diff.
 * @param {{ patch: string, pullDiff: string, headLines: (path: string) => string[] }} input
 *   `patch` is `git diff -U0 head tip`, `pullDiff` is `git diff -U3 base...head`.
 */
export function suggestionComments({ patch, pullDiff, headLines }) {
  const shown = new Map(parseDiff(pullDiff).map((f) => [f.path, f.hunks]));
  const comments = [];
  for (const file of parseDiff(patch)) {
    const visible = (start, end) =>
      (shown.get(file.path) ?? []).some(
        (h) => start >= h.newStart && end <= h.newStart + h.newCount - 1,
      );
    for (const hunk of file.hunks) {
      let places;
      if (hunk.oldCount > 0) {
        places = [
          { start: hunk.oldStart, end: hunk.oldStart + hunk.oldCount - 1, lines: hunk.added },
        ];
      } else {
        // An insertion replaces a neighbouring line with that line and the new ones.
        const lines = headLines(file.path);
        const before = hunk.oldStart;
        const after = before + 1;
        places = [
          ...(before >= 1
            ? [{ start: before, end: before, lines: [lines[before - 1], ...hunk.added] }]
            : []),
          ...(after <= lines.length
            ? [{ start: after, end: after, lines: [...hunk.added, lines[after - 1]] }]
            : []),
        ];
      }
      const place = places.find((p) => visible(p.start, p.end));
      if (!place) continue;
      comments.push({
        path: file.path,
        line: place.end,
        side: "RIGHT",
        ...(place.start < place.end ? { start_line: place.start, start_side: "RIGHT" } : {}),
        body: suggestionBlock(place.lines),
      });
    }
  }
  return comments.slice(0, MAX_SUGGESTIONS);
}

/**
 * Posts the patch as a review of suggestions with a constant body, on the audited head. A review
 * GitHub refuses with its comments is posted with the body alone.
 * @returns {boolean} whether a review was posted
 */
export function postSuggestions({ gh, git, repo, pr, head, base, bundle }) {
  const read = (args) => {
    const result = git(args);
    if (result.status !== 0) throw new Error("git could not read the patch");
    return String(result.stdout);
  };
  const tip = patchTip({ git, bundle, head });
  const diff = (...range) =>
    read([
      "-c",
      "core.quotepath=false",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      ...range,
    ]);
  const comments = suggestionComments({
    patch: diff("-U0", head, tip),
    pullDiff: diff("-U3", `${base}...${head}`),
    headLines: (path) =>
      read(["cat-file", "blob", `${head}:${path}`])
        .replace(/\n$/, "")
        .split("\n"),
  });
  const post = (list) =>
    gh(
      ["api", `repos/${repo}/pulls/${pr}/reviews`, "--input", "-"],
      JSON.stringify({
        commit_id: head,
        event: "COMMENT",
        body: SUGGESTION_REVIEW_BODY,
        comments: list,
      }),
    ).status === 0;
  return post(comments) || (comments.length > 0 && post([]));
}
