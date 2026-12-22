## Security audit report

- **Mode:** pr
- **Scope:** the synthetic pull request's diff
- **Date:** 2026-12-04
- **Max severity:** high
- **Finding count:** 1

### F1 — Synthetic upload handler joins a user path without a check

- **Severity:** High
- **Evidence class:** code-path
- **Introduced:** yes
- **Asset:** store
- **Location:** `src/upload.js:30`
- **Attack path:** a signed-in user -> names a path outside the upload folder -> overwrites a synthetic file
- **Evidence:** the new synthetic handler joins the name it is given to the folder and writes there
- **Preconditions:** uploads are on in the synthetic configuration
- **Fix direction:** resolve the path and refuse one outside the upload folder
- **Concept id:** `synthetic-upload-path-join`

### Notes

- No scanner hit was considered.
- No ledger concept was skipped.
- Every changed file was covered.
