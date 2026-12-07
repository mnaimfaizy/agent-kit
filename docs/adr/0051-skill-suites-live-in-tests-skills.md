---
status: accepted
---

# A Portable skill's suites live in tests/skills/, not in its folder

A Portable skill's folder, `skills/<name>/` ([ADR 0049](0049-portable-skills-live-in-skills-and-maintainer-skills-in-dot-agents-skills.md)), holds only what the skill runs: SKILL.md, the documents it links, its scripts and the assets they read. Its `*.test.mjs` suites and their fixtures live in `tests/skills/<name>/`.

Every route a skill takes to a Consumer copies its folder whole: `init` and `upgrade` copy each Kit-owned path and `doctor` compares its git tree hash, the documented copy loop runs `cp -R`, and `npx skills add` copies the folder with no ignore file or per-file exclude ([ADR 0002](0002-offer-portable-skills-to-skill-installers-via-npx-skills.md)). With suites beside the scripts, 102 of the 193 files Consumers got were tests and fixtures no Consumer runs. Moving them out of the folder fixes all three routes at once, with no new manifest format and no change to `doctor`.

- **Layout.** `tests/skills/<name>/` mirrors `skills/<name>/`. A suite reaches the skill as `../../../skills/<name>/` (imports, and a `SKILL` path for files it reads or runs) and its fixtures beside itself, so the two folders copied side by side under any root work the same as in the repository.
- **Portability still proven.** The skill-portability contract copies each User-scope skill folder alone outside every repository, copies its suites beside it as `tests/skills/<name>/`, and runs them against that copy. `instruction-drift-audit`'s own portability suite does the same.
- **Held by a contract test.** `scripts/skill-suites-contract.test.py` fails on any `*.test.mjs` or `fixtures/` under `skills/`, on a skill with scripts and no suite in `tests/skills/<name>/`, and on a suite folder with no skill. CI and `npm test` run `tests/skills/*/*.test.mjs`.
- **Skill installers no longer get the suites.** A Consumer who edited a skill's adapter can no longer run its contract suites from their copy; the suites stay in the tag, in `tests/skills/<name>/`.

## Considered options

- **Exclude tests when copying** (an exclusion in `kit-owned-paths.txt`): impossible for `npx skills`, which has no ignore mechanism; it needs a new manifest format older CLIs refuse, a subset tree hash for `doctor` and `init`, and a filter in the copy loop, three places to drift apart.
- **A built copy of each skill at release:** a second copy of every skill, which ADR 0002 and ADR 0049 rule out, and dogfooding would run something other than what Consumers get.
- **Keep shipping the suites and record why:** unread files cost an agent no context, but Consumers still carry 1.3 MB of tests they never run.
