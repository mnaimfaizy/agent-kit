// Whether two tasks' Allowed paths can touch the same files (#507). The rule is
// conservative: it would rather make a task wait than let two builds collide, and
// the gate later measures the real diff. Two paths overlap when the literal part
// of one, the text before its first wildcard, is a prefix of the other's.

const PATH_WILDCARD = /[*?[\]{}]/;

/** The text of an Allowed path before its first wildcard character. */
export function literalPrefix(path) {
  const at = String(path).search(PATH_WILDCARD);
  return at === -1 ? String(path) : String(path).slice(0, at);
}

/** Whether two Allowed paths overlap. */
export function allowedPathsOverlap(a, b) {
  const x = literalPrefix(a);
  const y = literalPrefix(b);
  return x.startsWith(y) || y.startsWith(x);
}

/** Whether any path of one task overlaps any path of the other. */
export function taskPathsOverlap(paths, others) {
  return paths.some((p) => others.some((o) => allowedPathsOverlap(p, o)));
}
