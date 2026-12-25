"""Contract for the deep-scan reusable workflow (#373, spec #362, ADR 0018).

The opt-in CI path for a Deep scan: a reusable workflow, separate from the
static `security-audit-reusable.yml`, that runs `agent-kit deep-scan` on an
ephemeral GitHub-hosted runner with gVisor. Two seams: the workflow parsed as
YAML (triggers, secrets, step order, pins), and its input check step's own
script, run under bash.
"""

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"
WORKFLOW = WORKFLOWS / "deep-scan-reusable.yml"
STATIC = WORKFLOWS / "security-audit-reusable.yml"
CALLER = ROOT / "examples" / "deep-scan-caller.yml"
LAUNCHER = "Run the deep scan (agent-kit deep-scan)"
CHECK = "Check the harness, model, effort, credential and limits"
STAGE = "Stage trusted delivery scripts"


def raw() -> str:
    return WORKFLOW.read_text(encoding="utf-8")


def workflow() -> dict:
    data = yaml.safe_load(raw())
    # PyYAML reads the bare `on:` key as the boolean True.
    data["on"] = data.pop(True)
    return data


def job() -> dict:
    jobs = workflow()["jobs"]
    assert list(jobs) == ["deep_scan"], "one job, so every step shares the one ephemeral runner"
    return jobs["deep_scan"]


def steps() -> list[dict]:
    return job()["steps"]


def step(name: str) -> dict:
    found = [s for s in steps() if s.get("name") == name]
    assert len(found) == 1, f"one step named {name!r}"
    return found[0]


def index(name: str) -> int:
    return [s.get("name") for s in steps()].index(name)


def text(s: dict) -> str:
    return yaml.safe_dump(s, width=10_000)


def test_it_is_a_reusable_workflow_only() -> None:
    assert list(workflow()["on"]) == ["workflow_call"]


def test_it_runs_on_the_default_branch_only_never_a_pull_request() -> None:
    data = raw()
    for event in ("pull_request", "pull_request_target", "issue_comment", "push"):
        assert event not in workflow()["on"], event
    condition = job()["if"]
    assert "!inputs.kill_switch" in condition
    assert "github.event_name == 'schedule'" in condition
    assert "github.event_name == 'workflow_dispatch'" in condition
    assert "pull_request" not in condition
    gate = step("Gate")["run"]
    # The default branch comes from the API (a schedule event's payload has
    # no repository), and the run's ref must be exactly that branch.
    assert "gh api" in gate and ".default_branch" in gate
    assert '"$GITHUB_REF" != "refs/heads/$DEFAULT_BRANCH"' in gate
    # Never a Caller-named head: the checkout takes no ref input.
    checkout = next(s for s in steps() if str(s.get("uses", "")).startswith("actions/checkout@"))
    assert "ref" not in (checkout.get("with") or {})
    assert "head_sha" not in data and "pr_number" not in data


def test_runner_is_ephemeral_github_hosted_with_gvisor() -> None:
    assert job()["runs-on"] == "ubuntu-latest"
    install = step("Install gVisor (pinned, checksum-verified)")["run"]
    assert re.search(r'GVISOR_RELEASE="\d{8}"', install), "a dated release, never latest"
    assert "releases/release/${GVISOR_RELEASE}/x86_64/gvisor.tar.bz2" in install
    assert "latest" not in install
    assert re.search(r"GVISOR_SHA512=\"?[0-9a-f]{128}", install)
    assert "sha512sum --check --strict" in install
    assert "runsc install" in install
    assert index("Install gVisor (pinned, checksum-verified)") < index(LAUNCHER)


SURFACE = json.loads(
    (ROOT / "scripts" / "fixtures" / "security-advisory" / "workflow-call-surface.json").read_text(encoding="utf-8")
)["deep-scan-reusable.yml"]


def test_inputs_are_the_kill_switch_the_model_the_effort_and_the_limits() -> None:
    call = workflow()["on"]["workflow_call"]
    # The whole surface a Caller sees, against its snapshot: each input's type, required
    # and default, each secret's required, and the outputs (none).
    assert {
        name: {k: v for k, v in spec.items() if k in ("type", "required", "default")}
        for name, spec in call["inputs"].items()
    } == SURFACE["inputs"]
    assert {name: {"required": spec["required"]} for name, spec in call["secrets"].items()} == SURFACE["secrets"]
    assert sorted(call.get("outputs") or {}) == SURFACE["outputs"] == []
    inputs = call["inputs"]
    assert set(inputs) == {
        "kill_switch",
        "harness",
        "model",
        "effort",
        "setup_minutes",
        "scan_minutes",
        "max_turns",
        "max_tokens",
    }
    assert inputs["kill_switch"]["default"] is False
    assert inputs["harness"]["default"] == "claude-code" and inputs["harness"]["required"] is False
    # Empty by default: the check step fills in the harness's own model (ADR 0022).
    assert inputs["model"]["default"] == ""
    # The launcher's own defaults.
    assert {k: inputs[k]["default"] for k in ("setup_minutes", "scan_minutes", "max_turns", "max_tokens")} == {
        "setup_minutes": 20,
        "scan_minutes": 60,
        "max_turns": 200,
        "max_tokens": 5_000_000,
    }


def static_inputs() -> dict:
    data = yaml.safe_load(STATIC.read_text(encoding="utf-8"))
    return data[True]["workflow_call"]["inputs"]


def test_the_effort_input_is_the_static_workflows() -> None:
    effort = workflow()["on"]["workflow_call"]["inputs"]["effort"]
    static = static_inputs()["effort"]
    without = lambda given: {k: v for k, v in given.items() if k != "description"}  # noqa: E731
    assert without(effort) == without(static), "the same type, default and requiredness as security-audit-reusable.yml"
    # The static workflow's levels, and the one Codex CLI takes beside them.
    levels = static["description"].split(": ", 1)[1].split(". ", 1)[0]
    assert levels in effort["description"] and "`ultra`" in effort["description"]
    assert effort["default"] == "", "empty leaves --effort off, so the harness's default applies"


def test_the_effort_reaches_only_the_check_and_the_launcher() -> None:
    # The raw input reaches the check alone (and whether it is inherited); the
    # launcher takes what the check let through.
    assert step(CHECK)["env"]["EFFORT"] == "${{ inputs.effort }}"
    assert step(LAUNCHER)["env"]["EFFORT"] == "${{ steps.settings.outputs.effort }}"
    for s in steps():
        if s.get("name") != CHECK:
            assert "inputs.effort" not in text(s), s.get("name")
    assert raw().count("inputs.effort") == 2


# The model secrets a harness that runs this Stage reads.
MODEL_SECRETS = {
    "anthropic_api_key": "ANTHROPIC_API_KEY",
    "claude_code_oauth_token": "CLAUDE_CODE_OAUTH_TOKEN",
    "openai_api_key": "OPENAI_API_KEY",
    "gemini_api_key": "GEMINI_API_KEY",
}
# Every model secret a Caller passes (ADR 0030).
PROVIDER_SECRETS = (*MODEL_SECRETS, "cursor_api_key")


def test_the_model_secrets_are_an_api_key_or_the_opt_in_subscription_token() -> None:
    secrets = workflow()["on"]["workflow_call"]["secrets"]
    # Exactly one is needed, so neither can be required: the first step checks.
    for name in PROVIDER_SECRETS:
        assert secrets[name]["required"] is False, name
    # The static workflow's own name for the same token.
    static = yaml.safe_load(STATIC.read_text(encoding="utf-8"))
    static_secrets = static[True]["workflow_call"]["secrets"]
    assert "claude_code_oauth_token" in static_secrets
    described = secrets["claude_code_oauth_token"]["description"]
    for caveat in (
        "`claude setup-token`",
        "--credential subscription",
        "undocumented",
        "may break with any release",
        "no refresh",
        "terms question",
        "only spend lever",
        "not both",
    ):
        assert caveat in described, caveat


def test_each_model_secret_value_reaches_the_launcher_step_alone() -> None:
    # The check step's variable for each secret: whether it is set, never its value.
    has = {
        "anthropic_api_key": "HAS_API_KEY",
        "claude_code_oauth_token": "HAS_OAUTH_TOKEN",
        "openai_api_key": "HAS_OPENAI_KEY",
        "gemini_api_key": "HAS_GEMINI_KEY",
    }
    for name, var in MODEL_SECRETS.items():
        value = "${{ secrets." + name + " }}"
        holders = [s.get("name") for s in steps() if value in text(s)]
        assert holders == [LAUNCHER], name
        assert name not in yaml.safe_dump(job().get("env", {}))
        assert step(LAUNCHER)["env"][var] == value
        # Anywhere else, only whether it is set: the first step's check.
        others = [s.get("name") for s in steps() if f"secrets.{name}" in text(s) and s.get("name") != LAUNCHER]
        assert others == [CHECK], name
        assert step(CHECK)["env"][has[name]] == "${{ secrets." + name + " != '' }}"


def test_no_github_token_or_advisory_token_reaches_the_launcher() -> None:
    launcher = text(step(LAUNCHER))
    for token in ("github.token", "GITHUB_TOKEN", "GH_TOKEN", "advisories_token", "secrets.", "ADVISORY"):
        if token == "secrets.":
            assert launcher.count("secrets.") == len(MODEL_SECRETS), "only the model secrets"
            continue
        assert token not in launcher, token
    job_env = yaml.safe_dump(job().get("env", {}))
    for token in ("github.token", "secrets."):
        assert token not in job_env, f"job env holds {token}"
    # The CLI is installed in its own step, with no secret, its scripts off.
    install = step("Install the agent-kit CLI (pinned)")
    assert "secrets." not in text(install) and "--ignore-scripts" in install["run"]
    assert index("Install the agent-kit CLI (pinned)") < index(LAUNCHER)


def test_the_cli_pin_is_this_tags_cli_version() -> None:
    version = json.loads((ROOT / "cli" / "package.json").read_text(encoding="utf-8"))["version"]
    install = step("Install the agent-kit CLI (pinned)")["run"]
    assert f"@mnaimfaizy/agent-kit@{version}" in install, "release.py's bump_pins moves this pin"


def test_the_launcher_writes_the_report_where_delivery_reads_it() -> None:
    launcher = step(LAUNCHER)["run"]
    for flag in (
        "--default-branch",
        "--model",
        "--setup-minutes",
        "--scan-minutes",
        "--max-turns",
        "--max-tokens",
        "--report",
    ):
        assert flag in launcher, flag
    assert "--verify" not in launcher, "--verify has no CI form"
    assert '--report "$REPORT"' in launcher


def test_delivery_runs_after_teardown_from_staged_digest_checked_scripts() -> None:
    stage = step(STAGE)
    assert index(STAGE) < index(LAUNCHER)
    assert 'git show "$GITHUB_SHA:.github/security-audit/publish-draft-advisory.sh"' in stage["run"]
    assert 'git show "$GITHUB_SHA:.github/security-audit/notify-email.sh"' in stage["run"]
    delivery = [s for s in steps() if "advisories_token" in text(s) or "notify_email_to" in text(s)]
    names = [s["name"] for s in delivery]
    assert "Publish draft GHSA (private delivery)" in names
    for s in delivery:
        if s["name"] == "Gate":
            continue
        # The launcher tears the sandbox down before it exits.
        assert index(s["name"]) > index(LAUNCHER), s["name"]
        run = s["run"]
        assert "$STAGED_DIR/" in run and "sha256sum -c --quiet -" in run, s["name"]
        runs = re.search(r"^\s*(if ! |GITHUB_OUTPUT=\"\$VERDICT_DIR/publish\" )?\"\$SCRIPT\" ", run, re.MULTILINE)
        assert runs and run.index("sha256sum -c") < runs.start(), s["name"]
        assert "${{ steps.stage.outputs." in yaml.safe_dump(s["env"]), s["name"]


def test_delivery_logs_no_counts() -> None:
    # The publisher logs the report's counts for the static audit; here its
    # stdout goes nowhere, so the public status stays counts-free.
    for name in ("Publish draft GHSA (private delivery)", "Email the report", "Email report after failed publish"):
        assert '"$SCRIPT"' in step(name)["run"]
        assert re.search(r'"\$SCRIPT"[^\n]*> ?/dev/null', step(name)["run"]), name
    status = step("Status")["run"]
    assert "finding_count" not in status and "max_severity" not in status
    assert "finding_count" not in raw().split("- name: Status", 1)[1]


def test_nothing_is_uploaded_or_cached() -> None:
    assert "GITHUB_STEP_SUMMARY" not in raw()
    for s in steps():
        uses = str(s.get("uses", ""))
        assert not uses or uses.startswith(("actions/checkout@", "actions/setup-node@")), uses


def test_timeout_is_above_the_sum_of_the_phase_limits() -> None:
    timeout = job()["timeout-minutes"]
    assert isinstance(timeout, int)
    inputs = workflow()["on"]["workflow_call"]["inputs"]
    assert timeout > inputs["setup_minutes"]["default"] + inputs["scan_minutes"]["default"]
    check = step(CHECK)
    match = re.search(r"MAX_PHASE_MINUTES=(\d+)", check["run"])
    assert match, "the check names the largest phase sum it accepts"
    assert int(match.group(1)) < timeout


def test_permissions_are_read_only() -> None:
    assert workflow()["permissions"] == {"contents": "read"}
    assert "permissions" not in job()


def test_the_static_workflow_is_untouched_in_kind() -> None:
    # What it runs is pinned by security-audit-contract.test.py; here, that it
    # gains no deep mode.
    static = STATIC.read_text(encoding="utf-8")
    assert "agent-kit deep-scan" not in static and "stage audit" in static
    assert "deep-scan" not in static


def test_caller_example() -> None:
    caller = yaml.safe_load(CALLER.read_text(encoding="utf-8"))
    on = caller.pop(True)
    assert set(on) == {"schedule", "workflow_dispatch"}
    (only,) = caller["jobs"].values()
    assert re.fullmatch(r"mnaimfaizy/agent-kit/\.github/workflows/deep-scan-reusable\.yml@v\S+", only["uses"])
    # Every provider secret is passed (ADR 0030), each under a Deep scan name of
    # its own; the repository sets exactly one Claude Code credential.
    for name in PROVIDER_SECRETS:
        assert only["secrets"][name] == f"${{{{ secrets.AGENT_KIT_DEEP_SCAN_{name.upper()} }}}}", name
    raw_caller = CALLER.read_text(encoding="utf-8")
    for caveat in ("claude setup-token", "undocumented", "rotate it by", "terms question", "spend lever"):
        assert caveat in raw_caller, caveat
    assert only["with"]["kill_switch"] == "${{ vars.AGENT_KIT_DEEP_SCAN_ENABLED != 'true' }}"
    assert only["with"]["effort"] == "${{ vars.AGENT_KIT_DEEP_SCAN_EFFORT || vars.AGENT_KIT_EFFORT || '' }}"
    assert caller["permissions"] == {"contents": "read"}
    # Only keys of the reusable's snapshot, which a Consumer's copy of this Caller may pass.
    assert set(only["with"]) <= set(SURFACE["inputs"]), set(only["with"]) - set(SURFACE["inputs"])
    assert set(only["secrets"]) <= set(SURFACE["secrets"]), set(only["secrets"]) - set(SURFACE["secrets"])


# --- the input check, run under bash -------------------------------------------


def run_check(**inputs: str) -> subprocess.CompletedProcess:
    env = {k.upper(): v for k, v in inputs.items()}
    defaults = {
        "HARNESS": "claude-code",
        "MODEL": "claude-opus-5-5",
        "EFFORT": "",
        "EFFORT_INHERITED": "false",
        "MODEL_INHERITED": "false",
        "SETUP_MINUTES": "20",
        "SCAN_MINUTES": "60",
        "MAX_TURNS": "200",
    }
    defaults["MAX_TOKENS"] = "5000000"
    # As GitHub renders `secrets.x != ''`: the API key set, the token not.
    defaults["HAS_API_KEY"] = "true"
    defaults["HAS_OAUTH_TOKEN"] = "false"
    defaults["HAS_OPENAI_KEY"] = "false"
    defaults["HAS_GEMINI_KEY"] = "false"
    bash = shutil.which("bash")
    assert bash, "bash is needed to run the check step"
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "check.sh"
        script.write_text(step(CHECK)["run"], encoding="utf-8", newline="\n")
        return subprocess.run(
            [bash, str(script)],
            env={**os.environ, **defaults, "GITHUB_OUTPUT": (Path(tmp) / "output").as_posix(), **env},
            capture_output=True,
            text=True,
            check=False,
        )


def test_the_check_reads_its_inputs_through_env() -> None:
    check = step(CHECK)
    assert index(CHECK) == 0
    assert check["env"]["MODEL"] == "${{ inputs.model }}"
    assert check["env"]["HARNESS"] == "${{ inputs.harness }}"


def test_the_check_takes_the_static_workflows_effort_check() -> None:
    check = step(CHECK)["run"]
    static = yaml.safe_load(STATIC.read_text(encoding="utf-8"))["jobs"]["security_audit"]["steps"]
    (static_check,) = [s for s in static if s.get("name") == "Check the harness, model, effort and credential"]
    effort_case = static_check["run"][static_check["run"].index('case "$EFFORT" in') :]
    # The levels both take, as one case pattern; codex adds ultra beside it.
    (levels,) = [
        line.strip().split(")")[0] + ")" for line in effort_case.splitlines() if line.strip().startswith('"" |')
    ]
    assert levels in check, "the same levels as security-audit-reusable.yml"


def test_the_check_accepts_each_effort_level_and_none() -> None:
    for effort in ("", "low", "medium", "high", "xhigh", "max"):
        result = run_check(effort=effort)
        assert result.returncode == 0, (effort, result.stdout)


def test_the_check_refuses_any_other_effort_without_echoing_it() -> None:
    for effort in ("HIGH", "none", "high --dangerously-skip-permissions", "-x", "a\nb"):
        result = run_check(effort=effort)
        assert result.returncode == 1, effort
        assert "::error title=Invalid effort input::" in result.stdout, effort
    assert "--dangerously" not in run_check(effort="high --dangerously-skip-permissions").stdout


def test_the_check_accepts_the_defaults_and_a_raised_scan() -> None:
    assert run_check().returncode == 0, run_check().stdout
    assert run_check(scan_minutes="120", setup_minutes="25.5").returncode == 0


def test_the_check_refuses_a_bad_model_or_limit_and_a_sum_past_the_timeout() -> None:
    for bad in ({"model": "m --x"}, {"max_turns": "1.5"}, {"max_tokens": "0"}, {"scan_minutes": "-1"}):
        result = run_check(**bad)
        assert result.returncode == 1, bad
        assert "::error" in result.stdout, bad
    over = run_check(setup_minutes="60", scan_minutes="120")
    assert over.returncode == 1
    assert "timeout-minutes" in over.stdout
    # The values are never echoed back.
    assert "m --x" not in run_check(model="m --x").stdout


def test_the_check_refuses_every_harness_that_does_not_run_this_stage() -> None:
    for harness in ("cursor", "custom:mine"):
        result = run_check(harness=harness)
        assert result.returncode == 1, harness
        assert f"The {harness} harness is not yet wired for the Deep scan Stage" in result.stdout, result.stdout
    unknown = run_check(harness="claude --x")
    assert unknown.returncode == 1 and "::error title=Unknown harness::" in unknown.stdout
    assert "claude --x" not in unknown.stdout
    assert run_check(harness="").returncode == 0


def check_output(**inputs: str) -> tuple[subprocess.CompletedProcess, dict[str, str]]:
    """The check step's result and the outputs it wrote."""
    with tempfile.TemporaryDirectory() as tmp:
        output = Path(tmp) / "outputs"
        output.write_text("", encoding="utf-8")
        result = run_check(github_output=output.as_posix(), **inputs)
        return result, dict(line.split("=", 1) for line in output.read_text(encoding="utf-8").splitlines())


CODEX = {"harness": "codex", "has_openai_key": "true", "model": ""}


def codex_facts() -> dict:
    return json.loads((ROOT / "cli" / "harnesses.json").read_text(encoding="utf-8"))["harnesses"]["codex"]


def test_the_check_runs_codex_on_its_own_key_whatever_claude_secrets_are_set() -> None:
    result, outputs = check_output(**CODEX, has_api_key="true", has_oauth_token="true")
    assert result.returncode == 0, result.stdout + result.stderr
    assert outputs["harness"] == "codex"
    assert outputs["model"] == codex_facts()["defaultModel"]
    named, outputs = check_output(**{**CODEX, "model": "gpt-x"})
    assert named.returncode == 0 and outputs["model"] == "gpt-x"
    none = run_check(harness="codex", has_openai_key="false")
    assert none.returncode == 1
    assert "::error title=No model credential::The codex harness needs the openai_api_key" in none.stdout
    # An OpenAI key alone is no claude-code credential.
    claude = run_check(has_api_key="false", has_openai_key="true")
    assert claude.returncode == 1 and "::error title=No model credential::" in claude.stdout
    result, outputs = check_output(model="")
    assert outputs == {"harness": "claude-code", "model": "claude-opus-5-5", "effort": ""}, result.stdout


def test_the_check_takes_codexs_efforts_on_codex_alone() -> None:
    for effort in codex_facts()["effortValues"]:
        result, outputs = check_output(**CODEX, effort=effort)
        assert result.returncode == 0 and outputs["effort"] == effort, (effort, result.stdout)
    refused = run_check(effort="ultra")
    assert refused.returncode == 1 and "::error title=Invalid effort input::" in refused.stdout
    result, outputs = check_output(effort="ultra", effort_inherited="true")
    assert result.returncode == 0 and outputs["effort"] == ""
    assert "an effort claude-code accepts" in result.stdout
    bad = run_check(**CODEX, effort="minimal-x")
    assert bad.returncode == 1 and "max, ultra." in bad.stdout and "minimal-x" not in bad.stdout


GEMINI = {"harness": "gemini", "has_gemini_key": "true", "model": ""}


def test_the_check_runs_gemini_on_its_own_key_and_default_model() -> None:
    result, outputs = check_output(**GEMINI, has_api_key="true", has_oauth_token="true")
    assert result.returncode == 0, result.stdout + result.stderr
    default = json.loads((ROOT / "cli" / "harnesses.json").read_text(encoding="utf-8"))["harnesses"]["gemini"]
    assert outputs == {"harness": "gemini", "model": default["defaultModel"], "effort": ""}
    none = run_check(harness="gemini", has_gemini_key="false", has_openai_key="true")
    assert none.returncode == 1
    assert "::error title=No model credential::The gemini harness needs the gemini_api_key" in none.stdout


def test_the_check_takes_no_effort_on_gemini() -> None:
    for effort in ("low", "high", "ultra", "minimal-x"):
        refused = run_check(**GEMINI, effort=effort)
        assert refused.returncode == 1, effort
        assert "::error title=Invalid effort input::" in refused.stdout and "no effort setting" in refused.stdout
        assert effort not in refused.stdout
        result, outputs = check_output(**GEMINI, effort=effort, effort_inherited="true")
        assert result.returncode == 0 and outputs["effort"] == "", (effort, result.stdout)
        assert "::notice title=Effort dropped::" in result.stdout and "no effort setting" in result.stdout


ANTIGRAVITY = {"harness": "antigravity", "has_gemini_key": "true", "model": ""}


def test_the_check_runs_antigravity_on_the_gemini_key_and_its_default_model() -> None:
    result, outputs = check_output(**ANTIGRAVITY, has_api_key="true", has_oauth_token="true")
    assert result.returncode == 0, result.stdout + result.stderr
    facts = json.loads((ROOT / "cli" / "harnesses.json").read_text(encoding="utf-8"))["harnesses"]["antigravity"]
    assert outputs == {"harness": "antigravity", "model": facts["defaultModel"], "effort": ""}
    none = run_check(harness="antigravity", has_gemini_key="false", has_openai_key="true")
    assert none.returncode == 1
    assert "::error title=No model credential::The antigravity harness needs the gemini_api_key" in none.stdout


def test_the_check_takes_antigravitys_efforts_and_no_ultra() -> None:
    for effort in ("low", "medium", "high", "xhigh", "max"):
        result, outputs = check_output(**ANTIGRAVITY, effort=effort)
        assert result.returncode == 0 and outputs["effort"] == effort, (effort, result.stdout)
    refused = run_check(**ANTIGRAVITY, effort="ultra")
    assert refused.returncode == 1 and "::error title=Invalid effort input::" in refused.stdout


# Model ids that are plainly another provider's, by the harness that cannot use them.
OTHERS_MODELS = {
    "codex": (
        *("claude-opus-5-5", "claude-x[1m]", "opus", "sonnet", "haiku", "fable", "anthropic.claude-x"),
        *("gemini-3.1-pro-preview", "auto"),
    ),
    "claude-code": ("gpt-6.2-sol", "gpt-5.5", "o3", "o4-mini", "codex-auto-review", "gemini-2.5-pro", "auto"),
    "gemini": ("claude-opus-5-5", "opus", "anthropic.claude-x", "gpt-6.2-sol", "o3", "codex-auto-review"),
    "antigravity": ("claude-opus-5-5", "opus", "anthropic.claude-x", "gpt-6.2-sol", "o3", "codex-auto-review", "auto"),
}


def harness_inputs(harness: str, model: str) -> dict[str, str]:
    known = {"codex": CODEX, "gemini": GEMINI, "antigravity": ANTIGRAVITY}
    if harness in known:
        return {**known[harness], "model": model}
    return {"harness": harness, "model": model}


def test_the_check_reads_whether_the_model_is_inherited() -> None:
    expected = (
        "${{ vars.AGENT_KIT_DEEP_SCAN_MODEL == '' && inputs.model != '' && inputs.model == vars.AGENT_KIT_MODEL }}"
    )
    assert step(CHECK)["env"]["MODEL_INHERITED"] == expected


def test_the_stages_own_model_that_is_another_harnesss_fails_preflight() -> None:
    for harness, models in OTHERS_MODELS.items():
        for model in models:
            result = run_check(**harness_inputs(harness, model))
            assert result.returncode == 1, (harness, model, result.stdout)
            assert "::error title=Invalid model input::" in result.stdout, result.stdout
            assert model not in result.stdout, "the value is never echoed"


def test_an_inherited_model_that_is_another_harnesss_is_dropped_with_a_log_line() -> None:
    facts = json.loads((ROOT / "cli" / "harnesses.json").read_text(encoding="utf-8"))["harnesses"]
    for harness, models in OTHERS_MODELS.items():
        default = facts[harness]["defaultModel"]
        for model in models:
            result, outputs = check_output(**harness_inputs(harness, model), model_inherited="true")
            assert result.returncode == 0, (harness, model, result.stdout)
            assert outputs["model"] == default, (harness, model, outputs)
            line = f"::notice title=Model dropped::AGENT_KIT_MODEL is not a model {harness} can use"
            assert line in result.stdout and default in result.stdout, result.stdout
            assert model == default or model not in result.stdout


def test_a_model_the_harness_can_use_passes_through_however_it_was_set() -> None:
    for harness, model in (
        ("codex", "gpt-x"),
        ("codex", "o3"),
        ("codex", "my-own-model"),
        ("claude-code", "claude-fable-5-2"),
        ("claude-code", "opus"),
        ("claude-code", "my-own-model"),
        ("gemini", "auto"),
        ("gemini", "gemini-x"),
        ("gemini", "my-own-model"),
        ("antigravity", "gemini-3.1-pro"),
        ("antigravity", "my-own-model"),
    ):
        for inherited in ("true", "false"):
            result, outputs = check_output(**harness_inputs(harness, model), model_inherited=inherited)
            assert result.returncode == 0 and outputs["model"] == model, (harness, model, result.stdout)
            assert "Model dropped" not in result.stdout


def test_the_check_fills_an_empty_model_and_the_launcher_reads_it() -> None:
    assert run_check(model="").returncode == 0
    assert step(LAUNCHER)["env"]["MODEL"] == "${{ steps.settings.outputs.model }}"
    assert step(CHECK)["id"] == "settings"


def test_the_check_takes_exactly_one_model_credential() -> None:
    assert run_check(has_api_key="true", has_oauth_token="false").returncode == 0
    assert run_check(has_api_key="false", has_oauth_token="true").returncode == 0
    both = run_check(has_api_key="true", has_oauth_token="true")
    assert both.returncode == 1
    assert "::error title=Two model credentials::" in both.stdout
    neither = run_check(has_api_key="false", has_oauth_token="false")
    assert neither.returncode == 1
    assert "::error title=No model credential::" in neither.stdout
    assert "claude_code_oauth_token" in neither.stdout and "anthropic_api_key" in neither.stdout


OPENCODE = {"harness": "opencode", "model": "", "has_openai_key": "false", "has_gemini_key": "false"}
# Each provider of opencode's, with a model, the check's flag and the secret's variable.
OPENCODE_PROVIDERS = (
    ("anthropic/claude-x", "has_api_key", "anthropic_api_key", "ANTHROPIC_API_KEY"),
    ("openai/gpt-x", "has_openai_key", "openai_api_key", "OPENAI_API_KEY"),
    ("google/gemini-x", "has_gemini_key", "gemini_api_key", "GEMINI_API_KEY"),
)


def test_the_check_runs_opencode_on_the_key_of_its_models_provider() -> None:
    default = json.loads((ROOT / "cli" / "harnesses.json").read_text(encoding="utf-8"))["harnesses"]["opencode"]
    result, outputs = check_output(**{**OPENCODE, "has_api_key": "true"})
    assert result.returncode == 0, result.stdout + result.stderr
    assert outputs == {"harness": "opencode", "model": default["defaultModel"], "effort": ""}
    for model, flag, secret, _ in OPENCODE_PROVIDERS:
        only = {**OPENCODE, "has_api_key": "false", "model": model}
        result, outputs = check_output(**{**only, flag: "true"})
        assert result.returncode == 0 and outputs["model"] == model, (model, result.stdout)
        # A subscription token is no provider's key.
        none = run_check(**only, has_oauth_token="true")
        assert none.returncode == 1, model
        assert f"The opencode harness needs the {secret} secret" in none.stdout, none.stdout


def test_the_check_refuses_an_opencode_model_with_no_profile_unless_inherited() -> None:
    for model in ("claude-opus-5-5", "openrouter/x", "gemini-api/x", "anthropic/"):
        refused = run_check(**{**OPENCODE, "model": model})
        assert refused.returncode == 1, model
        assert "::error title=Invalid model input::" in refused.stdout
        assert "anthropic, openai or google" in refused.stdout
        result, outputs = check_output(**{**OPENCODE, "model": model}, model_inherited="true")
        assert result.returncode == 0, (model, result.stdout)
        assert outputs["model"] == "anthropic/claude-opus-5-5"
        assert "::notice title=Model dropped::AGENT_KIT_MODEL is not a model opencode can use" in result.stdout


def test_the_check_takes_no_effort_on_opencode() -> None:
    refused = run_check(**OPENCODE, effort="high")
    assert refused.returncode == 1 and "opencode has no effort setting" in refused.stdout
    result, outputs = check_output(**OPENCODE, effort="high", effort_inherited="true")
    assert result.returncode == 0 and outputs["effort"] == "", result.stdout


def test_the_check_refuses_opencode_1x_with_a_pointer_to_the_custom_harness_docs() -> None:
    for harness in ("opencode-ai", "opencode-ai@1.19.6", "opencode@1", "opencode-v1"):
        result = run_check(harness=harness)
        assert result.returncode == 1, harness
        assert "::error title=opencode 1.x::" in result.stdout, result.stdout
        assert "Custom harness" in result.stdout and "docs/harnesses.md#opencode-1x" in result.stdout


# --- the launcher step, run under bash with a fake agent-kit ---------------------

FAKE_KEY = "sk-ant-api03-fake-ci-key"
FAKE_TOKEN = "sk-ant-oat01-fake-ci-token"
FAKE_OPENAI_KEY = "sk-proj-fake-ci-key"
FAKE_GEMINI_KEY = "AIza-fake-ci-key"


def run_launcher(
    effort: str = "", harness: str = "claude-code", runner_env: dict[str, str] | None = None, **secrets: str
) -> tuple[subprocess.CompletedProcess, list[str], dict[str, str]]:
    """The launcher step's script, with a fake agent-kit that records its arguments and model variables."""
    bash = shutil.which("bash")
    assert bash, "bash is needed to run the launcher step"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        record = root / "record.json"
        fake = root / "agent-kit"
        fake.write_text(
            "#!/usr/bin/env bash\n"
            'printf \'%s\\n\' "$@" > "$RECORD.args"\n'
            "printf 'ANTHROPIC_API_KEY=%s\\nCLAUDE_CODE_OAUTH_TOKEN=%s\\nOPENAI_API_KEY=%s\\n' "
            '"${ANTHROPIC_API_KEY-<unset>}" "${CLAUDE_CODE_OAUTH_TOKEN-<unset>}" "${OPENAI_API_KEY-<unset>}" '
            '> "$RECORD.env"\n'
            "printf 'GEMINI_API_KEY=%s\\n' "
            '"${GEMINI_API_KEY-<unset>}" >> "$RECORD.env"\n'
            "printf 'AGENT_KIT_DEEP_SCAN_HARNESS=%s\\n' "
            '"${AGENT_KIT_DEEP_SCAN_HARNESS-<unset>}" > "$RECORD.harness"\n',
            encoding="utf-8",
            newline="\n",
        )
        fake.chmod(0o755)
        script = root / "launch.sh"
        script.write_text(step(LAUNCHER)["run"], encoding="utf-8", newline="\n")
        out = root / "github_output"
        env = {
            **{k: v for k, v in os.environ.items() if k not in MODEL_SECRETS.values()},
            "AGENT_KIT": fake.as_posix(),
            "RECORD": record.as_posix(),
            "DEFAULT_BRANCH": "main",
            "MODEL": "claude-opus-5-5",
            "EFFORT": effort,
            "SETUP_MINUTES": "20",
            "SCAN_MINUTES": "60",
            "MAX_TURNS": "200",
            "MAX_TOKENS": "5000000",
            "REPORT": (root / "out" / "report.md").as_posix(),
            "GITHUB_OUTPUT": out.as_posix(),
            # A secret the Caller does not pass renders as an empty value.
            "ANTHROPIC_API_KEY": secrets.get("anthropic_api_key", ""),
            "CLAUDE_CODE_OAUTH_TOKEN": secrets.get("claude_code_oauth_token", ""),
            "OPENAI_API_KEY": secrets.get("openai_api_key", ""),
            "GEMINI_API_KEY": secrets.get("gemini_api_key", ""),
            "HARNESS": harness,
            **(runner_env or {}),
        }
        result = subprocess.run([bash, script.as_posix()], env=env, capture_output=True, text=True, check=False)
        args_file = Path(f"{record}.args")
        args = args_file.read_text(encoding="utf-8").splitlines() if args_file.exists() else []
        env_file = Path(f"{record}.env")
        seen = (
            dict(line.split("=", 1) for line in env_file.read_text(encoding="utf-8").splitlines())
            if env_file.exists()
            else {}
        )
        harness_file = Path(f"{record}.harness")
        if runner_env and harness_file.exists():
            name, _, value = harness_file.read_text(encoding="utf-8").strip().partition("=")
            seen[name] = value
        return result, args, seen


def test_the_launcher_selects_the_subscription_path_from_the_token() -> None:
    result, args, seen = run_launcher(claude_code_oauth_token=FAKE_TOKEN)
    assert result.returncode == 0, result.stdout + result.stderr
    assert args[args.index("--credential") + 1] == "subscription"
    assert seen == {
        "ANTHROPIC_API_KEY": "<unset>",
        "CLAUDE_CODE_OAUTH_TOKEN": FAKE_TOKEN,
        "OPENAI_API_KEY": "<unset>",
        "GEMINI_API_KEY": "<unset>",
    }
    assert "--credential-from" not in args
    assert FAKE_TOKEN not in result.stdout + result.stderr


def test_the_launcher_keeps_the_api_key_path_from_the_key() -> None:
    result, args, seen = run_launcher(anthropic_api_key=FAKE_KEY)
    assert result.returncode == 0, result.stdout + result.stderr
    assert args[args.index("--credential") + 1] == "api-key"
    assert seen == {
        "ANTHROPIC_API_KEY": FAKE_KEY,
        "CLAUDE_CODE_OAUTH_TOKEN": "<unset>",
        "OPENAI_API_KEY": "<unset>",
        "GEMINI_API_KEY": "<unset>",
    }
    # claude-code is the launcher's own default: not named.
    assert "--harness" not in args and "" not in args


def test_the_checked_harness_decides_the_run_whatever_the_runner_has_set() -> None:
    # The Stage's variable outranks AGENT_KIT_HARNESS in the launcher's own
    # environment; the CLI this tag pins reads it, and an older one ignores it.
    for harness, secrets in (
        ("claude-code", {"anthropic_api_key": FAKE_KEY}),
        ("codex", {"openai_api_key": FAKE_OPENAI_KEY}),
        ("gemini", {"gemini_api_key": FAKE_GEMINI_KEY}),
    ):
        result, _, seen = run_launcher(
            harness=harness,
            runner_env={"AGENT_KIT_DEEP_SCAN_HARNESS": "gemini", "AGENT_KIT_HARNESS": "codex"},
            **secrets,
        )
        assert result.returncode == 0, result.stdout + result.stderr
        assert seen["AGENT_KIT_DEEP_SCAN_HARNESS"] == harness, seen


def test_the_launcher_names_codex_and_keeps_its_key_alone() -> None:
    result, args, seen = run_launcher(
        harness="codex",
        openai_api_key=FAKE_OPENAI_KEY,
        anthropic_api_key=FAKE_KEY,
        claude_code_oauth_token=FAKE_TOKEN,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert args[args.index("--harness") + 1] == "codex"
    assert args[args.index("--credential") + 1] == "api-key"
    assert seen == {
        "ANTHROPIC_API_KEY": "<unset>",
        "CLAUDE_CODE_OAUTH_TOKEN": "<unset>",
        "OPENAI_API_KEY": FAKE_OPENAI_KEY,
        "GEMINI_API_KEY": "<unset>",
    }
    assert FAKE_OPENAI_KEY not in result.stdout + result.stderr
    none, args, _ = run_launcher(harness="codex", anthropic_api_key=FAKE_KEY)
    assert none.returncode == 1 and args == [], "deep-scan never ran"
    assert "::error title=No model credential::" in none.stdout


def test_the_launcher_names_gemini_and_keeps_its_key_alone() -> None:
    result, args, seen = run_launcher(
        harness="gemini",
        gemini_api_key=FAKE_GEMINI_KEY,
        openai_api_key=FAKE_OPENAI_KEY,
        anthropic_api_key=FAKE_KEY,
        claude_code_oauth_token=FAKE_TOKEN,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert args[args.index("--harness") + 1] == "gemini"
    assert args[args.index("--credential") + 1] == "api-key"
    assert seen == {
        "ANTHROPIC_API_KEY": "<unset>",
        "CLAUDE_CODE_OAUTH_TOKEN": "<unset>",
        "OPENAI_API_KEY": "<unset>",
        "GEMINI_API_KEY": FAKE_GEMINI_KEY,
    }
    assert FAKE_GEMINI_KEY not in result.stdout + result.stderr
    none, args, _ = run_launcher(harness="gemini", openai_api_key=FAKE_OPENAI_KEY)
    assert none.returncode == 1 and args == [], "deep-scan never ran"
    assert "::error title=No model credential::" in none.stdout


def test_the_launcher_names_antigravity_and_keeps_the_gemini_key_alone() -> None:
    result, args, seen = run_launcher(
        harness="antigravity",
        gemini_api_key=FAKE_GEMINI_KEY,
        openai_api_key=FAKE_OPENAI_KEY,
        anthropic_api_key=FAKE_KEY,
        claude_code_oauth_token=FAKE_TOKEN,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert args[args.index("--harness") + 1] == "antigravity"
    assert args[args.index("--credential") + 1] == "api-key"
    assert seen == {
        "ANTHROPIC_API_KEY": "<unset>",
        "CLAUDE_CODE_OAUTH_TOKEN": "<unset>",
        "OPENAI_API_KEY": "<unset>",
        "GEMINI_API_KEY": FAKE_GEMINI_KEY,
    }
    assert FAKE_GEMINI_KEY not in result.stdout + result.stderr
    none, args, _ = run_launcher(harness="antigravity", openai_api_key=FAKE_OPENAI_KEY)
    assert none.returncode == 1 and args == [], "deep-scan never ran"
    assert "::error title=No model credential::" in none.stdout


def test_the_launcher_names_opencode_and_keeps_its_providers_key_alone() -> None:
    every = {
        "anthropic_api_key": FAKE_KEY,
        "openai_api_key": FAKE_OPENAI_KEY,
        "gemini_api_key": FAKE_GEMINI_KEY,
    }
    for model, _, secret, variable in OPENCODE_PROVIDERS:
        result, args, seen = run_launcher(
            harness="opencode",
            runner_env={"MODEL": model},
            claude_code_oauth_token=FAKE_TOKEN,
            **every,
        )
        assert result.returncode == 0, result.stdout + result.stderr
        assert args[args.index("--harness") + 1] == "opencode"
        assert args[args.index("--credential") + 1] == "api-key"
        assert args[args.index("--model") + 1] == model
        kept = {name for name, value in seen.items() if name.endswith(("_KEY", "_TOKEN")) and value != "<unset>"}
        assert kept == {variable}, (model, seen)
        others = {name: value for name, value in every.items() if name != secret}
        none, args, _ = run_launcher(harness="opencode", runner_env={"MODEL": model}, **others)
        assert none.returncode == 1 and args == [], "deep-scan never ran"
        assert "::error title=No model credential::" in none.stdout


def test_the_launcher_passes_the_effort_as_a_flag_only_when_it_is_set() -> None:
    for credential in ({"anthropic_api_key": FAKE_KEY}, {"claude_code_oauth_token": FAKE_TOKEN}):
        result, args, _ = run_launcher(effort="xhigh", **credential)
        assert result.returncode == 0, result.stdout + result.stderr
        assert args[args.index("--effort") + 1] == "xhigh"
        assert args.count("--effort") == 1
        result, args, _ = run_launcher(**credential)
        assert result.returncode == 0, result.stdout + result.stderr
        assert "--effort" not in args, "empty leaves --effort off"
        assert "" not in args, "and passes no empty argument in its place"


def test_the_launcher_refuses_both_or_neither_without_running_deep_scan() -> None:
    for secrets, title in (
        ({"anthropic_api_key": FAKE_KEY, "claude_code_oauth_token": FAKE_TOKEN}, "Two model credentials"),
        ({}, "No model credential"),
    ):
        result, args, _ = run_launcher(**secrets)
        assert result.returncode == 1, secrets
        assert f"::error title={title}::" in result.stdout
        assert args == [], "deep-scan never ran"
        assert FAKE_KEY not in result.stdout + result.stderr
        assert FAKE_TOKEN not in result.stdout + result.stderr


PROBE_GHSA = "GHSA-prob-ecre-ated"
PROBE_PAYLOAD = json.dumps(
    {
        "ghsa_id": PROBE_GHSA,
        "html_url": f"https://github.com/owner/repo/security/advisories/{PROBE_GHSA}",
        "url": f"https://api.github.com/repos/owner/repo/security-advisories/{PROBE_GHSA}",
    }
)
PROBE_MESSAGE = (
    "advisory write probe created an advisory; close it by hand in this repository's draft security advisories."
)


def test_a_write_probe_that_creates_an_advisory_logs_no_id() -> None:
    bash = shutil.which("bash")
    assert bash, "bash is needed to run the gate step"
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = Path(tmp)
        bin_dir = tmp_path / "bin"
        bin_dir.mkdir()
        gh = bin_dir / "gh"
        gh.write_text(
            "#!/usr/bin/env bash\n"
            f"PAYLOAD='{PROBE_PAYLOAD}'\n"
            'case "$*" in\n'
            "  *default_branch*) echo main ;;\n"
            "  *--method\\ POST*) cat > /dev/null; printf '%s' \"$PAYLOAD\" ;;\n"
            "esac\n",
            encoding="utf-8",
            newline="\n",
        )
        gh.chmod(0o755)
        script = tmp_path / "gate.sh"
        script.write_text(step("Gate")["run"], encoding="utf-8", newline="\n")
        env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_EVENT_NAME": "schedule",
            "GITHUB_REPOSITORY": "owner/repo",
            "GITHUB_REF": "refs/heads/main",
            "GITHUB_OUTPUT": str(tmp_path / "output"),
            "GH_TOKEN": "token",
            "ADVISORY_TOKEN": "token",
            "RUNNER_TEMP": str(tmp_path),
        }
        result = subprocess.run([bash, str(script)], env=env, capture_output=True, text=True, check=False)
        log = result.stdout + result.stderr
        assert result.returncode == 1, log
        assert PROBE_GHSA not in log, log
        assert PROBE_MESSAGE in result.stdout, log
        assert not (tmp_path / "advisory-probe.out").exists()
        assert not (tmp_path / "advisory-token.err").exists()


PUBLISHER = ROOT / ".github" / "security-audit" / "publish-draft-advisory.sh"
FINDING_MARK = "FINDING-TITLE-MARKER"


def run_status(
    root: Path, code: str, report_out: str, published: str, verdict: str | None = None
) -> subprocess.CompletedProcess:
    """The Status step's script, with the publish step's private file holding `verdict`."""
    bash = shutil.which("bash")
    assert bash, "bash is needed to run the Status step"
    if verdict is not None:
        folder = root / "security-audit-verdict"
        folder.mkdir(exist_ok=True)
        (folder / "publish").write_text(verdict, encoding="utf-8")
    script = root / "status.sh"
    script.write_text(step("Status")["run"], encoding="utf-8", newline="\n")
    env = {**os.environ, "CODE": code, "REPORT_OUT": report_out, "PUBLISHED": published, "RUNNER_TEMP": str(root)}
    return subprocess.run([bash, str(script)], env=env, capture_output=True, text=True, check=False)


FILED = "Deep scan: the report was filed as a private draft advisory."
NO_REPORT = "Deep scan: the scan ended without writing a report; nothing was filed."
MISMATCH = "Deep scan: the filed report does not follow report-format.md; read the draft advisory."
STOPPED = "Deep scan: a limit stopped the run (its Stopped: line above names it)."
NONE_CAME_OUT = "Deep scan: no report came out (deep-scan's own lines above say why); nothing was filed."


def test_the_status_passes_only_a_filed_report_whose_format_matches() -> None:
    cases = [
        # (code, report, publish outcome, private file, exit, lines)
        ("0", "true", "success", "format_mismatch=false\n", 0, [FILED]),
        ("0", "true", "success", "format_mismatch=true\n", 1, [FILED, MISMATCH]),
        ("0", "false", "skipped", None, 1, [NO_REPORT]),
        # A file left from an earlier step is read only after a publish that succeeded.
        ("0", "false", "skipped", "format_mismatch=false\n", 1, [NO_REPORT]),
        (
            "0",
            "true",
            "failure",
            "format_mismatch=false\n",
            1,
            ["Deep scan: a report came out, but the draft advisory was not filed."],
        ),
        ("3", "true", "success", "format_mismatch=false\n", 1, [FILED, STOPPED]),
        ("3", "false", "skipped", None, 1, [NONE_CAME_OUT, STOPPED]),
        ("1", "false", "skipped", None, 1, [NONE_CAME_OUT, "Deep scan: deep-scan exited 1."]),
    ]
    for code, report_out, published, verdict, exit_code, lines in cases:
        with tempfile.TemporaryDirectory() as tmp:
            result = run_status(Path(tmp), code, report_out, published, verdict)
            where = (code, report_out, published, verdict)
            assert result.returncode == exit_code, (where, result.stdout + result.stderr)
            assert result.stdout.splitlines() == lines, (where, result.stdout)


def run_scan_and_status(left: str, code: int) -> tuple[subprocess.CompletedProcess, dict[str, str]]:
    """The launcher step over a stand-in deep-scan that leaves `left` and exits `code`, then Status."""
    bash = shutil.which("bash")
    assert bash, "bash is needed to run the launcher step"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "out").mkdir()
        fake = root / "agent-kit"
        writes = {"no file": "", "an empty file": ': > "$REPORT"\n'}[left]
        fake.write_text(f"#!/usr/bin/env bash\n{writes}exit {code}\n", encoding="utf-8", newline="\n")
        fake.chmod(0o755)
        script = root / "launch.sh"
        script.write_text(step(LAUNCHER)["run"], encoding="utf-8", newline="\n")
        output = root / "github_output"
        env = {
            **os.environ,
            "AGENT_KIT": fake.as_posix(),
            "DEFAULT_BRANCH": "main",
            "MODEL": "claude-opus-5-5",
            "EFFORT": "",
            "SETUP_MINUTES": "20",
            "SCAN_MINUTES": "60",
            "MAX_TURNS": "200",
            "MAX_TOKENS": "5000000",
            "REPORT": (root / "out" / "report.md").as_posix(),
            "GITHUB_OUTPUT": output.as_posix(),
            "ANTHROPIC_API_KEY": "key",
            "CLAUDE_CODE_OAUTH_TOKEN": "",
            "OPENAI_API_KEY": "",
            "GEMINI_API_KEY": "",
            "HARNESS": "claude-code",
        }
        launched = subprocess.run([bash, str(script)], env=env, capture_output=True, text=True, check=False)
        assert launched.returncode == 0, launched.stdout + launched.stderr
        outputs = dict(line.split("=", 1) for line in output.read_text(encoding="utf-8").splitlines())
        return run_status(root, outputs["code"], outputs["report"], "skipped"), outputs


def test_a_scan_that_exits_0_without_a_non_empty_report_fails_its_status() -> None:
    for left in ("no file", "an empty file"):
        status, outputs = run_scan_and_status(left, 0)
        assert outputs == {"code": "0", "report": "false"}, (left, outputs)
        assert status.returncode == 1, (left, status.stdout)
        assert status.stdout.splitlines() == [NO_REPORT], (left, status.stdout)


def run_publish_and_status(report: str) -> tuple[subprocess.CompletedProcess, subprocess.CompletedProcess, dict]:
    """The shipped publisher, staged and digest-checked as the publish step runs it, then Status."""
    bash = shutil.which("bash")
    assert bash, "bash is needed to run the publish step"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        staged = root / "staged"
        staged.mkdir()
        script = staged / "publish-draft-advisory.sh"
        shutil.copyfile(PUBLISHER, script)
        script.chmod(0o755)
        bin_dir = root / "bin"
        bin_dir.mkdir()
        request = root / "gh-request.json"
        (bin_dir / "gh").write_text(
            f'#!/usr/bin/env bash\ncat > "{request.as_posix()}"\n' + """printf '{"ghsa_id":"GHSA-test-test-test"}'\n""",
            encoding="utf-8",
            newline="\n",
        )
        (bin_dir / "gh").chmod(0o755)
        (root / "report.md").write_text(report, encoding="utf-8")
        output = root / "step_output"
        output.write_text("", encoding="utf-8")
        publish = root / "publish.sh"
        publish.write_text(step("Publish draft GHSA (private delivery)")["run"], encoding="utf-8", newline="\n")
        env = {
            **os.environ,
            "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            "GITHUB_REPOSITORY": "owner/repo",
            "GH_TOKEN": "token",
            "GITHUB_TOKEN": "token",
            "SECURITY_AUDIT_MODE": "deep",
            "SCRIPT_SHA256": hashlib.sha256(script.read_bytes()).hexdigest(),
            "STAGED_DIR": str(staged),
            "REPORT": str(root / "report.md"),
            "RUNNER_TEMP": str(root),
            "GITHUB_OUTPUT": str(output),
        }
        published = subprocess.run([bash, str(publish)], env=env, capture_output=True, text=True, check=False)
        assert output.read_text(encoding="utf-8") == "", "the publisher writes no step output"
        sent = json.loads(request.read_text(encoding="utf-8"))
        status = run_status(root, "0", "true", "success" if published.returncode == 0 else "failure")
        return published, status, sent


DEEP_CLEAN = "## Security audit report\n\n- **Mode:** deep\n- **Finding count:** 0\n\n### Findings\n\nNone.\n"


def test_a_filed_report_whose_format_does_not_match_fails_the_status_after_delivery() -> None:
    finding = f"- **Severity:** High\n- **Concept id:** `{FINDING_MARK}`\n"
    malformed = [
        DEEP_CLEAN.replace("- **Finding count:** 0\n", ""),
        DEEP_CLEAN.replace("count:** 0", "count:**"),
        " \n\n",
        DEEP_CLEAN.replace("None.\n", f"### Finding 1 — {FINDING_MARK}\n\n{finding}"),
        DEEP_CLEAN.replace("count:** 0", "count:** 1").replace(
            "None.\n", f"### F1: {FINDING_MARK}\n\n{finding}\n- **Finding count:** 0\n"
        ),
    ]
    for report in malformed:
        published, status, sent = run_publish_and_status(report)
        log = published.stdout + published.stderr + status.stdout + status.stderr
        assert published.returncode == 0, log
        assert "FORMAT MISMATCH" in sent["summary"], (report, sent["summary"])
        assert status.returncode == 1, (report, status.stdout)
        assert status.stdout.splitlines() == [FILED, MISMATCH], (report, status.stdout)
        assert FINDING_MARK not in log and "GHSA-test" not in log, log
        assert published.stdout == "Filed the report as a private draft advisory.\n", log


def test_a_filed_report_whose_format_matches_passes_the_status() -> None:
    found = DEEP_CLEAN.replace("count:** 0", "count:** 1").replace(
        "None.\n", f"### F1 — {FINDING_MARK}\n\n- **Severity:** High\n"
    )
    for report in (DEEP_CLEAN, found):
        published, status, sent = run_publish_and_status(report)
        assert published.returncode == 0, published.stderr
        assert "FORMAT MISMATCH" not in sent["summary"], sent["summary"]
        assert status.returncode == 0, status.stdout
        assert status.stdout.splitlines() == [FILED]


# Public advisory compatibility: the `deep` report fixture of
# scripts/fixtures/security-advisory/ through the delivery steps, run as the
# workflow runs them, against the record beside it.

ADVISORY_FIXTURES = ROOT / "scripts" / "fixtures" / "security-advisory"
PUBLISH = "Publish draft GHSA (private delivery)"


def stopped(report: str, limit: str) -> str:
    """The report as the launcher leaves it when `limit` stopped the run (deep-scan/limits.mjs)."""
    marked = subprocess.run(
        [
            "node",
            "--input-type=module",
            "-e",
            "import { readFileSync } from 'node:fs';"
            "import { withStopped } from './cli/src/deep-scan/limits.mjs';"
            "process.stdout.write(withStopped(readFileSync(0), process.argv[1]));",
            limit,
        ],
        input=report.encode("utf-8"),
        capture_output=True,
        cwd=ROOT,
        check=True,
    )
    return marked.stdout.decode("utf-8")


def run_delivery(report: str | None, code: int, fail: bool = False) -> dict:
    """The delivery and Status steps after a launcher that left `report` (None: no report) and
    exited `code`, with the trusted scripts staged, email off as the example Caller leaves it unless
    its secrets are set, and a `gh` that records the advisory request, or with `fail` refuses it."""
    with tempfile.TemporaryDirectory() as tmp:
        return deliver(Path(tmp), report, code, fail)


def deliver(tmp: Path, report: str | None, code: int, fail: bool) -> dict:
    staged = tmp / "staged"
    staged.mkdir()
    digests = {}
    for name in ("publish-draft-advisory.sh", "notify-email.sh"):
        script = staged / name
        shutil.copy(ROOT / ".github" / "security-audit" / name, script)
        # As the stage step leaves it.
        script.chmod(0o700)
        digests[name] = subprocess.run(
            ["sha256sum", str(script)], capture_output=True, text=True, check=True
        ).stdout.split()[0]
    bin_dir = tmp / "bin"
    bin_dir.mkdir()
    request = tmp / "request.json"
    (bin_dir / "gh").write_text(
        "#!/usr/bin/env bash\n"
        + ('echo "gh: Resource not accessible by personal access token (HTTP 403)" >&2\nexit 1\n' if fail else "")
        + f'cat > "{request.as_posix()}"\nprintf \'{{"ghsa_id":"GHSA-test-test-test"}}\'\n',
        encoding="utf-8",
    )
    (bin_dir / "date").write_text(
        '#!/usr/bin/env bash\ncase "$*" in *T*) echo 2026-12-04T00:00:00Z ;; *) echo 2026-12-04 ;; esac\n',
        encoding="utf-8",
    )
    # The publisher waits between its tries.
    (bin_dir / "sleep").write_text("#!/usr/bin/env bash\n", encoding="utf-8")
    for f in bin_dir.iterdir():
        f.chmod(0o755)
    if report is not None:
        (tmp / "report.md").write_text(report, encoding="utf-8")
    env = {
        **os.environ,
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        "GITHUB_REPOSITORY": "owner/repo",
        "RUNNER_TEMP": str(tmp),
        "REPORT": str(tmp / "report.md"),
        "STAGED_DIR": str(staged),
    }
    for name in ("NOTIFY_EMAIL_TO", "NOTIFY_EMAIL_FROM"):
        env.pop(name, None)

    def run(name: str, **step_env: str) -> subprocess.CompletedProcess:
        output = tmp / f"{name}.output"
        output.write_text("", encoding="utf-8")
        return run_step(tmp, step(name)["run"], {**env, "GITHUB_OUTPUT": str(output), **step_env})

    record: dict = {"code": code}
    published = "skipped"
    # The publish step runs when a report came out.
    if report:
        result = run(
            PUBLISH,
            GH_TOKEN="advisories-token-placeholder",
            GITHUB_TOKEN="advisories-token-placeholder",
            SCRIPT_SHA256=digests["publish-draft-advisory.sh"],
            SECURITY_AUDIT_MODE="deep",
            SECURITY_AUDIT_RUN_URL="https://github.com/owner/repo/actions/runs/1",
        )
        filed = json.loads(request.read_text(encoding="utf-8")) if request.exists() else None
        record["publisher"] = filed and {"summary": filed["summary"], "severity": filed["severity"]}
        record["publish"] = {"exit": result.returncode, "log": result.stdout + result.stderr}
        published = "success" if result.returncode == 0 else "failure"
    # Each email step's `if`, with the notifier staged: one after a filed report, one after a failed publish.
    email = {"success": "Email the report", "failure": "Email report after failed publish"}.get(published)
    if email:
        result = run(email, SCRIPT_SHA256=digests["notify-email.sh"])
        record["email"] = {"step": email, "exit": result.returncode, "log": result.stdout + result.stderr}
    result = run("Status", CODE=str(code), PUBLISHED=published, REPORT_OUT=str(bool(report)).lower())
    record["status"] = {"exit": result.returncode, "log": result.stdout + result.stderr}
    return record


# What run_delivery decides by hand for each step it runs or skips: its `if`, and the expression
# behind each env value it sets. A change to either in the workflow fails here, not silently in the
# records. `...` is an `if` that test_a_report_whose_draft_cannot_be_filed_is_emailed_or_said_lost
# pins.
DELIVERY_STAGED = {
    "STAGED_DIR": "${{ steps.stage.outputs.dir }}",
    "REPORT": "${{ runner.temp }}/deep-scan-out/report.md",
}
NOTIFIER = {"SCRIPT_SHA256": "${{ steps.stage.outputs.notifier_sha256 }}", **DELIVERY_STAGED}
DELIVERY_WIRING = {
    PUBLISH: (
        "${{ always() && steps.scan.outputs.report == 'true' }}",
        {
            "GH_TOKEN": "${{ secrets.advisories_token }}",
            "GITHUB_TOKEN": "${{ secrets.advisories_token }}",
            "SCRIPT_SHA256": "${{ steps.stage.outputs.publisher_sha256 }}",
            "SECURITY_AUDIT_MODE": "deep",
            "SECURITY_AUDIT_RUN_URL": (
                "${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}"
            ),
            **DELIVERY_STAGED,
        },
    ),
    "Email the report": (..., NOTIFIER),
    "Email report after failed publish": (..., NOTIFIER),
    "Status": (
        "${{ always() }}",
        {
            "CODE": "${{ steps.scan.outputs.code }}",
            "REPORT_OUT": "${{ steps.scan.outputs.report }}",
            "PUBLISHED": "${{ steps.publish.outcome }}",
        },
    ),
}


def test_run_delivery_runs_each_step_on_the_workflows_condition_and_env() -> None:
    for name, (condition, env) in DELIVERY_WIRING.items():
        if condition is not ...:
            assert step(name).get("if") == condition, name
        assert {key: step(name)["env"][key] for key in env} == env, name


def run_step(tmp: Path, script: str, env: dict) -> subprocess.CompletedProcess:
    bash = shutil.which("bash")
    assert bash, "bash is required to run step scripts"
    path = tmp / "step.sh"
    path.write_text(script, encoding="utf-8", newline="\n")
    return subprocess.run([bash, str(path)], env=env, capture_output=True, text=True, check=False)


# What no public line may carry: the planted marker, a finding title, an advisory id, a severity or
# a count's words. The rule of assert_tells_nothing in security-audit-contract.test.py, which a test
# module here cannot import.
TELLS = re.compile(
    r"MARKER-|GHSA-|\b(low|medium|high|critical)\b|finding\(s\)|max=|Finding count|F-headings"
    r"|advisories-token-placeholder",
    re.IGNORECASE,
)


def plant(report: str, case: str) -> str:
    """The report with the case's marker added to each finding's Evidence line: text is only added."""
    return re.sub(r"^(- \*\*Evidence:\*\* .*)$", rf"\g<1> MARKER-{case}-report", report, flags=re.MULTILINE)


def assert_tells_nothing(case: str, report: str, record: dict) -> None:
    titles = re.findall(r"^### F\d+ — (.+)$", report, re.MULTILINE)
    for key in ("publish", "email", "status"):
        log = (record.get(key) or {}).get("log", "")
        assert not TELLS.search(log) and not [t for t in titles if t in log], (case, key, log)


def advisory_record(name: str) -> dict:
    return json.loads((ADVISORY_FIXTURES / f"{name}.json").read_text(encoding="utf-8"))


def test_the_deep_report_fixture_gives_its_recorded_result() -> None:
    for name in advisory_record("index")["fixtures"]:
        expected = advisory_record(name)
        if expected["mode"] != "deep":
            continue
        report = (ADVISORY_FIXTURES / f"{name}.md").read_text(encoding="utf-8")
        planted = plant(report, name)
        got = run_delivery(planted, 0)
        assert got == expected["deep_scan"]["completed"], name
        assert_tells_nothing(name, report, got)
        limit = expected["deep_scan"]["stopped"]["limit"]
        marked = stopped(planted, limit)
        # The launcher adds the line after the header's count; nothing else in the report changes.
        count = re.search(r"^- \*\*Finding count:\*\* .*\n", report, re.MULTILINE).group(0)
        assert marked == planted.replace(count, f"{count}- **Stopped:** {limit}\n"), marked
        got = run_delivery(marked, 3)
        assert {"limit": limit, **got} == expected["deep_scan"]["stopped"], name
        assert_tells_nothing(name, report, got)


def test_a_run_that_leaves_no_report_files_nothing_and_says_so() -> None:
    # deep-scan's exit 1: "refused or a step failed" (cli/src/deep-scan.mjs). No report came out, so
    # the publish step and both email steps are skipped.
    got = run_delivery(None, 1)
    assert got == advisory_record("no-report")["deep_scan"]
    assert_tells_nothing("no-report", "", got)


def test_a_report_whose_draft_cannot_be_filed_is_emailed_or_said_lost() -> None:
    # Both email steps run on the publish step's outcome alone, with the notifier staged. Without
    # the email secrets the notifier sends nothing, and after a failed publish it fails.
    assert step("Email the report")["if"] == (
        "${{ always() && steps.publish.outcome == 'success' && steps.stage.outputs.notifier_sha256 != '' }}"
    )
    assert step("Email report after failed publish")["if"] == (
        "${{ always() && steps.publish.outcome == 'failure' && steps.stage.outputs.notifier_sha256 != '' }}"
    )
    expected = advisory_record("publish-failed")["deep_scan"]
    report = (ADVISORY_FIXTURES / f"{expected['fixture']}.md").read_text(encoding="utf-8")
    got = run_delivery(plant(report, "publish-failed"), 0, fail=True)
    assert {"fixture": expected["fixture"], **got} == expected
    assert_tells_nothing("publish-failed", report, got)


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("deep-scan-workflow-contract tests passed")


def status_of(code: str, report: str, published: str) -> subprocess.CompletedProcess:
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "status.sh"
        script.write_text(step("Status")["run"], encoding="utf-8", newline="\n")
        env = {
            "PATH": os.environ["PATH"],
            "RUNNER_TEMP": tmp,
            "CODE": code,
            "REPORT_OUT": report,
            "PUBLISHED": published,
        }
        return subprocess.run(["bash", script.as_posix()], env=env, capture_output=True, text=True, check=False)


REFUSED_LINE = "Deep scan: refused before the scan by Reporting eligibility."
NO_REPORT_LINE = "Deep scan: no report came out (deep-scan's own lines above say why); nothing was filed."


def test_status_names_the_eligibility_refusal_for_exit_20_with_no_report_and_fails() -> None:
    res = status_of("20", "false", "skipped")
    assert res.returncode == 1
    assert REFUSED_LINE in res.stdout.splitlines()
    assert NO_REPORT_LINE not in res.stdout
    assert "Deep scan: deep-scan exited 20." in res.stdout.splitlines()


def test_status_is_unchanged_for_every_other_case() -> None:
    for code in ("1", "2", "3", "19", "21", "137"):
        res = status_of(code, "false", "skipped")
        assert res.returncode == 1, code
        assert NO_REPORT_LINE in res.stdout.splitlines(), code
        assert REFUSED_LINE not in res.stdout, code
    for published, filed in (("success", True), ("failure", False)):
        res = status_of("20", "true", published)
        assert REFUSED_LINE not in res.stdout, published
        assert ("the report was filed" in res.stdout) is filed, published
        assert res.returncode == 1, published
    res = status_of("0", "false", "skipped")
    assert "the scan ended without writing a report" in res.stdout
    assert REFUSED_LINE not in res.stdout


def test_publish_and_email_still_need_a_report_which_a_refusal_never_writes() -> None:
    assert (
        step("Publish draft GHSA (private delivery)")["if"] == "${{ always() && steps.scan.outputs.report == 'true' }}"
    )
    for name in ("Email the report", "Email report after failed publish"):
        assert "steps.publish.outcome" in step(name)["if"], name
