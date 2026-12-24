"""Contract test: a Portable skill's suites run in CI and in `npm test`.

A Portable skill may ship scripts. Their `*.test.mjs` suites and fixtures live
in `tests/skills/<name>/`, not in the skill folder (ADR 0051): Consumers and
Skill installers copy `skills/<name>/` whole, so it holds only what the skill
runs. Those suites are the only check its scripts get before a tag ships them.
"""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CI = ROOT / ".github" / "workflows" / "ci.yml"
RUNNER = ROOT / "scripts" / "test-container.mjs"
PACKAGE = ROOT / "package.json"
SKILL_SUITES = "tests/skills/*/*.test.mjs"


def test_ci_runs_every_skill_suite() -> None:
    # The test jobs run the test image's runner, which holds the commands; that they run
    # every group of them is test-image.static.test.mjs's to hold.
    assert "run: npm run test:container" in CI.read_text(encoding="utf-8"), (
        "ci.yml's test jobs must run `npm run test:container`"
    )
    assert f"node --test {SKILL_SUITES}" in RUNNER.read_text(encoding="utf-8"), (
        f"scripts/test-container.mjs must run `node --test {SKILL_SUITES}`"
    )


def test_npm_test_runs_every_skill_suite() -> None:
    script = json.loads(PACKAGE.read_text(encoding="utf-8"))["scripts"]["test"]
    assert SKILL_SUITES in script, f"package.json `test` must include {SKILL_SUITES}"


def test_skills_with_scripts_have_suites() -> None:
    for skill in sorted((ROOT / "skills").iterdir()):
        if not skill.is_dir():
            continue
        if list(skill.glob("*.mjs")):
            suites = ROOT / "tests" / "skills" / skill.name
            assert list(suites.glob("*.test.mjs")), (
                f"{skill.name} ships scripts but tests/skills/{skill.name}/ has no *.test.mjs suite"
            )


def test_skill_folders_hold_no_tests_or_fixtures() -> None:
    for path in sorted((ROOT / "skills").rglob("*")):
        rel = path.relative_to(ROOT).as_posix()
        assert not path.name.endswith((".test.mjs", ".test.py")), f"{rel}: a suite belongs in tests/skills/"
        assert not (path.is_dir() and path.name == "fixtures"), f"{rel}: fixtures belong in tests/skills/"


def test_every_suite_folder_names_a_skill() -> None:
    for tests in sorted((ROOT / "tests" / "skills").iterdir()):
        assert (ROOT / "skills" / tests.name / "SKILL.md").is_file(), f"tests/skills/{tests.name}/ has no skill"


if __name__ == "__main__":
    test_ci_runs_every_skill_suite()
    test_npm_test_runs_every_skill_suite()
    test_skills_with_scripts_have_suites()
    test_skill_folders_hold_no_tests_or_fixtures()
    test_every_suite_folder_names_a_skill()
    print("skill suites contract: ok")
