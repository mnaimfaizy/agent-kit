// The tracker adapter's named operations, as in TRACKERS.md, and how the
// `github` mapping realises each one. The sweep and its shell speak only these
// names; a second tracker would add a mapping beside `github`, not change them.
//
// `implemented: false` marks an operation a later ticket fills in: calling it
// on the adapter throws, so a sweep that needs it fails loudly.

export const OPERATIONS = Object.freeze({
  "read-state": {
    implemented: true,
    does: "Every open issue carrying a factory:* state label, with labels, comments and linked pull requests.",
    github: "One GraphQL query, one aliased `issues(labels:)` field per state; then head statuses.",
  },
  "read-head-statuses": {
    implemented: true,
    does: "The commit statuses of each linked pull request's head commit.",
    github: "REST `GET repos/{r}/commits/{sha}/status`, one call per distinct head.",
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
  "create-sub-issue": {
    implemented: false,
    does: "Create an issue under a parent (a plan's split).",
    github: "GraphQL `addSubIssue` after `createIssue`. A later ticket.",
  },
});

export const OPERATION_NAMES = Object.freeze(Object.keys(OPERATIONS));
