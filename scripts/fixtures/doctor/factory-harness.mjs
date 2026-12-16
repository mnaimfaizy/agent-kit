// Shared by scripts/factory-doctor.int.test.mjs and scripts/factory-upgrade.int.test.mjs:
// a local Kit repository with two tags, a Consumer checkout that has the Factory
// (the blueprint Callers, config and risk rules the repository ships, pinned to
// a tag), and a fake `gh` that answers from a table of routes and records every
// call. git runs for real against local repositories; no test reaches GitHub.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { systemRunner } from "../../../cli/src/exec.mjs";
import { SETUP_LABELS } from "../../../cli/src/factory/setup/labels.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const readRepo = (...p) => readFileSync(join(ROOT, ...p), "utf8");

export const KIT = "mnaimfaizy/agent-kit";
export const OLD_TAG = "v1.0.0-beta.14";
export const TAG = "v1.0.0-beta.15";
/** A tag whose kit-owned-paths.txt names a path that is the Consumer's: upgrade must refuse it. */
export const BAD_TAG = "v1.0.0-beta.16";
const GIT_ID = [
  ["user.name", "t"],
  ["user.email", "t@example.com"],
  ["commit.gpgsign", "false"],
  ["tag.gpgsign", "false"],
  ["maintenance.auto", "false"],
  ["gc.auto", "0"],
].flatMap(([k, v]) => ["-c", `${k}=${v}`]);

export function git(cwd, ...args) {
  const r = systemRunner("git", ["-C", cwd, ...GIT_ID, ...args]);
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

export function writeTree(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
}

const REUSABLES = [
  "agent-plan-reusable.yml",
  "agent-implement-reusable.yml",
  "agent-review-reusable.yml",
  "agent-review-response-reusable.yml",
  "security-audit-reusable.yml",
  "deep-scan-reusable.yml",
  "factory-dispatcher-reusable.yml",
];
const CALLERS = [
  "dispatcher",
  "plan",
  "build",
  "review",
  "review-respond",
  "qa",
  "security",
  "merge",
  "resolve",
];

/** The blueprint Caller `name`, as the repository ships it, with both pins moved to `tag`. */
export function callerText(name, tag = TAG) {
  return readRepo("examples", "factory", `factory-${name}.yml`)
    .replaceAll(
      /(\/agent-kit\/\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml)@v[0-9][^\s"'#]*/g,
      `$1@${tag}`,
    )
    .replaceAll(/(@mnaimfaizy\/agent-kit)@[0-9][0-9A-Za-z.+-]*/g, `$1@${tag.slice(1)}`);
}

/**
 * The blueprint config as the repository ships it, with a Daily cap that fits its largest
 * per-run cap (the shipped 5000000 is under `limits.build.l.tokens`, which `doctor` fails:
 * a Decision Request of d520 asks what to do about that).
 */
function blueprintConfig() {
  const config = JSON.parse(readRepo("examples", "factory", "factory-config.json"));
  config.budget.daily_tokens = 8_000_000;
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** The Consumer's own files for a Factory: Callers, config, risk rules and the bundle. */
export function factoryFiles(tag = TAG, bundle = "// bundle v2\n") {
  return {
    ...Object.fromEntries(
      CALLERS.map((n) => [`.github/workflows/factory-${n}.yml`, callerText(n, tag)]),
    ),
    ".github/factory/config.json": blueprintConfig(),
    ".github/factory/risk-rules.json": readRepo("examples", "factory", "risk-rules.json"),
    ".github/agent-factory/sweep.mjs": bundle,
  };
}

/** A Kit repository with OLD_TAG and TAG, each carrying the tag's own bundle and examples. */
export function makeKit(tmp) {
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  const reusables = Object.fromEntries(
    REUSABLES.filter((f) => existsInRepo(f)).map((f) => [
      `.github/workflows/${f}`,
      readRepo(".github/workflows", f),
    ]),
  );
  const tagFiles = (tag, bundle, note) => ({
    "kit-owned-paths.txt": ".github/agent-factory/\n",
    ".github/agent-factory/sweep.mjs": bundle,
    "cli/harnesses.json": readRepo("cli/harnesses.json"),
    "examples/factory/note.txt": note,
    ...Object.fromEntries(
      CALLERS.map((n) => [`examples/factory/factory-${n}.yml`, callerText(n, tag)]),
    ),
    ...reusables,
  });
  writeTree(kit, tagFiles(OLD_TAG, "// bundle v1\n", "old note\n"));
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "old");
  git(kit, "tag", "-a", OLD_TAG, "-m", OLD_TAG);
  writeTree(kit, tagFiles(TAG, "// bundle v2\n", "new note\n"));
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "new");
  git(kit, "tag", "-a", TAG, "-m", TAG);
  writeTree(kit, { "kit-owned-paths.txt": ".github/agent-factory/\n.github/factory/\n" });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "bad");
  git(kit, "tag", "-a", BAD_TAG, "-m", BAD_TAG);
  return pathToFileURL(kit).href;
}
const existsInRepo = (f) => {
  try {
    readRepo(".github/workflows", f);
    return true;
  } catch {
    return false;
  }
};

let consumers = 0;
/** A Consumer checkout: the Factory's files at `tag`, with `files` laid over them (`null` removes one). */
export function makeConsumer(
  tmp,
  { tag = TAG, bundle, files = {}, base = factoryFiles(tag, bundle) } = {},
) {
  const dir = join(tmp, `consumer-${++consumers}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  const merged = { ...base, ...files };
  writeTree(dir, Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== null)));
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "adopt");
  return dir;
}

const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
const httpError = (code) => ({ status: 1, stdout: "", stderr: `gh: HTTP ${code}` });

/**
 * A fake gh. `routes` maps an endpoint to its answer: a string is the raw stdout, an array
 * is one line each, an Error or `{ http: 404 }` is a failure. `graphql` answers the one
 * GraphQL read. Anything else is a 404. Every gh call is recorded, and a `--method` other
 * than GET is refused, so a doctor test proves it only reads.
 */
export function fakeGh(routes = {}) {
  const calls = [];
  const runner = (cmd, args, opts) => {
    if (cmd === "git") return systemRunner(cmd, args, opts);
    assert.equal(cmd, "gh");
    calls.push(args);
    if (args[0] === "repo" && args[1] === "view") {
      return ok(
        JSON.stringify(
          routes.repo ?? {
            nameWithOwner: "acme/app",
            isInOrganization: true,
            viewerPermission: "ADMIN",
            defaultBranchRef: { name: "main" },
            url: "https://github.com/acme/app",
          },
        ),
      );
    }
    assert.equal(args[0], "api");
    const rest = args[1] === "--hostname" ? args.slice(3) : args.slice(1);
    if (rest[0] === "graphql") {
      assert.ok(!rest.includes("--method"), "the one GraphQL call is a plain query");
      return typeof routes.graphql === "string" ? ok(routes.graphql) : httpError(404);
    }
    assert.deepEqual(rest.slice(0, 2), ["--method", "GET"], `gh api calls must be GETs: ${args}`);
    const endpoint = rest[2] === "--paginate" ? rest[3] : rest[2];
    const value = routes[endpoint];
    if (value === undefined) return httpError(404);
    if (value instanceof Error) return { status: 1, stdout: "", stderr: `gh: ${value.message}` };
    if (value?.http) return httpError(value.http);
    if (typeof value === "string") return ok(value);
    return ok(value.join("\n"));
  };
  return { runner, calls };
}

export const jsonLine = (value) => JSON.stringify(value);
const WRITES = { contents: "write", pull_requests: "write", metadata: "read" };

/** Routes for a Workflow-engine repository `acme/app` on which every Factory local check passes. */
export function goodRoutes({ now = "2026-12-03T10:00:00Z" } = {}) {
  const repo = "repos/acme/app";
  const ruleset = {
    id: 1,
    name: "Agent-kit Factory: default branch",
    enforcement: "active",
    target: "branch",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    rules: [
      { type: "pull_request", parameters: {} },
      {
        type: "required_status_checks",
        parameters: { required_status_checks: [{ context: "test" }] },
      },
    ],
    bypass_actors: [],
  };
  const lease = `<!-- factory:engine v=1 id=e1 host=laptop expires=${new Date(Date.parse(now) + 3600_000).toISOString().replace(/\.\d{3}Z$/, "Z")} -->\nlease`;
  return {
    [`${repo}/labels`]: SETUP_LABELS.map((l) => l.name),
    [`${repo}/issues?state=open&per_page=100`]: [
      jsonLine([12, "<!-- factory:control v=1 -->\nFactory control"]),
    ],
    [`${repo}/issues/12/comments?per_page=100`]: [jsonLine([5, "github-actions[bot]", lease])],
    graphql: JSON.stringify({
      data: { repository: { pinnedIssues: { nodes: [{ issue: { number: 12 } }] } } },
    }),
    [`${repo}/actions/variables`]: ["AGENT_KIT_APP_ID", "AGENT_KIT_FACTORY_ENABLED"],
    [`${repo}/actions/organization-variables`]: [],
    [`${repo}/actions/variables/AGENT_KIT_APP_ID`]: JSON.stringify({ value: "Iv1.abc" }),
    [`${repo}/actions/variables/AGENT_KIT_FACTORY_ENABLED`]: JSON.stringify({ value: "true" }),
    [`${repo}/actions/secrets`]: [],
    [`${repo}/actions/organization-secrets`]: [],
    [`${repo}/environments/factory-publish`]: JSON.stringify({
      name: "factory-publish",
      deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    }),
    [`${repo}/environments/factory-publish/secrets`]: ["AGENT_KIT_APP_PRIVATE_KEY"],
    "orgs/acme/installations": [jsonLine(["123", "Iv1.abc", "selected", WRITES])],
    [`${repo}/rulesets?includes_parents=true`]: ["1"],
    [`${repo}/rulesets/1`]: JSON.stringify(ruleset),
    // The Threat pack on the default branch (#804).
    [`${repo}/contents/security/threat-model.md?ref=main`]: JSON.stringify({ type: "file" }),
    [`${repo}/contents/security/findings-ledger.md?ref=main`]: JSON.stringify({ type: "file" }),
  };
}
