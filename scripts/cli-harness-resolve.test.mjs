// Contract for harness resolution (cli/src/harness/resolve.mjs, ADRs 0022 and
// 0023): which harness a Stage runs on, from `--harness`, the Stage setting
// and the repository-wide default, and which names are refused. A Deep scan
// resolving it is held by cli-deep-scan-harness.test.mjs.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ADAPTERS } from "../cli/src/harness/adapters.mjs";
import { readHarnesses } from "../cli/src/harness/facts.mjs";
import { HARNESS_NAMES, resolveHarness } from "../cli/src/harness/resolve.mjs";

const resolve = (flag, env = {}) => resolveHarness({ stage: "deep-scan", flag, env });

describe("which harness a Stage runs on", () => {
  it("is claude-code when nothing names one", () => {
    assert.deepEqual(resolve(undefined), { harness: "claude-code", from: "the default" });
    assert.deepEqual(resolve(undefined, { AGENT_KIT_HARNESS: "" }), resolve(undefined));
  });

  it("takes --harness, then the Stage's variable, then AGENT_KIT_HARNESS", () => {
    const env = { AGENT_KIT_DEEP_SCAN_HARNESS: "codex", AGENT_KIT_HARNESS: "claude-code" };
    assert.deepEqual(resolve("claude-code", env), { harness: "claude-code", from: "--harness" });
    assert.deepEqual(resolve(undefined, env), {
      harness: "codex",
      from: "AGENT_KIT_DEEP_SCAN_HARNESS",
    });
    assert.deepEqual(
      resolve(undefined, { AGENT_KIT_DEEP_SCAN_HARNESS: "", AGENT_KIT_HARNESS: "codex" }),
      { harness: "codex", from: "AGENT_KIT_HARNESS" },
    );
  });

  it("refuses an unknown name with the accepted names, never repeating it", () => {
    for (const [flag, env, from] of [
      ["claude --x", {}, "--harness"],
      [undefined, { AGENT_KIT_DEEP_SCAN_HARNESS: "claude --x" }, "AGENT_KIT_DEEP_SCAN_HARNESS"],
      [undefined, { AGENT_KIT_HARNESS: "Codex" }, "AGENT_KIT_HARNESS"],
      ["custom:", {}, "--harness"],
      ["", {}, "--harness"],
    ]) {
      const { refused, unknown } = resolve(flag, env);
      assert.equal(unknown, true);
      assert.equal(
        refused,
        `${from} names no known harness: it is one of claude-code, codex, gemini, antigravity, opencode, cursor or custom:<name>.`,
      );
    }
  });

  it("refuses Cursor CLI for a Deep scan: the model proxy cannot front it", () => {
    const { refused, unknown } = resolve("cursor");
    assert.equal(unknown, undefined);
    assert.match(refused, /Cursor CLI, which the model proxy cannot front/);
  });

  it("refuses a harness with no adapter in this version", () => {
    const { refused } = resolveHarness({ stage: "review", flag: "cursor" });
    assert.match(refused, /no adapter in this version/);
    assert.match(refused, /claude-code and codex and gemini and antigravity and opencode/);
  });

  it("takes a Custom harness, whose file the Launcher then loads", () => {
    assert.deepEqual(resolve("custom:mine"), { harness: "custom:mine", from: "--harness" });
  });

  it("knows every harness the kit names, and has facts for each adapter", () => {
    assert.deepEqual(HARNESS_NAMES, [
      "claude-code",
      "codex",
      "gemini",
      "antigravity",
      "opencode",
      "cursor",
    ]);
    assert.deepEqual(Object.keys(ADAPTERS), [
      "claude-code",
      "codex",
      "gemini",
      "antigravity",
      "opencode",
    ]);
    assert.deepEqual(Object.keys(readHarnesses().harnesses), Object.keys(ADAPTERS));
    for (const [name, adapter] of Object.entries(ADAPTERS)) {
      assert.equal(adapter().identity.name, name);
    }
  });
});
