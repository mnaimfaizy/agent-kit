"""Contract for the harness preflight in the Stage reusable workflows (#458,
ADRs 0027, 0028 and 0030): the effort rule, the Support Level the run summary
shows, and the Proving run flag no workflow exposes.

Two seams: each workflow parsed as YAML, and its check step's own script, run
under bash. What the steps hold is compared with `cli/harnesses.json`.
"""

import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
HARNESSES = json.loads((ROOT / "cli" / "harnesses.json").read_text(encoding="utf-8"))["harnesses"]
CLAUDE = HARNESSES["claude-code"]
# Each workflow's Stage as harnesses.json names it, and its variable token.
STAGES = {
    "agent-plan-reusable.yml": ("plan", "PLAN"),
    "agent-implement-reusable.yml": ("implement", "IMPLEMENT"),
    "agent-review-reusable.yml": ("review", "REVIEW"),
    "agent-review-response-reusable.yml": ("review-response", "REVIEW_RESPONSE"),
    "agent-resolve-conflicts-reusable.yml": ("resolve", "RESOLVE"),
    "security-audit-reusable.yml": ("security-audit", "SECURITY_AUDIT"),
    "deep-scan-reusable.yml": ("deep-scan", "DEEP_SCAN"),
}
# The Stages whose check step chooses the Launcher. The resolve Stage's check
# step has no choice to make: that Stage only ever runs through the Launcher.
# Every Stage's run summary, the security Stages' included, is written by the
# CLI: `agent-kit stage` and `agent-kit deep-scan` (cli-stage-*.test.mjs,
# cli-deep-scan-support.int.test.mjs).
LAUNCHER_STAGES = [
    name for name, (stage, _) in STAGES.items() if stage not in ("deep-scan", "security-audit", "resolve")
]
RESOLVE = "agent-resolve-conflicts-reusable.yml"
AUDIT = "security-audit-reusable.yml"


def workflow(name: str) -> dict:
    data = yaml.safe_load((WORKFLOWS / name).read_text(encoding="utf-8"))
    # PyYAML reads the bare `on:` key as the boolean True.
    data["on"] = data.pop(True)
    return data


def check_step(name: str) -> dict:
    found = [step for job in workflow(name)["jobs"].values() for step in job["steps"] if step.get("id") == "settings"]
    assert len(found) == 1, f"{name}: one check step"
    return found[0]


def run_check(
    name: str, effort: str = "", inherited: bool = False, harness: str = "claude-code", own_repository: bool = False
) -> tuple[subprocess.CompletedProcess, dict[str, str], str]:
    """The check step's result, its outputs and the run summary it wrote."""
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "step.sh"
        script.write_text(check_step(name)["run"], encoding="utf-8", newline="\n")
        output = Path(tmp) / "github_output"
        summary = Path(tmp) / "github_step_summary"
        output.write_text("", encoding="utf-8")
        summary.write_text("", encoding="utf-8")
        env = {
            **os.environ,
            "HARNESS": harness,
            "HAS_OPENAI_KEY": "true",
            "HAS_GEMINI_KEY": "true",
            "HAS_CURSOR_KEY": "true",
            "MODEL": "",
            "EFFORT": effort,
            "EFFORT_INHERITED": str(inherited).lower(),
            "HAS_OAUTH_TOKEN": "false" if name == "deep-scan-reusable.yml" else "true",
            "HAS_API_KEY": "true",
            "IS_FORK": "false",
            "KIT_REPOSITORY": str(own_repository).lower(),
            "SETUP_MINUTES": "20",
            "SCAN_MINUTES": "60",
            "MAX_TURNS": "200",
            "MAX_TOKENS": "5000000",
            "GITHUB_OUTPUT": output.as_posix(),
            "GITHUB_STEP_SUMMARY": summary.as_posix(),
        }
        result = subprocess.run(
            [bash, script.as_posix()], env=env, capture_output=True, text=True, encoding="utf-8", check=False
        )
        outputs = dict(line.split("=", 1) for line in output.read_text(encoding="utf-8").splitlines())
        return result, outputs, summary.read_text(encoding="utf-8")


def test_the_check_reads_whether_the_effort_is_inherited() -> None:
    for name, (_, token) in STAGES.items():
        expected = f"${{{{ vars.AGENT_KIT_{token}_EFFORT == '' && inputs.effort == vars.AGENT_KIT_EFFORT }}}}"
        assert check_step(name)["env"]["EFFORT_INHERITED"] == expected, name


def test_every_effort_the_harness_accepts_passes_through() -> None:
    for name in STAGES:
        for effort in ("", *CLAUDE["effortValues"]):
            for inherited in (False, True):
                r, outputs, _ = run_check(name, effort, inherited)
                assert r.returncode == 0, (name, effort, r.stdout, r.stderr)
                assert outputs["effort"] == effort, (name, outputs)
                assert "Effort dropped" not in r.stdout, name


def test_the_stages_own_effort_that_is_not_accepted_fails_preflight() -> None:
    for name in STAGES:
        r, outputs, _ = run_check(name, "minimal-x", inherited=False)
        assert r.returncode == 1, name
        assert "::error title=Invalid effort input::" in r.stdout, (name, r.stdout)
        assert "minimal-x" not in r.stdout, "the value is never echoed"
        assert outputs == {}, name


def test_an_inherited_effort_that_is_not_accepted_is_dropped_with_a_log_line() -> None:
    for name in STAGES:
        for effort in ("minimal-x", "high --foo", "high\n::error::x"):
            r, outputs, _ = run_check(name, effort, inherited=True)
            assert r.returncode == 0, (name, effort, r.stdout, r.stderr)
            assert outputs["effort"] == "", (name, outputs)
            assert "::notice title=Effort dropped::AGENT_KIT_EFFORT" in r.stdout, (name, r.stdout)
            assert "foo" not in r.stdout and "::error::x" not in r.stdout, "the value is never echoed"


def test_the_checks_efforts_are_the_ones_harnesses_json_names() -> None:
    values = " | ".join(CLAUDE["effortValues"])
    for name in STAGES:
        assert f'"" | {values})' in check_step(name)["run"], name
        assert f'model="${{MODEL:-{CLAUDE["defaultModel"]}}}"' in check_step(name)["run"], name


def test_the_agent_gets_the_checked_effort_never_the_raw_input() -> None:
    for name in STAGES:
        text = (WORKFLOWS / name).read_text(encoding="utf-8")
        # The raw input reaches the check alone.
        assert text.count("${{ inputs.effort }}") == 1, name
        assert "inputs.effort != ''" not in text and "format('--effort {0}', inputs.effort)" not in text, name
    data = workflow("agent-review-response-reusable.yml")
    assert data["jobs"]["gate"]["outputs"]["effort"] == "${{ steps.settings.outputs.effort }}"
    deep = workflow("deep-scan-reusable.yml")["jobs"]["deep_scan"]["steps"]
    launcher = next(s for s in deep if s.get("id") == "scan")
    assert launcher["env"]["EFFORT"] == "${{ steps.settings.outputs.effort }}"


def test_claude_code_takes_the_launcher_in_every_repository() -> None:
    # claude-code-action left these Stages (ADR 0028): a Consumer's run takes the
    # Launcher as the kit's own does.
    for name in LAUNCHER_STAGES:
        for own_repository in (False, True):
            r, outputs, _ = run_check(name, own_repository=own_repository)
            assert r.returncode == 0, (name, r.stdout, r.stderr)
            assert outputs["launcher"] == "true", (name, own_repository, outputs)


def test_the_check_step_leaves_the_support_level_to_the_launcher() -> None:
    for name in (*LAUNCHER_STAGES, RESOLVE):
        r, _, summary = run_check(name)
        assert r.returncode == 0, (name, r.stdout, r.stderr)
        assert summary == "", (name, summary)
        assert "level=" not in check_step(name)["run"], name


def test_the_audits_check_holds_the_levels_harnesses_json_does() -> None:
    # It refuses below tried before the CLI is there to read the table (ADR 0028).
    run = check_step(AUDIT)["run"]
    for harness, facts in HARNESSES.items():
        # The model proxy cannot front Cursor CLI, which is refused by name first.
        if harness == "cursor":
            continue
        level = facts["supportLevels"]["security-audit"]["level"]
        assert f'{harness}) display="{facts["displayName"]}" level={level} ;;' in run, harness


def test_each_cells_wired_says_whether_the_stages_check_runs_the_harness() -> None:
    # `agent-kit init` pins a Stage by this field, so it follows the check step:
    # its `wired=` line, or the Deep scan's per-harness arms.
    for name, (stage, _) in STAGES.items():
        for harness, facts in HARNESSES.items():
            # The Deep scan refuses both of Claude Code's credentials together.
            # The audit runs a harness below tried only as a Proving run, in
            # Agent-kit's own repository, so there is where its wiring shows.
            r, _, _ = run_check(name, harness=harness, own_repository=name == AUDIT)
            titles = ("Harness not wired", "Cursor CLI refused", "Support Level below tried")
            refused = any(f"::error title={t}::" in r.stdout for t in titles)
            wired = facts["supportLevels"][stage]["wired"]
            assert wired is not refused, (name, harness, wired, r.stdout)
            if wired:
                assert r.returncode == 0, (name, harness, r.stdout, r.stderr)


# The one line a reusable workflow may pass the flag on, and the guard its step
# reads: the run's own repository, which no Caller input, variable or fork sets.
PROVING_LINE = 'if [ "${KIT_REPOSITORY:-false}" = true ]; then args+=(--proving-run); fi'
OWN_REPOSITORY = "${{ github.repository == 'mnaimfaizy/agent-kit' }}"
# The Stages Agent-kit's own repository makes Proving runs of.
PROVING_WORKFLOWS = (
    "agent-implement-reusable.yml",
    "agent-plan-reusable.yml",
    "agent-resolve-conflicts-reusable.yml",
    "agent-review-reusable.yml",
    "agent-review-response-reusable.yml",
    "security-audit-reusable.yml",
)


def test_no_reusable_workflow_exposes_the_proving_run_flag() -> None:
    reusable = sorted(WORKFLOWS.glob("*-reusable.yml"))
    assert len(reusable) >= len(STAGES)
    for path in reusable:
        text = path.read_text(encoding="utf-8")
        flagged = [line.strip() for line in text.splitlines() if "--proving-run" in line]
        assert flagged == ([PROVING_LINE] if path.name in PROVING_WORKFLOWS else []), path.name
        for job in workflow(path.name)["jobs"].values():
            for step in job.get("steps", []):
                guard = (step.get("env") or {}).get("KIT_REPOSITORY")
                assert guard in (None, OWN_REPOSITORY), (path.name, step.get("name"))
                if "--proving-run" in step.get("run", ""):
                    assert guard == OWN_REPOSITORY, (path.name, step.get("name"))
        inputs = (workflow(path.name)["on"].get("workflow_call") or {}).get("inputs") or {}
        assert not [i for i in inputs if "proving" in i.lower()], path.name


def test_publish_checks_harnesses_json_before_it_ships() -> None:
    steps = workflow("publish-cli.yml")["jobs"]["publish"]["steps"]
    names = [s.get("name") for s in steps]
    assert names.index("Check harnesses.json matches the adapters") < names.index("Publish")
    step = steps[names.index("Check harnesses.json matches the adapters")]
    assert step["run"] == "node scripts/gen_harnesses.mjs --check"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("harness-support-workflow-contract tests passed")
