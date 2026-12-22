## Security audit report

- **Mode:** full
- **Scope:** the whole synthetic repository at its default branch
- **Date:** 2026-12-04
- **Max severity:** medium
- **Finding count:** 1

### F1 — Synthetic status route answers before the session check

- **Severity:** Medium
- **Evidence class:** missing-control
- **Asset:** IPC
- **Location:** `src/status.js:12`
- **Attack path:** a local user -> calls the status route -> reads the synthetic build id
- **Evidence:** the synthetic handler returns its state before it checks the session
- **Preconditions:** the status route is on in the synthetic configuration
- **Fix direction:** check the session before the handler answers
- **Concept id:** `synthetic-status-route-before-session`

### Notes

- No scanner hit was considered.
- No ledger concept was skipped.
- Every area was covered.
