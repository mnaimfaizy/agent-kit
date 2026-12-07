// The one pull request body shape (ADR 0050): the sections in order, and the
// `**Reversible:**` line that ends the body. Pure text: no IO. Contract suite:
// scripts/cli-pull-request-body.test.mjs.

/** The sections, in the only order a body may use. `optional` ones may be left out. */
export const PR_SECTIONS = Object.freeze([
  { title: "Why", key: "why" },
  { title: "Summary", key: "summary" },
  { title: "Changes", key: "changes" },
  { title: "Issues", key: "issues" },
  { title: "Decisions", key: "decisions", optional: true },
  { title: "Test plan", key: "testPlan" },
  { title: "Merge risk", key: "mergeRisk" },
]);

/**
 * The Merge risk line of a pull request the kit's own automation opens (ADR
 * 0050): it never judges the diff, so it never claims a revert is enough.
 */
export const PR_REVERSIBLE_NOT_ASSESSED =
  "**Reversible:** no — not assessed: agent-kit has not judged whether a revert undoes this merge, so check it before merging.";

// At most three spaces in front: four would show as code. `<reason>` is the template's blank.
const REVERSIBLE_LINE = /^ {0,3}\*\*Reversible:\*\* (?:yes|no) — (?!<[^>]*>\s*$)\S.*$/;
const UNDERLINE = /^ {0,3}-+[ \t]*$/;
// A line an underline cannot turn into a heading: blank, code, a list, a quote, a table or a heading.
const NOT_A_PARAGRAPH = /^\s*$|^ {4}|^ {0,3}(?:[-*+>#|]|\d+[.)])/;
const SECTION_HEADING = /^ {0,3}##(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * The body's lines as GitHub would show them: HTML comments cut out, and each
 * line marked when it sits in a code fence, where nothing is a heading.
 * @returns {Array<{ text: string, code: boolean }>}
 */
function shownLines(body) {
  const lines = [];
  let fence = null;
  let comment = false;
  for (const raw of String(body).replace(/\r\n?/g, "\n").split("\n")) {
    if (fence) {
      const close = CODE_FENCE.exec(raw);
      if (close && close[1].startsWith(fence) && close[2].trim() === "") fence = null;
      lines.push({ text: raw, code: true });
      continue;
    }
    let rest = raw;
    let text = "";
    while (rest !== "") {
      if (comment) {
        const end = rest.indexOf("-->");
        if (end === -1) break;
        comment = false;
        rest = rest.slice(end + 3);
        continue;
      }
      // A code span is read first, so a `<!--` written inside one opens nothing.
      const token = /(`+)[\s\S]*?\1|<!--/.exec(rest);
      if (!token) {
        text += rest;
        break;
      }
      const isSpan = token[0] !== "<!--";
      const before = rest.slice(0, token.index);
      if (isSpan) {
        text += before + token[0];
        rest = rest.slice(token.index + token[0].length);
        continue;
      }
      // `<!-->` closes itself. In the middle of a line, an opener with no end
      // on that line is shown as it is written, so it hides nothing.
      const end = rest.indexOf("-->", token.index + 2);
      const opensBlock = /^ {0,3}$/.test(text + before);
      if (end === -1 && !opensBlock) {
        text += rest;
        break;
      }
      text += before;
      comment = end === -1;
      rest = end === -1 ? "" : rest.slice(end + 3);
    }
    const open = CODE_FENCE.exec(text);
    if (open && !(open[1][0] === "`" && open[2].includes("`"))) {
      fence = open[1];
      lines.push({ text, code: true });
      continue;
    }
    lines.push({ text, code: false });
  }
  return lines;
}

/**
 * Why a body is refused; none when it holds.
 * @param {string} body
 * @returns {string[]}
 */
export function checkPullRequestBody(body) {
  const found = [];
  let previous = null;
  for (const line of shownLines(body)) {
    const heading = line.code ? null : SECTION_HEADING.exec(line.text);
    const underlined =
      !line.code && UNDERLINE.test(line.text) && previous && !NOT_A_PARAGRAPH.test(previous.text);
    if (heading) found.push({ title: (heading[1] ?? "").trim(), lines: [] });
    else if (underlined) {
      found.at(-1)?.lines.pop();
      found.push({ title: previous.text.trim(), lines: [] });
    } else found.at(-1)?.lines.push(line);
    previous = line.code || heading ? null : line;
  }

  const problems = [];
  const order = PR_SECTIONS.map((s) => s.title);
  const seen = [];
  for (const section of found) {
    if (!order.includes(section.title)) {
      problems.push(`"## ${section.title}" is not a section of the pull request body`);
    } else if (seen.includes(section.title)) {
      problems.push(`"## ${section.title}" appears twice`);
    } else {
      seen.push(section.title);
      if (section.lines.every((l) => l.text.trim() === "")) {
        problems.push(`"## ${section.title}" is empty`);
      }
    }
  }
  for (const { title, optional } of PR_SECTIONS) {
    if (!optional && !seen.includes(title)) problems.push(`"## ${title}" is missing`);
  }
  const expected = order.filter((title) => seen.includes(title));
  if (expected.join() !== seen.join()) {
    problems.push(`the sections are out of order: use ${order.join(", ")}`);
  }

  const risk = found.find((s) => s.title === "Merge risk");
  const last = risk?.lines.filter((l) => l.text.trim() !== "").at(-1);
  if (!last || last.code || !REVERSIBLE_LINE.test(last.text.trimEnd())) {
    problems.push('"## Merge risk" must end with the line "**Reversible:** yes|no — <reason>"');
  }
  return problems;
}

/**
 * A body from each section's text, keyed as in PR_SECTIONS. An optional
 * section with no text is left out.
 * @param {Record<string, string>} sections
 */
export function renderPullRequestBody(sections) {
  return PR_SECTIONS.filter((s) => !s.optional || sections[s.key])
    .map((s) => `## ${s.title}\n\n${sections[s.key]}\n`)
    .join("\n");
}
