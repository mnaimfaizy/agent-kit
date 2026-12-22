## Security audit report

- **Mode:** deep
- **Scope:** the synthetic repository's recipe entry points
- **Date:** 2026-12-04
- **Max severity:** high
- **Finding count:** 1

### F1 — Synthetic import endpoint parses an archive without a size bound

- **Severity:** High
- **Evidence class:** code-path
- **Asset:** store
- **Location:** `src/import.js:52`
- **Attack path:** a signed-in user -> uploads an archive that expands without bound -> fills the synthetic disk
- **Evidence:** the synthetic importer expands every entry without a total size check
- **Preconditions:** imports are on in the synthetic configuration
- **Fix direction:** stop the import once the expanded size passes a set bound
- **Concept id:** `synthetic-import-unbounded-archive`
- **Reproduced:** no: the synthetic entry point rejected every archive of this kind

### Open questions

None.

### Notes

- No scanner hit was considered.
- No ledger concept was skipped.
- The code site was pinned down.
