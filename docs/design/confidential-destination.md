# Confidential destination

**Built, not wired.** `cli/src/security/confidential-destination.mjs` is the Reporting destination for a private GitHub repository: the `destination` that [`deliveryPublisher`](audit-delivery.md) takes, for a Confidential delivery ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md)). It is imported only by the [dormant publisher](confidential-publisher.md), which only [a workflow without a Caller](workflow-publication.md#the-workflow) and the dormant [`security publish-local`](local-publication.md#the-publishers-command) call: no engine or reusable workflow imports it, so no Consumer sees a change. It has run only against the fake API in `scripts/confidential-destination-fakes.mjs`, never against GitHub. A report too large for one issue is not delivered, while its execution entry is. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

## The calls

| Export                                         | What it does                                                                                                                                                                                                                                                                                       |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `confidentialDestination({ api, boundary })`   | `{ check, probe, create }` over `api.request({ method, path, body })`, which answers `{ status, headers, body }` or throws and follows no redirect. `boundary` holds `destination`, `owner` and `publisher`, three positive integer ids; any other value throws a `TypeError` that names no value. |
| `deliveryParts(subject)`                       | `["execution", "report"]` for a payload with at least one finding; `["execution"]` for one with none, for an incomplete-run subject and for a no-result subject.                                                                                                                                   |
| `executionEntry(args)`, `reportBody(args)`     | The bytes of the Execution entry and the body of the Report issue for `{ delivery, digest, execution, facts, subject }`; the report needs only `{ delivery, digest, subject }`.                                                                                                                    |
| `entryPath`, `normalised`, `REPORT_TITLE`, ... | The entry's path, the body form `content` is taken over, the fixed title, the commit message, the marker's prefix and `BODY_LIMIT`.                                                                                                                                                                |

It holds no token and reaches nothing but `api`: no `fetch`, `gh`, process, console, or file but its own two schemas, `cli/delivery-execution-entry.schema.json` and `cli/delivery-report-marker.schema.json`, each at `version: 1`.

## The two records

Both start with a **marker**, `{ version: 1, delivery, part, digest, content }`: the Delivery identity, the part, the subject's `sha256` digest, and `content`, the SHA-256 of the record's own content after the marker.

- **Execution entry** (part `execution`): the file `executions/<delivery identity>.json` on the default branch, whose bytes are `serialise({ marker, entry })`. `entry` is `{ version: 1, source, mode, head, base, run, harness, kit, usage, result, completion }`: `source`, `mode`, `head` and `base` (in `pr` mode only) from the Execution identity, and `run`, `harness`, `kit` and `usage` from the Execution facts that `create` is given beside the subject. `result` and `completion` are one of the rows below, and `content` is taken over `serialise(entry)`. `harness` and `kit` are checked by pattern only, so an older reader still reads an entry from a newer harness.

  | The subject                         | `result`                                                          | `completion`   |
  | ----------------------------------- | ----------------------------------------------------------------- | -------------- |
  | a payload with no findings          | `{ "state": "clean" }`                                            | `completed`    |
  | a payload with findings             | `{ "state": "report-expected" }`                                  | `completed`    |
  | an incomplete-run subject           | `{ "state": "no-valid-result", "reason": "run-not-completed" }`   | the envelope's |
  | the no-result `nothing-handed-over` | `{ "state": "no-valid-result", "reason": "nothing-handed-over" }` | absent         |
  | the no-result `transfer-refused`    | `{ "state": "no-valid-result", "reason": "transfer-refused" }`    | absent         |

  Any other pair is not an entry: it reads as a record of another version. No entry in the earlier form exists, so none is read. It holds no finding text, count, severity, repository name or report digest, and its commit message is fixed.

- **Report issue** (part `report`): one issue with one fixed title. Its first line is `<!-- agent-kit-delivery <serialise(marker)> -->`; the rest is the envelope's `source.id`, `mode`, `head` and `base`, then the report's header, each finding and its notes, in report order.
  - Every value is set in a fenced code block whose fence is at least three backticks and longer than any backtick run in it, so no link, image or HTML in it is active; whether mentions and issue references stay inert there is left to a live check (below).
  - Control characters other than LF and tab, and U+2028 and U+2029, are shown as `\u` escapes. This is a display form: the subject's digest binds the original strings. Trailing white space inside a value is kept.
  - `content` is taken over the body after the first line, with CRLF and lone CR read as LF and white space at its end removed.
  - A body over `BODY_LIMIT` is never sent. GitHub documents no issue body limit, so `BODY_LIMIT`, 65,536 UTF-8 bytes, is the module's own.
  - GitHub's documentation does not say whether it changes a stored issue body, or that mentions and issue references are inactive in a code block: the [GFM spec](https://github.github.com/gfm/#fenced-code-blocks) makes only links, images, HTML and autolinks literal there. The fake API changes no body. Both are left to a live check.

## `check()`

Each call reads afresh:

1. the repository by its numeric id: the id, the owner's id, an owner that is a user, and `private` visibility;
2. its collaborators, every page, list no one but the owner (a listing without the owner passes, since the repository read binds the owner); no pending invitation; no deploy key;
3. no repository webhook, and GitHub Actions off.

All reads match: `{ id, boundary: "approved" }`. Any read that succeeds and does not match: `changed`, even if another failed. Otherwise a failed read throws. The listing binds the name to the id, so when the repository read fails the readers and integrations are still read under the listing's name, and a change seen there is `changed`. A repository read that succeeds with another id stops there as `changed`. A rename with the same id and owner is `approved`; an organisation-owned repository is `changed`. Other installed Apps and notification settings are not read here: the Reporting eligibility facts `destination-integrations` and `notification-containment` cover them before the run.

## `probe` and `create`

GitHub documents no read of a repository by id. So every call, `check()` included, first lists the repositories the installation can access, every page, takes the entry whose `id` is the boundary's `destination`, and reads the repository by that entry's `full_name`, where the id must match again. The call's other requests use that name, so a rename still works and the boundary holds no name. No entry with the id, in a complete listing, is a failed read, and so is an answer that names another repository. A `3xx` is a failed read, or an unknown create.

- **Probe, `execution`:** the file on the default branch and the commits that touched its path, every page. Not found is `none` only after the read by id succeeded. The writer is GitHub's attribution, as [Attribution](#attribution) explains. No commit listed throws.
- **Probe, `report`:** every issue, open and closed, every page, oldest first, skipping pull requests. It counts distinct issue numbers whose first line is a marker for this delivery, or starts with the marker's prefix, names it and does not parse: none, one or many. The writer is the issue's author: `publisher`, `other`, or `unknown` when it has none. The author is who created the issue, not who edited it.
- A record whose marker does not parse, whose `content` does not fit, whose `result` and `completion` are not a row of the table, whose file is not its canonical bytes, or whose title is not the fixed title, answers as a record of another version, which the transitions suspend as `content-incompatible`.
- **Create** answers `refused` with no request for a digest that is not `deliveryDigest(facts, subject)`, a `report` part for a subject with no findings, or a body over the limit. After its own listing and repository read it also answers `refused`, with no write, when that read shows another owner, `private` not true or a visibility other than `private`; it does not read the collaborators again. Otherwise it sends one write: a contents create with no `sha`, or an issue create with the title and body only. It answers `created` only for the documented success status, `201`, describing that path or an issue whose first line is the marker sent. GitHub documents no status as given before anything is written, so `refused` is only for what the module never sent, a failed read before the write included. Every other answer is unknown: a create that GitHub refused leaves its part `intended`, never created again, and it waits for a person. It sends no other write ([ADR 0077](../adr/0077-response-decisions-come-only-from-an-approved-operator-account-and-count-only-once-read-back.md) point 7).

## Reads and permissions

| Request                                         | Endpoint                                                                                                                                                                              | Permission            |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `GET /installation/repositories`                | [List repositories accessible to the app installation](https://docs.github.com/en/rest/apps/installations?apiVersion=2022-11-28#list-repositories-accessible-to-the-app-installation) | none listed           |
| `GET /repos/{owner}/{repo}`                     | [Get a repository](https://docs.github.com/en/rest/repos/repos?apiVersion=2022-11-28#get-a-repository)                                                                                | Metadata (read)       |
| `GET /repos/{owner}/{repo}/collaborators`       | [List repository collaborators](https://docs.github.com/en/rest/collaborators/collaborators?apiVersion=2022-11-28#list-repository-collaborators)                                      | Metadata (read)       |
| `GET /repos/{owner}/{repo}/invitations`         | [List repository invitations](https://docs.github.com/en/rest/collaborators/invitations?apiVersion=2022-11-28#list-repository-invitations)                                            | Administration (read) |
| `GET /repos/{owner}/{repo}/keys`                | [List deploy keys](https://docs.github.com/en/rest/deploy-keys/deploy-keys?apiVersion=2022-11-28#list-deploy-keys)                                                                    | Administration (read) |
| `GET /repos/{owner}/{repo}/hooks`               | [List repository webhooks](https://docs.github.com/en/rest/repos/webhooks?apiVersion=2022-11-28#list-repository-webhooks)                                                             | Webhooks (read)       |
| `GET /repos/{owner}/{repo}/actions/permissions` | [Get GitHub Actions permissions for a repository](https://docs.github.com/en/rest/actions/permissions?apiVersion=2022-11-28#get-github-actions-permissions-for-a-repository)          | Administration (read) |
| `GET /repos/{owner}/{repo}/contents/{path}`     | [Get repository content](https://docs.github.com/en/rest/repos/contents?apiVersion=2022-11-28#get-repository-content)                                                                 | Contents (read)       |
| `GET /repos/{owner}/{repo}/commits?path=`       | [List commits](https://docs.github.com/en/rest/commits/commits?apiVersion=2022-11-28#list-commits)                                                                                    | Contents (read)       |
| `GET /repos/{owner}/{repo}/issues?state=all`    | [List repository issues](https://docs.github.com/en/rest/issues/issues?apiVersion=2022-11-28#list-repository-issues)                                                                  | Issues (read)         |
| `PUT /repos/{owner}/{repo}/contents/{path}`     | [Create or update file contents](https://docs.github.com/en/rest/repos/contents?apiVersion=2022-11-28#create-or-update-file-contents)                                                 | Contents (write)      |
| `POST /repos/{owner}/{repo}/issues`             | [Create an issue](https://docs.github.com/en/rest/issues/issues?apiVersion=2022-11-28#create-an-issue)                                                                                | Issues (write)        |

Two places ask GitHub for a token with these rights and no others: the [workflow's `publish` job](workflow-publication.md#what-publish-does) and [`security publish-local`](local-publication.md#the-token-and-the-call). A static test compares both with this table.

Listings are read page by page while the `link` header has `rel="next"`, by page number, so no URL from an answer is followed.

## Attribution

The execution entry's writer is GitHub's attribution, not proof. GitHub's documentation names no commit field that only the publisher could set: a contents create takes a `committer` and an `author` from the caller, and GitHub links a commit to an account by its email ([Create or update file contents](https://docs.github.com/en/rest/repos/contents?apiVersion=2022-11-28#create-or-update-file-contents); [Why are my commits linked to the wrong user?](https://docs.github.com/en/pull-requests/committing-changes-to-your-project/troubleshooting-commits/why-are-my-commits-linked-to-the-wrong-user)). A commit's `verification` names no account ([About commit signature verification](https://docs.github.com/en/authentication/managing-commit-signature-verification/about-commit-signature-verification#signature-verification-for-bots)). So the writer is `publisher` only when exactly one commit touched the path, its top-level `author` and `committer` are both the account `boundary.publisher`, and its `verification` has `verified` `true` and `reason` `valid`. It is `other` when the author or the committer is another account, and `unknown` otherwise: two or more commits, an account GitHub does not name, or no valid signature. An email alone is never enough. This is checked live at qualification; if live GitHub answers otherwise, the delivery suspends.

## What it can show, and what it cannot

It can show that the execution entry's path holds one file, and that no second create is sent for a part held as `intended`. Each probe counts every marked issue in a complete listing, so a listed duplicate suspends the delivery.

It cannot show:

- that a just-created issue is already listed, that no other issue appears later, or that an issue removed during a listing was not missed;
- that records stay unchanged after their read-back: a change that recomputes `content`, or rewrites the branch's history to one commit, is not seen, and `check()` does not read the default branch's protection;
- that a commit attributed to the publisher was not written by someone else with push access, beyond what the fields in [Attribution](#attribution) show;
- that a record written just before a visibility change was not seen;
- that the name read for the destination still names it when the write is sent, or that its readers did not change between `check()` and the write.

Where it cannot show a fact, it answers unreadable or unknown, never `created` or a match.

## Nothing confidential outside the report issue

Only the report issue's body holds finding detail. No other record, commit message, title, answer or error holds finding text, count or severity. Each error has a fixed message, names no value from the subject, an answer or the repository, and carries no `cause`. The module writes nothing to the console.
