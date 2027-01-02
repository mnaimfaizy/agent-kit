"""Contract test: every Generated block on disk equals what its Doc fact's source says.

A Generated block is the text between `<!-- generated:<fact> -->` and
`<!-- /generated:<fact> -->` in a doc page, written by
`scripts/gen_doc_blocks.py` (ADR 0010). These cases run the generator's own
`--check` command, against the real repository and against a throwaway copy
with a block or a source made stale.
"""

import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from gen_doc_blocks import DOC_PAGES, DOC_TREES, FIX_COMMAND  # noqa: E402 - needs the sys.path entry above

GENERATOR = ROOT / "scripts" / "gen_doc_blocks.py"
# Every Doc fact's source, copied with the docs so the copy can be regenerated.
# cli/src/tags.mjs, imported by init.mjs, reads cli/package.json when it loads.
# cli/src holds the factory dashboard facts too (command.mjs, analytics-panel.mjs, sweep/feed.mjs and
# what they import), and the deep-scan facts' sources too: limits.mjs and recipe.mjs.
# The sweep imports the security evidence, which reads cli/delivery-receipt.schema.json when it loads.
HARNESSES_FILE = Path("cli/harnesses.json")
FACT_SOURCES = [
    ".github/agent-review-response",
    ".github/workflows",
    "cli/src",
    "cli/delivery-receipt.schema.json",
    "cli/transfer-key-set.schema.json",
    "cli/reporting-policy.schema.json",
    "cli/package.json",
    HARNESSES_FILE.as_posix(),
]
REVIEW_RESPONSE_SCRIPT = Path(".github/agent-review-response/review-response.mjs")
INIT_SCRIPT = Path("cli/src/init.mjs")
LIMITS_SCRIPT = Path("cli/src/deep-scan/limits.mjs")
RECIPE_SCRIPT = Path("cli/src/deep-scan/recipe.mjs")
PROTECTED_BLOCK = "review-response-protected-paths"
LABELS_BLOCK = "trigger-labels"
RESOLVE_LABEL_BLOCK = "resolve-label"
KILL_SWITCH_BLOCK = "stage-kill-switches"
MODEL_BLOCK = "stage-harness-model-and-effort"
LIMITS_BLOCK = "deep-scan-limits"
RECIPE_FIELDS_BLOCK = "deep-scan-recipe-fields"
PAT_BLOCK = "factory-pat-permissions"
VERDICT_BLOCK = "fix-verdict-files"
VERDICT_SCRIPT = Path("cli/src/factory/security/fix-verdict.mjs")
GUARDED_BLOCK = "factory-guarded-paths"
GUARDED_SCRIPT = Path("cli/src/factory/gate/guarded.mjs")
PAT_SCRIPT = Path("cli/src/factory/setup/command.mjs")
DASHBOARD_COMMAND = Path("cli/src/factory/dashboard/command.mjs")
DASHBOARD_ANALYTICS = Path("cli/src/factory/dashboard/analytics-panel.mjs")
FEED_SCRIPT = Path("cli/src/factory/sweep/feed.mjs")
DASHBOARD_PAGE = "docs/factory/dashboard.md"
DASHBOARD_BLOCKS = [
    "factory-dashboard-options",
    "factory-feed-kinds",
    "factory-feed-bound",
    "factory-analytics-cadence",
]
LEVELS_BLOCK = "support-levels"
STAGE_HARNESSES_BLOCK = "stage-harnesses"
FACTORY_STAGES_SCRIPT = Path("cli/src/factory/stages.mjs")
FACTORY_STAGE_BLOCKS = {
    "factory-stages": ["GLOSSARY.md"],
    "factory-limit-stages": ["docs/factory/limits.md"],
    "factory-refusing-reusables": ["docs/factory/pause.md"],
}
PIPELINE_CALLER = Path("examples/plan-implement-review-caller.yml")
PLAN_WORKFLOW = Path(".github/workflows/agent-plan-reusable.yml")
RESPONSE_CALLER = Path("examples/review-response-caller.yml")
# Each fact this test names, and the pages that hold its block.
BLOCK_PAGES = {
    PROTECTED_BLOCK: ["docs/review-response.md", "CONTRIBUTING.md"],
    LABELS_BLOCK: ["docs/getting-started.md", "CONTRIBUTING.md"],
    RESOLVE_LABEL_BLOCK: ["docs/getting-started.md", "CONTRIBUTING.md"],
    KILL_SWITCH_BLOCK: ["docs/getting-started.md"],
    MODEL_BLOCK: ["docs/getting-started.md"],
    LIMITS_BLOCK: ["docs/security-audit.md"],
    RECIPE_FIELDS_BLOCK: ["docs/security-audit.md"],
    PAT_BLOCK: ["docs/factory/setup.md"],
    VERDICT_BLOCK: ["docs/security-audit.md"],
    LEVELS_BLOCK: ["docs/harnesses.md"],
    STAGE_HARNESSES_BLOCK: ["docs/harnesses.md"],
    **{name: [DASHBOARD_PAGE] for name in DASHBOARD_BLOCKS},
    **FACTORY_STAGE_BLOCKS,
}


def block(fact: str, page: str = "docs/getting-started.md") -> str:
    text = (ROOT / page).read_text(encoding="utf-8")
    return text.split(f"<!-- generated:{fact} -->")[1].split(f"<!-- /generated:{fact} -->")[0]


def edit(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    assert old in text, f"{path.name} no longer has {old!r}; update this test"
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


def check(root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(GENERATOR), "--check", "--root", str(root)],
        capture_output=True,
        text=True,
        check=False,
    )


def copy_repo(dest: Path) -> Path:
    """The files the generator reads: the gated docs and each fact's source."""
    root = dest / "repo"
    for path in [*DOC_PAGES, *DOC_TREES, *FACT_SOURCES]:
        if (ROOT / path).is_dir():
            shutil.copytree(ROOT / path, root / path)
        elif (ROOT / path).exists():
            (root / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(ROOT / path, root / path)
    return root


def test_every_block_on_disk_matches_its_source() -> None:
    result = check(ROOT)
    assert result.returncode == 0, f"Generated blocks are stale:\n{result.stderr}"


def test_each_block_is_in_its_pages() -> None:
    for fact, pages in BLOCK_PAGES.items():
        for page in pages:
            text = (ROOT / page).read_text(encoding="utf-8")
            assert f"<!-- generated:{fact} -->" in text, f"{page} has no {fact} block"


def test_check_names_a_stale_block_and_the_fix() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        page = root / "docs" / "review-response.md"
        text = page.read_text(encoding="utf-8")
        assert "`.gitmodules`" in text, "the review-response block should list .gitmodules"
        page.write_text(text.replace("`.gitmodules`", "`.gitmodules-old`", 1), encoding="utf-8")

        result = check(root)

    assert result.returncode == 1, f"--check passed on a stale block:\n{result.stdout}{result.stderr}"
    assert f"docs/review-response.md: generated:{PROTECTED_BLOCK}" in result.stderr, result.stderr
    assert "CONTRIBUTING.md" not in result.stderr, f"only the stale block should be named:\n{result.stderr}"
    assert FIX_COMMAND in result.stderr, result.stderr


def test_a_new_protected_path_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        script = root / REVIEW_RESPONSE_SCRIPT
        text = script.read_text(encoding="utf-8")
        anchor = 'const PROTECTED_FILES = new Set([\n  "CLAUDE.md",\n'
        assert anchor in text, "PROTECTED_FILES no longer opens with CLAUDE.md; update this test"
        script.write_text(text.replace(anchor, anchor + '  "GEMINI.md",\n', 1), encoding="utf-8")

        result = check(root)

    assert result.returncode == 1, f"--check passed after a protected path was added:\n{result.stdout}"
    for page in ["docs/review-response.md", "CONTRIBUTING.md"]:
        assert f"{page}: generated:{PROTECTED_BLOCK}" in result.stderr, result.stderr


def test_a_new_factory_stage_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / FACTORY_STAGES_SCRIPT, '  "resolve",', '  "resolve",\n  "new-stage",')
        workflows = root / ".github/workflows"
        shutil.copy2(workflows / "factory-plan.yml", workflows / "factory-new-stage.yml")

        result = check(root)

    assert result.returncode == 1, result.stdout
    for fact, (page,) in FACTORY_STAGE_BLOCKS.items():
        assert f"{page}: generated:{fact} is stale" in result.stderr, result.stderr


def test_changing_a_reusable_refused_output_makes_the_pause_block_stale() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / PLAN_WORKFLOW, "\n      refused:\n", "\n      unused-refused:\n")

        result = check(root)

    assert result.returncode == 1, result.stdout
    assert "docs/factory/pause.md: generated:factory-refusing-reusables is stale" in result.stderr, result.stderr
    assert result.stderr.count(" is stale") == 1, result.stderr


def test_a_support_level_raised_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        path = root / HARNESSES_FILE
        facts = json.loads(path.read_text(encoding="utf-8"))
        run = "https://github.com/mnaimfaizy/agent-kit/actions/runs/1"
        facts["harnesses"]["claude-code"]["supportLevels"]["deep-scan"] = {"level": "tried", "run": run, "wired": True}
        path.write_text(json.dumps(facts), encoding="utf-8")

        result = check(root)

    assert result.returncode == 1, f"--check passed after a Support Level changed: {result.stdout}"
    assert f"docs/harnesses.md: generated:{LEVELS_BLOCK} is stale" in result.stderr, result.stderr


def test_the_support_level_block_holds_every_pair() -> None:
    levels = " ".join(block(LEVELS_BLOCK, "docs/harnesses.md").split())
    facts = json.loads((ROOT / HARNESSES_FILE).read_text(encoding="utf-8"))
    assert "| Stage | Claude Code |" in levels, levels
    for name in ("Deep scan", "static security audit", "review", "plan", "implement", "Review response"):
        assert f"| {name} |" in levels, name
    cells = facts["harnesses"]["claude-code"]["supportLevels"].values()
    for entry in cells:
        assert f"`{entry['level']}`" in levels
        assert entry["run"] is None or entry["run"] in levels


def test_the_stage_harness_block_holds_each_wired_harness() -> None:
    rows = {
        line.split("|")[1].strip(): [cell.strip() for cell in line.split("|")[2:4]]
        for line in block(STAGE_HARNESSES_BLOCK, "docs/harnesses.md").splitlines()
        if line.startswith("| [")
    }
    facts = json.loads((ROOT / HARNESSES_FILE).read_text(encoding="utf-8"))
    assert len(rows) == len(facts["stages"]), rows
    for stage, (name, row) in zip(facts["stages"], rows.items(), strict=True):
        runs_on = row[0]
        for harness, entry in facts["harnesses"].items():
            wired = entry["supportLevels"][stage]["wired"]
            assert (f"`{harness}`" in runs_on) == wired, f"{name}: {harness} wired={wired}, row says {runs_on}"
    deep_scan, audit = (
        rows["[Deep scan](security-audit.md#deep-mode)"],
        next(row for name, row in rows.items() if name.startswith("[static security audit]")),
    )
    # Both security Stages run every harness of theirs on the Launcher.
    assert deep_scan[1:] == ["every one"], deep_scan
    assert audit[1:] == ["every one"], audit


def test_a_harness_wired_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        path = root / HARNESSES_FILE
        facts = json.loads(path.read_text(encoding="utf-8"))
        facts["harnesses"]["opencode"]["supportLevels"]["review"]["wired"] = True
        path.write_text(json.dumps(facts), encoding="utf-8")
        review = root / PLAN_WORKFLOW.with_name("agent-review-reusable.yml")
        edit(review, "| cursor) launcher=true", "| cursor | opencode) launcher=true")

        result = check(root)

    assert result.returncode == 1, f"--check passed after a harness was wired: {result.stdout}"
    assert f"docs/harnesses.md: generated:{STAGE_HARNESSES_BLOCK} is stale" in result.stderr, result.stderr


def test_a_workflow_launcher_case_that_disagrees_with_wired_fails_and_is_named() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / PLAN_WORKFLOW, "| cursor) launcher=true", ") launcher=true")

        result = check(root)

    assert result.returncode == 1, f"--check passed on a workflow that disagrees with wired: {result.stdout}"
    assert f"{PLAN_WORKFLOW.as_posix()}: its `launcher=true` case names" in result.stderr, result.stderr


def test_a_changed_init_label_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(
            root / INIT_SCRIPT,
            '["agent:review", "5319E7", "Agent-kit: review this PR"]',
            '["agent:review", "C5DEF5", "Agent-kit: review this PR"]',
        )

        result = check(root)

    assert result.returncode == 1, f"--check passed after an init label's colour changed:\n{result.stdout}"
    for page in BLOCK_PAGES[LABELS_BLOCK]:
        assert f"{page}: generated:{LABELS_BLOCK} is stale" in result.stderr, result.stderr


def test_the_label_block_holds_inits_labels() -> None:
    labels = block(LABELS_BLOCK)
    assert 'gh label create "agent:address-review" --color FBCA04' in labels, labels
    assert '--description "Agent-kit: answer the review on this PR"' in labels, labels


def test_a_changed_resolve_label_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(
            root / INIT_SCRIPT,
            '"Agent-kit: resolve merge conflicts on this PR",',
            '"Agent-kit: fix the conflicts on this PR",',
        )

        result = check(root)

    assert result.returncode == 1, f"--check passed after the resolve label's description changed:\n{result.stdout}"
    for page in BLOCK_PAGES[RESOLVE_LABEL_BLOCK]:
        assert f"{page}: generated:{RESOLVE_LABEL_BLOCK} is stale" in result.stderr, result.stderr


def test_the_resolve_label_block_holds_inits_label() -> None:
    for page in BLOCK_PAGES[RESOLVE_LABEL_BLOCK]:
        label = block(RESOLVE_LABEL_BLOCK, page)
        assert 'gh label create "agent:resolve-conflicts" --color D93F0B' in label, label
        assert '--description "Agent-kit: resolve merge conflicts on this PR"' in label, label


def test_the_stage_blocks_hold_each_stages_variables() -> None:
    switches = block(KILL_SWITCH_BLOCK)
    assert "`AGENT_KIT_AGENT_FLOW_ENABLED` is `true` and `AGENT_KIT_IMPLEMENT_ENABLED` is not `false`" in switches, (
        switches
    )
    assert "| Review response | `AGENT_KIT_REVIEW_RESPONSE_ENABLED` is `true`" in switches, switches
    models = " ".join(block(MODEL_BLOCK).split())
    assert (
        "| security audit | `AGENT_KIT_SECURITY_AUDIT_HARNESS` | `AGENT_KIT_SECURITY_AUDIT_MODEL` |"
        " `AGENT_KIT_SECURITY_AUDIT_EFFORT` |" in models
    ), models
    assert "| any Stage above | `AGENT_KIT_HARNESS` | `AGENT_KIT_MODEL` | `AGENT_KIT_EFFORT` |" in models, models
    defaults = (
        "`claude-code`: `claude-opus-5-5`; `codex`: `gpt-6.2-sol`; `gemini`: `auto`;"
        " `antigravity`: `gemini-3.1-pro`; `opencode`: `anthropic/claude-opus-5-5`; `cursor`: `auto`"
    )
    assert f"| neither set | `claude-code` | the harness's default ({defaults}) | none |" in models, models


def test_a_changed_harness_default_model_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        for workflow in (root / ".github" / "workflows").glob("*-reusable.yml"):
            text = workflow.read_text(encoding="utf-8")
            workflow.write_text(text.replace("MODEL:-claude-opus-5-5", "MODEL:-claude-opus-6"), encoding="utf-8")

        result = check(root)

    assert result.returncode == 1, f"--check passed after the default model changed:\n{result.stdout}"
    assert f"docs/getting-started.md: generated:{MODEL_BLOCK} is stale" in result.stderr, result.stderr


def test_workflows_that_disagree_on_the_default_model_fail_and_are_named() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / PLAN_WORKFLOW, "MODEL:-claude-opus-5-5", "MODEL:-claude-opus-6")

        result = check(root)

    assert result.returncode == 1, f"--check passed on two default models:\n{result.stdout}"
    assert "Traceback" not in result.stderr, result.stderr
    assert "claude-opus-6" in result.stderr and "agent-plan-reusable.yml" in result.stderr, result.stderr


def test_a_renamed_caller_variable_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / PIPELINE_CALLER, "vars.AGENT_KIT_PLAN_EFFORT ||", "vars.AGENT_KIT_PLAN_THINKING ||")

        result = check(root)

    assert result.returncode == 1, f"--check passed after a Caller variable was renamed:\n{result.stdout}"
    assert f"docs/getting-started.md: generated:{MODEL_BLOCK} is stale" in result.stderr, result.stderr
    assert KILL_SWITCH_BLOCK not in result.stderr, f"only the model block should be named:\n{result.stderr}"


def test_a_changed_kill_switch_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(
            root / RESPONSE_CALLER,
            "kill_switch: ${{ vars.AGENT_KIT_REVIEW_RESPONSE_ENABLED != 'true' }}",
            "kill_switch: ${{ vars.AGENT_KIT_AGENT_FLOW_ENABLED != 'true'"
            " || vars.AGENT_KIT_REVIEW_RESPONSE_ENABLED != 'true' }}",
        )

        result = check(root)

    assert result.returncode == 1, f"--check passed after a Kill switch changed:\n{result.stdout}"
    assert f"docs/getting-started.md: generated:{KILL_SWITCH_BLOCK} is stale" in result.stderr, result.stderr


def test_a_caller_setting_the_generator_cannot_read_fails_and_names_it() -> None:
    cases = {
        "kill_switch": (
            "kill_switch: ${{ vars.AGENT_KIT_REVIEW_RESPONSE_ENABLED != 'true' }}",
            "kill_switch: ${{ !vars.AGENT_KIT_REVIEW_RESPONSE_ENABLED }}",
        ),
        "effort": (
            "effort: ${{ vars.AGENT_KIT_REVIEW_RESPONSE_EFFORT || vars.AGENT_KIT_EFFORT || '' }}",
            "effort: ${{ 'high' }}",
        ),
    }
    for key, (old, new) in cases.items():
        with tempfile.TemporaryDirectory() as tmp:
            root = copy_repo(Path(tmp))
            edit(root / RESPONSE_CALLER, old, new)

            result = check(root)

        assert result.returncode == 1, f"--check passed on a {key} it cannot read:\n{result.stdout}"
        assert "Traceback" not in result.stderr, result.stderr
        assert "examples/review-response-caller.yml" in result.stderr and key in result.stderr, result.stderr


def test_a_broken_marker_fails_and_names_it() -> None:
    known = PROTECTED_BLOCK
    cases = {
        "an unknown fact": ("<!-- generated:no-such-fact -->\n\n<!-- /generated:no-such-fact -->", "no-such-fact"),
        "no closing marker": (f"<!-- generated:{known} -->", "no closing"),
        "a closing marker alone": (f"<!-- /generated:{known} -->", "no opening"),
        "a second opening inside a block": (
            f"<!-- generated:{known} -->\n<!-- generated:{known} -->\n<!-- /generated:{known} -->",
            "inside another block",
        ),
        "a mistyped marker": (f"<!--generated: {known}-->", "not a well-formed marker"),
    }
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        page = root / "docs" / "getting-started.md"
        original = page.read_text(encoding="utf-8")
        for name, (markers, expected) in cases.items():
            page.write_text(f"{original}\n{markers}\n", encoding="utf-8")
            result = check(root)
            assert result.returncode == 1, f"{name}: --check passed:\n{result.stdout}"
            assert "docs/getting-started.md" in result.stderr and expected in result.stderr, f"{name}:\n{result.stderr}"
            assert FIX_COMMAND not in result.stderr, f"{name}: the fix command cannot fix a marker:\n{result.stderr}"


def test_an_empty_source_list_is_rendered_not_a_crash() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        script = root / REVIEW_RESPONSE_SCRIPT
        text = script.read_text(encoding="utf-8")
        anchor = 'const PROTECTED_ROOT_DIRS = [".github/agent-runtime"];'
        assert anchor in text, "PROTECTED_ROOT_DIRS changed shape; update this test"
        script.write_text(text.replace(anchor, "const PROTECTED_ROOT_DIRS = [];", 1), encoding="utf-8")

        result = check(root)

    assert "Traceback" not in result.stderr, result.stderr
    assert result.returncode == 1, f"--check passed after PROTECTED_ROOT_DIRS was emptied:\n{result.stdout}"
    assert f"docs/review-response.md: generated:{PROTECTED_BLOCK} is stale" in result.stderr, result.stderr


def test_a_marker_problem_stops_the_write_before_any_page_changes() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        stale = root / "docs" / "review-response.md"
        stale.write_text(stale.read_text(encoding="utf-8").replace("`.gitmodules`", "`.gitmodules-old`", 1), "utf-8")
        before = stale.read_text(encoding="utf-8")
        broken = root / "docs" / "getting-started.md"
        broken.write_text(broken.read_text(encoding="utf-8") + "\n<!--generated: typo-->\n", encoding="utf-8")

        result = subprocess.run(
            [sys.executable, str(GENERATOR), "--root", str(root)], capture_output=True, text=True, check=False
        )
        after = stale.read_text(encoding="utf-8")

    assert result.returncode == 1, f"the write passed with a broken marker:\n{result.stdout}"
    assert "docs/getting-started.md" in result.stderr and "nothing was written" in result.stderr, result.stderr
    assert after == before, "a page was rewritten although another page had a marker problem"


if __name__ == "__main__":
    test_every_block_on_disk_matches_its_source()
    test_each_block_is_in_its_pages()
    test_check_names_a_stale_block_and_the_fix()
    test_a_new_protected_path_without_regenerating_fails()
    test_a_new_factory_stage_without_regenerating_fails()
    test_changing_a_reusable_refused_output_makes_the_pause_block_stale()
    test_a_changed_init_label_without_regenerating_fails()
    test_the_label_block_holds_inits_labels()
    test_a_changed_resolve_label_without_regenerating_fails()
    test_the_resolve_label_block_holds_inits_label()
    test_the_stage_blocks_hold_each_stages_variables()
    test_a_changed_harness_default_model_without_regenerating_fails()
    test_workflows_that_disagree_on_the_default_model_fail_and_are_named()
    test_a_renamed_caller_variable_without_regenerating_fails()
    test_a_changed_kill_switch_without_regenerating_fails()
    test_a_caller_setting_the_generator_cannot_read_fails_and_names_it()
    test_a_broken_marker_fails_and_names_it()
    test_an_empty_source_list_is_rendered_not_a_crash()
    test_a_marker_problem_stops_the_write_before_any_page_changes()
    test_a_support_level_raised_without_regenerating_fails()
    test_the_support_level_block_holds_every_pair()
    print("generated-blocks-contract tests passed")


def test_the_deep_scan_blocks_hold_the_code_defaults_and_fields() -> None:
    limits = " ".join(block(LIMITS_BLOCK, "docs/security-audit.md").split())
    assert "| Scan wall clock | 60 min | 15 min | `--scan-minutes <n>` |" in limits, limits
    assert "| Tokens | 5,000,000 for the run | 5,000,000 for the run | `--max-tokens <n>` |" in limits, limits
    fields = " ".join(block(RECIPE_FIELDS_BLOCK, "docs/security-audit.md").split())
    assert "| `entry_points` | yes, at least one | Each one of `url` (http or https), `port`" in fields, fields


def test_a_changed_deep_scan_limit_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / LIMITS_SCRIPT, "  scanMinutes: 60,\n", "  scanMinutes: 90,\n")

        result = check(root)

    assert result.returncode == 1, f"--check passed after a deep-scan limit changed:\n{result.stdout}"
    assert f"docs/security-audit.md: generated:{LIMITS_BLOCK} is stale" in result.stderr, result.stderr
    assert RECIPE_FIELDS_BLOCK not in result.stderr, f"only the limits block should be named:\n{result.stderr}"


def test_a_reordered_recipe_field_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / RECIPE_SCRIPT, '  "start",\n  "ready",\n', '  "ready",\n  "start",\n')

        result = check(root)

    assert result.returncode == 1, f"--check passed after the recipe fields were reordered:\n{result.stdout}"
    assert f"docs/security-audit.md: generated:{RECIPE_FIELDS_BLOCK} is stale" in result.stderr, result.stderr
    assert LIMITS_BLOCK not in result.stderr, f"only the field block should be named:\n{result.stderr}"


def test_a_new_recipe_field_with_no_description_fails_and_names_it() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / RECIPE_SCRIPT, '  "notes",\n];', '  "notes",\n  "services",\n];')

        result = check(root)

    assert result.returncode == 1, f"--check passed with an undescribed recipe field:\n{result.stdout}"
    assert "Traceback" not in result.stderr, result.stderr
    assert "services" in result.stderr and "scripts/gen_doc_blocks.py" in result.stderr, result.stderr


def test_the_verdict_block_holds_each_verdict_file() -> None:
    files = block(VERDICT_BLOCK, "docs/security-audit.md")
    for path in (
        ".github/agent-runtime/security-fix.mjs",
        ".github/agent-runtime/implement-publish.mjs",
        ".github/agent-review-response/review-response.mjs",
    ):
        assert f"- `{path}`" in files, files


def test_a_new_verdict_file_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(
            root / VERDICT_SCRIPT,
            '  ".github/agent-review-response/review-response.mjs",\n]',
            '  ".github/agent-review-response/review-response.mjs",\n  ".github/agent-runtime/extra.mjs",\n]',
        )

        result = check(root)

    assert result.returncode == 1, f"--check passed after a verdict file was added:\n{result.stdout}"
    assert f"docs/security-audit.md: generated:{VERDICT_BLOCK} is stale" in result.stderr, result.stderr


def test_the_guarded_block_holds_each_guarded_path() -> None:
    paths = block(GUARDED_BLOCK, "docs/factory/merge-gate.md")
    for path in (".github/workflows/**", ".github/agent-factory/**", ".security/**", ".agent-kit/harnesses/**"):
        assert f"`{path}`" in paths, paths


def test_a_new_guarded_path_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / GUARDED_SCRIPT, '  ".agent-kit/harnesses/**",\n', '  ".agent-kit/harnesses/**",\n  "extra/**",\n')

        result = check(root)

    assert result.returncode == 1, f"--check passed after a Guarded path was added:\n{result.stdout}"
    assert f"docs/factory/merge-gate.md: generated:{GUARDED_BLOCK} is stale" in result.stderr, result.stderr


def test_the_pat_block_holds_each_permission_with_its_access() -> None:
    table = " ".join(block(PAT_BLOCK, "docs/factory/setup.md").split())
    assert "| **Contents** | Read and write |" in table, table
    assert "| **Variables** | Read-only |" in table, table
    assert "| **Repository security advisories** | Read and write |" in table, table


def test_a_new_pat_permission_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(
            root / PAT_SCRIPT,
            '  ["Issues", "Read and write",',
            '  ["Widgets", "Read and write", "repos/{repo}/widgets"],\n  ["Issues", "Read and write",',
        )

        result = check(root)

    assert result.returncode == 1, f"--check passed after a permission was added:\n{result.stdout}"
    assert f"docs/factory/setup.md: generated:{PAT_BLOCK} is stale" in result.stderr, result.stderr


def test_a_changed_dashboard_default_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / DASHBOARD_COMMAND, "export const DEFAULT_PORT = 7705;", "export const DEFAULT_PORT = 7706;")

        result = check(root)

    assert result.returncode == 1, f"--check passed after the default port changed:\n{result.stdout}"
    assert f"{DASHBOARD_PAGE}: generated:factory-dashboard-options is stale" in result.stderr, result.stderr


def test_a_changed_feed_bound_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / FEED_SCRIPT, "export const FEED_WINDOW_DAYS = 7;", "export const FEED_WINDOW_DAYS = 14;")

        result = check(root)

    assert result.returncode == 1, f"--check passed after the feed window changed:\n{result.stdout}"
    assert f"{DASHBOARD_PAGE}: generated:factory-feed-bound is stale" in result.stderr, result.stderr


def test_a_changed_analytics_cadence_without_regenerating_fails() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / DASHBOARD_ANALYTICS, "export const ANALYTICS_EVERY = 5;", "export const ANALYTICS_EVERY = 6;")

        result = check(root)

    assert result.returncode == 1, f"--check passed after the cadence changed:\n{result.stdout}"
    assert f"{DASHBOARD_PAGE}: generated:factory-analytics-cadence is stale" in result.stderr, result.stderr


def test_a_new_feed_kind_must_be_described_before_the_check_passes() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        root = copy_repo(Path(tmp))
        edit(root / FEED_SCRIPT, '  "gate-trip",\n];', '  "gate-trip",\n  "widget",\n];')

        result = check(root)

    assert result.returncode != 0, f"--check passed after a feed kind was added:\n{result.stdout}"
    assert "widget" in result.stderr, result.stderr
