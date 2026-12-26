"""The marker lines of a Resolver region, for the suites that compare install scripts between sites."""

import re

# Region names differ between sites, so a Resolver region's marker lines are
# left out of the comparison and every other line is compared.
RESOLVER_MARKER = re.compile(r"^ *# /?generated:cli-resolver:[a-z]+(?:-[a-z]+)*\n", re.M)


def without_markers(value):
    if isinstance(value, str):
        return RESOLVER_MARKER.sub("", value)
    if isinstance(value, dict):
        return {k: without_markers(v) for k, v in value.items()}
    if isinstance(value, list):
        return [without_markers(v) for v in value]
    return value
