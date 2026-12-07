# Ruling Ledger: 2026-11-26-12-14

### R1: Should the retry limit be 3 or configurable?

**Delegation:** d12, for #12
**Question:** The ticket names a retry limit of 3 but the config already has `retries`. Hard-code 3, or read the config?
**Options:**

1. Hard-code 3: matches the ticket word for word.
2. Read `retries` from the config, default 3: one more branch to test.

**Choice:** 2, because the config key already exists and the ticket does not forbid it
**Evidence:** src/retry.ts:14 at 1234abc; evidence/R1-1.txt
**Cites:** none
**Commits:** 1234abc
**Verdict:** upheld, 2026-11-26

### R2: Keep the old export for one release?

**Delegation:** d14, for #14
**Question:** Removing `legacyExport` breaks one caller in the examples. Keep it deprecated, or remove it now?
**Options:**

1. Remove it now and fix the example.
2. Keep it deprecated for one release.

**Choice:** 1, because the ticket says remove
**Evidence:** examples/export.ts:3 at 9abc123
**Cites:** none
**Commits:** none yet
**Verdict:** overturned → option 2, 2026-11-26, "keep it one more release"

### R3: Log the retry count at info or debug?

**Delegation:** d12, for #12
**Question:** Follows R2's deprecation note style: log the retry count at info or debug?
**Options:**

1. info
2. debug

**Choice:** 1, because R2 kept user-facing notes at info
**Evidence:** R2
**Cites:** R2
**Commits:** none yet
**Verdict:** needs re-review, 2026-11-26
