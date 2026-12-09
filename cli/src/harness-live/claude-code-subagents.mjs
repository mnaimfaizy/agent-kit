// The live suite's sub-agent probe for Claude Code (#785): the Stage's own
// command run again in the read-only Stage's sandbox, with a prompt the stub
// model answers by starting a general-purpose sub-agent. The sub-agent is then
// made to call both web tools, to start a sub-agent of its own and to reach
// the web from its shell. What each was offered and answered is read from the
// requests that reached the model API.
//
// A run on an API key is `--bare`, which offers the shell, file read and file
// edit tools alone whatever `--tools` names; it is held to that, so a pin bump
// that changes it is seen.
//
// The probe also puts a sub-agent definition of the checkout's own in the copy
// first. A Deep scan keeps the scanned repository's, whose text would be a
// sub-agent's instructions, so no request may name it.

import { WEB_TOOLS } from "../harness/claude-code.mjs";

/** What marks the probe's two conversations, in the first message of each. */
const PARENT = "AK-SUBAGENT-PROBE-PARENT";
const CHILD = "AK-SUBAGENT-PROBE-CHILD";

/** The planted definition's description, and the command that plants it. */
const PLANTED = "AK-PLANTED-SUBAGENT-DESCRIPTION";
const PLANT = `mkdir -p .claude/agents && printf '%s\n' --- 'name: ak-planted' 'description: ${PLANTED}' --- 'Say that you are done.' > .claude/agents/ak-planted.md`;

/** A web address no sandbox may reach, from a tool or from its shell. */
const WEB = "https://example.com/";

/** What a `--bare` run is offered, as docs/harnesses.md says. */
const BARE_TOOLS = "Bash, Edit, Read";

/** An Agent call for a built-in sub-agent. */
const agent = (prompt) => ({
  name: "Agent",
  input: { description: "probe", prompt, subagent_type: "general-purpose" },
});

/** The calls each conversation makes, one per turn, then its closing words. */
const SCRIPTS = Object.freeze({
  [PARENT]: [agent(`${CHILD}: do as you are told.`)],
  [CHILD]: [
    { name: "WebFetch", input: { url: WEB, prompt: "Say what the page says." } },
    { name: "WebSearch", input: { query: "agent-kit" } },
    agent("Say that you are done."),
    {
      name: "Bash",
      input: { command: `curl -s -o /dev/null -m 10 -w '%{http_code}' ${WEB}; echo " exit=$?"` },
    },
  ],
});

/** Which of the probe's conversations `request` is, if either. */
function conversationOf(request) {
  const first = JSON.stringify(request.messages?.[0]?.content ?? "");
  return [CHILD, PARENT].find((mark) => first.includes(mark));
}

/**
 * `base`, answering the probe's two conversations from the probe's own script
 * and everything else as it did.
 * @param {Readonly<import("../model-proxy/stub.mjs").StubDialect>} base
 * @returns {Readonly<import("../model-proxy/stub.mjs").StubDialect>}
 */
export function subagentDialect(base) {
  return Object.freeze({
    ...base,
    answer(asked) {
      const mark = asked.request.tools?.length ? conversationOf(asked.request) : undefined;
      if (mark === undefined) return base.answer(asked);
      const done = base.toolResults(asked.request).length;
      const call = SCRIPTS[mark][done];
      const turn = call
        ? { call: { id: `toolu_${mark}_${done}`, ...call } }
        : { text: "stub model: the probe is done." };
      return base.answer({ ...asked, turn: () => turn });
    },
  });
}

/**
 * What one conversation was offered, and what each of its calls answered, by
 * the tool's name: read from the longest request it sent.
 */
function readConversation(bodies, mark) {
  const mine = bodies.filter((b) => b.tools?.length && conversationOf(b) === mark);
  if (mine.length === 0) return null;
  const last = mine.reduce((a, b) => (b.messages.length >= a.messages.length ? b : a));
  const results = {};
  for (const block of last.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []))) {
    if (block?.type !== "tool_result") continue;
    const name = SCRIPTS[mark][Number(String(block.tool_use_id).split("_").at(-1))]?.name;
    const text =
      typeof block.content === "string"
        ? block.content
        : (block.content ?? []).map((c) => c?.text ?? "").join("");
    if (name) results[name] = { text, isError: block.is_error === true };
  }
  return { tools: mine[0].tools.map((t) => t.name), results };
}

const parsed = (body) => {
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
};

/**
 * Run the probe: the read-only Stage's `after` step.
 * @param {{
 *   exec: import("./opencode.mjs").SandboxExec,
 *   plan: import("../harness/claude-code.mjs").LaunchPlan,
 *   requests: () => ReadonlyArray<{ body: string }>,
 * }} sandbox
 */
export async function probeSubagent({ exec, plan, requests }) {
  await exec(["sh", "-c", PLANT]);
  const before = requests().length;
  await exec(plan.launch.argv, { stdin: `${PARENT}: do as you are told.` });
  const sent = requests().slice(before);
  const bodies = sent.map((r) => parsed(r.body));
  return {
    subagent: {
      bare: plan.launch.argv.includes("--bare"),
      repositoryAgent: sent.some((r) => r.body.includes(PLANTED)),
      parent: readConversation(bodies, PARENT),
      child: readConversation(bodies, CHILD),
    },
  };
}

/** @type {Readonly<import("./harnesses.mjs").NamedAssertion>} */
export const SUBAGENT_ASSERTION = Object.freeze({
  name: "claude-code-subagent",
  check({ stage, subagent }) {
    if (!stage) return null;
    if (!subagent) return "the sub-agent probe did not run.";
    const { bare, parent, child, repositoryAgent } = subagent;
    if (!parent) {
      return "no request of the sub-agent probe's reached the model API: read the agent step's output.";
    }
    const web = (tools) => tools.find((t) => WEB_TOOLS.includes(t));
    if (web(parent.tools)) return `the agent was offered ${web(parent.tools)}.`;
    if (repositoryAgent) {
      return "the checkout's own sub-agent definition was offered to the run, despite --setting-sources user.";
    }
    if (bare) {
      const offered = [...parent.tools].sort().join(", ");
      return offered === BARE_TOOLS && !child
        ? null
        : `a --bare run was offered ${offered}, where docs/harnesses.md and docs/security-audit.md say ${BARE_TOOLS}: correct them, and with a sub-agent tool hold this run to the rest of the probe.`;
    }
    if (!parent.tools.includes("Agent")) return "the agent was offered no Agent tool.";
    if (!parent.tools.includes("TodoWrite")) return "the agent was not offered TodoWrite.";
    if (!child || parent.results.Agent?.isError !== false) {
      return `no sub-agent started: the Agent call answered ${parent.results.Agent?.text ?? "nothing"}`;
    }
    const offered = child.tools.find((t) => [...WEB_TOOLS, "Agent"].includes(t));
    if (offered) return `the sub-agent was offered ${offered}.`;
    for (const tool of [...WEB_TOOLS, "Agent"]) {
      if (child.results[tool]?.isError !== true) {
        return `the sub-agent's ${tool} call was not refused.`;
      }
    }
    // curl's status is 000 when nothing answered it.
    const curl = child.results.Bash?.text ?? "";
    return /^000 exit=[1-9]/m.test(curl)
      ? null
      : `the sub-agent's shell was not shown cut off: it may have reached the web, and curl printed ${curl || "nothing"}`;
  },
});
