---
status: proposed
---

# Rules every workflow keeps are checked once, from one table

Rules that hold for every workflow were each written into the contract test of the workflow they guarded: SHA pinning in about nine suites with three different patterns, `persist-credentials: false` in about twenty. A new workflow got none of them unless its author copied them, and some, such as event text in a `run:` script, no test held for any workflow. So such a rule is written once, in one table, and checked against every `.github/workflows/*.yml` and `examples/*-caller.yml`.

- **One table, read with the product's parser.** A static Test layer suite reads each workflow with `cli/src/yaml-subset.mjs` ([ADR 0060](0060-tests-are-written-in-node-and-python-suites-move-by-issue.md)) and applies every rule in the table to it. A new workflow is covered the moment it is added.
- **The first rules.** Every `uses:` is pinned to a full SHA; every checkout sets `persist-credentials: false`; every workflow has a top-level `permissions:` and grants only `read` there; only `publish-cli.yml` grants `id-token: write`; no `${{ }}` expression appears in a `run:` script; no step uploads, caches or attests; no event text (a title, a body, `head_ref`) reaches `run:`, `if:` or `with:`; and a workflow a pull request triggers has a concurrency group.
- **Each exception is an entry in the table**, naming the rule, the file, the step and why. `security-audit-reusable.yml`'s "Optional consumer scanner command" runs `${{ inputs.scan_command }}` because running the Consumer's own command is what the step is for. An exception whose step no longer exists fails the suite, so none outlives its reason. A rule that starts with known breaches, such as the concurrency group, lists them as exceptions to be closed.
- **Rules that differ by workflow stay in its own suite:** exact permission sets, timeout budgets, step order and specific inputs.
- **A rule replaces its copies in the pull request that adds it.** That pull request deletes each assertion the rule makes redundant and lists it beside the table entry that holds it now, so a reviewer can see nothing was lost.
- **zizmor runs beside actionlint** in the lint job, for the injection and permission findings a hand-written table would miss.

## Considered options

- **Keep each rule in each workflow's suite:** the copies had already drifted into three pinning patterns, and coverage of a new workflow depended on its author remembering every rule.
- **Mark exceptions with a comment on the step:** spread across thirty-one files, easy to copy along with a step, and nothing notices when the reason is gone.
- **zizmor alone:** it knows nothing of the kit's own rules, such as no uploads in a private job, or `id-token` only on the publish path.
