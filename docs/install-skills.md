# Install individual skills

For **Skill installers**: people who want one or more of Agent-kit's Portable skills without adopting the rest of the kit. The [`npx skills`](https://www.npmjs.com/package/skills) CLI copies a skill from a release tag into your agent's skills directory.

**If you adopt the kit, don't use this page.** A Consumer gets every Portable skill from the tag its `uses:` pins name, as a Kit-owned path (see [Adopt](adopt.md)). Installing a Kit-owned skill with `npx skills` in a Consumer turns that path into a symlink, or a junction on Windows, and `agent-kit upgrade` refuses to touch it.

## Scope

Each skill declares where it works, in its `SKILL.md` frontmatter (`metadata.agent-kit-scope`):

- **User-scope** (`user`): works from your own skills directory in any repository. Install it once with `-g`.
- **Repo-scope** (`repo`): works only inside a repository that holds its supporting files. Install it into that repository, without `-g`.

| Skill                                                                   | `agent-kit-scope` | What it needs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`address-pr-review`](../skills/address-pr-review/SKILL.md)             | `user`            | Node 22 or later, `git`, and `gh` signed in to the repository; an open pull request from a branch of that repository (not a fork).                                                                                                                                                                                                                                                                                                                                                                |
| [`code-review`](../skills/code-review/SKILL.md)                         | `user`            | Nothing; it reads the repository's Docs map and documented comment rules when it has them.                                                                                                                                                                                                                                                                                                                                                                                                        |
| [`comment-audit`](../skills/comment-audit/SKILL.md)                     | `user`            | Node 22 or later and `git`. With no `comment-audit.config.yml` it only suggests rules. Its optional CI gate, hook and [weekly audit](comment-audit.md) need it installed in the repository too; the weekly audit also runs `gh`, in GitHub Actions.                                                                                                                                                                                                                                               |
| [`explainer`](../skills/explainer/SKILL.md)                             | `user`            | Nothing; per-repository settings are optional.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| [`fix-ci`](../skills/fix-ci/SKILL.md)                                   | `user`            | Node 22 or later, `git` and `gh`; a repository with a GitHub remote and a failed check.                                                                                                                                                                                                                                                                                                                                                                                                           |
| [`instruction-drift-audit`](../skills/instruction-drift-audit/SKILL.md) | `user`            | Node 22 or later. Its optional CI gate and hook need it installed in the repository too.                                                                                                                                                                                                                                                                                                                                                                                                          |
| [`manual-qa`](../skills/manual-qa/SKILL.md)                             | `user`            | Node 22 or later, a QA Plan, and the repository's QA Stack commands or a hosted test URL; a tool that drives the plan's surface.                                                                                                                                                                                                                                                                                                                                                                  |
| [`orchestrate`](../skills/orchestrate/SKILL.md)                         | `user`            | Node 22 or later, `git` and `gh`, or `glab` on GitLab; a harness that can start other sessions or headless runs (or a person to start them); an `orchestrate.config.yml` in the repository, or answers in chat; `glab` for a `gitlab` sink too, and `ORCHESTRATE_S3_ACCESS_KEY_ID` and `ORCHESTRATE_S3_SECRET_ACCESS_KEY` for an `s3` sink; `resolve-merge-conflicts`, installed too, for a Delegation that merges a conflicting branch in (without it the Delegation raises a Decision Request). |
| [`plain-prose`](../skills/plain-prose/SKILL.md)                         | `user`            | Nothing; it reads the repository's glossary when one exists.                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| [`qa-plan`](../skills/qa-plan/SKILL.md)                                 | `user`            | Node 22 or later, `git`, and an open pull request; `gh` (or `glab` on GitLab) to read it and to deliver beyond the working copy.                                                                                                                                                                                                                                                                                                                                                                  |
| [`resolve-merge-conflicts`](../skills/resolve-merge-conflicts/SKILL.md) | `user`            | Node 22 or later and `git`; a branch that conflicts with its base, and a command that tests it.                                                                                                                                                                                                                                                                                                                                                                                                   |
| [`security-audit`](../skills/security-audit/SKILL.md)                   | `repo`            | A Threat pack (threat model and findings ledger) in the repository. Without one it stops before any work.                                                                                                                                                                                                                                                                                                                                                                                         |
| [`security-finding-triage`](../skills/security-finding-triage/SKILL.md) | `user`            | Nothing.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| [`security-response`](../skills/security-response/SKILL.md)             | `user`            | `security-finding-triage`, installed with it: its `triage` mode runs that skill. `gh` with advisory access; a gitignored `tmp/security-response/` (it offers the line).                                                                                                                                                                                                                                                                                                                           |

## Install

Replace `<tag>` with the release you want, for example `v1.0.0-beta.27` (see the [releases](https://github.com/mnaimfaizy/agent-kit/releases)). Every install names a tag: an install without one follows `main`, which no release promises anything about, and is not supported.

**An install replaces any skill you already have with the same name.** `npx skills` keeps one skill per name in each place it installs to, and replaces it without asking. Its summary lists the agents it "overwrites". Other skill collections ship skills with the same names as these (a `code-review`, say), so check first:

```bash
npx skills list -g
```

It lists each skill with its source; drop `-g` to see the skills installed in the current project. To keep the skill you have, don't install Agent-kit's one of the same name in that place.

`code-review`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill code-review -g
```

`explainer`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill explainer -g
```

`comment-audit`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill comment-audit -g
```

`instruction-drift-audit`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill instruction-drift-audit -g
```

`qa-plan`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill qa-plan -g
```

`manual-qa`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill manual-qa -g
```

`plain-prose`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill plain-prose -g
```

`orchestrate`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill orchestrate -g
```

It reads the repository's routes (what a Delegation reads first, how it commits and opens a pull request, which commands re-gate a branch) from `orchestrate.config.yml` at the repository root, and asks for them in chat when there is none, or when it leaves out what a run needs. Start from [`examples/orchestrate.config.yml`](../examples/orchestrate.config.yml). The issues it runs need the five triage labels, or your own labels mapped to them. A **Team Run** (`--spec <n> --team`), where each teammate runs the spec's tickets assigned to them with their own Chief of Staff, reads the tickets' assignees from the tracker, so each teammate needs `gh` (or `glab` on GitLab) signed in as themselves. Guide: [Orchestrate](orchestrate.md).

A Delegation that has to merge the base branch into its branch follows [`resolve-merge-conflicts`](resolve-merge-conflicts.md), so install that skill too.

`address-pr-review`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill address-pr-review -g
```

Run it from the root of the repository the pull request belongs to. It reads `address-pr-review.config.yml` there when one exists ([`ADAPTER.md`](../skills/address-pr-review/ADAPTER.md)); with none, it answers the threads `github-actions` started and works under `tmp/address-pr-review/`, which must be gitignored.

`fix-ci`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill fix-ci -g
```

Run it from the root of a repository with a GitHub remote, on a branch, pull request or run URL whose check failed. It needs no config. By default it changes, posts and retries nothing: it reads check metadata with `gh` and explains the cause, how sure it is, what it could not see and what to do next. Its suggest and correct modes are opt-in: only when you ask, it proposes a verified local patch, or applies one to your working tree. It never commits, posts or pushes.

`resolve-merge-conflicts`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill resolve-merge-conflicts -g
```

Run it from the root of the repository whose branch conflicts. It needs no config. Guide: [Resolve merge conflicts](resolve-merge-conflicts.md).

`security-audit`, from the root of the repository it audits, with no `-g`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill security-audit
```

It needs a Threat pack in that repository: a threat model and a findings ledger. Put them at `.security/threat-model.md` and `.security/findings-ledger.md`. [Security audit](security-audit.md#threat-pack) says what goes in each, and this repository's [threat model](../security/threat-model.md) and [ledger](../security/findings-ledger.md) are a worked example (kept under `security/`, which its own audit Caller names). Run by hand, the skill writes its report for you to file as a draft security advisory yourself; the automated audit flow, which files it for you, comes with adopting the kit.

`security-finding-triage`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill security-finding-triage -g
```

`security-response`, always with `security-finding-triage`:

```bash
npx skills add mnaimfaizy/agent-kit#<tag> --skill security-response --skill security-finding-triage -g
```

## Upgrade

Run the same command again with the new tag. [Releases](releases.md) says what each kind of version bump can change: a skill moving from User-scope to Repo-scope, or needing a new supporting file, only happens in a Major release.
