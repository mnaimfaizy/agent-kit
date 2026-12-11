// The resolve-merge-conflicts skill's files, which the Launcher's resolve Stage requires as
// inputs and the Factory's trusted steps hand it. A leaf module, so the Kit-owned bundle
// can take it.

/** The skill's files the Stage needs as inputs. */
export const SKILL_FILES = Object.freeze(["SKILL.md", "RESULT.md", "resolve.mjs", "result.mjs"]);
