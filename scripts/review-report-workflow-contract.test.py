"""Contract test: every finding of the kit's reviewer is a thread (ADR 0011).

docs/adr/0011-every-review-finding-is-a-thread.md. The review job of
agent-review-reusable.yml lists the reviewer's open threads, with their latest
Verdict, before the reviewer runs, from a read-only copy of the trusted thread
script, and briefs the reviewer to make every finding an entry of its result.

The publish job turns the entries into threads and writes the Review report.
That script's logic is covered by review-threads-contract.static.test.mjs; this file
pins the wiring.
"""

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
REVIEW = ROOT / ".github" / "workflows" / "agent-review-reusable.yml"
LIST_STEP = "List the reviewer's open threads"
BRIEF_STEP = "Build review brief"


def review_steps() -> list[dict]:
    return yaml.safe_load(REVIEW.read_text(encoding="utf-8"))["jobs"]["review"]["steps"]


def step(name: str) -> dict:
    found = [s for s in review_steps() if s.get("name") == name]
    assert len(found) == 1, f"expected one step named {name!r}"
    return found[0]


def index(name: str) -> int:
    return review_steps().index(step(name))


def flat(text: str) -> str:
    return " ".join(text.split())


def test_open_threads_are_listed_from_a_staged_copy_before_the_brief() -> None:
    listing = step(LIST_STEP)
    assert index("Restore trusted review runtime from PR base") < index(LIST_STEP) < index(BRIEF_STEP)
    run = listing["run"]
    assert 'cp "$SRC" "$STAGED/review-threads.mjs"' in run
    assert 'chmod 444 "$STAGED/review-threads.mjs"' in run
    assert 'node "$STAGED/review-threads.mjs" open-threads --pr "$PR" "${list[@]}" > "$STAGED/open-threads.md"' in run
    assert listing["env"]["GH_TOKEN"] == "${{ github.token }}"
    # The brief requires the list, and carries it.
    brief = step(BRIEF_STEP)
    assert brief["env"]["OPEN_THREADS"] == "${{ runner.temp }}/review-threads/open-threads.md"
    assert 'if [ ! -s "$OPEN_THREADS" ]; then' in brief["run"]
    assert 'cat "$OPEN_THREADS"' in brief["run"]


def test_the_brief_makes_every_finding_a_thread() -> None:
    brief = flat(step(BRIEF_STEP)["run"])
    for needle in [
        "Every finding is an entry (ADR 0011).",
        "all three axes, nits included",
        "so a finding never goes in a note or a reply.",
        "Anchor a finding on the changed line that causes it.",
        "first sentence name the real location",
        "anchor it on the first changed line of the most relevant changed file",
        "do not rerank across them",
    ]:
        assert needle in brief, f"the brief must say {needle!r}"


def test_the_brief_sets_the_re_review_rules() -> None:
    brief = flat(step(BRIEF_STEP)["run"])
    for needle in [
        "Never write a new entry for a finding one of them already holds, resolved or not.",
        "A thread with verdict null has not been answered yet: leave it alone, with no reply.",
        "Add an existing entry for it if the head still has its finding.",
        "If the head fixed it, it is not an entry: say so in its axis's fixed notes.",
        "A thread whose verdict you agree with: stay silent.",
        "A thread whose verdict you disagree with: say why in replies",
        "A thread with resolved true is settled: ignore it.",
    ]:
        assert needle in brief, f"the brief must say {needle!r}"


def test_the_script_is_a_kit_owned_runtime_file() -> None:
    owned = (ROOT / "kit-owned-paths.txt").read_text(encoding="utf-8").splitlines()
    assert ".github/agent-runtime/" in owned
    assert "review-threads.mjs" in (ROOT / "docs" / "adopt.md").read_text(encoding="utf-8")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("review report contract tests passed")
