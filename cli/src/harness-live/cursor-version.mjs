// Checks that the Cursor Harness image runs the legacy Cursor CLI at its pin,
// not xAI's `grok` 2.x CLI, as .github/workflows/harness-live-cursor.yml runs it
// before the live run, with or without a key:
//
//   node cli/src/harness-live/cursor-version.mjs
//
// Cursor became Grok Build on 2026-11-30 (docs/research/cursor-grok-build.md).
// `cursor-agent update --channel grok` replaces the legacy CLI, whose versions
// are dated (`2026.12.02-8b70b6c`), with `grok`, whose versions start with
// `2.`; `grok` takes other flags, another key and other hosts. The image's
// `cursor-agent --version`, with no network, must print the adapter's pin.

import { pathToFileURL } from "node:url";
import { runnerFor } from "../exec.mjs";
import { cursor, GROK_VERSION, VERSION_FORM } from "../harness/cursor.mjs";

/**
 * Why `output` of `cursor-agent --version` is not the legacy CLI at `pinned`,
 * or an empty list when it is.
 * @param {string} output
 * @param {string} pinned  the adapter's version
 * @returns {string[]}
 */
export function versionProblems(output, pinned) {
  const text = output.trim();
  return [
    ...(VERSION_FORM.test(pinned) ? [] : [`the pin ${pinned} is not a dated Cursor CLI version`]),
    // Each line, as the image build's grep tests it.
    ...(text.split(/\r?\n/).some((l) => GROK_VERSION.test(l.trim()))
      ? [`it prints a grok 2.x version: ${text}`]
      : []),
    ...(text.includes(pinned) ? [] : [`it does not print the pin ${pinned}: ${text}`]),
  ];
}

export function main({ run = runnerFor("deep-scan"), log = console.log } = {}) {
  const plan = cursor();
  const { version } = plan.identity;
  const r = run(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--entrypoint",
      "cursor-agent",
      plan.installLayer.image,
      "--version",
    ],
    { encoding: "utf8" },
  );
  if (r.status !== 0) {
    log(
      `::error title=Cursor CLI version::cursor-agent --version failed: ${(r.stderr ?? "").trim()}`,
    );
    return 1;
  }
  const problems = versionProblems(r.stdout ?? "", version);
  if (problems.length) {
    for (const p of problems) log(`::error title=Not the legacy Cursor CLI::${p}`);
    return 1;
  }
  log(`The image runs the legacy Cursor CLI ${version}.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main();
}
