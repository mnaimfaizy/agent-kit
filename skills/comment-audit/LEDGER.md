# The ledger: comments someone kept

The ledger is a committed JSON file of comments a person or agent reviewed and decided to keep, though a rule flags them. The gate and the audit pass over them. Its path is the config's `ledger`, by default `comment-audit.ledger.json`.

```json
{
  "entries": [
    {
      "path": "src/billing/tax.mjs",
      "fingerprint": "9f2c1e0b7a4d5c36",
      "reason": "The vendor requires this number in the source.",
      "by": "Sam Doe",
      "at": "2026-01-31"
    }
  ]
}
```

| Field         | Meaning                                                   |
| ------------- | --------------------------------------------------------- |
| `path`        | The file, from the repository root, with forward slashes. |
| `fingerprint` | A hash of the comment's text with all spacing ignored.    |
| `reason`      | Why it stays.                                             |
| `by`          | Who decided: `--by`, or else `git config user.name`.      |
| `at`          | The date it was recorded.                                 |

Only `path` and `fingerprint` are needed to match, so an entry written by hand without `by` or `at` still works.

## What an entry covers

An entry covers every comment in that file with that text. Moving the comment within the file, or re-wrapping or re-indenting it, keeps the match. Editing its words, or renaming the file, ends it: the comment is flagged again and has to be judged again.

## Commands

```bash
node "<skill>/ledger.mjs" add <path>:<line> --reason "<why it stays>" [--by <name>]
```

Records the comment on that line, read from the working tree. `<path>` is from the repository root, in the case git has it. Adding one the ledger already holds replaces its reason, name and date.

```bash
node "<skill>/ledger.mjs" prune
```

Drops each entry whose comment is no longer in its file, and prints what it dropped.

Both take `--repo <dir>`, exit 0 when done and 2 on a bad config, a bad ledger or a wrong call. Neither touches anything but the ledger file.

The gate reads the ledger from the same snapshot as the code, so stage the ledger with the comment it covers.
