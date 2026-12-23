// JSON.parse keeps the last of two equal keys, and other readers keep the
// first or refuse, so text with a repeated key means different things to
// each. The same walk as the structured report adapter's, kept apart so that
// adapter does not change.

/**
 * Whether any object in already-parsed JSON text names a key twice. Keys
 * compare after unescaping, so `"a"` and `"\u0061"` are the same key.
 * @param {string} text JSON text that `JSON.parse` accepted
 * @returns {boolean}
 */
export function hasRepeatedKey(text) {
  const keys = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let end = i + 1;
      while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      const top = keys.at(-1);
      if (expectKey && top) {
        const key = JSON.parse(text.slice(i, end + 1));
        if (top.has(key)) return true;
        top.add(key);
        expectKey = false;
      }
      i = end;
    } else if (c === "{") {
      keys.push(new Set());
      expectKey = true;
    } else if (c === "[") {
      keys.push(null);
    } else if (c === "}" || c === "]") {
      keys.pop();
    } else if (c === ",") {
      expectKey = keys.at(-1) instanceof Set;
    }
  }
  return false;
}
