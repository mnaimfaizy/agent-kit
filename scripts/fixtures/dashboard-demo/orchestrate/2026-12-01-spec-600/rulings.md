# Ruling Ledger: 2026-12-01-spec-600

### R1: Paginate the export at 100 or 500 rows?

**Delegation:** d606, for #606
**Question:** The spec says "paginate the export" with no page size.
**Options:**

1. 100 rows: matches the list endpoints.
2. 500 rows: fewer round trips for large exports.

**Choice:** 1, because every other endpoint pages at 100
**Evidence:** src/api/list.ts:22 at 6060abc
**Cites:** none
**Commits:** 6061abc
**Verdict:** unreviewed

### R2: Retry the flaky upload test?

**Delegation:** d603, for #603
**Question:** QA failed on an upload that times out once in five runs.
**Options:**

1. Mark the test flaky and move on.
2. Raise the timeout in the test harness only.

**Choice:** 2, because the product timeout is not in scope
**Evidence:** evidence/R2-1.txt
**Cites:** none
**Commits:** 6032abc
**Verdict:** upheld, 2026-12-01

### R3: Rename the setting now?

**Delegation:** d609, for #609
**Question:** The spec renames `maxRows` to `pageSize`; two callers still use the old name.
**Options:**

1. Rename everywhere now.
2. Keep `maxRows` as an alias.

**Choice:** 1, because the spec says rename
**Evidence:** src/settings.ts:8 at 6090abc
**Cites:** none
**Commits:** 6091abc
**Verdict:** overturned → option 2, 2026-12-01, "keep the alias"

### R4: Follow R3 in the CLI flags?

**Delegation:** d610, for #610
**Question:** The CLI flag `--max-rows` mirrors the setting R3 renamed.
**Options:**

1. Rename the flag to `--page-size`.
2. Keep both flags.

**Choice:** 1, as R3 did
**Evidence:** R3
**Cites:** R3
**Commits:** none yet
**Verdict:** needs re-review, R3 was overturned
