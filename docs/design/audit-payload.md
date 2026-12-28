# The audit payload

**Built, not wired.** `cli/src/security/` holds the audit payload, its envelope, two input adapters and `serialise`. No engine or reusable workflow calls them. The Launcher reads the report of an admitted [sealed audit](workflow-publication.md#the-sealed-audit) through them, and this build's stage admits none, so no Consumer sees a change. Confidential delivery ([ADR 0075](../adr/0075-confidential-delivery-is-opt-in-and-a-delivery-counts-only-once-it-is-read-back.md)) and the security Stage check authority ([ADR 0035](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#security-stage-check-authority-amended-2026-12-22)) will build on it. The terms are in the [glossary](../../GLOSSARY.md#gates-and-trust).

A security audit's result is today the agent's Markdown report, and each reader takes what it needs from it. The **Audit payload** is one versioned, typed form of that result, with the facts the host knows (the **Audit envelope**) kept apart from the text the agent wrote, and one canonical byte form a digest can be taken of.

## The calls

| Export                          | File                | What it does                                                                                                                                                                          |
| ------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auditEnvelope(fields)`         | `audit-payload.mjs` | Checks an envelope the host builds from its own state, and returns it frozen. It throws otherwise, with `reason` `unknown-version` or `envelope-invalid` and no value in its message. |
| `auditPayload(envelope, bytes)` | `audit-payload.mjs` | Validates one run: `{ ok: true, payload }` or `{ ok: false, part, reason }`.                                                                                                          |
| `serialise(payload)`            | `audit-payload.mjs` | The payload's canonical bytes.                                                                                                                                                        |

The envelope, the payload and the structured input each have a JSON schema at `version: 1`, shipped beside the CLI's other schema: `cli/audit-envelope.schema.json`, `cli/audit-payload.schema.json` and `cli/audit-structured.schema.json`. They use only the schema subset of `cli/src/harness/custom/schema.mjs`, so the code checks the few rules the subset cannot state (integers, and the rules between fields below).

## The envelope

| Key          | Value                                                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`    | `1`                                                                                                                                                                                               |
| `source`     | `{ id, repository }`: the audited repository's numeric id, a positive integer, and its `owner/name`, where neither part is `.` or `..`                                                            |
| `mode`       | `full` or `pr`                                                                                                                                                                                    |
| `head`       | The audited commit: 40 lower-case hex characters                                                                                                                                                  |
| `base`       | The pull request's base commit, in `pr` mode only, and always there                                                                                                                               |
| `completion` | `{ state: "completed" }`, `{ state: "no-report" }`, `{ state: "stopped", limit }` with `wall clock`, `turns` or `tokens`, or `{ state: "failed", exit_code }` with any positive integer exit code |
| `input`      | `{ size, sha256, format }`: present exactly when the host read a non-empty report file, whatever the completion; `format` is `markdown` or `structured`                                           |

`completed` means the Launcher exited 0 and a non-empty report came out; it needs an `input`. `no-report` means it exited 0 and none came out; it has no `input`. Any other key or value is refused. Neither engine builds one yet; the suite `scripts/audit-payload.static.test.mjs` shows, with synthetic values, which existing value of each engine would fill each key.

Nothing the agent wrote sets, changes or stands in for an envelope key. A report line in the form of one (`- **Head:** …`, `- **Completion:** completed`) is kept in an `other` list and never read; a second `Mode` line is refused; a `Stopped` line is refused as contradictory, since a completed run has none; the Fix pass marker comment is text. A structured key such as `envelope`, `completion` or `trusted` is refused as malformed.

## The payload

```json
{
  "version": 1,
  "envelope": { "…": "the envelope, unchanged" },
  "report": {
    "header": {
      "mode": "pr",
      "scope": "…",
      "date": "2026-12-04",
      "max_severity": "high",
      "finding_count": 1,
      "other": []
    },
    "findings": [
      {
        "title": "…",
        "severity": "High",
        "evidence_class": "code-path",
        "introduced": "yes",
        "asset": "…",
        "location": "…",
        "attack_path": "…",
        "evidence": "…",
        "preconditions": "…",
        "fix_direction": "…",
        "concept_id": { "id": "synthetic-upload-path-join", "provisional": true },
        "other": []
      }
    ],
    "notes": "… or null"
  }
}
```

The header and each finding hold every field [the report format](../../skills/security-audit/report-format.md) gives them for their mode, in the format's case: `introduced` only in `pr` mode. `other` holds each field line of another name, `{ name, value }` in report order. `notes` is the `### Notes` text, or `null` when there is none. A finding's F-number is only its place in the list, so the payload keeps the order and not the number. A Concept id is kept as written and marked provisional: the payload never marks one stable, never merges two findings that share one, and never matches the findings ledger. Version 1 reads `full` and `pr` reports only.

## Reading a Markdown report

The adapter in `audit-markdown.mjs` records the Git blob id of `report-format.md` it was written against, and a test fails when that file changes.

- **Start.** The report starts with `## Security audit report`. Only blank lines and one leading UTF-8 byte order mark may come before it.
- **Normalisation.** The byte order mark is removed, `\r\n` is read as `\n`, and spaces and tabs at line ends are removed. Nothing else changes: a line ends only at `\n`, so a lone `\r`, U+2028 or U+2029 is a character of its line. Removing them drops Markdown hard breaks (two spaces at a line end) without changing any field's meaning.
- **Text that is never structure.** A fenced block (a line of three or more backticks or tildes at column 0, closed by a line of the same character at least as long, also at column 0) is text, and so is a line that starts with a space, a tab or `>`. No such line is read as a heading, a header line, a field or a `Stopped` line. As in CommonMark, a run of backticks with a backtick after it on the same line opens no fence. Unlike CommonMark, a closing line indented by one to three spaces does not close a fence, so the report is refused as truncated rather than read differently.
- **Header.** The `- **<Name>:** <value>` lines after the heading, up to the first `##` or `###` heading, in any order. `Mode`, `Scope`, `Date`, `Max severity` and `Finding count` each appear once. Any other name goes to `other`. A header value is the rest of its line: any other non-blank line in the header is refused.
- **Findings.** `### Findings` with `None.` and nothing else means none. Otherwise the findings follow the header directly, each from a `### F<n> — <title>` line, where the separator may be an em dash or a hyphen.
- **Fields.** In a finding, a field is a `- **<Name>:** <value>` line at column 0. Its value is the rest of that line, after the one space that follows `:**`, and every line after it up to the next field line or `##` or `###` heading, joined with `\n`, without blank lines at its end. Nested bullets, fenced blocks and indented lines stay in it byte for byte. A field the format gives that mode is required once; another name goes to `other`.
- **Values.** `Mode`, `Max severity`, `Severity`, `Evidence class` and `Introduced` match their sets in any case. `Finding count` is digits, `Date` is `YYYY-MM-DD`, and a Concept id is kebab-case, with or without one pair of backticks. `Introduced: unsure` is valid.
- **Notes.** After the findings only `### Notes` may follow. Its text runs to the end of the report, without blank lines at either end.

The same bytes always give the same payload. The adapter never fills in a field the report left out, and never invents a count or a finding.

## A structured report

`audit-structured.mjs` reads a JSON document: `version`, a `header` object, a `findings` array and `notes`, with the keys of the payload above, the format's value sets in the format's case, `finding_count` as a number and `concept_id` as a plain string. It gives the same `report` part as the Markdown adapter for the same content, with empty `other` lists. Every key is required except `introduced`, which a `pr` finding needs and a `full` one never has. Any other key at any level is refused: a producer that needs a new field asks for a new version. A key given twice in one object, compared after unescaping, and a string that is not well-formed Unicode are refused as malformed, so a kept input means the same to every reader. Nothing produces this form yet.

## Refusals

`auditPayload` picks the adapter from `envelope.input.format`. Checks run in this order, and the first failure is returned:

| Order | `part`     | `reason`            | Refused when                                                                                                                                                                                                                                                                       |
| ----- | ---------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1     | `envelope` | `unknown-version`   | the envelope's `version` is missing or not `1`                                                                                                                                                                                                                                     |
| 2     | `envelope` | `envelope-invalid`  | the envelope breaks any rule above                                                                                                                                                                                                                                                 |
| 3     | `run`      | `run-not-completed` | `completion` is not `completed`                                                                                                                                                                                                                                                    |
| 4     | `input`    | `input-mismatch`    | the bytes' size or SHA-256 differ from `envelope.input`                                                                                                                                                                                                                            |
| 5     | `report`   | `unknown-version`   | a structured input is a JSON object whose `version` is missing or not `1`                                                                                                                                                                                                          |
| 6     | `report`   | `unsupported-mode`  | the report's `Mode` is `deep`, with or without ` (Verification run)`, found before anything else is read                                                                                                                                                                           |
| 7     | `report`   | `truncated`         | no `### Findings` and no finding heading after the header; the last finding lacks a field and nothing follows it; a fenced block is never closed                                                                                                                                   |
| 8     | `report`   | `malformed`         | a rule of the reading above is broken, the bytes are not valid UTF-8, or a structured input does not match its schema (an error object included), gives a key twice in one object, or holds a string that is not well-formed Unicode                                               |
| 9     | `report`   | `contradictory`     | the count or the highest severity disagrees with the findings; `None.` comes with a finding; the report's mode differs from the envelope's; a `full` report says whether a finding was introduced; the report has a line that starts with `- **Stopped:**`, outside a fenced block |

A run that did not complete is never validated: its report is not read, and the refusal says nothing about whether it was valid. So, under Private delivery, a later revalidation of a kept report can clear only an invalid report, never an incomplete run. Where Confidential delivery is in force, an execution with no valid result has a final record and no report to revalidate ([ADR 0035 point 4's note of 2026-12-27](../adr/0035-a-stage-check-is-a-commit-status-the-gate-checks-by-creator.md#4-a-technical-hold-costs-nothing-and-starts-nothing)).

A refusal holds only `ok`, `part` and `reason`. It never carries report text, a title, a count, a severity or any other value from the input, so it can be kept with the run's restricted evidence and shown to a person without finding detail. Whether any of it reaches a public log is for the work that calls it ([ADR 0059](../adr/0059-a-pr-audits-public-output-carries-no-count-or-severity.md)).

## One canonical byte form

`serialise(payload)` gives UTF-8 JSON with object keys in code-point order, no whitespace outside strings, and arrays in report order. Deep-equal payloads give identical bytes, so a digest of them names one result.

## The tests

`scripts/audit-payload.static.test.mjs` (envelope, order, the #1122 fixtures and cases, both engines, `serialise`), `scripts/audit-payload-markdown.static.test.mjs` (the reading rules and Markdown refusals) and `scripts/audit-payload-structured.static.test.mjs` (the structured adapter). Each test input is a copy, changed in memory, of a report in `scripts/fixtures/security-advisory/`, which stay as they are.
