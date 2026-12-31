// A made-up host package tool for the suites of the package check: a script that
// prints what a test wants and records how it was called, and results in the
// tool's form.

import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The root of the package under test, as a result has to name it. */
export const OWN_ROOT = realpathSync(fileURLToPath(new URL("../cli", import.meta.url)));

/** A result of a passed check, `over` changing it. */
export const resultOf = (over = {}) => ({
  version: 1,
  kind: "host-package",
  archive: { sha256: "1".repeat(64) },
  package: "candidate",
  product: { name: "@made/up", version: "1.0.0" },
  expected_sha256: "2".repeat(64),
  approval_sha256: "3".repeat(64),
  verifier_commit: "4".repeat(40),
  consumer_commit: null,
  package_root: OWN_ROOT,
  ...over,
});

export const passed = (over) => ({ stdout: `${JSON.stringify(resultOf(over))}\n` });
export const refused = (reason, detail = "made up") => ({
  status: 1,
  stderr: `host-package: refused ${reason}: ${detail}\n`,
});

/** A passed check that names the Consumer's commit that it was asked about, as the tool does. */
export const follows = (over) => ({ ...passed(over), follow: true });

// `hang` never ends; `keep` leaves a process that holds the streams, in a group of its own
// or in the tool's. Both end by themselves after a minute, should a suite be cut off.
const SCRIPT = `
import { spawn } from "node:child_process";
import { appendFileSync, fstatSync, readFileSync, writeFileSync } from "node:fs";

const here = process.argv[1];
const stat = readFileSync("/proc/self/stat", "utf8");
appendFileSync(here + ".calls", JSON.stringify({
  args: process.argv.slice(2),
  env: process.env,
  pid: process.pid,
  group: Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[2]),
  input: fstatSync(0).isCharacterDevice(),
}) + "\\n");
const plan = JSON.parse(readFileSync(here + ".plan", "utf8"));
const count = readFileSync(here + ".calls", "utf8").split("\\n").length - 2;
const answer = plan[Math.min(count, plan.length - 1)];
if (answer.keep !== undefined) {
  const kept = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: ["ignore", "inherit", "inherit"],
    detached: answer.keep === "apart",
  });
  writeFileSync(here + ".kept", String(kept.pid));
  kept.unref();
}
if (answer.delay) await new Promise((resolve) => setTimeout(resolve, answer.delay));
process.stderr.write(answer.stderr ?? "");
let stdout = answer.stdout ?? "";
if (answer.follow) {
  const at = process.argv.indexOf("--consumer-commit");
  const commit = at < 0 ? null : process.argv[at + 1];
  stdout = JSON.stringify({ ...JSON.parse(stdout), consumer_commit: commit }) + "\\n";
}
process.stdout.write(stdout);
if (answer.hang) {
  writeFileSync(here + ".hangs", "");
  setTimeout(() => {}, 60000);
} else process.exitCode = answer.status ?? 0;
`;

/**
 * A stand-in tool in `folder`. `plan` is one answer for each call, the last one
 * repeating: `{ stdout?, stderr?, status?, hang?, keep?: "apart" | "along", follow?, delay? }`.
 */
export function standInTool(folder, plan, name = "tool.mjs") {
  const path = join(folder, name);
  writeFileSync(path, SCRIPT);
  writeFileSync(`${path}.plan`, JSON.stringify(plan));
  writeFileSync(`${path}.calls`, "");
  return {
    path,
    calls: () => readFileSync(`${path}.calls`, "utf8").split("\n").filter(Boolean).map(JSON.parse),
  };
}
