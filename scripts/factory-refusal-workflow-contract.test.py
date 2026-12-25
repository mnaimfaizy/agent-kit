"""Contract for the `refused` output of the four Factory reusables (#687, ADR 0038):

- each reusable (plan, implement, review, security audit) exposes a `refused`
  workflow output, fed by a job output of the early "Check the harness, model,
  effort and credential" step (the security audit's also by its off-Launcher
  step and its advisories-token gate), and by no other step;
- the step sets it only to a value of the Kit's closed list, from fixed
  literals written before any pull request code is checked out:
  `credential:<secret input name>`, `advisories-token`, `threat-pack`, `harness:<name>`;
- it is empty for every other outcome, including a run that reaches the Launcher;
- each Factory Caller (both copies) passes `needs.<stage>.outputs.refused` to
  its `check` job, which hands it to the Stage check command.

Two seams: each workflow parsed as YAML, and the step's own script run under bash.
"""

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
EXAMPLES = ROOT / "examples" / "factory"
SETTINGS = "Check the harness, model, effort and credential"

# reusable, the job holding the settings step, the Caller and its status job.
REUSABLES = {
    "plan": ("agent-plan-reusable.yml", "plan"),
    "implement": ("agent-implement-reusable.yml", "prepare"),
    "review": ("agent-review-reusable.yml", "review"),
    "security": ("security-audit-reusable.yml", "security_audit"),
}
CLOSED_LIST = re.compile(
    r"^(credential:(claude_code_oauth_token|anthropic_api_key|openai_api_key|gemini_api_key|cursor_api_key)"
    r"|advisories-token|threat-pack|reporting-eligibility|harness:(claude-code|codex|gemini|antigravity|opencode|cursor|custom))$"
)


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def settings_step(stage: str) -> dict:
    name, job = REUSABLES[stage]
    return next(s for s in load(WORKFLOWS / name)["jobs"][job]["steps"] if s.get("name") == SETTINGS)


def run_settings(stage: str, **overrides: str) -> tuple[int, dict[str, str], str]:
    """Runs the stage's settings step under bash; returns (exit code, GITHUB_OUTPUT, stdout)."""
    step = settings_step(stage)
    # As GitHub renders every env value: a string. Secrets read `secrets.x != ''`.
    env = {key: "" for key in step["env"]}
    env.update({key: "false" for key in step["env"] if key.startswith("HAS_")})
    env.update({"IS_FORK": "false", "FACTORY": "true", "KIT_REPOSITORY": "false"})
    env.update({"EFFORT_INHERITED": "false", "MODEL_INHERITED": "false"})
    env.update({key.upper(): value for key, value in overrides.items() if key.upper() in step["env"]})
    bash = shutil.which("bash")
    assert bash, "bash is needed to run the settings step"
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "settings.sh"
        script.write_text(step["run"], encoding="utf-8", newline="\n")
        out = Path(tmp) / "output"
        summary = Path(tmp) / "summary"
        result = subprocess.run(
            [bash, str(script)],
            env={**os.environ, **env, "GITHUB_OUTPUT": out.as_posix(), "GITHUB_STEP_SUMMARY": summary.as_posix()},
            capture_output=True,
            text=True,
            check=False,
        )
        outputs = {}
        if out.exists():
            for line in out.read_text(encoding="utf-8").splitlines():
                key, _, value = line.partition("=")
                outputs[key] = value
        return result.returncode, outputs, result.stdout


# --- the reusables' outputs -----------------------------------------------------


def test_each_reusable_exposes_refused_from_its_early_check_step() -> None:
    for stage, (name, job) in REUSABLES.items():
        doc = load(WORKFLOWS / name)
        call = doc[True]["workflow_call"] if True in doc else doc["on"]["workflow_call"]
        output = call["outputs"]["refused"]
        assert output["value"] == f"${{{{ jobs.{job}.outputs.refused }}}}", stage
        assert "closed list" in output["description"], stage
        wired = doc["jobs"][job]["outputs"]["refused"]
        assert "steps.settings.outputs.refused" in wired, stage
        # No step but the early check ones writes `refused`, and the security audit's Launcher
        # step its one fixed value.
        for step in doc["jobs"][job]["steps"]:
            if "refused=" in step.get("run", ""):
                allowed = {"settings", "gate", "pack"} | ({"launch"} if stage == "security" else set())
                assert step.get("id") in allowed, (stage, step.get("name"))
        # The step runs before pull request code is checked out.
        names = [s.get("name") for s in doc["jobs"][job]["steps"]]
        assert names.index(SETTINGS) == 0, stage


def test_the_security_audit_reads_refused_from_its_gate_only_before_the_checkout() -> None:
    steps = load(WORKFLOWS / "security-audit-reusable.yml")["jobs"]["security_audit"]["steps"]
    names = [s.get("name") for s in steps]
    for early in ("settings", "gate", "pack"):
        step = next(s for s in steps if s.get("id") == early)
        assert names.index(step["name"]) < names.index("Checkout"), early
    checkout = next(i for i, s in enumerate(steps) if s.get("name") == "Checkout")
    for step in steps[checkout:]:
        run = step.get("run", "")
        if step.get("id") == "launch":
            # The Launcher's own refusal: one fixed value, from the exit code alone.
            written = [line.strip() for line in run.splitlines() if "refused=" in line]
            assert written == ['echo "refused=reporting-eligibility" >> "$GITHUB_OUTPUT"']
            continue
        assert "refused=" not in run, step.get("name")


# --- the settings step, run under bash ------------------------------------------


def test_a_missing_credential_sets_refused_to_the_secret_input_name() -> None:
    cases = {
        "plan": [
            ("codex", "credential:openai_api_key"),
            ("cursor", "credential:cursor_api_key"),
            ("gemini", "credential:gemini_api_key"),
            ("antigravity", "credential:gemini_api_key"),
            ("claude-code", "credential:claude_code_oauth_token"),
        ],
    }
    cases["implement"] = cases["review"] = cases["plan"]
    cases["security"] = [("codex", "credential:openai_api_key"), ("claude-code", "credential:claude_code_oauth_token")]
    for stage, harnesses in cases.items():
        for harness, expected in harnesses:
            code, outputs, _ = run_settings(stage, harness=harness)
            assert code == 1, (stage, harness)
            assert outputs.get("refused") == expected, (stage, harness, outputs)


def test_a_harness_not_wired_for_the_stage_sets_refused_to_its_name() -> None:
    for stage in REUSABLES:
        for harness, expected in (("opencode", "harness:opencode"), ("custom:mine", "harness:custom")):
            code, outputs, _ = run_settings(stage, harness=harness)
            assert code == 1, (stage, harness)
            assert outputs.get("refused") == expected, (stage, harness, outputs)
    # The security audit has no cursor path (the model proxy cannot front it).
    code, outputs, _ = run_settings("security", harness="cursor")
    assert code == 1 and outputs.get("refused") == "harness:cursor"


def test_a_run_that_reaches_the_launcher_has_no_refused_value() -> None:
    for stage in REUSABLES:
        code, outputs, out = run_settings(stage, harness="codex", has_openai_key="true")
        assert code == 0, (stage, out)
        assert outputs.get("refused", "") == "", (stage, outputs)
        code, outputs, out = run_settings(stage, harness="claude-code", has_api_key="true")
        assert code == 0, (stage, out)
        assert outputs.get("refused", "") == "", (stage, outputs)


def test_a_refusal_outside_the_list_never_sets_refused() -> None:
    for stage in REUSABLES:
        # A typo, a model that is no model id, an effort that is none: refused, but not for the list.
        for overrides in (
            {"harness": "no-such-harness"},
            {"harness": "codex", "has_openai_key": "true", "model": "bad model; rm"},
            {"harness": "codex", "has_openai_key": "true", "effort": "bogus"},
        ):
            code, outputs, _ = run_settings(stage, **overrides)
            assert code == 1, (stage, overrides)
            assert outputs.get("refused", "") == "", (stage, overrides, outputs)


def test_a_fork_run_without_secrets_is_not_refused_for_a_credential() -> None:
    for stage in REUSABLES:
        if "IS_FORK" not in settings_step(stage)["env"]:
            continue
        code, outputs, out = run_settings(stage, harness="codex", is_fork="true")
        assert code == 0, (stage, out)
        assert outputs.get("refused", "") == "", stage


def test_every_value_the_steps_can_write_is_on_the_closed_list() -> None:
    for stage, (name, job) in REUSABLES.items():
        for step in load(WORKFLOWS / name)["jobs"][job]["steps"]:
            for line in step.get("run", "").splitlines():
                match = re.search(r'echo "refused=([^"]*)"', line)
                if not match:
                    continue
                value = match.group(1)
                value = value.replace("${harness%%:*}", "opencode").replace("${HARNESS%%:*}", "claude-code")
                assert CLOSED_LIST.match(value), (stage, step.get("name"), value)


# --- the security gate's advisories token ---------------------------------------


def run_gate(token: str, gh_script: str = "") -> tuple[int, dict[str, str]]:
    steps = load(WORKFLOWS / "security-audit-reusable.yml")["jobs"]["security_audit"]["steps"]
    gate = next(s for s in steps if s.get("id") == "gate")
    bash = shutil.which("bash")
    assert bash
    with tempfile.TemporaryDirectory() as tmp:
        tmpdir = Path(tmp)
        (tmpdir / "bin").mkdir()
        gh = tmpdir / "bin" / "gh"
        gh.write_text("#!/bin/sh\n" + gh_script, encoding="utf-8")
        gh.chmod(0o755)
        script = tmpdir / "gate.sh"
        script.write_text(gate["run"], encoding="utf-8", newline="\n")
        out = tmpdir / "output"
        env = {
            **os.environ,
            "PATH": f"{tmpdir / 'bin'}:{os.environ['PATH']}",
            "MODE": "full",
            "BASE_SHA": "",
            "BASE_REF": "",
            "HEAD_SHA": "",
            "PR_NUMBER": "",
            "ALLOWLIST": "",
            "ACTOR": "someone",
            "ADVISORY_TOKEN": token,
            "GH_CONFIG_DIR": (tmpdir / "gh").as_posix(),
            "RUNNER_TEMP": tmp,
            "GITHUB_REPOSITORY": "o/r",
            "GITHUB_OUTPUT": out.as_posix(),
        }
        result = subprocess.run([bash, str(script)], env=env, capture_output=True, text=True, check=False)
        outputs = {}
        if out.exists():
            for line in out.read_text(encoding="utf-8").splitlines():
                key, _, value = line.partition("=")
                outputs[key] = value
        return result.returncode, outputs


def test_a_missing_advisories_token_sets_refused() -> None:
    code, outputs = run_gate("")
    assert code == 1 and outputs.get("refused") == "advisories-token"


def test_a_token_the_advisories_endpoint_refuses_sets_refused() -> None:
    # `gh api user` succeeds; the probe POST answers with the status.
    for status in ("401", "403", "404"):
        gh = f'case "$*" in *"api user"*) exit 0 ;; *) echo "HTTP {status}" >&2; exit 1 ;; esac\n'
        code, outputs = run_gate("t", gh)
        assert code == 1 and outputs.get("refused") == "advisories-token", status


def test_a_dead_token_sets_refused_but_an_unexpected_answer_does_not() -> None:
    dead = 'case "$*" in *"api user"*) echo "HTTP 401" >&2; exit 1 ;; esac\n'
    code, outputs = run_gate("t", dead)
    assert code == 1 and outputs.get("refused") == "advisories-token"
    flaky = 'case "$*" in *"api user"*) exit 0 ;; *) echo "HTTP 502" >&2; exit 1 ;; esac\n'
    code, outputs = run_gate("t", flaky)
    assert code == 1 and outputs.get("refused", "") == ""
    network = 'case "$*" in *"api user"*) echo "dial tcp: timeout" >&2; exit 1 ;; esac\n'
    code, outputs = run_gate("t", network)
    assert code == 1 and outputs.get("refused", "") == ""


def test_a_token_that_may_create_advisories_proceeds_with_no_refusal() -> None:
    ok = 'case "$*" in *"api user"*) exit 0 ;; *) echo "HTTP 422" >&2; exit 1 ;; esac\n'
    code, outputs = run_gate("t", ok)
    assert code == 0 and outputs.get("refused", "") == "" and outputs.get("proceed") == "true"


# --- the security audit's Threat pack (#684) -------------------------------------


def pack_step() -> dict:
    steps = load(WORKFLOWS / "security-audit-reusable.yml")["jobs"]["security_audit"]["steps"]
    return next(s for s in steps if s.get("id") == "pack")


def run_pack(gh_script: str, **overrides: str) -> tuple[int, dict[str, str], str]:
    """Runs the Threat pack step under bash with a fake `gh`; returns (code, GITHUB_OUTPUT, gh calls)."""
    step = pack_step()
    bash = shutil.which("bash")
    assert bash
    with tempfile.TemporaryDirectory() as tmp:
        tmpdir = Path(tmp)
        (tmpdir / "bin").mkdir()
        gh = tmpdir / "bin" / "gh"
        calls = tmpdir / "calls"
        gh.write_text(f'#!/bin/sh\necho "$*" >> {calls.as_posix()}\n' + gh_script, encoding="utf-8")
        gh.chmod(0o755)
        script = tmpdir / "pack.sh"
        script.write_text(step["run"], encoding="utf-8", newline="\n")
        out = tmpdir / "output"
        env = {
            **os.environ,
            "PATH": f"{tmpdir / 'bin'}:{os.environ['PATH']}",
            "THREAT_MODEL_PATH": "security/threat-model.md",
            "FINDINGS_LEDGER_PATH": "security/findings-ledger.md",
            "GH_CONFIG_DIR": (tmpdir / "gh").as_posix(),
            "RUNNER_TEMP": tmp,
            "GITHUB_REPOSITORY": "o/r",
            "GITHUB_OUTPUT": out.as_posix(),
            **overrides,
        }
        result = subprocess.run([bash, str(script)], env=env, capture_output=True, text=True, check=False)
        outputs = {}
        if out.exists():
            for line in out.read_text(encoding="utf-8").splitlines():
                key, _, value = line.partition("=")
                outputs[key] = value
        return result.returncode, outputs, calls.read_text(encoding="utf-8") if calls.exists() else ""


# `gh api repos/o/r --jq .default_branch` names the branch; a contents read answers or says HTTP 404.
DEFAULT_MAIN = 'case "$*" in *"--jq .default_branch"*) echo main; exit 0 ;; esac\n'


def test_a_threat_pack_missing_from_the_default_branch_sets_refused() -> None:
    gh = DEFAULT_MAIN + 'case "$*" in *threat-model.md*) echo "HTTP 404" >&2; exit 1 ;; esac\nexit 0\n'
    code, outputs, _ = run_pack(gh)
    assert code == 1 and outputs.get("refused") == "threat-pack"
    gh = DEFAULT_MAIN + 'case "$*" in *findings-ledger.md*) echo "HTTP 404" >&2; exit 1 ;; esac\nexit 0\n'
    code, outputs, _ = run_pack(gh)
    assert code == 1 and outputs.get("refused") == "threat-pack"


def test_a_threat_pack_on_the_default_branch_sets_no_refusal() -> None:
    code, outputs, _ = run_pack(DEFAULT_MAIN + "exit 0\n")
    assert code == 0 and outputs.get("refused", "") == ""


def test_an_answer_that_is_no_not_found_never_sets_refused() -> None:
    # A 5xx, a network failure or an unreadable default branch is no proof the pack is missing:
    # the step proceeds and the post-checkout backstop decides.
    flaky = DEFAULT_MAIN + 'echo "HTTP 502" >&2; exit 1\n'
    code, outputs, _ = run_pack(flaky)
    assert code == 0 and outputs.get("refused", "") == ""
    code, outputs, _ = run_pack('echo "dial tcp: timeout" >&2; exit 1\n')
    assert code == 0 and outputs.get("refused", "") == ""


def test_the_pack_is_read_from_the_default_branch_by_the_api_never_the_checkout() -> None:
    gh = DEFAULT_MAIN + "exit 0\n"
    _, _, calls = run_pack(gh, GITHUB_SHA="pullheadsha", HEAD_SHA="pullheadsha")
    assert "contents/security/threat-model.md" in calls and "contents/security/findings-ledger.md" in calls
    assert "ref=main" in calls and "pullheadsha" not in calls
    step = pack_step()
    # No local file read, no pull request value, and it runs before the checkout.
    assert not re.search(r"\btest -[a-z]|\bcat\b|\bsource\b|HEAD_SHA|BASE_SHA|github\.head_ref", step["run"])
    assert set(step.get("env", {})) <= {
        "GH_TOKEN",
        "GH_CONFIG_DIR",
        "THREAT_MODEL_PATH",
        "FINDINGS_LEDGER_PATH",
        "TRUSTED_BRANCH",
    }
    steps = load(WORKFLOWS / "security-audit-reusable.yml")["jobs"]["security_audit"]["steps"]
    names = [s.get("name") for s in steps]
    assert names.index(step["name"]) < names.index("Checkout")


def test_the_pack_step_runs_on_factory_runs_only() -> None:
    assert pack_step()["if"] == "${{ inputs.factory }}"


def test_the_pack_is_read_from_trusted_branch_when_it_is_set() -> None:
    # The branch the audit restores the pack from, not the default branch, when the Caller names one.
    gh = DEFAULT_MAIN + "exit 0\n"
    _, _, calls = run_pack(gh, TRUSTED_BRANCH="release")
    assert "ref=release" in calls and "ref=main" not in calls and "default_branch" not in calls
    gh = DEFAULT_MAIN + 'case "$*" in *ref=release*) echo "HTTP 404" >&2; exit 1 ;; esac\nexit 0\n'
    code, outputs, _ = run_pack(gh, TRUSTED_BRANCH="release")
    assert code == 1 and outputs.get("refused") == "threat-pack"


def test_a_path_that_climbs_or_is_absolute_is_left_to_the_backstop() -> None:
    gh = DEFAULT_MAIN + 'echo "HTTP 404" >&2; exit 1\n'
    code, outputs, calls = run_pack(gh, THREAT_MODEL_PATH="../x.md", FINDINGS_LEDGER_PATH="/etc/passwd")
    assert code == 0 and outputs.get("refused", "") == "" and "contents/" not in calls


def test_the_validate_step_stays_as_the_backstop() -> None:
    steps = load(WORKFLOWS / "security-audit-reusable.yml")["jobs"]["security_audit"]["steps"]
    names = [s.get("name") for s in steps]
    assert "Validate caller-owned paths exist" in names
    assert names.index("Validate caller-owned paths exist") > names.index("Checkout")


# --- the Callers ----------------------------------------------------------------


def test_each_caller_passes_refused_to_its_stage_check_in_both_copies() -> None:
    for name, stage, command in (
        ("factory-review.yml", "review", "review-check"),
        ("factory-security.yml", "security", "security-check"),
    ):
        for directory in (WORKFLOWS, EXAMPLES):
            doc = load(directory / name)
            check = doc["jobs"]["check"]
            step = next(s for s in check["steps"] if "run" in s)
            assert step["env"]["REFUSED"] == f"${{{{ needs.{stage}.outputs.refused }}}}", (directory, name)
            assert f"{command} " in step["run"] and '--refused "$REFUSED"' in step["run"], (directory, name)


def test_each_caller_passes_refused_to_its_release_job_in_both_copies() -> None:
    # Every Stage's release comment carries the refusal (and tokens=0), plan and build included (#687).
    for name, stage in (
        ("factory-plan.yml", "plan"),
        ("factory-build.yml", "build"),
        ("factory-review.yml", "review"),
        ("factory-security.yml", "security"),
    ):
        for directory in (WORKFLOWS, EXAMPLES):
            doc = load(directory / name)
            step = next(s for s in doc["jobs"]["release"]["steps"] if "run" in s)
            assert step["env"]["REFUSED"] == f"${{{{ needs.{stage}.outputs.refused }}}}", (directory, name)
            assert "stage-release" in step["run"] and '--refused "$REFUSED"' in step["run"], (directory, name)
