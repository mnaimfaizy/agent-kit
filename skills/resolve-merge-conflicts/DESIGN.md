# Resolve merge conflicts design

Why the skill is shaped the way it is. The skill carries this file so its rules keep their reasons in any repository it is copied into.

Load it when changing the skill, or when a rule in [SKILL.md](SKILL.md) or [RESULT.md](RESULT.md) needs its reason.

## Boundary

The skill answers one question: _what does this branch look like with its base merged in, and if that cannot be known, what must a person decide?_

- **One procedure, many hosts.** It works with no CI at all, run by a person in any repository. A CI flow or an orchestrating agent is a host for it: it gives the branch, the base and the paths, and keeps for itself what an unattended agent must not be trusted with (pushing, speaking on the pull request).
- **Portable.** The scripts import only Node built-ins and each other. The repository's tests are found in its own instructions, not named here.
- **Never pushes.** The result is a local merge commit. Pushing it is the person's decision, or the host's.
- **Not a reviewer and not a builder.** It does not improve the branch, finish its feature or fix a bug it noticed on the way.

## Glossary

The same words as the glossary of the repository this skill ships from.

**Conflict resolution**:
One run that merges the base branch into a pull request's branch and settles the conflicts, changing only what the conflicts and a passing build need; where both sides changed behaviour and neither intent clearly wins, it asks a person instead of choosing. Never a rebase or a force-push.
_Avoid_: rebase, conflict fix, merge fix

## Merge, never rebase

Earlier reviews and checks were judged on the branch's commits. A rebase replaces them all, so nobody can say what was reviewed, and it needs a force-push that can silently drop someone else's work. A merge commit adds one commit whose diff is exactly the resolution, so a reviewer reads that and nothing else.

## Only what the conflicts and the build need

A merge commit is read less carefully than any other, because it is expected to hold nothing new. Anything else changed inside it is a change nobody reviews. So every change outside the conflicted hunks is listed with why, and `resolve.mjs` refuses one that is not: it compares the worktree against what the merge alone produced.

## Ask instead of choosing

When one side changed behaviour and the other moved, renamed or reformatted the same lines, both intents can be kept, and the resolver keeps them. When both changed what the code does, in ways that cannot both hold, picking one silently discards a decision somebody made. The resolver can't know which, so it asks, with both sides quoted and a recommendation, and commits nothing: a half-resolved branch is worse than a conflicted one.

## A script holds the guarantees

The judgment (what each side meant, what to keep) is the agent's. What must hold whatever the agent decides is in `resolve.mjs`: the branch moves only forward, only to a merge commit of exactly the old head and the base; no commit without passing tests; no commit that touches a path the resolver may not change, or a file its notes do not list; and no commit at all for `needs-decision` or `wider-paths`.

## A worktree of its own

The merge happens in a worktree under the working folder, so the person's checkout never holds a half-merged state, and giving up is deleting a folder. The branch's checkout, if there is one, is moved forward only at the end, and only from a clean state.

## A strict result

The result is read by a person here, and by a trusted step in a CI host that must not trust the agent's prose. So it is JSON with a version, checked against the schema in [RESULT.md](RESULT.md), and the pull request comment is rendered from it by a script rather than written by the agent.
