"""Answer scripts/reconcile-release.mjs with release.py's own functions.

It holds no rule of its own, starts no process and opens no file: the question
comes on its input as JSON, and the answer goes to its output.
"""

import json
import sys
from pathlib import Path

# `-I` leaves this file's own folder off the path.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from release import parse_tag  # noqa: E402 - needs the sys.path entry above


def main() -> None:
    asked = json.load(sys.stdin)
    answer = {name: parse_tag(asked[name]) is not None for name in ("from", "tag")}
    json.dump({"release_line": answer}, sys.stdout)


if __name__ == "__main__":
    main()
