# The config

`comment-audit.config.yml` at the repository root holds the rules. `comment-audit.config.yaml` and `comment-audit.config.json` are also read; the first of the three that exists is used. It is written by hand and belongs to the repository. [starter.config.yml](starter.config.yml) is a copy with every rule off.

With no config file every rule is off: the gate passes and says so, and the audit only suggests.

```yaml
exclude:
  - dist/**
ledger: comment-audit.ledger.json
max_tickets_per_run: 5
rules:
  references:
    severity: fail
  header-length:
    severity: fail
    max_lines: 8
  restates-name:
    severity: warn
custom_rules:
  - name: no-todo
    pattern: [TODO, FIXME]
    scope: inline
    message: File an issue instead.
    severity: warn
```

## Keys

| Key                             | Default                     | Meaning                                                             |
| ------------------------------- | --------------------------- | ------------------------------------------------------------------- |
| `exclude`                       | none                        | Globs left out. `*` and `?` stay in a folder; `**` crosses folders. |
| `ledger`                        | `comment-audit.ledger.json` | The file of kept comments ([LEDGER.md](LEDGER.md)).                 |
| `max_tickets_per_run`           | `5`                         | The most tickets one run of `tickets.mjs` opens.                    |
| `rules.<rule>.severity`         | `off`                       | `off`, `warn` (printed only) or `fail`.                             |
| `rules.header-length.max_lines` | `8`                         | The longest file header allowed.                                    |
| `custom_rules[]`                | none                        | Your own rules, described below.                                    |

## Built-in rules

| Rule            | Flags                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `references`    | Issue, ADR and spec numbers (`#12`, `ADR 7`, `spec #3`). Links are ignored, and a file header may have one `See ADR 7` line. |
| `history`       | `previously`, `formerly`, `no longer`, `used to`.                                                                            |
| `header-length` | A file header longer than `max_lines`.                                                                                       |
| `divider`       | A line that only draws a separator, such as `// -----`.                                                                      |
| `restates-name` | A one-line comment whose words are all in the names on the next line. A candidate: `off` or `warn`, never `fail`.            |

## Custom rules

| Key        | Default                     | Meaning                                              |
| ---------- | --------------------------- | ---------------------------------------------------- |
| `name`     | required                    | Shown with each hit.                                 |
| `pattern`  | required                    | Words, a list of words, or a `/regular expression/`. |
| `scope`    | `any`                       | `header`, `doc`, `inline` or `any`.                  |
| `message`  | `matches the "<name>" rule` | What the hit says.                                   |
| `severity` | `warn`                      | `off`, `warn` or `fail`.                             |

Words match whole, in any case, even across a line break. A regular expression takes the flags `i`, `m`, `s` and `u`, and matches case unless `i` is given.

## Which comments are read

Files ending `.js`, `.mjs`, `.cjs`, `.py`, `.sh` or `.bash`. A `header` is the comment at the top of a file. A `doc` comment is a `/** */` block in JavaScript, or a full-line comment right above a definition in Python and shell. Every other comment is `inline`. Python docstrings are strings, so they are not read.

## The YAML subset

Node ships no YAML parser, so the reader takes a subset: mappings and lists indented with spaces, plain or quoted values, a list of values in brackets on one line, and `#` comments. Write a value that holds a backslash in single quotes. Anchors, multi-line strings (`|`, `>`) and `{…}` are outside it; write the config as JSON if you need them.

## Problems

A bad config is never read as a default. The gate, the audit and the ledger commands print each problem with its line and exit 2: an unknown or repeated key, a value of the wrong kind or outside its choices, a custom rule with no `name` or `pattern`, a pattern that is not a valid expression, a tab in the indentation, or anything outside the YAML subset. A ledger that is not valid JSON, or an entry with no `path` or `fingerprint`, is a problem too.
