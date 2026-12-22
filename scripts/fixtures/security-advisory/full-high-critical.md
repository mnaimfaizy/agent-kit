## Security audit report

- **Mode:** full
- **Scope:** the whole synthetic repository at its default branch
- **Date:** 2026-12-04
- **Max severity:** critical
- **Finding count:** 2

### F1 — Synthetic token store is readable by every local user

- **Severity:** Critical
- **Evidence class:** code-path
- **Asset:** token
- **Location:** `src/store.js:40`
- **Attack path:** another local user -> reads the synthetic store file -> uses the synthetic token
- **Evidence:** the synthetic store is written without a restrictive file mode
- **Preconditions:** a shared host with more than one local user
- **Fix direction:** write the store with owner-only permissions
- **Concept id:** `synthetic-token-store-world-readable`

### F2 — Synthetic CI step runs a pull request's script with a write token

- **Severity:** High
- **Evidence class:** code-path
- **Asset:** CI
- **Location:** `.github/workflows/synthetic.yml:22`
- **Attack path:** a pull request author -> changes the synthetic script -> acts with the write token
- **Evidence:** the synthetic job checks out the head and runs its script with the token in scope
- **Preconditions:** the synthetic workflow runs on pull requests from forks
- **Fix direction:** run the head's code in a job that holds no write token
- **Concept id:** `synthetic-ci-head-script-with-token`

### Notes

- No scanner hit was considered.
- No ledger concept was skipped.
- Every area was covered.
