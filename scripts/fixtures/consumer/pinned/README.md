# Pinned Consumer fixture

A Consumer as it stands at the old tag (`OLD_TAG` of `scripts/fixtures/doctor/factory-harness.mjs`): its own
policy, pull request config and historical plans. The Callers, config, risk rules and bundle come from
that harness, pinned to the old tag. `scripts/factory-upgrade-migration.int.test.mjs` upgrades it to the
new tag and checks that nothing of the Consumer's own changes.
