---
status: accepted
---

# Consumers control CI recovery from the trusted base

The change being checked could also change its own repair permissions. The standalone skill, reusable workflows, Orchestrate and Factory therefore read the Consumer's recovery policy from the trusted base revision of the repository-root `ci-recovery.config.yml`. Missing, invalid or incompatible policy blocks automated changes. Report the problem and continue independently authorised monitoring where safe.

Add the repository-root `ci-recovery.config.yml` to the Factory's [Guarded paths](../factory/merge-gate.md#guarded-paths) as a trust anchor before enabling recovery. The gate must classify any change to this file as high risk and require a person to merge it, even for an otherwise low-risk task. Reading the trusted base protects the current run. Guarding the file prevents an automatic merge from granting wider authority to the next run.

## Separate policy from operational controls

The file selects eligible workflows, branch behaviour, notification routes and recovery limits. GitHub Actions variables select [enablement and execution settings](0065-ci-monitoring-runs-independently-of-ci-recovery.md). Factory configuration governs scheduling, Factory budgets and concurrency. Credentials and webhook secrets belong in the secret store.

## Adopt without granting extra authority

Offer CI recovery through existing CLI adoption, setup, upgrade and diagnostic paths independently of Factory. Inspect workflow triggers, jobs, permissions and commands. Recommend eligible checks, explain exclusions and require confirmation before enabling automation. A dry run shows the proposed files, configuration, variables, permissions, required credentials and unsupported capabilities without writing changes.

Presets initialise editable policy. All safeguards and explicit enablement requirements still apply.

| Preset       | Pull requests              | Default branch                |
| ------------ | -------------------------- | ----------------------------- |
| `monitor`    | Notifications only         | Tracking issue                |
| `assisted`   | Diagnosis and suggestions  | Diagnosis                     |
| `supervised` | Eligible automatic repairs | Verified suggestions          |
| `autonomous` | Eligible automatic repairs | Corrective draft pull request |

Preserve Consumer settings on upgrade. Never silently enable automation, increase limits, broaden permissions, replace policy or change models. Provide migration guidance for configuration version changes.

A Skill installer without Agent-kit adoption can investigate, suggest and make explicitly requested local corrections under the repository's instructions. Persistent automation, unattended publishing and Factory integration require the corresponding trusted infrastructure.

## Simulate decisions before enabling recovery

Support read-only simulation against historical runs. Explain classification, applicable policy, eligibility and the proposed action without publishing changes, creating issues or requesting approvals. Model use requires explicit opt-in.

## Coordinate delivery with spec 988

Record dependencies on the relevant [spec 988 work items](https://github.com/mnaimfaizy/agent-kit/issues/988) when filing implementation tickets. Monitoring, classification and standalone diagnosis can proceed independently.

| Recovery work                                                  | Shared contracts                                                                                                                                                                   |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Eligibility, issue summary and scope                           | [#989](https://github.com/mnaimfaizy/agent-kit/issues/989), [#990](https://github.com/mnaimfaizy/agent-kit/issues/990), [#991](https://github.com/mnaimfaizy/agent-kit/issues/991) |
| Risk, publication and evidence                                 | [#992](https://github.com/mnaimfaizy/agent-kit/issues/992), [#993](https://github.com/mnaimfaizy/agent-kit/issues/993), [#994](https://github.com/mnaimfaizy/agent-kit/issues/994) |
| Approval, active branch reuse and supervised scope             | [#995](https://github.com/mnaimfaizy/agent-kit/issues/995), [#996](https://github.com/mnaimfaizy/agent-kit/issues/996), [#997](https://github.com/mnaimfaizy/agent-kit/issues/997) |
| Refresh after repair, Factory holds, migration and diagnostics | [#998](https://github.com/mnaimfaizy/agent-kit/issues/998), [#999](https://github.com/mnaimfaizy/agent-kit/issues/999)                                                             |
