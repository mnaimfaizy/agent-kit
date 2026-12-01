// The Custom harness check (ADRs 0027 and 0030): each file a Stage names is on
// the default branch, which is what a run trusts, matches the pinned tag's
// schema (which holds the profile, the exact version and the attested levels'
// shape), and a file nothing names is warned about. Doctor never asks npm
// whether the package exists.

import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { CUSTOM_DIR, MAX_BYTES, parseCustomHarness, SCHEMA_PATH } from "../harness/custom.mjs";
import { result } from "./result.mjs";

const ID = "custom-harness";
const TITLE = "Custom harness files";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const VARIABLE = /^AGENT_KIT_(?:[A-Z_]+_)?HARNESS$/;
const DOCS = "File format: docs/harnesses.md#custom-harness at the pinned tag.";

/** The names of the `.json` files in the checkout's harness folder. */
function localNames(root) {
  let entries;
  try {
    entries = readdirSync(join(root, CUSTOM_DIR));
  } catch (err) {
    if (err?.code === "ENOENT" || err?.code === "ENOTDIR") return [];
    throw err;
  }
  return entries.filter(
    (e) => e.endsWith(".json") && lstatSync(join(root, CUSTOM_DIR, e)).isFile(),
  );
}

/** The names of the `.json` files the default branch holds there, on GitHub. */
function pushedNames(github, repo, ref) {
  try {
    return github
      .getLines(
        `repos/${repo}/contents/${CUSTOM_DIR}?ref=${ref}`,
        '.[] | select(.type == "file") | .name',
      )
      .filter((e) => e.endsWith(".json"));
  } catch (err) {
    if (err.httpStatus === 404) return [];
    throw err;
  }
}

/** Why the default branch's file does not pass, or what it holds. */
function checkFile({ github, repo, ref, path, schema }) {
  const data = github.getJson(`repos/${repo}/contents/${path}?ref=${ref}`);
  if (data?.type !== "file") return { problems: ["it is not a plain file"] };
  if (!(data.size <= MAX_BYTES)) return { problems: [`it is larger than ${MAX_BYTES / 1024} KiB`] };
  return parseCustomHarness(Buffer.from(data.content ?? "", "base64").toString("utf8"), { schema });
}

/** What a valid file holds, in one line. */
function summary(file) {
  const attested = Object.entries(file.support_levels ?? {}).map(
    ([stage, { level, run }]) => `${stage} ${level} (${run})`,
  );
  return `profile ${file.profile}, ${file.package}@${file.version}, ${
    attested.length ? `attested ${attested.join(", ")}` : "no attested level"
  }`;
}

/**
 * @param {{
 *   github: object,
 *   repo: string,
 *   root: string,
 *   defaultBranch: string,
 *   named: string[],
 *   snapshot: { tag: string, readFile: (path: string) => string | null },
 * }} opts  `named` are the harness names the Stage jobs and the harness
 *   variables hold.
 * @returns {object[]} the check's result, or none where the repository neither
 *   names nor holds a Custom harness
 */
export function checkCustomHarness({ github, repo, root, defaultBranch, named, snapshot }) {
  const used = [...new Set(named.filter((n) => n.startsWith("custom:")))]
    .map((n) => n.slice("custom:".length))
    .filter((n) => NAME.test(n))
    .sort();
  let pushed;
  try {
    pushed = pushedNames(github, repo, encodeURIComponent(defaultBranch));
  } catch (err) {
    if (!used.length) return [];
    return [
      result(ID, TITLE, "skip", `Could not list ${CUSTOM_DIR} on ${defaultBranch}: ${err.message}`),
    ];
  }
  const local = localNames(root);
  const files = [...new Set([...pushed, ...local])].sort();
  if (!used.length && !files.length) return [];

  const { tag } = snapshot;
  const schemaText = used.length ? snapshot.readFile(SCHEMA_PATH) : null;
  const failed = [];
  const warned = [];
  const notes = [];
  for (const name of used) {
    const file = `${name}.json`;
    const path = `${CUSTOM_DIR}/${file}`;
    const label = `custom:${name}`;
    if (schemaText === null) {
      failed.push(`${label}: ${tag} runs no Custom harness: it has no ${SCHEMA_PATH}`);
    } else if (!pushed.includes(file)) {
      failed.push(
        local.includes(file)
          ? `${label}: ${path} is only in your checkout: commit it and push it to ${defaultBranch}`
          : `${label}: ${defaultBranch} has no ${path}`,
      );
    } else {
      let checked;
      try {
        checked = checkFile({
          github,
          repo,
          ref: encodeURIComponent(defaultBranch),
          path,
          schema: JSON.parse(schemaText),
        });
      } catch (err) {
        failed.push(`${label}: ${path} could not be checked: ${err.message}`);
        continue;
      }
      if ("problems" in checked) {
        failed.push(...checked.problems.map((p) => `${label}: ${p}`));
      } else notes.push(`${label}: ${summary(checked.file)}`);
    }
  }
  for (const file of files) {
    const name = file.slice(0, -".json".length);
    if (!used.includes(name)) {
      warned.push(
        NAME.test(name)
          ? `${CUSTOM_DIR}/${file}: no Stage or harness variable names custom:${name}`
          : `${CUSTOM_DIR}/${file}: no custom:<name> can select a file with this name`,
      );
    }
  }
  const status = failed.length ? "fail" : warned.length ? "warn" : "pass";
  const said = {
    fail: "A Custom harness a Stage names is not usable.",
    warn: `${warned.length} Custom harness file(s) are unused.`,
    pass: `${used.length} Custom harness file(s) on ${defaultBranch} are valid.`,
  }[status];
  return [
    result(ID, TITLE, status, said, {
      details: [...failed, ...warned, ...notes, ...(failed.length ? [DOCS] : [])],
    }),
  ];
}

/** The values of the repository variables that name a harness. */
export const harnessVariableValues = (values) =>
  [...values].filter(([name]) => VARIABLE.test(name)).map(([, { value }]) => value);
