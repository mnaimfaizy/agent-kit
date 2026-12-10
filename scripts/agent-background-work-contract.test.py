"""Contract test: no agent can end its run waiting on background work (#92).

A scheduled audit called the Agent tool, which started a background subagent,
then ended its turn with "Waiting for the agents to complete." The run ended,
no report was written, and the audit failed with "Empty report".

Every Claude Code agent now runs on the Launcher (#843), whose adapter sets
CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1, so a subagent can only run in the
foreground, and names the only tools the agent has.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ADAPTER = ROOT / "cli" / "src" / "harness" / "claude-code.mjs"
# Tools that can leave a run waiting or reach outside it.
NEVER_IN_CI = (
    "ScheduleWakeup",
    "CronCreate",
    "RemoteTrigger",
    "SendMessage",
    "Workflow",
    "Monitor",
    "PushNotification",
)
AUDIT_PROMPT = ROOT / ".github" / "security-audit" / "prompt.md"


def test_the_launcher_names_none_of_the_scheduling_tools() -> None:
    adapter = ADAPTER.read_text(encoding="utf-8")
    tools = adapter.split("export const TOOLS = Object.freeze([", 1)[1].split("]);", 1)[0]
    assert '"Read"' in tools
    for tool in NEVER_IN_CI:
        assert f'"{tool}"' not in tools, tool


def test_the_launcher_disables_background_tasks_for_the_audit() -> None:
    assert '"CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1",' in ADAPTER.read_text(encoding="utf-8")


def test_the_audit_prompt_says_it_must_finish_in_one_turn() -> None:
    prompt = AUDIT_PROMPT.read_text(encoding="utf-8")
    assert "Finish the whole audit in this one turn" in prompt
    assert "no background agents" in prompt


if __name__ == "__main__":
    test_the_launcher_names_none_of_the_scheduling_tools()
    test_the_launcher_disables_background_tasks_for_the_audit()
    test_the_audit_prompt_says_it_must_finish_in_one_turn()
    print("agent background-work contract: ok")
