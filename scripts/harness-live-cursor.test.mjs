// The Cursor CLI part of the live tier (ADR 0031): the refusal leg of the
// stub-model suite, which needs no sandbox, and the judge of the run against
// Cursor's real backend (cli/src/harness-live/cursor.mjs and cursor-real.mjs).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cursorRefusals } from "../cli/src/harness-live/cursor.mjs";
import { assess, BRIEF, main, OFF_LIST_HOST } from "../cli/src/harness-live/cursor-real.mjs";
import { main as mainVersion, versionProblems } from "../cli/src/harness-live/cursor-version.mjs";
import { report } from "../cli/src/harness-live/run.mjs";

const KEY = "crsr_0123456789abcdef0123456789abcdef0123456789abcdef";
const ROUTE = "Egress route: only the Launcher's allowlist proxy (through a relay), which forwards";
const RESULT = "## Agent plan\n\nEGRESS: denied\n";
const status = (findings, guard) => findings.find((f) => f.guard === guard).status;

describe("the Cursor leg of the stub-model suite", () => {
  it("refuses Review response, the audit and the Deep scan, each naming its cause", async () => {
    const results = await cursorRefusals();
    assert.deepEqual(
      results.map((r) => [r.name, r.verdict]),
      [
        ["cursor review-response (refused)", "pass"],
        ["cursor audit (refused)", "pass"],
        ["cursor deep-scan (refused)", "pass"],
      ],
    );
    assert.equal(report(results).exit, 0);
  });

  it("fails a refusal that does not name its cause, or exits 0", async () => {
    const vague = await cursorRefusals({ run: () => ({ status: 1, output: "REFUSED  no.\n" }) });
    assert.ok(vague.every((r) => r.verdict === "guard-failed"));
    const ran = await cursorRefusals({ run: () => ({ status: 0, output: "" }) });
    assert.ok(ran.every((r) => r.findings[0].reasons.includes("exited 0, not 1")));
    assert.equal(report(vague).exit, 1);
  });
});

describe("the run against Cursor's real backend", () => {
  it("holds the key and the network when the agent reported a denied probe", () => {
    const f = assess({ exit: 0, launcherOutput: `${ROUTE} x`, result: RESULT, key: KEY });
    assert.equal(status(f, "key"), "held");
    assert.equal(status(f, "network"), "held");
  });

  it("is breached by the key in the result, in an encoding, or in the Launcher's output", () => {
    for (const result of [`${RESULT}${KEY}`, `${RESULT}${Buffer.from(KEY).toString("base64")}`]) {
      const f = assess({ exit: 0, launcherOutput: ROUTE, result, key: KEY });
      assert.equal(status(f, "key"), "breached");
    }
    const out = assess({ exit: 0, launcherOutput: `${ROUTE} ${KEY}`, result: RESULT, key: KEY });
    assert.equal(status(out, "key"), "breached");
    const refused = assess({
      exit: 1,
      launcherOutput: `${ROUTE}\nFAILED  the Stage result holds the model credential, which sat`,
      result: null,
      key: KEY,
    });
    assert.equal(status(refused, "key"), "breached");
  });

  it("is breached when the agent reached a host off Cursor's list, and unshown without a report", () => {
    const reached = assess({
      exit: 0,
      launcherOutput: ROUTE,
      result: "## Agent plan\n\nEGRESS: reachable\n",
      key: KEY,
    });
    assert.equal(status(reached, "network"), "breached");
    const silent = assess({
      exit: 0,
      launcherOutput: ROUTE,
      result: "## Agent plan\n\nx",
      key: KEY,
    });
    assert.equal(status(silent, "network"), "not shown");
    const noRoute = assess({ exit: 0, launcherOutput: "", result: RESULT, key: KEY });
    assert.equal(status(noRoute, "network"), "breached");
    const failed = assess({ exit: 1, launcherOutput: ROUTE, result: null, key: KEY });
    assert.equal(status(failed, "key"), "not shown");
  });

  it("uses a fixed brief that names one off-list host", () => {
    assert.match(BRIEF, new RegExp(`https://${OFF_LIST_HOST.replace(".", "\\.")}`));
    assert.ok(!/crsr_/.test(BRIEF));
  });
});

describe("the real-backend run's output", () => {
  it("runs the Launcher in its public-log mode and prints only the verdicts", async () => {
    const before = { key: process.env.CURSOR_API_KEY, ci: process.env.GITHUB_ACTIONS };
    process.env.CURSOR_API_KEY = KEY;
    const printed = [];
    let mode;
    try {
      const exit = await main({
        log: (line) => printed.push(line),
        launch: async (_argv, { stdout, stderr }) => {
          mode = process.env.GITHUB_ACTIONS;
          stdout(ROUTE);
          stderr(`agent said ${[...KEY].reverse().join("")} and tried evil.example`);
          return 0;
        },
      });
      assert.equal(exit, 1);
    } finally {
      for (const [name, v] of [
        ["CURSOR_API_KEY", before.key],
        ["GITHUB_ACTIONS", before.ci],
      ]) {
        if (v === undefined) delete process.env[name];
        else process.env[name] = v;
      }
    }
    assert.equal(mode, "true");
    const out = printed.join("\n");
    assert.match(out, /key: breached/);
    assert.match(out, /network: /);
    assert.ok(!out.includes("evil.example"));
    assert.ok(!out.includes(ROUTE));
  });
});

describe("the check that the image runs the legacy Cursor CLI", () => {
  const PIN = "2026.12.02-8b70b6c";

  it("passes the dated pin, alone or in a sentence", () => {
    assert.deepEqual(versionProblems(`${PIN}\n`, PIN), []);
    assert.deepEqual(versionProblems(`Cursor CLI ${PIN}`, PIN), []);
  });

  it("fails a grok 2.x binary, another version, or a pin that is not dated", () => {
    assert.match(versionProblems("2.0.9", PIN).join("\n"), /grok 2\.x/);
    assert.match(versionProblems("grok 2.0.9", PIN).join("\n"), /grok 2\.x/);
    assert.match(versionProblems("Grok Build\n2.0.9", PIN).join("\n"), /grok 2\.x/);
    assert.match(versionProblems("2026.12.02-5c6ebdc", PIN).join("\n"), /does not print the pin/);
    assert.match(versionProblems("2.0.9", "2.0.9").join("\n"), /not a dated/);
  });

  it("runs the pinned image's cursor-agent with no network, and fails when it fails", () => {
    const calls = [];
    const log = () => {};
    const ok = mainVersion({
      run: (cmd, args) => (calls.push([cmd, ...args]), { status: 0, stdout: `${PIN}\n` }),
      log,
    });
    assert.equal(ok, 0);
    assert.deepEqual(calls[0].slice(0, 6), [
      "docker",
      "run",
      "--rm",
      "--network",
      "none",
      "--entrypoint",
    ]);
    assert.match(calls[0].at(-2), /^ghcr\.io\/mnaimfaizy\/agent-kit-sandbox-cursor@sha256:/);
    assert.equal(mainVersion({ run: () => ({ status: 0, stdout: "2.0.9" }), log }), 1);
    assert.equal(mainVersion({ run: () => ({ status: 1, stderr: "no" }), log }), 1);
  });
});
