# Response records

**Built, not in force.** Four scripts in `skills/security-response/` read a Reporting destination with an Approved operator account's own login, write a Response record there, and rebuild the Security Response Run's board from those records alone ([ADR 0077](../adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md)). No mode or `record` form runs them, and no command calls them: every run still reads draft advisories only, and no run behaves differently. They have met only the fake API in `tests/skills/security-response/fakes.mjs`, never GitHub. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

The skill is installed without the CLI, so the scripts import only each other and `node:` built-ins, read no file but their own schema, and hold no `fetch`, process, socket or console. They copy rules from [`confidential-destination.mjs`](confidential-destination.md), and `tests/skills/security-response/shared.static.test.mjs` holds each copy to its original; a copy of the skill alone skips it:

- **Compared by value:** the constants, `normalised`, the canonical JSON, the schema key lists, and the Report issue bodies and Execution entries the CLI builds, which read as row A7. Markers and entries the copy refuses (an extra key, `base` in `full` mode, a wrong `content`, a source that is not a positive integer, and others) are also judged by the CLI's schemas, where a schema can state the rule.
- **Compared as text:** `claims` and `shown`/`fenced` equal the CLI's; `markerOf` equals it but for two named differences, the marker check and the line builder.
- **Pinned on both sides:** the commit attribution (`commitWriter`), the Execution entry rules (`entryFile`), the repository checks and the reader checks. The copies differ on purpose: an unreadable answer is a refusal here, and the CLI's `default_branch` check is not needed. A change on either side fails the suite, and the person who made it checks the copy against the CLI. The suite also gives the same entry bytes to `entryFits` and to the CLI's own probe, for every row of `result` and `completion` and one broken case of each field, and both must agree.

## The calls

| Script                     | Export                                                       | What it does                                                                                                       |
| -------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `response-records.mjs`     | `recordBody`, `readRecord`, `readSettings`, `checkThroughC4` | The record format, its schema `response-record.schema.json` at `version: 1`, the settings, and table C through C4. |
| `response-destination.mjs` | `readDestination({ api, settings })`                         | Every issue, table A for each, and each report's record comments, in time order.                                   |
| `response-rebuild.mjs`     | `rebuild({ settings, destination, sources, board })`         | Table B, tables C and D, the findings rows, "Waiting on you", and every difference from `board`.                   |
| `response-submit.mjs`      | `submitRecord({ api, settings, issue, record, approved })`   | One record written, after every check, and read back: `recorded`, `refused` or `unconfirmed`.                      |

## 1. Inputs, and who supplies them today

| Input                                 | Holds                                                                                                                                                                                              | Supplied today by                                                                                                                                                                                           |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api.request({ method, path, body })` | `{ status, headers, body }`, or throws; follows no redirect                                                                                                                                        | a fake, in tests                                                                                                                                                                                            |
| `settings`                            | exactly `destination`, `owner`, `source` and `publisher`, numeric ids, and `operators`, a list of `{ account, from }`: an Approved operator account's id and when it was approved, in milliseconds | nothing. `destination`, `source`, `owner` and `publisher` are keys of the [reporting policy](reporting-eligibility.md#the-reporting-policy); `operators` is the policy's list of Approved operator accounts |
| `sources`                             | exactly `onDefaultBranch(sha)`, `tagContains(tag, sha)`, `descends(head, sha)` and `pullRequest(ref)`: each `yes`, `no` or `unavailable`                                                           | a fake, in tests                                                                                                                                                                                            |
| `board`                               | the last `rebuild` result, or `null` once the run folder is lost                                                                                                                                   | tests                                                                                                                                                                                                       |

Any other key or type, an id that is not a positive safe integer, an account listed twice or a `from` that is not a non-negative safe integer throws a `TypeError` that names no value. `settings` is never read from a report, a record or the Reporting destination. A source that throws, or answers anything but the three values, is `unavailable`. Each question is asked once per rebuild.

## 2. The Response record

One issue comment on a Report issue, written with an Approved operator account's own login, holding one Response decision or one recorded fact.

- **First line:** `<!-- agent-kit-response <marker> -->`, the marker `{ version: 1, id, kind, scope, replaces, content }` in canonical JSON (keys in code-point order, no white space), which must pass `skills/security-response/response-record.schema.json`. Any other version is refused.
- **`scope`:** `{ source, concept, occurrences }`: the audited repository's id, one kebab-case concept id, and each occurrence covered as `{ delivery, finding }`, sorted by `delivery`, then `finding`, with no repeats. The first occurrence is the one whose Report issue was created first.
- **`replaces`:** the `id` of the record it replaces for that concept and kind, or `null`.
- **Body:** each field as `**<label>**`, a blank line and the value fenced as `reportBody` fences it, fields joined by a blank line, in this order:

| `kind`          | Fields                                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------------------------- |
| `evidence`      | Outcome (`confirmed`, `rejected`, `duplicate`, `below-floor`), Of (a concept id, for `duplicate` only), Rationale |
| `severity`      | Severity (`critical`, `high`, `medium`, `low`), Rationale                                                         |
| `accepted-risk` | Reason, Review or expiry                                                                                          |
| `fixed`         | Checked (what was checked; no code), Rationale                                                                    |
| `close`         | Disposition (`rejected`, `duplicate`, `accepted-risk`, `fixed`, `released`), Rationale                            |
| `fork-pr`       | Pull request (a reference), Rationale                                                                             |
| `fix-commit`    | Commit (40 hex), Rationale                                                                                        |
| `release`       | Tag, Rationale                                                                                                    |
| `cve-request`   | Date (`YYYY-MM-DD`), Rationale                                                                                    |

- A value holds no control character but line feed and tab, and no U+2028 or U+2029, so the body read back gives the same value; a reference or a tag is one line. The fence is longer than any backtick run in the value, so a mention, an issue reference, HTML, `-->` or a heading in a value stays inside it, and the marker stays the first line.
- **`content`:** the SHA-256 of the body after the first line, with CRLF and lone CR read as LF and white space at its end removed, as `normalised` does. **`id`:** the SHA-256 of the canonical JSON of `{ kind, scope, replaces, content }`. Written again, a record keeps its `id`, and counts once, at its earliest comment that passes C1 to C4.

A record's time is its comment's `created_at`. It holds no secret or runnable reproduction; the person approving it reads its exact text.

## 3. Writing a record

`submitRecord` takes the operator's own login as `api`, and as `approved` the SHA-256 of the exact body a person approved. Any value outside its checks is a `TypeError` before any request.

1. A record the format refuses, or a built body whose digest is not `approved`, is `refused`, with no request.
2. `GET /user` must name an account in `operators` that is not `publisher`; otherwise, or on a failed read, `refused`.
3. In the authenticated user's repositories, every page, exactly one has the id `destination`; read by its name, it has that id, owner `owner` of type `User`, and is private. Then the reader and integration checks of [`check()`](confidential-destination.md#check): no collaborator but the owner, no invitation, no deploy key, no webhook, and Actions off. Otherwise, or on a failed read, `refused`. Since no collaborator is admitted, the account that writes is in practice the destination's owner.
4. The destination is read as in section 4. The record's `source` must be `settings.source`, `issue` must be a report by table A, and every occurrence the record covers must be one table B gives its concept, the first of them on `issue`; otherwise `refused`. A comment on `issue` by the step 2 account, with this `id`, that passes table C through C4, gives `recorded` with no write; any other copy is ignored here.
5. One write: an issue comment create with the body only. Any answer but `201` with a comment id is unknown, and `unconfirmed`.
6. A fresh read of the comment, and of every page of the issue's comments, where it appears once: in both, its bytes equal the approved body, its author is the step 2 account, its times agree, and table C passes it through C4. Then `recorded`; otherwise `unconfirmed`.

The scripts keep no state and send no other write. The caller never calls again with an `approved` whose last answer was `unconfirmed`, and a call that ended with no answer seen counts as `unconfirmed`: a person approves again.

## 4. Reading the destination

`readDestination` finds the destination as step 3 does (without the reader checks), then reads every issue, open and closed, every page, skipping pull requests; each Execution entry that a report not ruled out by A1 to A4 names, with the commits on its path; and each report's comments, every page. A failed read, a `3xx`, an issue or comment listed twice, or a page or item of another shape throws, with a fixed message, and the board moves nothing on this source ([An unavailable source](../../skills/security-response/RUN.md#an-unavailable-source)). An occurrence's time is its Report issue's `created_at`. Issues and comments are put in time order, then by number, so the order GitHub lists them in changes nothing.

**Table A, each issue** (first match):

| #   | The issue                                                                                                                                                                                                                                                                                                | Result               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| A1  | has no body, or its first line does not start with `MARKER_PREFIX`                                                                                                                                                                                                                                       | ignored              |
| A2  | marker does not parse or is not canonical, `part` is not `report`, `content` does not fit, title is not `REPORT_TITLE`, or the body cannot be read as `reportBody` writes it (read, then written again and compared)                                                                                     | `malformed`          |
| A3  | author is not `publisher`                                                                                                                                                                                                                                                                                | `foreign`            |
| A4  | another issue, whoever wrote it, whose first line starts with `MARKER_PREFIX` and names this Delivery identity, parsed or as text, as the delivery's own probe counts it                                                                                                                                 | `ambiguous-delivery` |
| A5  | its Execution entry is missing, does not fit as `confidential-destination.mjs` reads an entry, has a marker whose `delivery` or `digest` differs from the report's, or has a writer that is not `publisher` by [Attribution](confidential-destination.md#attribution), or does not say `report-expected` | `unconfirmed`        |
| A6  | the report's or the entry's source id is not `settings.source`                                                                                                                                                                                                                                           | `out-of-scope`       |
| A7  | otherwise                                                                                                                                                                                                                                                                                                | a report             |

An `ambiguous-delivery` or `unconfirmed` issue was read as `reportBody` writes it and written by `publisher`, so `readDestination` gives its concept ids with it. It gives no occurrence, but a row whose concept it names is held open (section 6).

**Table B, each finding of a report** (first match), reports in time order:

| #   | The finding                                                                                                                                                 | Result                                                                                                   |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| B1  | provisional concept id is not kebab-case: lower-case letters and digits in hyphen-joined words, or is longer than 200 characters (a record cannot scope it) | `unmatched`                                                                                              |
| B2  | another finding in the report has its concept id                                                                                                            | `ambiguous`                                                                                              |
| B3  | its `{ delivery, finding }` is already taken in this read or on the board                                                                                   | replay: adds nothing; one the board holds keeps its place on its row                                     |
| B4  | no row has its concept id                                                                                                                                   | a new `untriaged` row                                                                                    |
| B5  | a row has it, and no applied `close` of the row is at or before the occurrence's time                                                                       | recurrence: joins the row                                                                                |
| B6  | a row has it, and an applied `close` of the row is at or before the occurrence's time                                                                       | recurrence after close: joins the row, which stops being final; the close stays `applied` in its history |

A2 to A6, B1, B2 and B6 are raised to a person; only B3 for an occurrence the board holds, and B4 to B6, give an occurrence. A finding the board holds is `replay` in `findings`, but its item in "Waiting on you" carries what the read gives (B4 to B6), so the items are the same with the board or without it. The result names matching rule version 1. Matching renames, folds and closes nothing.

## 5. Checking a record

Only a comment whose first line starts with `<!-- agent-kit-response ` is a record; any other comment is not read.

**Table C, each record** (first failing reason). Every result but `applied` is raised to a person and applies nothing, except a failed close that a later one has taken over (below):

| #   | The record                                                                                                                                                                                                                                                                     | Result                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------ |
| C1  | marker does not parse, is not canonical or fails its schema, its occurrences are out of order or repeat, or the body is not in the form its kind is written in                                                                                                                 | `malformed`              |
| C2  | no author, an author not in `operators`, or `publisher`                                                                                                                                                                                                                        | `not-approved-account`   |
| C3  | author's `from` is after the record's time                                                                                                                                                                                                                                     | `not-yet-approved`       |
| C4  | body does not fit `content`, `id` is not its digest, or `updated_at` differs from `created_at`                                                                                                                                                                                 | `edited`                 |
| C5  | `source` is not `settings.source`, an occurrence is not one table B gave its concept, or it is not on its first occurrence's Report issue                                                                                                                                      | `out-of-scope`           |
| C6  | `replaces` names no record of the same concept and kind that passed C1 to C5                                                                                                                                                                                                   | `missing-predecessor`    |
| C7  | `replaces` is not the record current for its concept and kind (`null` only while none is current); for a `close`, it is not the latest close of the concept that passed C1 to C8, whether it ended `applied`, `unverifiable` or `incomplete` (`null` only while there is none) | `stale`                  |
| C8  | another record for the concept and kind passes C1 to C7 with the same `replaces`                                                                                                                                                                                               | `conflict` (all of them) |
| C9  | a `close` whose proof needs a source that is `unavailable`                                                                                                                                                                                                                     | `unverifiable`           |
| C10 | a `close` whose proof is incomplete (table D)                                                                                                                                                                                                                                  | `incomplete`             |
| C11 | otherwise                                                                                                                                                                                                                                                                      | `applied`                |

Records are taken in time order, by `created_at`, then by `id`, then by comment id. The current record for a concept and kind ends its chain of `applied` records; earlier ones stay in the row's history, so a second fork PR loses nothing. Records with the same `replaces` conflict whenever the later one was written: each is raised, none applies, and the record they replace stays current until a person removes all but one. A record on the board that the destination no longer shows is raised as `missing`.

A failed close can be replaced, and nothing is deleted. A new close names the latest close of its concept that passed C1 to C8, applied or not: after an applied close Y and a failed close Z that names Y, the next close names Z, and one that names Y is in `conflict` with Z. What counts does not change: the current close, for a row's `final`, is the latest `applied` one, so a failed close closes, reopens and un-applies nothing, and Y stays current until a later close applies. A failed close stays in the row's history with its result; once a later close that passed C1 to C8 names it, it is no longer raised, and the later one is raised if it fails too. A failed close can pass at a later rebuild, when its source answers differently: it is then `applied` at its turn, the close that named it is applied after it, and the later one is current, so a final row does not reopen.

**Table D, a `close`.** It must name every occurrence table B gave its concept whose time is before the close's time; one at the same time is not covered. It needs, current and applied at its turn, the records for its disposition: `evidence` of `rejected` for `rejected` and of `duplicate` for `duplicate`; `accepted-risk` or `fixed` with a current `evidence` of `confirmed` or `below-floor`, as `record accepted-risk` and `record fixed` require ([Accepted risk, recorded](../../skills/security-response/RUN.md#accepted-risk-recorded) and [Fixed](../../skills/security-response/RUN.md#fixed)); or, for `released`, both `fix-commit` and `release`.

A `released` close also needs `onDefaultBranch(fix)`, `tagContains(tag, fix)`, and fresh evidence of the corrected code: a Report issue created strictly after every occurrence table B gave the concept before the close, and strictly before the close, that table A gives as a report, whose Execution entry has `completion` `completed` and a head that `descends` from the fix, in which table B gives the concept no occurrence and no finding is B1 or B2. An Execution entry with no Report issue is never read as evidence, so a fix whose corrected run had no findings leaves its row open for a person. A run at the same time as the last occurrence is not fresh, and neither is one between an occurrence and a later recurrence: evidence is newer than the last time the finding was reported ([ADR 0077](../adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md) point 8). A `no` is `incomplete`; an `unavailable` is `unverifiable`, which comes first.

## 6. Rebuilding the board

`rebuild` gives `{ version: 1, matching: 1, rows, issues, findings, waiting, differences }`. Each row holds its concept, its occurrences with the table B row each came by and whether the current close covers it, its records with their table C results, its current decisions (`evidence`, `severity`, `accepted-risk`, `fixed`, `close`), its applied facts (each `fork-pr`, `fix-commit`, `release` and `cve-request`), and whether it is final. Occurrences and records are taken together in time order; at an equal time the record comes first, so the occurrence is not covered.

- Rows never depend on `board`: with `board` `null` the rebuild uses only the destination and `sources`, and gives the same rows.
- Fork PR references, fix SHAs, CVE requests, evidence and accepted risk come back from records. The current fact of each kind is checked again at its source (`pullRequest`, `onDefaultBranch`, `tagContains` with the current fix), and its answer is kept beside it; a replaced one stays in the row's history with no answer. A `no` for a fix or a release is raised as `source-disagrees`, since the source wins where it can be read; a `no` for a fork PR is kept and not raised, since the board wins for a fork PR number once the fork is gone ([Who wins](../../skills/security-response/RUN.md#who-wins)).
- A row is final only while its current `close` is `applied`, covers every occurrence, and no `ambiguous-delivery` or `unconfirmed` issue names its concept (`held`). Each such issue adds an item for the row to "Waiting on you", beside the item for the issue; records are judged as before. The next rebuild judges the row as usual once the second claimant of A4 is gone, or once the entry's path again holds only the publisher's one commit. A deleted or changed Execution entry holds its rows: GitHub keeps the path's commits, and a file written back is a new commit, not the publisher's one, so it does not end the hold. No script ends it. Absence closes nothing: an unreported concept stays `untriaged`, a deleted close makes its row open again, and a record, occurrence or row the board holds that the destination no longer shows is raised as `missing`.
- A record approved and never read back is not on the board; a person makes it again.
- Removing an account from `operators` makes its records `not-approved-account` at the next rebuild, and records that replace them `missing-predecessor`.
- With `board` given, `differences` lists each row `added`, `changed` or `missing`; with `board` `null` it is `null`.

The scripts make no findings-ledger line. How a row from a Report issue reaches the findings ledger is later work.

## 7. What the scripts cannot show

- That a person approved a body (`approved` is whatever the caller passes), which person submitted it, or that the caller never repeats an `unconfirmed` submission.
- That `operators` is right at a record's time: `from` is only as good as the reporting policy that states it.
- That a `fixed` close still holds at its source: `sources` has no check for a setting. An `accepted-risk` review or expiry condition is recorded, not evaluated.
- That a fix holds when its corrected run gave no Report issue: such a run gives no evidence here, so the row stays open for a person.
- An edit that recomputes `content` and `id`, or a deleted record that no later record names: after the board is lost, deleting a chain's last record makes its predecessor current again.
- An occurrence whose Report issue was changed so that A2 refuses it, or was deleted: an A2 issue has no concept id that can be trusted, and a deleted issue leaves nothing to read. Such an occurrence is lost to a rebuild from the destination alone, and its row can become final; only the issue (A2), or the difference from a kept board, is raised.
- An occurrence whose Report issue was edited with its `content` recomputed: the issue still reads as a report, but the edit can drop a finding or make it A6 `out-of-scope`, and that occurrence is lost too.
- That a row held by a deleted or changed Execution entry is ever judged again: a file written back does not end the hold (section 6), and no script ends it. Deleting the Report issue does, but only by losing its occurrence, as said above for a deleted issue.
- What GitHub does not document: what moves a comment's `updated_at`, whether it changes a stored comment body, or that its `user` is the login that wrote it. The fake API changes no body.

## 8. Nothing confidential leaves the destination

No error, answer of `submitRecord`, log line, commit or pull request holds a Delivery identity, a destination id, an issue or comment number, finding text, a count or a severity. Errors have fixed messages, name no value and carry no `cause`, and the scripts write nothing to the console. The results of `readDestination` and `rebuild` are the run folder's board, as confidential as the destination itself, and are never output.

## Reads and permissions

| Request                                          | Endpoint                                                                                                                                                                     | Permission            |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `GET /user`                                      | [Get the authenticated user](https://docs.github.com/en/rest/users/users?apiVersion=2022-11-28#get-the-authenticated-user)                                                   | none listed           |
| `GET /user/repos`                                | [List repositories for the authenticated user](https://docs.github.com/en/rest/repos/repos?apiVersion=2022-11-28#list-repositories-for-the-authenticated-user)               | Metadata (read)       |
| `GET /repos/{owner}/{repo}`                      | [Get a repository](https://docs.github.com/en/rest/repos/repos?apiVersion=2022-11-28#get-a-repository)                                                                       | Metadata (read)       |
| `GET /repos/{owner}/{repo}/collaborators`        | [List repository collaborators](https://docs.github.com/en/rest/collaborators/collaborators?apiVersion=2022-11-28#list-repository-collaborators)                             | Metadata (read)       |
| `GET /repos/{owner}/{repo}/invitations`          | [List repository invitations](https://docs.github.com/en/rest/collaborators/invitations?apiVersion=2022-11-28#list-repository-invitations)                                   | Administration (read) |
| `GET /repos/{owner}/{repo}/keys`                 | [List deploy keys](https://docs.github.com/en/rest/deploy-keys/deploy-keys?apiVersion=2022-11-28#list-deploy-keys)                                                           | Administration (read) |
| `GET /repos/{owner}/{repo}/hooks`                | [List repository webhooks](https://docs.github.com/en/rest/repos/webhooks?apiVersion=2022-11-28#list-repository-webhooks)                                                    | Webhooks (read)       |
| `GET /repos/{owner}/{repo}/actions/permissions`  | [Get GitHub Actions permissions for a repository](https://docs.github.com/en/rest/actions/permissions?apiVersion=2022-11-28#get-github-actions-permissions-for-a-repository) | Administration (read) |
| `GET /repos/{owner}/{repo}/issues?state=all`     | [List repository issues](https://docs.github.com/en/rest/issues/issues?apiVersion=2022-11-28#list-repository-issues)                                                         | Issues (read)         |
| `GET /repos/{owner}/{repo}/issues/{n}/comments`  | [List issue comments](https://docs.github.com/en/rest/issues/comments?apiVersion=2022-11-28#list-issue-comments)                                                             | Issues (read)         |
| `GET /repos/{owner}/{repo}/issues/comments/{id}` | [Get an issue comment](https://docs.github.com/en/rest/issues/comments?apiVersion=2022-11-28#get-an-issue-comment)                                                           | Issues (read)         |
| `GET /repos/{owner}/{repo}/contents/{path}`      | [Get repository content](https://docs.github.com/en/rest/repos/contents?apiVersion=2022-11-28#get-repository-content)                                                        | Contents (read)       |
| `GET /repos/{owner}/{repo}/commits?path=`        | [List commits](https://docs.github.com/en/rest/commits/commits?apiVersion=2022-11-28#list-commits)                                                                           | Contents (read)       |
| `POST /repos/{owner}/{repo}/issues/{n}/comments` | [Create an issue comment](https://docs.github.com/en/rest/issues/comments?apiVersion=2022-11-28#create-an-issue-comment)                                                     | Issues (write)        |

`readDestination` sends only the reads, and none of the reader checks; `submitRecord` sends all of them and the one write. Listings are read page by page while the `link` header has `rel="next"`, by page number, so no URL from an answer is followed.

## Suites

In `tests/skills/security-response/`, over the fake API, with recognisable fake values: `records.test.mjs` (the format, the schema, the settings, C1 to C4), `destination.test.mjs` (table A, pages, listing order, failed reads), `matching.test.mjs` (table B), `rebuild.test.mjs` (C5 to C11, table D, the lost board), `submit.test.mjs` (every step of section 3), `confidential.test.mjs` (section 8), `imports.static.test.mjs` (what the scripts import and reach) and `shared.static.test.mjs` (the copies held equal to the CLI).
