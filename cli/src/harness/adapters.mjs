// The Harness adapters the kit ships (ADR 0027), by harness name: each takes a
// Stage request and returns its launch plan.

import { antigravity } from "./antigravity.mjs";
import { claudeCode } from "./claude-code.mjs";
import { codex } from "./codex.mjs";
import { cursor } from "./cursor.mjs";
import { loadedCustom } from "./custom/registry.mjs";
import { gemini } from "./gemini.mjs";
import { opencode } from "./opencode.mjs";

/** @type {Readonly<Record<string, (request?: object) => import("./claude-code.mjs").LaunchPlan>>} */
export const ADAPTERS = Object.freeze({
  "claude-code": claudeCode,
  codex,
  gemini,
  antigravity,
  opencode,
  cursor,
});

/**
 * `harness`'s adapter: the kit's own, or a Custom harness's once its file is
 * loaded from the trusted commit (harness/resolve.mjs).
 * @param {string} harness
 */
export const adapterFor = (harness) => loadedCustom(harness)?.adapter ?? ADAPTERS[harness];

/** The harness a Stage runs on when no setting names one (ADR 0022). */
export const DEFAULT_HARNESS = "claude-code";
