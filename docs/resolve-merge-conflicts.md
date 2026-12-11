# Resolve merge conflicts

For a branch that conflicts with its base. The [`resolve-merge-conflicts`](../skills/resolve-merge-conflicts/SKILL.md) Portable skill runs one **Conflict resolution** in your own session, with your own harness: it merges the base into the branch as one merge commit, settles the conflicts, runs your tests, and asks you instead of choosing when both sides changed behaviour and neither intent clearly wins. It never rebases, force-pushes or pushes.

## Run it

Install it once, in your own skills directory ([Install individual skills](install-skills.md)), or adopt the kit, which copies it to `.agents/skills/resolve-merge-conflicts/` (linked from `.claude/skills/` for Claude Code). It needs Node 22 or later and `git`, and no GitHub access. From the repository, in your agent:

```text
/resolve-merge-conflicts my-branch origin/main
```

Leave the branch and base out to resolve the current branch against its pull request's base, or the default branch. Add the paths it may change to hold it to them, such as `src/ tests/`: `*` stays in one folder, `**` crosses folders, a trailing `/` is a whole folder.

Your checkout never holds a half-merged state: the merge happens in a worktree of its own. The branch moves only once the resolution is committed, so commit your own changes on it first.

## What you get

| Result           | What happened                                                                                                                      | What you do                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `resolved`       | One merge commit on your branch, tests passing, with a table of what was kept in each conflicted file and any change outside them. | Read the merge commit, then `git push`.    |
| `needs-decision` | Both sides changed behaviour. Each question comes with options, both sides quoted and a recommendation. Nothing was committed.     | Answer, and it runs again with the answer. |
| `wider-paths`    | The resolution needs a path outside the ones you gave, named with why. Nothing was committed.                                      | Widen the paths, or resolve it yourself.   |

A branch that merges cleanly has nothing to resolve, and the skill says so. If the tests can't be made to pass, it commits nothing and says why.

## For a host that runs it

The result is a versioned JSON file with a fixed schema, and a script renders the pull request comment from it, marked `<!-- agent-kit:conflict-resolution v=1 result=... -->`. Both are defined in [`RESULT.md`](../skills/resolve-merge-conflicts/RESULT.md). A host runs the skill [unattended](../skills/resolve-merge-conflicts/SKILL.md#run-unattended), treats the file as an unverified claim, and does any pushing and commenting itself. The kit's hosts are the [`agent:resolve-conflicts` flow](resolve-conflicts.md), which a label on a pull request starts, the Factory's [resolve Stage](factory/resolve.md), and an [`orchestrate`](orchestrate.md) Delegation that has to merge the default branch into its branch.

## Why a merge commit

Earlier reviews and checks were judged on the commits already on the branch, and a rebase would replace them all. The reasons behind the other rules are in the skill's [`DESIGN.md`](../skills/resolve-merge-conflicts/DESIGN.md).
