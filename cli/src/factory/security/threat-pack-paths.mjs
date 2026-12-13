// Where the Factory's security Caller and the Orchestrate engine read the Threat pack from the
// default branch. A module of its own, with no imports, so the engine's fix-push step and the
// sweep bundle name the paths without the checks `threat-pack.mjs` brings; `threat-pack.mjs`
// re-exports them.

export const THREAT_MODEL = "security/threat-model.md";
export const FINDINGS_LEDGER = "security/findings-ledger.md";
