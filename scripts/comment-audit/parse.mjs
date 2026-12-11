// Parses a config file into nodes that remember their line, so every problem
// can name one. Node ships no YAML parser; this reads a subset: block mappings
// and sequences indented with spaces, plain or quoted scalars, flow lists of
// scalars, and `#` comments. Every YAML scalar is a string.
//
// A node is {line, value}, where value is a scalar, null, an array of nodes,
// or a Map of key to node.

const KEY_LINE = /^([A-Za-z_][\w-]*):(?:[ \t]+(.*?)|[ \t]*)$/;
const ITEM_LINE = /^-(?:[ \t]|$)/;

// One item of a list in brackets: quoted, or plain up to the next comma.
const LIST_ITEM = /\s*(?:"([^"]*)"|'([^']*)'|([^,"'][^,]*?))?\s*(?:,|$)/y;

function listItems(inner, problem) {
  const items = [];
  LIST_ITEM.lastIndex = 0;
  while (LIST_ITEM.lastIndex < inner.length) {
    const match = LIST_ITEM.exec(inner);
    if (!match) {
      problem("unreadable list item");
      break;
    }
    const [, double, single, plain] = match;
    if (double !== undefined) noEscapes(double, problem);
    const item = double ?? single ?? plain;
    if (item) items.push(item);
  }
  return items;
}

/** Escapes are not decoded, so a backslash there would change the meaning unseen. */
function noEscapes(text, problem) {
  if (text.includes("\\")) problem("write a value with a backslash in single quotes");
}

function scalar(raw, problem) {
  const text = raw.trim();
  const quote = text[0];
  if (quote === "'" || quote === '"') {
    const close = text.indexOf(quote, 1);
    if (close === -1) problem(`unterminated ${quote} quote`);
    else if (!/^(?:\s+#.*)?$/.test(text.slice(close + 1)))
      problem("unexpected text after the closing quote");
    if (quote === '"') noEscapes(text.slice(1, close), problem);
    return text.slice(1, close === -1 ? undefined : close);
  }
  const value = text.replace(/\s+#.*$/, "");
  if (value.startsWith("[")) {
    if (!value.endsWith("]")) problem("a list in brackets must close on the same line");
    return listItems(value.slice(1, -1), problem);
  }
  if (/^[{&*]|^[|>][+-]?$/.test(value))
    problem(`\`${value}\` is outside the YAML subset this reads; write the config as JSON`);
  return value;
}

export function parseYaml(text) {
  const problems = [];
  const lines = [];
  String(text)
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .forEach((raw, index) => {
      if (/^\s*(?:#.*)?$/.test(raw)) return;
      if (/^ *\t/.test(raw))
        return problems.push(`line ${index + 1}: indented with a tab; use spaces`);
      const body = raw.trim();
      lines.push({ body, indent: raw.length - raw.trimStart().length, line: index + 1 });
    });

  let pos = 0;
  const report = (line, message) => problems.push(`line ${line}: ${message}`);

  const inline = (raw, line) => {
    const value = scalar(raw, (message) => report(line, message));
    return { line, value: Array.isArray(value) ? value.map((v) => ({ line, value: v })) : value };
  };

  function block(indent) {
    return ITEM_LINE.test(lines[pos].body) ? sequence(indent) : mapping(indent, new Map());
  }

  /** The value of `key:`: on its own line, or the block below it. */
  function valueOf(rest, indent, line) {
    if (rest && !rest.startsWith("#")) return inline(rest, line);
    const next = lines[pos];
    if (next && next.indent > indent) return { line, value: block(next.indent) };
    if (next && next.indent === indent && ITEM_LINE.test(next.body))
      return { line, value: sequence(indent) };
    return { line, value: null };
  }

  function entry(map, key, rest, indent, line) {
    if (map.has(key)) report(line, `duplicate key \`${key}\``);
    map.set(key, valueOf(rest, indent, line));
  }

  function mapping(indent, map) {
    while (pos < lines.length && lines[pos].indent >= indent) {
      const { body, line, indent: found } = lines[pos];
      if (found === indent && ITEM_LINE.test(body)) break;
      pos += 1;
      const match = KEY_LINE.exec(body);
      if (found > indent) report(line, "unexpected indentation");
      else if (!match) report(line, `expected \`key: value\`, found \`${body}\``);
      else entry(map, match[1], match[2], indent, line);
    }
    return map;
  }

  function sequence(indent) {
    const items = [];
    while (pos < lines.length && lines[pos].indent >= indent) {
      const { body, line, indent: found } = lines[pos];
      if (found === indent && !ITEM_LINE.test(body)) break;
      pos += 1;
      if (found > indent) {
        report(line, "unexpected indentation");
        continue;
      }
      const content = body.replace(/^-[ \t]*/, "");
      const match = KEY_LINE.exec(content);
      if (match) {
        const keys = indent + body.length - content.length;
        const map = new Map();
        entry(map, match[1], match[2], keys, line);
        items.push({ line, value: mapping(keys, map) });
      } else if (content) items.push(inline(content, line));
      else if (lines[pos]?.indent > indent) items.push({ line, value: block(lines[pos].indent) });
      else items.push({ line, value: null });
    }
    return items;
  }

  const value = new Map();
  if (lines[0]?.indent === 0) mapping(0, value);
  // Whatever the top mapping could not take.
  for (const { body, line } of lines.slice(pos))
    report(
      line,
      ITEM_LINE.test(body)
        ? `expected \`key: value\`, found \`${body}\``
        : "unexpected indentation",
    );
  return { node: { line: 1, value }, problems };
}

const JSON_TOKEN = /"(?:\\.|[^"\\])*"|[{}[\]:,]|[^\s{}[\]:,"]+|\n/g;

export function parseJson(text) {
  try {
    JSON.parse(text);
  } catch (error) {
    return { node: null, problems: [`not valid JSON: ${error.message}`] };
  }
  const problems = [];
  let line = 1;
  const tokens = [];
  for (const [token] of String(text).matchAll(JSON_TOKEN)) {
    if (token === "\n") line += 1;
    else tokens.push({ token, line });
  }
  let pos = 0;
  const read = () => {
    const { token, line: at } = tokens[pos++];
    if (token !== "{" && token !== "[") return { line: at, value: JSON.parse(token) };
    const object = token === "{";
    const value = object ? new Map() : [];
    while (!["}", "]"].includes(tokens[pos].token)) {
      if (tokens[pos].token === ",") pos += 1;
      else if (object) {
        const key = JSON.parse(tokens[pos].token);
        const keyLine = tokens[pos].line;
        pos += 2;
        if (value.has(key)) problems.push(`line ${keyLine}: duplicate key \`${key}\``);
        value.set(key, { ...read(), line: keyLine });
      } else value.push(read());
    }
    pos += 1;
    return { line: at, value };
  };
  return { node: read(), problems };
}

/** The node tree of a plain object, for callers that hold no file. */
export function nodeOf(value, line = 1) {
  if (Array.isArray(value)) return { line, value: value.map((item) => nodeOf(item, line)) };
  if (value !== null && typeof value === "object")
    return {
      line,
      value: new Map(Object.entries(value).map(([key, item]) => [key, nodeOf(item, line)])),
    };
  return { line, value };
}
