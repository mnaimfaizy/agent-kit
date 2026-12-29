import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))

from gen_workflow_reference import (  # noqa: E402 - needs the sys.path entry above
    OUTPUT,
    _permissions,
    normalize,
    render,
)


def test_reference_doc_matches_workflows() -> None:
    assert OUTPUT.exists(), "docs/reference.md missing; run scripts/gen_workflow_reference.py"
    assert normalize(OUTPUT.read_text(encoding="utf-8")) == normalize(render()), (
        "docs/reference.md is stale; run: uv run python scripts/gen_workflow_reference.py"
    )


def test_an_empty_top_level_gives_the_highest_right_of_the_jobs() -> None:
    jobs = {
        "a": {"permissions": {"contents": "write", "checks": "none"}},
        "b": {"permissions": {"id-token": "write", "contents": "read"}},
        "c": {"permissions": {}},
        "d": {},
    }
    assert list(_permissions({"permissions": {}, "jobs": jobs}).items()) == [
        ("contents", "write"),
        ("id-token", "write"),
    ]
    assert _permissions({"permissions": {"issues": "read"}, "jobs": jobs}) == {"issues": "read"}


def test_the_confidential_workflow_is_marked_as_not_for_callers() -> None:
    section = render().split("## Confidential security audit", 1)[1]
    assert "No Caller may use this workflow yet." in section
    assert "**Caller permissions:** `contents: read`, `id-token: write`" in section
    assert render().count("No Caller may use this workflow yet.") == 1


if __name__ == "__main__":
    test_reference_doc_matches_workflows()
    test_an_empty_top_level_gives_the_highest_right_of_the_jobs()
    test_the_confidential_workflow_is_marked_as_not_for_callers()
    print("workflow-reference-contract tests passed")
