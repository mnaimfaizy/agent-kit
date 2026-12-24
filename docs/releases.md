# Releases

Agent-kit releases are whole-kit snapshots, not partial artifacts.

## Release identity

- Tag form: `vX.Y.Z` or `vX.Y.Z-<stage>.N`
- First public stable line starts at `v1.0.0` (no `0.x`)
- Every tag is immutable and represents the full kit:
  - reusable workflows
  - shipped skills
  - docs
  - Copilot archive assets (when present)
  - the `@mnaimfaizy/agent-kit` npm CLI (`cli/`), published from the tag with the same version (`v1.0.0-beta.24` → `1.0.0-beta.24`); the package holds CLI code only and reads kit files from the tag

Each release is paired with a GitHub Release entry.

Every tag's Portable skills are also installable one at a time with `npx skills`, from that tag (`npx skills add mnaimfaizy/agent-kit#<tag> --skill <name>`; see [Install individual skills](install-skills.md)). That is the same tag, not a separate artifact.

## What is intentionally not shipped

- no floating major/minor tags (no moving `v1` or `v1.2`)
- no binaries (the npm package is CLI code, not a build of the kit)
- no skills zip bundle
- no Marketplace listing

## SemVer policy (consumer contract first)

One SemVer line covers both workflows and skills.
The strongest Consumer-facing change determines the bump.

- **Major**: Consumer contract break (required caller changes, renamed workflow path, removed input/output, required new permission/secret, incompatible workflow/skill contract).
- **Minor**: additive capability that keeps old callers and copied skills working (new optional input, new reusable job, additive skill section).
- **Patch**: fixes/polish with no contract break.

Skill installers get the same skill contract as Consumers. For a skill's scope (`metadata.agent-kit-scope`, see [Install individual skills](install-skills.md#scope)):

- a skill moving from User-scope to Repo-scope, or gaining a new required supporting file, is **Major**: an existing install stops working;
- a skill moving from Repo-scope to User-scope is **Minor**: existing installs keep working, and it can now also be installed with `-g`.

## Pre-release stages

Pre-release suffixes:

- `-alpha.N`
- `-beta.N`
- `-rc.N`

Stage order for one target version is:

`alpha -> beta -> rc -> stable`

Do not move backward within a target version.

## Notes and changelog requirements

- Stable, beta, and rc releases require user-facing release notes.
- Alpha release notes are optional.
- `CHANGELOG.md` must include an entry for each stable, beta, and rc release.
- Notes summarize contract-impacting changes; they are not a raw commit dump.

## Migration notes for a release that changes a versioned contract

A release that changes a contract a Consumer owns (the plan header, `.github/agent-kit/implementation.json`, the risk rules, `.github/agent-kit/pull-request.yml`, the evidence policy, a workflow pin) gets, beside its CHANGELOG line, a migration note: what changes, whether `agent-kit upgrade` handles it, and the Consumer action. `agent-kit doctor --ci` after the upgrade names each contract with a recovery step, and `agent-kit upgrade --tag <old-tag>` rolls the pins and Kit-owned paths back. The worked example is [Factory upgrade](factory/upgrade.md#migration-examples). A contract with a fallback, such as a plan with no `plan_version`, keeps reading old files: say so in the note.

## CI recovery in a release

A release that touches CI recovery adds no version bump of its own and enables nothing: the policy file and the two repository variables are the Consumer's, and `agent-kit upgrade` and a rollback leave them as they are ([upgrade](factory/upgrade.md#ci-recovery-settings)). Its notes say, in plain words, what can and cannot be turned on with that release, and name the opt-in a Consumer must make. A release that only adds a library, with nothing connected, says that nothing runs. A change to the policy's version number is a migration note like any contract change above.

## Broken releases

Tags are never moved or deleted, even when broken. A fix ships as the next tag, and the CHANGELOG plus the GitHub Release body of the broken tag say so.

| Tag              | Status | Reason                                                                                          | Use instead      |
| ---------------- | ------ | ----------------------------------------------------------------------------------------------- | ---------------- |
| `v1.0.0-alpha.1` | Broken | Reusable workflows declare the reserved `github_token` secret; the audit also had a YAML error. | `v1.0.0-alpha.3` |
| `v1.0.0-alpha.2` | Broken | Reserved `github_token` secret; invalid `vulnerability-alerts` permission in the audit.         | `v1.0.0-alpha.3` |

## Cutting a release

Maintainers prepare a release on a branch with `scripts/prepare-release.sh` and cut the tag from the default branch with `scripts/cut-release.sh`, following `docs/cutting-releases.md`. The tag push creates the GitHub Release. The first public Pre-release on the `1.0.0` line was `v1.0.0-alpha.1`.
