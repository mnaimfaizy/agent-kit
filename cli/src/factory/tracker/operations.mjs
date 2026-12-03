// The tracker adapter's named operations, as in TRACKERS.md, and how the
// `github` mapping realises each one. The sweep and its shell speak only these
// names; a second tracker would add a mapping beside `github`, not change them.
//
// `implemented: false` marks an operation a later ticket fills in: calling it
// on the adapter throws, so a sweep that needs it fails loudly.

export const OPERATIONS = Object.freeze({
  "read-state": {
    implemented: true,
    does: "Every open issue carrying a factory:* state label, with labels, the label timeline, comments (and who last edited each) and linked pull requests.",
    github: "One GraphQL query, one aliased `issues(labels:)` field per state; then head statuses.",
  },
  "read-head-statuses": {
    implemented: true,
    does: "The commit statuses of each linked pull request's head commit.",
    github:
      "REST `GET repos/{r}/commits/{sha}/statuses?per_page=100` (newest first, every creator), one call per distinct head.",
  },
  "set-state": {
    implemented: true,
    does: "Move an issue's one Factory state label from one state to another.",
    github: "REST: add the new label, then remove the old one (no compare-and-swap exists).",
  },
  claim: {
    implemented: true,
    does: "Write a Claim comment and return its id.",
    github: "REST `POST repos/{r}/issues/{n}/comments`.",
  },
  "read-claim": {
    implemented: true,
    does: "Read an issue's comments again, fresh, to see which Claim won.",
    github: "REST `GET repos/{r}/issues/{n}/comments`, paginated.",
  },
  release: {
    implemented: true,
    does: "Edit a Claim comment in place to add `released=<reason>`.",
    github: "REST `GET` then `PATCH repos/{r}/issues/comments/{id}`.",
  },
  comment: {
    implemented: true,
    does: "Post a comment on an issue.",
    github: "REST `POST repos/{r}/issues/{n}/comments`.",
  },
  "read-issue": {
    implemented: true,
    does: "An issue's body and labels, for the plan Stage's trusted step.",
    github: "REST `GET repos/{r}/issues/{n}`.",
  },
  "read-comments": {
    implemented: true,
    does: "An issue's comments, fresh and complete, with their authors.",
    github: "REST `GET repos/{r}/issues/{n}/comments`, paginated (the same read as `read-claim`).",
  },
  "post-comment": {
    implemented: true,
    does: "Post a comment from a body that may be large, and return its id and link.",
    github: "REST `POST repos/{r}/issues/{n}/comments`, the body on stdin.",
  },
  "edit-comment": {
    implemented: true,
    does: "Replace a comment's body (a superseded plan's first line).",
    github: "REST `PATCH repos/{r}/issues/comments/{id}`, the body on stdin.",
  },
  "read-file": {
    implemented: true,
    does: "A file's text on the base branch, or null when it is not there (the risk rules).",
    github: "REST `GET repos/{r}/contents/{path}?ref={branch}`, raw media type.",
  },
  "read-writers": {
    implemented: true,
    does: "Which of some logins have write access, so only their replies to a Decision Request count.",
    github:
      "REST `GET repos/{r}/collaborators/{login}/permission`, one call per distinct login: `admin` and `write` count; a 404 is not a writer; any other failure throws.",
  },
  "read-pull": {
    implemented: true,
    does: "A pull request's state, head, base, changed paths and lines, and whether it merges cleanly (the merge gate).",
    github: "REST `GET repos/{r}/pulls/{n}` and `.../files` (paginated); a diff cut short throws.",
  },
  "read-compare": {
    implemented: true,
    does: "How far one ref is ahead of and behind another, and the files that differ.",
    github: "REST `GET repos/{r}/compare/{base}...{head}`; 300 files or more throws.",
  },
  "read-required-contexts": {
    implemented: true,
    does: "The status contexts the ruleset on a branch requires.",
    github: "REST `GET repos/{r}/rules/branches/{branch}`: the `required_status_checks` rules.",
  },
  "read-checks": {
    implemented: true,
    does: "The checks and statuses on a commit or branch tip, by name, each success, failure or pending.",
    github: "GraphQL `object(expression:) { ... on Commit { statusCheckRollup } }`.",
  },
  "update-branch": {
    implemented: true,
    does: "Merge the base into a pull request's branch, only if its head is the one the gate read.",
    github: "REST `PUT repos/{r}/pulls/{n}/update-branch` with `expected_head_sha`.",
  },
  "write-stage-check": {
    implemented: true,
    does: "Write one Stage check on a commit (the gate's carry-over).",
    github: "REST `POST repos/{r}/statuses/{sha}`, through the shared Stage check writer.",
  },
  "revert-label": {
    implemented: true,
    does: "Put an issue's labels back: add the state the evidence supports, then remove the wrong one.",
    github: "REST `POST` then `DELETE repos/{r}/issues/{n}/labels`; a label already gone is done.",
  },
  "remove-label": {
    implemented: true,
    does: "Take one label off an issue (a Trigger label on a Factory issue).",
    github: "REST `DELETE repos/{r}/issues/{n}/labels/{name}`; a label already gone is done.",
  },
  "read-control": {
    implemented: true,
    does: "The Factory control issue and its comments with who last edited each (the merge gate's trip marker).",
    github:
      "REST `GET repos/{r}/issues?state=open` to find the issue by its marker, then a GraphQL `issue.comments(last: 100)` for the editors.",
  },
  "add-assignee": {
    implemented: true,
    does: "Assign an issue to a login (the Orchestrate engine's Claims also assign the user).",
    github: "REST `POST repos/{r}/issues/{n}/assignees`.",
  },
  "create-sub-issue": {
    implemented: false,
    does: "Create an issue under a parent (a plan's split).",
    github: "GraphQL `addSubIssue` after `createIssue`. A later ticket.",
  },
});

export const OPERATION_NAMES = Object.freeze(Object.keys(OPERATIONS));
