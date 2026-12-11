"""Contract: no workflow runs `anthropics/claude-code-action` (#843, ADR 0028).

Claude Code is `verified` on every Stage it is wired for, so each Stage runs it
on Agent-kit's Launcher. A comment that names the action counts too: it would
describe a path that is not there. Dependabot's config is read the same way, so
no ignore rule outlives the pin it was for.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ACTION = "anthropics/claude-code-action"


def files() -> list[Path]:
    workflows = sorted((ROOT / ".github" / "workflows").glob("*.y*ml"))
    assert workflows, "no workflows found"
    return [*workflows, ROOT / ".github" / "dependabot.yml"]


def test_no_workflow_names_claude_code_action() -> None:
    found = [
        f"{path.relative_to(ROOT).as_posix()}:{number}"
        for path in files()
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1)
        if ACTION in line
    ]
    assert not found, f"{ACTION} left the kit's Stages (ADR 0028): {', '.join(found)}"


if __name__ == "__main__":
    test_no_workflow_names_claude_code_action()
    print("no-claude-code-action-contract tests passed")
