// The Kit-owned files the audit brief reads from the default branch. A module of its own, with no
// imports, so the engine's fix-push step and the sweep bundle name them without the harness code
// that `audit.mjs` brings; `audit.mjs` re-exports them.

/** The Kit-owned files the audit brief reads from the default branch (all under Kit-owned paths). */
export const AUDIT_SKILL = ".agents/skills/security-audit/SKILL.md";
export const AUDIT_REPORT_FORMAT = ".agents/skills/security-audit/report-format.md";
export const AUDIT_PROMPT = ".github/security-audit/prompt.md";
export const AUDIT_TRUSTED_READS = Object.freeze([AUDIT_SKILL, AUDIT_REPORT_FORMAT, AUDIT_PROMPT]);
