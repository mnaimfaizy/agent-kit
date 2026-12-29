"""Answer scripts/reconcile-release.mjs with release.py's own functions.

It holds no rule of its own, starts no process and opens no file: the question
comes on its input as JSON, and the answer goes to its output. A file's bytes
are base64 in both.
"""

import base64
import io
import json
import sys
from pathlib import Path

# `-I` leaves this file's own folder off the path.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from release import (  # noqa: E402 - needs the sys.path entry above
    NOTES_MARKER,
    bump_status_line,
    bump_text,
    is_history,
    notes_required_for_tag,
    parse_tag,
)


def prepared(file: dict, old_tag: str, new_tag: str) -> bytes:
    """What `prepare` leaves of one file, in its order: the pins, then the Status line."""
    result = base64.b64decode(file["bytes"])
    try:
        if file["pins"] and not is_history(file["path"]):
            result = bump_text(result.decode("utf-8"), old_tag, new_tag)[0].encode("utf-8")
        if file["status_line"]:
            # As Path.read_text reads it: every line end becomes LF.
            text = io.TextIOWrapper(io.BytesIO(result), encoding="utf-8").read()
            moved = bump_status_line(text, new_tag)[0]
            if moved != text:
                result = moved.encode("utf-8")
    except UnicodeDecodeError:
        pass
    return result


def main() -> None:
    asked = json.load(sys.stdin)
    old_tag, new_tag = asked["from"], asked["tag"]
    changed = {}
    for file in asked["files"]:
        result = base64.b64encode(prepared(file, old_tag, new_tag)).decode("ascii")
        if result != file["bytes"]:
            changed[file["path"]] = result
    answer = {
        "release_line": {"from": parse_tag(old_tag) is not None, "tag": parse_tag(new_tag) is not None},
        "notes_required": notes_required_for_tag(new_tag),
        "notes_marker": NOTES_MARKER,
        "changed": changed,
    }
    json.dump(answer, sys.stdout)


if __name__ == "__main__":
    main()
