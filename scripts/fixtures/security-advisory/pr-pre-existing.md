## Security audit report

- **Mode:** pr
- **Scope:** the synthetic pull request's diff
- **Date:** 2026-12-04
- **Max severity:** high
- **Finding count:** 2

### F1 — Synthetic session cookie is sent without the secure flag

- **Severity:** High
- **Evidence class:** missing-control
- **Introduced:** no
- **Asset:** token
- **Location:** `src/session.js:8`
- **Attack path:** an on-path observer -> reads the synthetic cookie over plain HTTP -> reuses the session
- **Evidence:** the synthetic cookie is set without the secure flag, as it was on the base
- **Preconditions:** the synthetic service is reachable over plain HTTP
- **Fix direction:** set the secure flag on the session cookie
- **Concept id:** `synthetic-session-cookie-insecure`

### F2 — Synthetic log line includes the request's query string

- **Severity:** Medium
- **Evidence class:** code-path
- **Introduced:** no
- **Asset:** store
- **Location:** `src/log.js:15`
- **Attack path:** a reader of the synthetic logs -> finds a reset code in a query string -> resets an account
- **Evidence:** the synthetic logger writes the whole URL, as it did on the base
- **Preconditions:** logs are readable by more people than the service
- **Fix direction:** log the path without its query string
- **Concept id:** `synthetic-log-query-string`

### Notes

- No scanner hit was considered.
- No ledger concept was skipped.
- Every changed file was covered.
