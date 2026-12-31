// The publisher stays dormant and narrow: who imports it, what it imports,
// who calls its test factory, no process allowlist and no runner for the
// command, and nothing that invokes it. Static: it reads tracked files and
// starts nothing. A search of text does not prove that no route reaches the
// module; it fails on every route written in the tree's own files.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

import { allowedCommands } from "../cli/src/exec.mjs";
import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import { ROOT } from "./audit-payload-fixtures.mjs";

const MODULE = "cli/src/security/publisher.mjs";
const SUITES = /^scripts\/confidential-publisher[^/]*\.test\.mjs$/;
const CODE = /\.(m?[jt]sx?|c[jt]s|py|sh|ya?ml|json)$/;
const SKIP = new Set([".git", "node_modules", ".venv", ".claude"]);

function codeFiles(dir = ROOT) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...codeFiles(path));
    else if (entry.isFile() && CODE.test(entry.name))
      found.push(relative(ROOT, path).replaceAll("\\", "/"));
  }
  return found;
}

const FILES = codeFiles();
const read = (f) => readFileSync(join(ROOT, f), "utf8");
const source = read(MODULE);

test("finds the code it searches", () => {
  assert.ok(FILES.includes(MODULE));
  assert.ok(FILES.includes("cli/src/cli.mjs"));
  assert.ok(FILES.length > 200);
});

// The other account's command on the Orchestrate engine, which starts the publisher there.
const LOCAL = "cli/src/security/local-publisher.mjs";
const TOKEN = "cli/src/security/app-token.mjs";
// The publisher as that command's child, over a stand-in for GitHub.
const CHILD = "scripts/confidential-destination-process.mjs";

test("nothing but cli/src/cli.mjs, the local publisher, its token and the publisher's suites imports the module", () => {
  const naming = FILES.filter((f) => f !== MODULE).filter((f) =>
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)["'`][^"'`]*\/publisher\.mjs["'`]/.test(
      read(f),
    ),
  );
  assert.deepEqual(
    naming.filter((f) => f !== "cli/src/cli.mjs" && !SUITES.test(f)),
    [TOKEN, LOCAL, CHILD],
  );
  assert.ok(naming.includes("cli/src/cli.mjs"));
  const taken = (f) =>
    /^import \{([^}]*)\} from "\.\/publisher\.mjs";$/m.exec(read(f))[1].match(/\w+/g);
  assert.deepEqual(
    taken(LOCAL),
    ["checkpointFolderSafe", "holdsFactoryCredential", "IDENTITIES_VAR", "TOKEN_VAR"],
    "two checks and two names, and nothing that delivers",
  );
  assert.deepEqual(taken(TOKEN), ["githubApi"], "the one way to GitHub");
});

test("it imports Node built-ins, the security modules, the credential names and the CLI's version only, nothing under factory/", () => {
  const imports = [...source.matchAll(/^import [\s\S]*? from "([^"]+)";$/gm)].map(([, f]) => f);
  assert.deepEqual(imports.filter((f) => !f.startsWith("node:")).sort(), [
    "../deep-scan/credential-names.mjs",
    "../tags.mjs",
    "./audit-delivery.mjs",
    "./audit-transfer.mjs",
    "./confidential-destination.mjs",
    "./eligibility.mjs",
  ]);
  assert.ok(!imports.includes("node:child_process"), "it starts no process of its own");
  assert.ok(!/factory\//.test(source.replace(/^\/\/.*$/gm, "")), "nothing under factory/");
  assert.ok(!/\bimport\(/.test(source), "no dynamic import");
  assert.ok(!/process\.env\b/.test(source), "the environment comes from its caller");
  // `cause` is the delivery request's own field; no error is given one.
  const errors = source.replace('cause: "delivery"', "").replace(/^\s*\/\/.*$/gm, "");
  assert.ok(!/\bcause\s*[:,}]/.test(errors), "no error carries a cause");
});

test("nothing outside scripts/ and the module calls the test factory", () => {
  const naming = FILES.filter((f) => !f.startsWith("scripts/") && f !== MODULE).filter((f) =>
    /\bcreatePublisher\b/.test(read(f)),
  );
  assert.deepEqual(naming, []);
});

test("the command has no process allowlist, and cli.mjs builds no runner for it", () => {
  assert.throws(() => allowedCommands("security"), /no process allowlist/);
  const cli = read("cli/src/cli.mjs");
  const start = cli.indexOf('if (argv[0] === "security") {');
  assert.ok(start > 0);
  const end = cli.indexOf("return runSecurityPublish(", start);
  assert.ok(end > start);
  assert.ok(!cli.slice(start, end).includes("runnerFor"));
  const firstRunner = cli.indexOf("runnerFor(", cli.indexOf("export async function main("));
  assert.ok(end < firstRunner, "it returns before any runner is built");
});

test("USAGE and the CLI README list the command, and the local one, as internal and dormant", () => {
  const usage = read("cli/src/cli.mjs").match(/^ {2}security {3}.*$/gm);
  assert.equal(usage?.length, 1);
  assert.match(usage[0], /internal/);
  assert.match(usage[0], /dormant/);
  const local = read("cli/src/cli.mjs").match(/^ {13}security publish-local:.*$/gm);
  assert.deepEqual(local, [
    "             security publish-local: internal and dormant; refuses every call.",
  ]);
  const readme = read("cli/README.md")
    .split("\n")
    .filter((l) => l.includes("security publish"));
  assert.equal(readme.length, 1);
  assert.match(readme[0], /internal/);
  assert.match(readme[0], /dormant/);
  assert.match(readme[0], /`security publish-local` is internal and dormant too/);
});

test("one workflow job alone invokes it, and no Caller or example; the local publisher alone names it beside", () => {
  const naming = FILES.filter(
    (f) =>
      !f.startsWith("scripts/") &&
      f !== MODULE &&
      f !== "cli/src/cli.mjs" &&
      f !== LOCAL &&
      /security publish|runSecurityPublish/.test(read(f)),
  );
  const workflow = ".github/workflows/security-confidential-reusable.yml";
  assert.deepEqual(naming, [workflow]);
  // Its own name is all of it that the local publisher's code holds, beside the
  // one form of an answer that it takes from the publisher.
  const code = read(LOCAL).replace(/^\s*(?:\/\/|\*|\/\*\*).*$/gm, "");
  const answer = "\nconst ANSWER = /^security publish: (([a-z-]+)(?: [a-z-]+){0,2})$/;\n";
  assert.equal(code.split(answer).length, 2);
  assert.doesNotMatch(code.replace(answer, ""), /security publish(?!-local)|runSecurityPublish/);
  const { jobs } = parseYamlSubset(read(workflow));
  const calls = Object.entries(jobs).flatMap(([id, job]) =>
    job.steps
      .filter((s) => /security publish|runSecurityPublish/.test(JSON.stringify(s)))
      .map((s) => `${id}: ${s.name}`),
  );
  assert.deepEqual(calls, ["publish: Deliver the report"]);
  assert.equal(read(workflow).split("security publish").length, 2, "named once");
  const callers = FILES.filter((f) => /^(?:\.github|examples)\//.test(f) && f !== workflow).filter(
    (f) => read(f).includes("security-confidential-reusable"),
  );
  // It names the workflow to find the line that calls it, and calls none itself.
  const check = ".github/workflows/release-approval-check-reusable.yml";
  // The bundle holds the run reader, which names the workflow to compare a run with it.
  const bundle = ".github/agent-factory/sweep.mjs";
  assert.deepEqual(callers, [bundle, check], "no Caller uses that workflow");
  assert.equal(read(bundle).split("security-confidential-reusable").length, 2);
  assert.match(
    read(bundle),
    /^const SECURITY_REUSABLE = `\$\{KIT_WORKFLOWS\}\/security-confidential-reusable\.yml`;$/m,
  );
  const compares = Object.values(parseYamlSubset(read(check)).jobs);
  assert.ok(compares.every((job) => !("uses" in job) && job.steps.every((s) => !("uses" in s))));
  assert.doesNotMatch(read(check), /^\s*(?:-\s*)?["']?uses["']?\s*:/m);
});

// Every reason that can reach the result line, as the three modules write it.
// A reason built from a value would show here as an argument that is not a
// word, so a later one holding an id cannot pass unseen.
const REASONS = {
  "cli/src/security/publisher.mjs": [
    "changed",
    "checkpoints-unsafe",
    "credential-kind",
    "credential-missing",
    "destination-mismatch",
    "dormant",
    "factory-credential",
    "input-invalid",
    "internal",
    "not-confidential",
    "policy-invalid",
    "reach-mismatch",
    "reach-unreadable",
    "receipt-unwritten",
    "settings-conflict",
    "source-mismatch",
    "tool-unapproved",
    "usage",
  ],
  "cli/src/security/audit-transfer.mjs": [
    "binding-mismatch",
    "digest-mismatch",
    "expired",
    "key-revoked",
    "malformed",
    "no-active-key",
    "oversized",
    "tool-unapproved",
    "unopenable",
    "wrong-key",
  ],
  "cli/src/security/audit-delivery.mjs": [
    "cancel-after-write",
    "checkpoint-damaged",
    "content-incompatible",
    "destination-changed",
    "destination-unreadable",
    "digest-mismatch",
    "execution-mismatch",
    "input-invalid",
    "look-only",
    "no-receipt",
    "ownership-uncertain",
    "parts-mismatch",
    "record-missing",
    "run-not-completed",
    "store-unavailable",
    "suspended",
    "version-unsupported",
    "write-refused",
    "write-unconfirmed",
  ],
};
// The reasons not written as a word where they are made, each passed on from
// one of the words above: a Refusal's, `openTransfer`'s after `transfer `, and
// `deliver`'s own tables and faults.
const PASSED_ON = {
  "cli/src/security/publisher.mjs": [
    "`transfer ${judged.waiting}`",
    'error instanceof Refusal ? error.reason : "internal"',
    "reason",
  ],
  "cli/src/security/audit-transfer.mjs": [],
  "cli/src/security/audit-delivery.mjs": [
    "checked.refusal",
    "fault",
    "reason",
    "rule.then.pending",
    "rule.then.suspend",
  ],
};

function reasonsIn(text) {
  const code = text.replace(/^\s*(?:\/\/|\*|\/\*\*).*$/gm, "");
  const words = new Set();
  const passed = new Set();
  const take = (arg) => {
    const word = /^"([a-z-]+)"$/.exec(arg.trim());
    if (word) words.add(word[1]);
    else passed.add(arg.trim());
  };
  const calls = [
    /\b(?:refuse|refused|pending|suspendedAs|waiting)\(([^()]*)\)/g,
    /\bresult\("[a-z-]+",\s*([^()]*)\)/g,
    /\bsuspend\(call,\s*([^()]*)\)/g,
    /\b(?:reason|refusal):\s*("[^"]*"|[\w.]+)/g,
    /\bthen: \{ (?:suspend|pending): ("[^"]*")/g,
  ];
  for (const pattern of calls) for (const [, arg] of code.matchAll(pattern)) take(arg);
  // A fault function's answer is the reason `deliver` refuses with.
  for (const [body] of code.matchAll(/^(?:export )?function \w+Fault\([\s\S]*?^\}$/gm)) {
    for (const [, arg] of body.matchAll(/\breturn ([^;]+);/g)) {
      for (const [, word] of arg.matchAll(/(?:^|[?:])\s*"([a-z-]+)"/g)) words.add(word);
    }
  }
  return { words: [...words].sort(), passed: [...passed].sort() };
}

for (const [file, expected] of Object.entries(REASONS)) {
  test(`every reason ${file} can give the result line is a fixed word`, () => {
    const { words, passed } = reasonsIn(read(file));
    assert.deepEqual(words, expected);
    assert.deepEqual(passed, PASSED_ON[file]);
  });
}

test("the transfer reason is printed after a fixed word, and its field never", () => {
  assert.match(source, /refuse\(`transfer \$\{judged\.waiting\}`\)/);
  // `waiting` takes a word or `openTransfer`'s own reason; the field only decides.
  const waits = [...source.matchAll(/\bwaiting\(([^()]*)\)/g)].map(([, a]) => a).sort();
  assert.deepEqual([...new Set(waits)], ['"changed"', "reason"]);
  assert.ok(!/(?:refuse|waiting)\([^()]*\.field/.test(source));
  // `.field` appears only in judgeTransfer's two comparisons, so no value from it is kept.
  const start = source.indexOf("async function judgeTransfer(");
  const end = source.indexOf("\n}\n", start);
  assert.ok(start > 0 && end > start);
  const uses = [...source.matchAll(/\.field\b/g)].map((m) => m.index);
  assert.equal(uses.length, 2);
  assert.ok(
    uses.every((at) => at > start && at < end),
    "only inside judgeTransfer",
  );
  const lines = source.split("\n").filter((line) => /\.field\b/.test(line));
  assert.deepEqual(
    lines.map((line) => line.trim()),
    [
      'if (reason === "binding-mismatch" && ["execution", "destination"].includes(first.field)) {',
      'if (reason === "binding-mismatch" && first.field === "key") {',
    ],
  );
});

test("the shipped command takes no stage, seams, fetch or clock from its caller", () => {
  const start = source.indexOf("export async function runSecurityPublish(");
  assert.ok(start > 0);
  const body = source.slice(start);
  assert.match(body, /^export async function runSecurityPublish\(parsed, \{ env, stdout \}\) \{$/m);
  assert.match(
    body,
    /bind\(\{ stage: BUILD_STAGE, fetch: globalThis\.fetch, env, now: Date\.now \}\)/,
  );
  assert.ok(!/seams/.test(body), "no seams");
  assert.match(source, /checkpointFolderSafe\(args\.checkpoints\)\)/, "step 10 passes no stat");
});

test("ADR 0019 stays proposed and carries the publisher's amendment word for word, then its note", () => {
  const adr = read("docs/adr/0019-the-npm-cli-runs-deep-scans.md");
  assert.match(adr, /^---\nstatus: proposed\n---\n/);
  assert.ok(
    adr.includes(
      "- **Amended for the Confidential delivery publisher (#1169):** one further subcommand, `security publish`, with no entry in `ALLOWLISTS`: it builds no runner of its own and starts no process except age, through `openTransfer`'s `transfer` runner, whose rules do not change. It reads a reporting App's installation token and transfer identities from its environment, only after the order in its design page, and sends requests only to `https://api.github.com`. No npm runtime dependency is added.",
    ),
  );
  const noted = adr.indexOf(
    "- **Noted 2026-12-27 ([#1175](https://github.com/mnaimfaizy/agent-kit/issues/1175)):** the publisher also starts age through `checkTransferKey`, which seals a random probe to the facts' key and opens it with the held identity, on the same `transfer` runner and under the same rules. Nothing else in the amendment above changes.",
  );
  assert.ok(noted > adr.indexOf("(#1169):**"), "the note follows the publisher's amendment");
  const sealed = adr.indexOf("- **Amended for sealed transfers (#1161):**");
  assert.ok(
    sealed > 0 && adr.indexOf("(#1169):**") > sealed,
    "after the sealed-transfers amendment",
  );
});
