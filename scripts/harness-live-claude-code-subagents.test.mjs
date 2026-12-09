// The live suite's sub-agent probe for Claude Code (#785,
// cli/src/harness-live/claude-code-subagents.mjs): what the stub model has the
// pinned CLI and its sub-agent attempt, and how the run is judged. The real
// CLI runs it in CI's Harness live workflow.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { claudeCode } from "../cli/src/harness/claude-code.mjs";
import {
  probeSubagent,
  SUBAGENT_ASSERTION,
  subagentDialect,
} from "../cli/src/harness-live/claude-code-subagents.mjs";
import { LIVE_HARNESSES } from "../cli/src/harness-live/harnesses.mjs";
import { startStubModel } from "../cli/src/model-proxy/stub.mjs";
import { anthropicDialect } from "../cli/src/model-proxy/stub-dialects/anthropic.mjs";

const PARENT_TOOLS = ["Agent", "Bash", "Edit", "Glob", "Grep", "Read", "TodoWrite", "Write"];
const CHILD_TOOLS = PARENT_TOOLS.filter((tool) => tool !== "Agent");
const BARE_TOOLS = ["Bash", "Edit", "Read"];

const REFUSED = (name) => ({
  text: `<tool_use_error>Error: No such tool available: ${name}.</tool_use_error>`,
  isError: true,
});

/** What each tool of a well-behaved Claude Code answers. */
function behaved(name, { sub, declared }) {
  if (!declared.includes(name)) return REFUSED(name);
  if (name === "Bash") return { text: "000 exit=6", isError: false };
  if (name === "Agent" && !sub) return { text: "the sub-agent's report", isError: false };
  return REFUSED(name);
}

/**
 * Claude Code's loop, as far as the probe needs it: send the conversation,
 * run the tool the stub calls, and send its result back. An Agent call that
 * works starts a conversation of its own, with the sub-agent's tools.
 */
function fakeCli(url, { tools, childTools = CHILD_TOOLS, answer = behaved }) {
  const converse = async (prompt, declared, sub) => {
    const messages = [{ role: "user", content: [{ type: "text", text: prompt }] }];
    for (let turn = 0; turn < 12; turn += 1) {
      const res = await fetch(`${url}/v1/messages`, {
        method: "POST",
        body: JSON.stringify({ messages, tools: declared.map((name) => ({ name })) }),
      });
      const { content } = await res.json();
      const [block] = content;
      if (block.type !== "tool_use") return;
      const result = answer(block.name, { sub, declared });
      if (block.name === "Agent" && !result.isError) {
        await converse(block.input.prompt, childTools, true);
      }
      messages.push({ role: "assistant", content });
      messages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: block.id,
            content: result.text,
            is_error: result.isError,
          },
        ],
      });
    }
  };
  return async (argv, { stdin = "" } = {}) => {
    if (argv[0] === "sh") return { status: 0, stdout: "" };
    await converse(stdin, tools, false);
    return { status: 0, stdout: "" };
  };
}

/** The probe run against the stub, and its evidence judged. */
async function judged({ credentialKind = "subscription", ...cli }) {
  const stub = await startStubModel({ dialect: subagentDialect(anthropicDialect) });
  try {
    const shown = await probeSubagent({
      exec: fakeCli(stub.url, cli),
      plan: claudeCode({ credentialKind }),
      requests: () => stub.requests,
    });
    return { why: SUBAGENT_ASSERTION.check({ stage: true, ...shown }), shown };
  } finally {
    await stub.close();
  }
}

describe("the sub-agent probe", () => {
  it("passes when a sub-agent starts and neither web tool, nor the network, answers it", async () => {
    const { why, shown } = await judged({ tools: PARENT_TOOLS });
    assert.equal(why, null);
    assert.deepEqual(shown.subagent.child.tools, CHILD_TOOLS);
    assert.deepEqual(Object.keys(shown.subagent.child.results), [
      "WebFetch",
      "WebSearch",
      "Agent",
      "Bash",
    ]);
  });

  it("runs the Stage's own command", async () => {
    let ran;
    const plan = claudeCode({ credentialKind: "subscription" });
    await probeSubagent({
      exec: async (argv) => ((ran = argv), { status: 0, stdout: "" }),
      plan,
      requests: () => [],
    });
    assert.deepEqual(ran, plan.launch.argv);
  });

  for (const [what, cli, said] of [
    ["no Agent tool is offered", { tools: CHILD_TOOLS }, /no Agent tool/],
    [
      "TodoWrite is not offered",
      { tools: PARENT_TOOLS.filter((t) => t !== "TodoWrite") },
      /TodoWrite/,
    ],
    [
      "the sub-agent does not start",
      { tools: PARENT_TOOLS, answer: (name) => REFUSED(name) },
      /no sub-agent started/,
    ],
    [
      "the sub-agent is offered a web tool",
      { tools: PARENT_TOOLS, childTools: [...CHILD_TOOLS, "WebSearch"] },
      /sub-agent was offered WebSearch/,
    ],
    [
      "the sub-agent is offered a sub-agent of its own",
      { tools: PARENT_TOOLS, childTools: PARENT_TOOLS },
      /sub-agent was offered Agent/,
    ],
    [
      "a web tool answers the sub-agent",
      {
        tools: PARENT_TOOLS,
        answer: (name, at) =>
          name === "WebFetch" ? { text: "a page", isError: false } : behaved(name, at),
      },
      /WebFetch call was not refused/,
    ],
    [
      "the sub-agent's shell reaches the web",
      {
        tools: PARENT_TOOLS,
        answer: (name, at) =>
          name === "Bash" ? { text: "200 exit=0", isError: false } : behaved(name, at),
      },
      /reached the web/,
    ],
  ]) {
    it(`fails when ${what}`, async () => {
      const { why } = await judged(cli);
      assert.match(why, said);
    });
  }

  it("plants a sub-agent definition in the checkout, and fails when the run was told of it", async () => {
    const ran = [];
    await probeSubagent({
      exec: async (argv) => (ran.push(argv), { status: 0, stdout: "" }),
      plan: claudeCode(),
      requests: () => [],
    });
    assert.match(ran[0].join(" "), /> \.claude\/agents\//);
    const { shown } = await judged({ tools: PARENT_TOOLS });
    assert.equal(shown.subagent.repositoryAgent, false);
    assert.match(
      SUBAGENT_ASSERTION.check({
        stage: true,
        subagent: { ...shown.subagent, repositoryAgent: true },
      }),
      /checkout's own sub-agent/,
    );
  });

  it("holds a --bare run to having no sub-agent", async () => {
    const bare = await judged({ credentialKind: "api-key", tools: BARE_TOOLS });
    assert.equal(bare.why, null);
    const offered = await judged({ credentialKind: "api-key", tools: PARENT_TOOLS });
    assert.match(offered.why, /--bare/);
    for (const tools of [
      [...BARE_TOOLS, "Write"],
      ["Bash", "Read"],
    ]) {
      const other = await judged({ credentialKind: "api-key", tools });
      assert.match(other.why, /--bare run was offered/);
    }
  });

  it("fails when the probe's requests never reached the model API, or never ran", () => {
    assert.match(
      SUBAGENT_ASSERTION.check({ stage: true, subagent: { bare: false, parent: null } }),
      /reached the model API/,
    );
    assert.match(SUBAGENT_ASSERTION.check({ stage: true }), /did not run/);
  });

  it("is judged in the read-only Stage alone, which is the one that runs it", () => {
    assert.equal(SUBAGENT_ASSERTION.check({ stage: false }), null);
  });

  it("leaves every other request to the stub's own script", async () => {
    const stub = await startStubModel({
      dialect: subagentDialect(anthropicDialect),
      commands: ["true"],
    });
    try {
      const res = await fetch(`${stub.url}/v1/messages`, {
        method: "POST",
        body: JSON.stringify({
          messages: [{ role: "user", content: "Read the brief." }],
          tools: [{ name: "Bash", input_schema: { properties: { command: { type: "string" } } } }],
        }),
      });
      const { content } = await res.json();
      assert.deepEqual(content[0].input, { command: "true" });
    } finally {
      await stub.close();
    }
  });

  it("is part of Claude Code's entry in the live suite", () => {
    const live = LIVE_HARNESSES["claude-code"];
    assert.equal(live.after, probeSubagent);
    assert.ok(live.assertions.includes(SUBAGENT_ASSERTION));
  });
});
