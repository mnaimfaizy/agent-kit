# Design

Why the skill works the way it does. Read this before changing it.

## Boundary

The folder is the whole skill: copied alone into any repository, it runs. Scripts import only Node built-ins and each other, and nothing here names the repository it came from. Rules live in that repository's config, never in the skill.

| File                 | What it is                                                            |
| -------------------- | --------------------------------------------------------------------- |
| `comments.mjs`       | Reads the comments of a file.                                         |
| `detect.mjs`         | The one detector: text, rules and ledger in, hits out. Reads no file. |
| `config.mjs`         | Reads the config and the ledger.                                      |
| `parse.mjs`          | The YAML subset and JSON, keeping line numbers.                       |
| `repo.mjs`           | The working tree, for the audit and the ledger commands.              |
| `gate.mjs`           | Added or changed lines only.                                          |
| `audit.mjs`          | The whole repository, or one folder.                                  |
| `ledger.mjs`         | Writes the ledger.                                                    |
| `starter.config.yml` | A config with every rule off.                                         |

## Nothing is enforced without a config

What counts as an Avoidable comment differs between teams. A skill that failed a build on rules nobody chose would be switched off, so every rule starts off and a missing config means a pass.

## The gate looks at changed lines only

A repository that turns a rule on usually has thousands of old hits. Blocking on them would stop all work, so only new or edited lines count. The audit is how the old ones are found and cleaned up.

## The audit is not a gate

`audit.mjs` exits 0 whatever it finds. It is for reading, and for tools that turn its folders into work.

## Candidates stay apart

Whether a comment only restates a name is a judgment. The rule that guesses can warn but not fail, and the audit lists its hits separately so nobody deletes them in bulk.

## Suggestions are never written

The audit names rules worth having, and a person decides. A tool that edits its own rules would grow them without anyone agreeing to them.

## The ledger is keyed by text, not line

Line numbers move with every edit. A fingerprint of the comment's text, with spacing ignored, follows the comment around its file and stops matching when what it says changes, which is when the decision to keep it needs looking at again.
