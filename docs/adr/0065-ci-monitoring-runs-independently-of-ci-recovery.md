---
status: accepted
---

# CI monitoring runs independently of CI recovery

A Consumer can track failures and announce recovery without granting an agent write access or paying for model calls. Monitoring, incident tracking and notifications run without a model. A Skill installer can use `fix-ci` on its own. The normal workflow, Orchestrate and Factory share its diagnosis and verification rules.

GitHub Actions is the first CI provider. Keep provider-specific evidence collection separate from diagnosis and repair so another provider can supply the same evidence. Recovery inherits the configured Harness, model and effort unless the Consumer overrides them for this work.

Offer recovery during adoption. An upgrade alone must start no new automation or model calls. The Consumer can disable recovery (`off`), invoke it explicitly (`manual`), request automatic analysis (`diagnose`), ask for a proposed correction (`suggest`) or allow eligible corrections to be applied (`auto`).

## Use the existing workflow controls

The repository variables `AGENT_KIT_CI_MONITORING_ENABLED` and `AGENT_KIT_CI_RECOVERY_ENABLED` control deterministic monitoring and agent-driven recovery independently. Both default to off at adoption and upgrade unless explicitly enabled. Normal and Factory workflows share the recovery switch. Disabling it prevents new recovery work and blocks pending publication while enabled monitoring and notifications continue. Recheck current authority before publishing because the switch may have changed since the run began. Existing Factory controls still apply.

Both workflows accept recovery-specific Harness, model and effort settings. Resolve each independently from its recovery override, then its repository-wide setting, then the existing workflow default. An unset model or effort leaves the choice to the Harness.

## Authority follows the failed check

Before a pull request opens, a correction belongs on the implementation branch. Once a pull request exists, it belongs on that pull request's branch. A failure on the default branch can lead to a notification, a tracking issue or a Corrective pull request. Even in Factory, CI recovery can never write directly to the default branch, approve its own correction or merge it. [ADR 0041](0041-auto-merge-exists-only-in-the-factory-behind-its-merge-gate.md) governs automatic merging.

Recovery covers source validation, builds and tests. It can report deployment and release failures. It cannot retry deployments, publish releases, change infrastructure or perform rollbacks.
