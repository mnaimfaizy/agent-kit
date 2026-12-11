# The result of a Conflict resolution

Every Conflict resolution ends in one `result.json`, in the working folder `resolve.mjs start` was given, and in one of three kinds:

- **`resolved`**: the branch now ends in one merge commit of the base, and the tests passed on it.
- **`needs-decision`**: both sides changed behaviour and neither intent clearly wins. No commit was made.
- **`wider-paths`**: a change is needed outside the paths the resolver may change. No commit was made.

`resolve.mjs` writes the file. A host that reads it (a CI flow's trusted script, say) treats it as an unverified claim and checks it against the repository.

Check a file, or print the pull request comment for it, with:

```bash
node "<skill>/result.mjs" check <path to result.json>
node "<skill>/result.mjs" comment <path to result.json>
```

Both exit 0 on a good file. On a bad one they print each problem with its place in the file and exit 1. Exit 2 is a usage error or an unreadable file.

## Fields

Every result carries these:

| Field      | Meaning                                                                                             |
| ---------- | --------------------------------------------------------------------------------------------------- |
| `version`  | `1`. A later format change gets a new number, so an old reader refuses it instead of misreading it. |
| `result`   | `resolved`, `needs-decision` or `wider-paths`.                                                      |
| `branch`   | The branch that was resolved.                                                                       |
| `base`     | The base as it was named, such as `main` or `origin/main`.                                          |
| `base_sha` | The full SHA of the base commit that was merged, or would have been.                                |
| `from`     | The branch's head before the run: the old head.                                                     |
| `head`     | The branch's head after the run: the merge commit for `resolved`, and equal to `from` otherwise.    |

A `resolved` result adds:

| Field     | Meaning                                                                                                                                       |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `files`   | One entry per conflicted file: its `path`, the `conflict` git reported (such as `both modified`), and `kept`, what was kept in it.            |
| `outside` | Every change outside the conflicts: its `path` and `why` the build or the tests need it. Empty when there is none.                            |
| `tests`   | The test command's result: `command`, `exit_code` (always `0`, since a failing run makes no commit) and the last 2000 characters of `output`. |

A `needs-decision` result adds `questions`, one or more, each with:

| Field            | Meaning                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `question`       | What the person must decide.                                                                                            |
| `options`        | Two or more answers.                                                                                                    |
| `evidence`       | Quoted lines from both sides: `branch` and `base`, each one or more entries of a `path` and the `quote` from that side. |
| `recommendation` | The recommended `option`, counted from 1, and `why`.                                                                    |

A `wider-paths` result adds `paths`, one or more, each a `path` the resolver may not change and `why` it has to.

## Schema

The schema below is the contract. `result.mjs` reads it from this file, so the check and this page cannot disagree. Two rules it cannot say: a recommendation's `option` is no higher than the number of options, and `head` equals `from` unless the result is `resolved`.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "result.json",
  "$defs": {
    "text": { "type": "string", "pattern": "\\S" },
    "sha": { "type": "string", "pattern": "^(?:[0-9a-f]{40}|[0-9a-f]{64})$" },
    "quotes": {
      "type": "array",
      "minItems": 1,
      "items": {
        "type": "object",
        "required": ["path", "quote"],
        "additionalProperties": false,
        "properties": { "path": { "$ref": "#/$defs/text" }, "quote": { "$ref": "#/$defs/text" } }
      }
    },
    "reasons": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["path", "why"],
        "additionalProperties": false,
        "properties": { "path": { "$ref": "#/$defs/text" }, "why": { "$ref": "#/$defs/text" } }
      }
    }
  },
  "type": "object",
  "required": ["version", "result", "branch", "base", "base_sha", "from", "head"],
  "properties": {
    "version": { "const": 1 },
    "result": { "enum": ["resolved", "needs-decision", "wider-paths"] }
  },
  "oneOf": [
    {
      "type": "object",
      "required": ["files", "outside", "tests"],
      "additionalProperties": false,
      "properties": {
        "version": { "const": 1 },
        "result": { "const": "resolved" },
        "branch": { "$ref": "#/$defs/text" },
        "base": { "$ref": "#/$defs/text" },
        "base_sha": { "$ref": "#/$defs/sha" },
        "from": { "$ref": "#/$defs/sha" },
        "head": { "$ref": "#/$defs/sha" },
        "files": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "required": ["path", "conflict", "kept"],
            "additionalProperties": false,
            "properties": {
              "path": { "$ref": "#/$defs/text" },
              "conflict": { "$ref": "#/$defs/text" },
              "kept": { "$ref": "#/$defs/text" }
            }
          }
        },
        "outside": { "$ref": "#/$defs/reasons" },
        "tests": {
          "type": "object",
          "required": ["command", "exit_code", "output"],
          "additionalProperties": false,
          "properties": {
            "command": { "$ref": "#/$defs/text" },
            "exit_code": { "const": 0 },
            "output": { "type": "string" }
          }
        }
      }
    },
    {
      "type": "object",
      "required": ["questions"],
      "additionalProperties": false,
      "properties": {
        "version": { "const": 1 },
        "result": { "const": "needs-decision" },
        "branch": { "$ref": "#/$defs/text" },
        "base": { "$ref": "#/$defs/text" },
        "base_sha": { "$ref": "#/$defs/sha" },
        "from": { "$ref": "#/$defs/sha" },
        "head": { "$ref": "#/$defs/sha" },
        "questions": {
          "type": "array",
          "minItems": 1,
          "items": {
            "type": "object",
            "required": ["question", "options", "evidence", "recommendation"],
            "additionalProperties": false,
            "properties": {
              "question": { "$ref": "#/$defs/text" },
              "options": { "type": "array", "minItems": 2, "items": { "$ref": "#/$defs/text" } },
              "evidence": {
                "type": "object",
                "required": ["branch", "base"],
                "additionalProperties": false,
                "properties": {
                  "branch": { "$ref": "#/$defs/quotes" },
                  "base": { "$ref": "#/$defs/quotes" }
                }
              },
              "recommendation": {
                "type": "object",
                "required": ["option", "why"],
                "additionalProperties": false,
                "properties": {
                  "option": { "type": "integer", "minimum": 1 },
                  "why": { "$ref": "#/$defs/text" }
                }
              }
            }
          }
        }
      }
    },
    {
      "type": "object",
      "required": ["paths"],
      "additionalProperties": false,
      "properties": {
        "version": { "const": 1 },
        "result": { "const": "wider-paths" },
        "branch": { "$ref": "#/$defs/text" },
        "base": { "$ref": "#/$defs/text" },
        "base_sha": { "$ref": "#/$defs/sha" },
        "from": { "$ref": "#/$defs/sha" },
        "head": { "$ref": "#/$defs/sha" },
        "paths": { "$ref": "#/$defs/reasons", "minItems": 1 }
      }
    }
  ]
}
```

`pattern` `\S` means "not empty and not only whitespace". A commit SHA is lowercase hex, 40 characters (SHA-1) or 64 (SHA-256), never an abbreviation.

## The comment

`result.mjs comment` prints the pull request comment for a result. Its first line is a marker, so a later run, or a host, can find the comment and read what it ended in:

```text
<!-- agent-kit:conflict-resolution v=1 result=<result> base=<sha> from=<sha> head=<sha> -->
```

`v` is the result's `version`, `base` its `base_sha`, and `from` and `head` its own. Text the resolver wrote is escaped below the marker, so it cannot add a second marker or mention anyone.

For `resolved`:

```markdown
<!-- agent-kit:conflict-resolution v=1 result=resolved base=<sha> from=<sha> head=<sha> -->

## Conflict resolution: resolved

Merged `<base>` at `<sha>` into this branch (was `<sha>`, now `<sha>`). Merge commit, no force-push.

| File | Conflict | Kept |
| ---- | -------- | ---- |

**Outside the conflicts:** ...

**Checks after the merge:** ...
```

A host that sends a resolved head on to another step says so in a last line: `--factory` adds `**Factory:** back to checking`.

`needs-decision` has the same marker, then each question as **Q**, **Options**, **Evidence** and **Recommendation**, answered with `A<n>:` lines. `wider-paths` has the same marker, then each path and why.
