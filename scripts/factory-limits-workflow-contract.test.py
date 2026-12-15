"""Contract for the Factory's limits and release comments in the workflows (#515):

- every Factory Stage's agent runs through the Launcher, bounded by `limits.<stage>`
  (turns, minutes, tokens) as the Launcher's own flags, enforced from outside the
  sandbox, and the Launcher writes its usage for the release comment;
- the four reusables take all of it behind their `factory` input, so a run without
  it passes no limit flag and no usage file, and keeps the pinned CLI. The one
  exception is the token cap of the security audit's `full` mode (#786);
- a harness the model proxy cannot front is refused by the trusted `stage-limits`
  step before the agent starts, on the same expression that picks the harness;
- each Caller writes the Claim's release comment in its own `release` job, where no
  agent runs, with `stage-release` and the reusable's `stage_code` and `stage_usage`;
  QA, which has no agent yet, writes it from the check's state with tokens 0.

Seam: each workflow parsed as YAML, and the bundle's command list.
"""

import json
import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
EXAMPLES = ROOT / "examples" / "factory"
BUNDLE = ROOT / ".github" / "agent-factory" / "sweep.mjs"
PIN = f"@mnaimfaizy/agent-kit@{json.loads((ROOT / 'cli' / 'package.json').read_text(encoding='utf-8'))['version']}"

REUSABLES = {
    "plan": "agent-plan-reusable.yml",
    "build": "agent-implement-reusable.yml",
    "review": "agent-review-reusable.yml",
    "security": "security-audit-reusable.yml",
}
LAUNCH_JOB = {"plan": "plan", "build": "launch", "review": "review", "security": "security_audit"}
CALLERS = ["plan", "build", "review", "security", "qa"]


# The one limit a run without `factory` passes: the security audit's `full` token cap (#786).
FULL_AUDIT_CAP = """if [ "$MODE" = full ] && [ "${FACTORY:-false}" != true ]; then
  args+=(--max-tokens 40000000)
fi
"""

LAUNCH_JOB_IN_CALLER = {"plan": "plan", "build": "build", "review": "review", "security": "security"}


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def triggers(doc: dict) -> dict:
    return doc.get("on", doc.get(True))


def launcher_run(stage: str) -> str:
    job = load(WORKFLOWS / REUSABLES[stage])["jobs"][LAUNCH_JOB[stage]]
    return next(s["run"] for s in job["steps"] if s.get("id") == "launch")


def test_the_reusables_expose_the_stage_code_and_usage_as_data() -> None:
    for stage, name in REUSABLES.items():
        call = triggers(load(WORKFLOWS / name))["workflow_call"]
        for output in ("stage_code", "stage_usage"):
            assert output in call["outputs"], (stage, output)
            assert call["outputs"][output]["value"] == f"${{{{ jobs.{LAUNCH_JOB[stage]}.outputs.{output} }}}}"
        job = load(WORKFLOWS / name)["jobs"][LAUNCH_JOB[stage]]
        assert job["outputs"]["stage_usage"].endswith("steps.launch.outputs.usage }}")
    build = triggers(load(WORKFLOWS / REUSABLES["build"]))["workflow_call"]
    assert "factory_ending" in build["outputs"]


def test_limits_reach_the_launcher_only_in_a_factory_run() -> None:
    for stage in REUSABLES:
        run = launcher_run(stage)
        assert "--usage" in run, stage
        if stage == "security":
            assert run.count(FULL_AUDIT_CAP) == 1
            run = run.replace(FULL_AUDIT_CAP, "")
        outside = re.sub(r"(?ms)^([ ]*)if \[ \"\$\{FACTORY:-false\}\" = true \]; then\n.*?^\1fi\n", "", run)
        for flag in ("--usage", "--max-turns", "--max-tokens", "--scan-minutes", "limit_flags"):
            assert flag not in outside.replace("# The Factory", ""), (stage, flag)


def test_a_review_or_security_run_takes_only_the_three_flags_with_whole_numbers() -> None:
    for stage in ("review", "security"):
        run = launcher_run(stage)
        assert "^--max-turns [0-9]+ --max-tokens [0-9]+ --scan-minutes [0-9]+$" in run
        step = next(
            s for s in load(WORKFLOWS / REUSABLES[stage])["jobs"][LAUNCH_JOB[stage]]["steps"] if s.get("id") == "launch"
        )
        assert step["env"]["FACTORY_FLAGS"] == "${{ inputs.factory_flags }}"
        inputs = triggers(load(WORKFLOWS / REUSABLES[stage]))["workflow_call"]["inputs"]
        assert inputs["factory_flags"]["default"] == ""


def test_plan_and_build_read_their_limits_before_the_agent_starts() -> None:
    for stage in ("plan", "build"):
        steps = load(WORKFLOWS / REUSABLES[stage])["jobs"][LAUNCH_JOB[stage]]["steps"]
        names = [s.get("id") for s in steps]
        assert names.index("limits") < names.index("launch"), stage
        limits = steps[names.index("limits")]
        assert limits["if"] and "inputs.factory" in limits["if"]
        assert f"stage-limits --stage {stage} --harness" in limits["run"]
    build = load(WORKFLOWS / REUSABLES["build"])["jobs"]["launch"]["steps"]
    assert "--issue" in next(s["run"] for s in build if s.get("id") == "limits")


def test_the_pinned_cli_is_unchanged() -> None:
    for name in (*REUSABLES.values(), "agent-review-response-reusable.yml"):
        assert PIN in (WORKFLOWS / name).read_text(encoding="utf-8"), name


def test_review_response_limits_reach_the_launcher_only_in_a_factory_run() -> None:
    doc = load(WORKFLOWS / "agent-review-response-reusable.yml")
    inputs = triggers(doc)["workflow_call"]["inputs"]
    assert inputs["factory_flags"]["type"] == "string" and inputs["factory_flags"]["default"] == ""
    step = next(
        s
        for s in doc["jobs"]["launch"]["steps"]
        if s.get("name") == "Run the responder (agent-kit stage review-response)"
    )
    assert step["env"]["FACTORY"] == "${{ inputs.factory }}"
    assert step["env"]["FACTORY_FLAGS"] == "${{ inputs.factory_flags }}"
    run = step["run"]
    assert "^--max-turns [0-9]+ --max-tokens [0-9]+$" in run
    assert "--scan-minutes" not in run
    outside = re.sub(r"(?ms)^([ ]*)if \[ \"\$\{FACTORY:-false\}\" = true \]; then\n.*?^\1fi\n", "", run)
    for flag in ("--max-turns", "--max-tokens", "--scan-minutes", "limit_flags"):
        assert flag not in outside, flag


def test_callers_of_review_respond_read_limits_before_gate_on_the_harness_they_run() -> None:
    for base in (WORKFLOWS, EXAMPLES):
        doc = load(base / "factory-review-respond.yml")
        target = doc["jobs"]["target"]
        steps = target["steps"]
        ids = [s.get("id") for s in steps]
        assert ids.index("limits") < ids.index("gate"), base.name
        step = steps[ids.index("limits")]
        assert "stage-limits --stage review_respond --harness" in step["run"]
        assert step["env"]["GH_TOKEN"] == "${{ github.token }}"
        used = doc["jobs"]["respond"]["with"]
        assert step["env"]["HARNESS"] == used["harness"], base.name
        assert used["factory_flags"] == "${{ needs.target.outputs.limit_flags }}"
        assert (
            target["outputs"]["limit_flags"]
            == "--max-turns ${{ steps.limits.outputs.turns }} --max-tokens ${{ steps.limits.outputs.tokens }}"
        )
        assert "--scan-minutes" not in target["outputs"]["limit_flags"]


def test_callers_of_review_and_security_read_limits_on_the_harness_they_run() -> None:
    for base in (WORKFLOWS, EXAMPLES):
        for stage in ("review", "security"):
            doc = load(base / f"factory-{stage}.yml")
            target = doc["jobs"]["target"]
            step = next(s for s in target["steps"] if s.get("id") == "limits")
            assert f"stage-limits --stage {stage} --harness" in step["run"]
            used = doc["jobs"][stage]["with"]
            assert step["env"]["HARNESS"] == used["harness"], (base.name, stage)
            assert used["factory_flags"] == "${{ needs.target.outputs.limit_flags }}"
            assert target["outputs"]["limit_flags"] == "${{ steps.limits.outputs.flags }}"


def test_qa_reads_and_checks_its_limits_with_no_harness() -> None:
    for base in (WORKFLOWS, EXAMPLES):
        doc = load(base / "factory-qa.yml")
        step = next(s for s in doc["jobs"]["target"]["steps"] if s.get("id") == "limits")
        assert step["run"].endswith("stage-limits --stage qa")


def test_each_caller_writes_the_release_in_a_job_with_no_agent() -> None:
    for base in (WORKFLOWS, EXAMPLES):
        for stage in CALLERS:
            doc = load(base / f"factory-{stage}.yml")
            job = doc["jobs"]["release"]
            assert job["permissions"] == {"contents": "read", "issues": "write"}, (base.name, stage)
            assert "always()" in job["if"] and "AGENT_KIT_FACTORY_ENABLED == 'true'" in job["if"]
            script = " ".join(s.get("run", "") for s in job["steps"])
            assert "sweep.mjs stage-release" in script and f"--stage {stage}" in script
            assert "claude" not in script and "codex" not in script
            checkout = job["steps"][0]
            assert checkout["with"]["ref"] == "${{ github.event.repository.default_branch }}"
            assert checkout["with"]["persist-credentials"] is False


def test_a_release_is_written_only_for_a_stage_that_ran() -> None:
    for base in (WORKFLOWS, EXAMPLES):
        for stage, job in {**LAUNCH_JOB_IN_CALLER, "qa": "check"}.items():
            condition = load(base / f"factory-{stage}.yml")["jobs"]["release"]["if"]
            # A skipped or cancelled run (a pause) is no Attempt: it leaves no release.
            assert f"""contains(fromJSON('["success","failure"]'), needs.{job}.result)""" in condition


def test_qa_has_no_agent_so_its_tokens_are_zero_and_its_outcome_the_checks() -> None:
    for base in (WORKFLOWS, EXAMPLES):
        job = load(base / "factory-qa.yml")["jobs"]["release"]
        script = " ".join(s.get("run", "") for s in job["steps"])
        assert "--outcome" in script and "--exit-code" not in script and "--usage" not in script
        assert 'success) outcome="done"' in script and "failure) outcome=failed" in script


def test_the_other_callers_pass_the_launchers_code_and_usage() -> None:
    for base in (WORKFLOWS, EXAMPLES):
        for stage in ("plan", "build", "review", "security"):
            env = next(s["env"] for s in load(base / f"factory-{stage}.yml")["jobs"]["release"]["steps"] if "env" in s)
            job = LAUNCH_JOB_IN_CALLER[stage]
            assert env["STAGE_CODE"] == f"${{{{ needs.{job}.outputs.stage_code }}}}"
            assert env["STAGE_USAGE"] == f"${{{{ needs.{job}.outputs.stage_usage }}}}"


def test_a_missing_launcher_code_is_passed_as_none_beside_the_outcomes_one() -> None:
    for base in (WORKFLOWS, EXAMPLES):
        for stage in ("plan", "build", "review", "security"):
            job = load(base / f"factory-{stage}.yml")["jobs"]["release"]
            script = " ".join(s.get("run", "") for s in job["steps"])
            assert ":-1}" not in script, (base.name, stage)
            assert "--exit-code 1 --launcher-code none" in script, (base.name, stage)
            assert '--launcher-code "$STAGE_CODE"' in script, (base.name, stage)


def test_the_release_step_is_the_same_in_the_kit_and_the_example() -> None:
    for stage in ("plan", "build", "review", "security", "qa"):
        steps = {}
        for base in (WORKFLOWS, EXAMPLES):
            job = load(base / f"factory-{stage}.yml")["jobs"]["release"]
            steps[base.name] = [s.get("run") for s in job["steps"]]
        assert steps[WORKFLOWS.name] == steps[EXAMPLES.name], stage


def test_the_bundle_has_the_two_commands() -> None:
    text = BUNDLE.read_text(encoding="utf-8")
    assert 'command === "stage-limits"' in text and 'command === "stage-release"' in text
