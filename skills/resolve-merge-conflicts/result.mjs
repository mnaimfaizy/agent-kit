#!/usr/bin/env node
// The result-file check: is a `result.json` what RESULT.md says?
// Usage: node result.mjs check <file>
//        node result.mjs comment <file> [--factory]
//   `check` prints one line, `comment` prints the pull request comment for the
//   result. Both exit 0, or print each problem with its place in the file
//   (`$.questions[0].options`) and exit 1. Exit 2 is a usage error or an
//   unreadable file.

import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

// The schema is read from RESULT.md's Schema section at run time, so the page
// and the check cannot disagree. The validator below implements only the JSON
// Schema keywords that schema uses, and throws on any other, so a schema change
// that needs a new keyword fails loudly instead of being ignored.

/** The schema: the first ```json block under RESULT.md's `## Schema`. */
export function loadSchema() {
  const text = readFileSync(join(HERE, "RESULT.md"), "utf8").replace(/\r\n/g, "\n");
  const section = text.split("\n## Schema\n")[1]?.split("\n## ")[0];
  const block = section && /```json\n([\s\S]*?)```/.exec(section)?.[1];
  if (!block) throw new Error("RESULT.md has no ```json block under `## Schema`");
  return JSON.parse(block);
}

const TYPES = {
  object: (v) => v !== null && typeof v === "object" && !Array.isArray(v),
  array: Array.isArray,
  string: (v) => typeof v === "string",
  integer: Number.isInteger,
};
const ARTICLE = {
  object: "an object",
  array: "an array",
  string: "a string",
  integer: "an integer",
};

const KEYWORDS = new Set([
  "$schema",
  "title",
  "$defs",
  "$ref",
  "type",
  "const",
  "enum",
  "pattern",
  "minimum",
  "minItems",
  "required",
  "properties",
  "additionalProperties",
  "items",
  "oneOf",
]);

/** @returns {string[]} one `path: problem` per failure, empty when it passes */
function validate(root, schema, value, path) {
  for (const keyword of Object.keys(schema))
    if (!KEYWORDS.has(keyword)) throw new Error(`unsupported schema keyword \`${keyword}\``);

  const problems = [];
  if (schema.$ref)
    problems.push(...validate(root, root.$defs[schema.$ref.replace("#/$defs/", "")], value, path));
  if (schema.type && !TYPES[schema.type](value))
    return [...problems, `${path}: expected ${ARTICLE[schema.type]}`];
  if ("const" in schema && value !== schema.const)
    problems.push(`${path}: must be ${schema.const}`);
  if (schema.enum && !schema.enum.includes(value))
    problems.push(`${path}: must be one of ${schema.enum.join(", ")}`);
  if (schema.pattern && typeof value === "string" && !new RegExp(schema.pattern, "u").test(value))
    problems.push(
      schema.pattern === "\\S"
        ? `${path}: must not be empty`
        : `${path}: must match ${schema.pattern}`,
    );
  if (schema.minimum !== undefined && value < schema.minimum)
    problems.push(`${path}: must be at least ${schema.minimum}`);
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      problems.push(`${path}: needs at least ${schema.minItems}`);
    if (schema.items)
      value.forEach((item, index) =>
        problems.push(...validate(root, schema.items, item, `${path}[${index}]`)),
      );
  }
  if (TYPES.object(value)) {
    for (const key of schema.required ?? [])
      if (!Object.hasOwn(value, key)) problems.push(`${path}: \`${key}\` is required`);
    for (const [key, child] of Object.entries(schema.properties ?? {}))
      if (Object.hasOwn(value, key))
        problems.push(...validate(root, child, value[key], `${path}.${key}`));
    if (schema.additionalProperties === false)
      for (const key of Object.keys(value))
        if (!Object.hasOwn(schema.properties ?? {}, key))
          problems.push(`${path}.${key}: not allowed`);
  }
  // The variants are told apart by `result`, so report against the one the
  // value claims to be. A value that claims none already failed the enum.
  if (schema.oneOf) {
    const variant = schema.oneOf.find((v) => v.properties.result.const === value?.result);
    if (variant) problems.push(...validate(root, variant, value, path));
  }
  return problems;
}

/**
 * Every problem with a result: the schema, then the rules it cannot say.
 *
 * @param {any} result
 * @returns {string[]}
 */
export function problemsIn(result) {
  const schema = loadSchema();
  const problems = [...new Set(validate(schema, schema, result, "$"))];
  if (problems.length) return problems;
  if (result.result !== "resolved" && result.head !== result.from)
    problems.push("$.head: must equal `from`, since no commit was made");
  result.questions?.forEach(({ options, recommendation }, index) => {
    if (recommendation.option > options.length)
      problems.push(
        `$.questions[${index}].recommendation.option: there are only ${options.length} options`,
      );
  });
  return problems;
}

// Everything the resolver wrote is escaped, so it can neither add a second
// marker, mention anyone, nor render an image whose URL GitHub fetches.

const noMarker = (value) => value.replaceAll("<!--", "<!\u200b--");

/** Free text, on one line. */
const prose = (value) =>
  value
    .replace(/\s*[\r\n]\s*/g, " ")
    .replaceAll("<", "&lt;")
    .replace(/!(?=\[)/g, "!\u200b")
    .replace(/@(?=[A-Za-z0-9])/g, "@\u200b");

const code = (value) => `\`${noMarker(value.replace(/[`\r\n]/g, " "))}\``;

/** A fenced block, with a fence longer than any the text holds. */
function fenced(value) {
  const longest = Math.max(2, ...(value.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}\n${noMarker(value)}\n${fence}`;
}

const reasons = (list) => list.map(({ path, why }) => `- ${code(path)}: ${prose(why)}`).join("\n");

/** Where a run that committed nothing stopped. */
const stopped = (r, needs) =>
  `Merging ${code(r.base)} at \`${r.base_sha}\` into this branch (at \`${r.from}\`) needs ${needs}. Nothing was committed or pushed.`;

const BODIES = {
  resolved: (r, { factory }) => [
    "## Conflict resolution: resolved",
    `Merged ${code(r.base)} at \`${r.base_sha}\` into this branch (was \`${r.from}\`, now \`${r.head}\`). Merge commit, no force-push.`,
    [
      "| File | Conflict | Kept |",
      "| --- | --- | --- |",
      ...r.files.map(
        (f) =>
          `| ${[code(f.path), prose(f.conflict), prose(f.kept)].map((c) => c.replaceAll("|", "\\|")).join(" | ")} |`,
      ),
    ].join("\n"),
    r.outside.length
      ? `**Outside the conflicts:**\n\n${reasons(r.outside)}`
      : "**Outside the conflicts:** nothing.",
    `**Checks after the merge:** ${code(r.tests.command)} passed.`,
    ...(factory ? ["**Factory:** back to checking"] : []),
  ],
  "needs-decision": (r) => [
    "## Conflict resolution: needs a decision",
    stopped(r, "a choice between what the two sides do"),
    ...r.questions.flatMap((q, i) => [
      `**Q${i + 1}:** ${prose(q.question)}`,
      `**Options:**\n\n${q.options.map((option, n) => `${n + 1}. ${prose(option)}`).join("\n")}`,
      "**Evidence:**",
      ...[
        ["branch", q.evidence.branch],
        ["base", q.evidence.base],
      ].flatMap(([side, quotes]) =>
        quotes.map(({ path, quote }) => `On the ${side}, ${code(path)}:\n\n${fenced(quote)}`),
      ),
      `**Recommendation:** ${q.recommendation.option}, because ${prose(q.recommendation.why)}`,
    ]),
    `Answer each question on a line of its own: ${r.questions.map((_, i) => `\`A${i + 1}:\``).join(", ")}.`,
  ],
  "wider-paths": (r) => [
    "## Conflict resolution: needs wider paths",
    stopped(r, "changes outside the paths the resolver may change"),
    reasons(r.paths),
  ],
};

/**
 * The pull request comment for a valid result (RESULT.md, The comment).
 *
 * @param {any} result
 * @param {{factory?: boolean}} [options]
 */
export function comment(result, options = {}) {
  const { version, result: kind, base_sha, from, head } = result;
  const marker = `<!-- agent-kit:conflict-resolution v=${version} result=${kind} base=${base_sha} from=${from} head=${head} -->`;
  return `${[marker, ...BODIES[kind](result, options)].join("\n\n")}\n`;
}

function main(argv) {
  const [command, file, ...rest] = argv;
  const factory = command === "comment" && rest.length === 1 && rest[0] === "--factory";
  if (!["check", "comment"].includes(command) || !file || (rest.length && !factory)) {
    process.stderr.write(
      "usage: result.mjs check <file>\n       result.mjs comment <file> [--factory]\n",
    );
    return 2;
  }
  let result;
  try {
    result = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    process.stderr.write(
      `cannot read ${file}: ${error instanceof Error ? error.message : error}\n`,
    );
    return 2;
  }
  const problems = problemsIn(result);
  if (problems.length) {
    for (const problem of problems) process.stderr.write(`${problem}\n`);
    return 1;
  }
  process.stdout.write(
    command === "comment"
      ? comment(result, { factory })
      : `${result.result}: ${result.branch} at ${result.head}\n`,
  );
  return 0;
}

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

// Compare real paths so running through a symlinked skill directory still starts main.
if (process.argv[1] && real(fileURLToPath(import.meta.url)) === real(process.argv[1]))
  process.exitCode = main(process.argv.slice(2));
