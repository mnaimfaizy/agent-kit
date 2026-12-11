// Reads the comments of a JavaScript, Python or shell file, skipping strings,
// regular expressions and heredocs. Not a parser: it only tracks enough syntax
// to know whether a `//` or `#` starts a comment.

const EXTENSIONS = {
  js: "js",
  mjs: "js",
  cjs: "js",
  py: "python",
  sh: "shell",
  bash: "shell",
};

export function languageOf(path) {
  const extension = /\.([A-Za-z0-9]+)$/.exec(path)?.[1].toLowerCase();
  return (extension && EXTENSIONS[extension]) ?? null;
}

const DECLARATION = {
  js: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\b|class\b|const\b|let\b|var\b)/,
  python: /^\s*(?:@|(?:async\s+)?def\b|class\b)/,
  shell: /^\s*(?:function\s+[\w-]+|[\w-]+\s*\(\s*\))/,
};

// A `/` after one of these starts a regular expression rather than a division.
const BEFORE_REGEX =
  /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|of|in|throw|new|delete|void|await|yield|else|do))\s*$/;

/** Character spans of every comment in JavaScript source. */
function scanJs(source) {
  const spans = [];
  // One entry per open `${`, holding the braces opened inside it.
  const templates = [];
  let code = "";
  let i = 0;

  const template = () => {
    while (i < source.length) {
      if (source[i] === "\\") i += 2;
      else if (source[i] === "`") {
        i += 1;
        return;
      } else if (source[i] === "$" && source[i + 1] === "{") {
        i += 2;
        templates.push(0);
        code = "{";
        return;
      } else i += 1;
    }
  };

  while (i < source.length) {
    const char = source[i];
    const next = source[i + 1];
    if (char === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      spans.push({ from: i, to: end === -1 ? source.length : end, kind: "line" });
      i = spans.at(-1).to;
    } else if (char === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      spans.push({ from: i, to: end === -1 ? source.length : end + 2, kind: "block" });
      i = spans.at(-1).to;
    } else if (char === '"' || char === "'") {
      i += 1;
      while (i < source.length && source[i] !== char && source[i] !== "\n")
        i += source[i] === "\\" ? 2 : 1;
      i += 1;
      code = '"x"';
    } else if (char === "`") {
      i += 1;
      code = '"x"';
      template();
    } else if (char === "/" && BEFORE_REGEX.test(code)) {
      i += 1;
      let inClass = false;
      while (i < source.length && source[i] !== "\n" && (inClass || source[i] !== "/")) {
        if (source[i] === "\\") i += 1;
        else if (source[i] === "[") inClass = true;
        else if (source[i] === "]") inClass = false;
        i += 1;
      }
      i += 1;
      code = '"x"';
    } else if (char === "}" && templates.length && templates.at(-1) === 0) {
      templates.pop();
      i += 1;
      code = '"x"';
      template();
    } else {
      if (templates.length && char === "{") templates[templates.length - 1] += 1;
      if (templates.length && char === "}") templates[templates.length - 1] -= 1;
      if (!/\s/.test(char)) code = (/\s/.test(source[i - 1] ?? "") ? `${code} ` : code) + char;
      code = code.slice(-12);
      i += 1;
    }
  }
  return spans;
}

function scanPython(source) {
  const spans = [];
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    if (char === "#") {
      const end = source.indexOf("\n", i);
      spans.push({ from: i, to: end === -1 ? source.length : end, kind: "line" });
      i = spans.at(-1).to;
    } else if (char === '"' || char === "'") {
      const triple = source.startsWith(char.repeat(3), i);
      const quote = triple ? char.repeat(3) : char;
      i += quote.length;
      while (i < source.length && !source.startsWith(quote, i) && (triple || source[i] !== "\n"))
        i += source[i] === "\\" ? 2 : 1;
      i += quote.length;
    } else i += 1;
  }
  return spans;
}

const HEREDOC = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z_][\w-]*))/;

function scanShell(source) {
  const spans = [];
  const heredocs = [];
  // What closes each open construct: a quote, or the `)` of a `$(`.
  const open = [];
  let i = 0;
  while (i < source.length) {
    const char = source[i];
    const inside = open.at(-1);
    if (inside === "'") {
      if (char === "'") open.pop();
      i += 1;
    } else if (char === "\\") {
      i += 2;
    } else if (char === "$" && source[i + 1] === "(") {
      open.push(")");
      i += 2;
    } else if (inside === '"') {
      if (char === '"') open.pop();
      i += 1;
    } else if (char === '"' || char === "'") {
      open.push(char);
      i += 1;
    } else if (char === "(") {
      open.push(")");
      i += 1;
    } else if (char === ")" && inside === ")") {
      open.pop();
      i += 1;
    } else if (char === "#" && (i === 0 || /[\s;&|()]/.test(source[i - 1]))) {
      const end = source.indexOf("\n", i);
      spans.push({ from: i, to: end === -1 ? source.length : end, kind: "line" });
      i = spans.at(-1).to;
    } else if (char === "<" && source[i + 1] === "<") {
      if (source[i + 2] === "<") {
        i += 3;
        continue;
      }
      const match = HEREDOC.exec(source.slice(i, i + 200));
      if (match) heredocs.push({ strip: match[1] === "-", word: match[2] ?? match[3] ?? match[4] });
      i += match ? match[0].length : 2;
    } else if (char === "\n" && heredocs.length) {
      i += 1;
      for (const { strip, word } of heredocs.splice(0)) {
        while (i < source.length) {
          let end = source.indexOf("\n", i);
          if (end === -1) end = source.length;
          const line = source.slice(i, end);
          i = end + 1;
          if ((strip ? line.replace(/^\t+/, "") : line) === word) break;
        }
      }
    } else i += 1;
  }
  return spans;
}

const SCANNERS = { js: scanJs, python: scanPython, shell: scanShell };

/** The prose of one comment, line by line, without its markers. */
function proseLines(raw, kind, language) {
  if (kind === "line") {
    const marker = language === "js" ? /^\/\/+!?/ : /^#+!?/;
    // A run of markers is a divider, so keep it as text.
    const run = language === "js" ? /^\/{4,}/ : /^#{4,}/;
    return [(run.test(raw) ? raw : raw.replace(marker, "")).trim()];
  }
  const body = raw.replace(/^\/\*[*!]?/, "").replace(/\*+\/$/, "");
  return body.split("\n").map((line) => line.replace(/^\s*\*(?!\*)\s?/, "").trim());
}

/**
 * Every comment in a file, adjacent full-line comments joined into one.
 *
 * @returns {{scope: "header"|"doc"|"inline", start: number, end: number,
 *   length: number, text: string, lines: {line: number, text: string}[],
 *   nextCode: string}[]} `length` counts comment lines; `nextCode` is the line
 *   right below a full-line comment, or "".
 */
export function readComments(path, text) {
  const language = languageOf(path);
  if (!language) return [];
  const source = String(text).replace(/\r\n?/g, "\n");
  const fileLines = source.split("\n");
  const starts = [0];
  for (let i = source.indexOf("\n"); i !== -1; i = source.indexOf("\n", i + 1)) starts.push(i + 1);
  let cursor = 0;
  const lineAt = (offset) => {
    while (cursor + 1 < starts.length && starts[cursor + 1] <= offset) cursor += 1;
    return cursor + 1;
  };

  const blocks = [];
  for (const { from, to, kind } of SCANNERS[language](source)) {
    if (from === 0 && source.startsWith("#!")) continue;
    const start = lineAt(from);
    const before = source.slice(starts[start - 1], from);
    const end = lineAt(Math.max(from, to - 1));
    const after = source.slice(to, starts[end] ?? source.length);
    const fullLine = before.trim() === "" && after.trim() === "";
    const lines = proseLines(source.slice(from, to), kind, language).map((prose, index) => ({
      line: start + index,
      text: prose,
    }));
    const previous = blocks.at(-1);
    if (kind === "line" && fullLine && previous?.joinable && previous.end === start - 1) {
      previous.lines.push(...lines);
      previous.end = end;
      continue;
    }
    const jsdoc = kind === "block" && source.startsWith("/**", from);
    blocks.push({ start, end, lines, fullLine, jsdoc, joinable: kind === "line" && fullLine });
  }

  for (const block of blocks) {
    const below = fileLines[block.end] ?? "";
    block.nextCode = block.fullLine && !/^\s*(?:\/\/|\/\*|#)/.test(below) ? below.trim() : "";
    block.length = block.end - block.start + 1;
    const declares = block.nextCode !== "" && DECLARATION[language].test(block.nextCode);
    if (language === "js") block.scope = block.jsdoc ? "doc" : "inline";
    else block.scope = block.fullLine && declares ? "doc" : "inline";
    block.declares = declares;
  }

  return mergeHeader(blocks, fileLines).map(({ scope, start, end, length, lines, nextCode }) => ({
    scope,
    start,
    end,
    length,
    lines,
    nextCode,
    text: lines
      .map((line) => line.text)
      .filter(Boolean)
      .join("\n"),
  }));
}

/**
 * The header is the comment at the top of the file, plus any further comment
 * groups before the first code, so a blank line cannot split it under a cap.
 */
function mergeHeader(blocks, fileLines) {
  const blankBetween = (from, to) =>
    fileLines.slice(from, to - 1).every((line) => line.trim() === "");
  const first = blocks[0];
  const top = fileLines[0]?.startsWith("#!") ? 1 : 0;
  if (!first?.fullLine || !blankBetween(top, first.start)) return blocks;
  if (first.jsdoc && first.declares) return blocks;

  const header = { ...first, scope: "header" };
  let used = 1;
  for (; used < blocks.length; used += 1) {
    const block = blocks[used];
    if (!block.fullLine || !blankBetween(header.end, block.start) || block.nextCode !== "") break;
    header.lines = [...header.lines, ...block.lines];
    header.length += block.length;
    header.end = block.end;
    header.nextCode = "";
  }
  return [header, ...blocks.slice(used)];
}
