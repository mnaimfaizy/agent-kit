// Contract for `agent-kit doctor` and the Consumer's own GitHub App: the
// variable and the secret both set and passed, the App installed, the rulesets
// closed to any GitHub App; without it, a `ci_workflow` that can start CI; and
// a Claude GitHub App still installed, noted as unused. git runs for real
// against a local fixture repository (no network); gh is always a fake, so no
// test reaches GitHub.
// See ADR 0026

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { workflowPath } from "../.github/agent-review-response/review-response.mjs";
import { WORKFLOW_PATH } from "../cli/src/checks/ci-workflow.mjs";
import { formatReport, LOCAL_ONLY_CHECKS, runDoctor } from "../cli/src/doctor.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { openKitTag } from "../cli/src/kit-tag.mjs";
import { FLOWS, renderCaller } from "../cli/src/templates.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (...p) => readFileSync(join(root, ...p), "utf8");
const KIT = "mnaimfaizy/agent-kit";
/** A tag whose workflows take neither app_id nor the implement ci_workflow. */
const OLD_TAG = "v1.0.0-beta.14";
/** A tag with this repository's workflows. */
const TAG = "v1.0.0-beta.15";
const GIT_ID = [
  ["user.name", "t"],
  ["user.email", "t@example.com"],
  ["commit.gpgsign", "false"],
  ["tag.gpgsign", "false"],
  ["maintenance.auto", "false"],
  ["gc.auto", "0"],
].flatMap(([k, v]) => ["-c", `${k}=${v}`]);

function git(cwd, ...args) {
  const r = systemRunner("git", ["-C", cwd, ...GIT_ID, ...args]);
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function writeTree(dir, files) {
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
  "agent-resolve-conflicts-reusable.yml",
];

let tmp;
let kitUrl;
let consumers = 0;
const openTag = (opts) => openKitTag({ ...opts, remoteUrl: kitUrl });

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-doctor-app-"));
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  const workflows = (edit) =>
    Object.fromEntries(
      REUSABLES.map((f) => [`.github/workflows/${f}`, edit(readRepo(".github/workflows", f))]),
    );
  writeTree(kit, {
    "kit-owned-paths.txt": ".github/agent-runtime/\n",
    ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
    "cli/harnesses.json": readRepo("cli/harnesses.json"),
    // As released before: no app_id and no ci_workflow input.
    ...workflows((text) => text.replace(/^ {6}(app_id|ci_workflow):$/gm, "      old_$1:")),
  });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "before the App");
  git(kit, "tag", "-a", OLD_TAG, "-m", OLD_TAG);
  writeTree(
    kit,
    workflows((text) => text),
  );
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "the App");
  git(kit, "tag", "-a", TAG, "-m", TAG);
  kitUrl = pathToFileURL(kit).href;
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const APP_ID = "app_id: ${{ vars.AGENT_KIT_APP_ID || '' }}";
const APP_KEY = "app_private_key: ${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}";
const CI = "ci_workflow: .github/workflows/ci.yml";
const CI_FILE = { "ci.yml": "on:\n  pull_request:\njobs: {}\n" };

/** A Caller with one job per name in `jobs`, each with the given extra lines. */
function caller({ jobs = ["implement", "review-response"], inputs = [], secrets = [], tag = TAG }) {
  return [
    "on:",
    "  pull_request:",
    "    types: [labeled]",
    "jobs:",
    ...jobs.flatMap((job) => [
      `  ${job}:`,
      `    uses: ${KIT}/.github/workflows/agent-${job}-reusable.yml@${tag}`,
      "    with:",
      `      harness: \${{ vars.AGENT_KIT_HARNESS || 'claude-code' }}`,
      ...inputs.map((line) => `      ${line}`),
      "    secrets:",
      "      claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}",
      ...secrets.map((line) => `      ${line}`),
    ]),
    "",
  ].join("\n");
}

const ok = (stdout) => ({ status: 0, stdout, stderr: "" });
const notFound = (what) => ({ status: 1, stdout: "", stderr: `gh: Not Found (HTTP 404) ${what}` });

/** A fake gh over the repository's variables, secrets, installations and rulesets. */
function fakeGh({
  variables = {},
  secrets = [],
  installations = [],
  organization = true,
  hiddenInstallations = false,
  rulesets = [],
  labels = [],
  hiddenOrganization = false,
  // The factory-publish environment: its secrets, or an HTTP status for a read.
  environment = null,
}) {
  return (cmd, args, opts) => {
    if (cmd === "git") return systemRunner(cmd, args, opts);
    assert.equal(cmd, "gh");
    if (args[0] === "repo") {
      return ok(
        JSON.stringify({
          nameWithOwner: "acme/app",
          isInOrganization: organization,
          viewerPermission: "ADMIN",
          defaultBranchRef: { name: "main" },
        }),
      );
    }
    assert.deepEqual(args.slice(0, 3), ["api", "--method", "GET"], "gh api calls must be GETs");
    const endpoint = args.find((a) => a.startsWith("repos/") || a.startsWith("orgs/"));
    const jq = args[args.indexOf("--jq") + 1] ?? "";
    if (endpoint === "repos/acme/app/actions/secrets") return ok(secrets.join("\n"));
    const inEnvironment = /environments\/factory-publish(\/secrets)?$/.exec(endpoint);
    if (inEnvironment && environment) {
      const status = inEnvironment[1] ? environment.secretsStatus : environment.status;
      if (status) return { status: 1, stdout: "", stderr: `gh: refused (HTTP ${status})` };
      return ok(inEnvironment[1] ? (environment.secrets ?? []).join("\n") : "{}");
    }
    if (/organization-(secrets|variables)$/.test(endpoint)) {
      return hiddenOrganization ? notFound(endpoint) : ok("");
    }
    if (endpoint === "repos/acme/app/actions/variables") {
      return ok(
        Object.entries(variables)
          .map(([k, v]) => (jq.includes("@json") ? JSON.stringify([k, v]) : k))
          .join("\n"),
      );
    }
    const name = /actions\/variables\/(\w+)$/.exec(endpoint)?.[1];
    if (name) {
      return name in variables
        ? ok(JSON.stringify({ name, value: variables[name] }))
        : notFound(endpoint);
    }
    if (endpoint === "orgs/acme/installations") {
      if (hiddenInstallations) return notFound(endpoint);
      return ok(
        installations
          .map((i) =>
            jq.includes("app_slug")
              ? `${i.slug} ${i.selection}`
              : `${i.id} ${i.clientId ?? ""} ${i.selection}`,
          )
          .join("\n"),
      );
    }
    if (endpoint.startsWith("repos/acme/app/rulesets?")) {
      return ok(rulesets.map((_, i) => String(i + 1)).join("\n"));
    }
    const ruleset = /rulesets\/(\d+)$/.exec(endpoint)?.[1];
    if (ruleset) return ok(JSON.stringify(rulesets[ruleset - 1]));
    if (endpoint === "repos/acme/app/labels") return ok(labels.join("\n"));
    return notFound(endpoint);
  };
}

function doctor({ callers = { "agent.yml": caller({}) }, workflows = CI_FILE, ...github } = {}) {
  const dir = join(tmp, `consumer-${++consumers}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  writeTree(dir, {
    ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
    ...Object.fromEntries(
      Object.entries({ ...workflows, ...callers }).map(([f, text]) => [
        `.github/workflows/${f}`,
        text,
      ]),
    ),
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "adopt");
  const report = runDoctor({ cwd: dir, runner: fakeGh(github), openTag });
  const find = (id) => report.results.find((r) => r.id === id);
  const check = (id) => {
    assert.ok(find(id), `no ${id} check in:\n${formatReport(report)}`);
    return find(id);
  };
  return { report, find, check };
}

const text = (r) => [r.summary, ...r.details, ...r.fix].join("\n");

const APP = {
  variables: { AGENT_KIT_APP_ID: "12345" },
  secrets: ["CLAUDE_CODE_OAUTH_TOKEN", "AGENT_KIT_APP_PRIVATE_KEY"],
  installations: [{ slug: "acme-pusher", id: 12345, selection: "all" }],
};
const WIRED = { "agent.yml": caller({ inputs: [APP_ID], secrets: [APP_KEY] }) };

describe("github-app", () => {
  it("is a local-only check", () => {
    for (const id of ["github-app", "ci-workflow"]) {
      assert.ok(
        LOCAL_ONLY_CHECKS.some(([known]) => known === id),
        id,
      );
    }
  });

  it("passes with no App, recommends one for the implementer, and asks about no installation", () => {
    const { check, find } = doctor();
    assert.equal(check("github-app").status, "pass");
    assert.match(text(check("github-app")), /Recommended where the implementer runs/);
    assert.equal(find("github-app-installed"), undefined);
    const respond = { "agent.yml": caller({ jobs: ["review-response"] }) };
    assert.doesNotMatch(text(doctor({ callers: respond }).check("github-app")), /Recommended/);
  });

  it("passes with the variable and the secret set and passed, and the App installed", () => {
    const { check } = doctor({ ...APP, callers: WIRED });
    assert.equal(check("github-app").status, "pass", text(check("github-app")));
    assert.equal(check("github-app-installed").status, "pass");
  });

  it("fails on the variable without the secret, and on the secret without the variable", () => {
    for (const [half, missing, kind] of [
      [{ variables: APP.variables }, "AGENT_KIT_APP_PRIVATE_KEY", "secret"],
      [{ secrets: APP.secrets }, "AGENT_KIT_APP_ID", "variable"],
    ]) {
      const { check, find } = doctor({ ...half, callers: WIRED });
      const r = check("github-app");
      assert.equal(r.status, "fail", text(r));
      assert.match(r.summary, new RegExp(`${missing} is not`));
      assert.ok(r.fix.includes(`gh ${kind} set ${missing} --repo acme/app`), r.fix.join("\n"));
      assert.equal(find("github-app-installed"), undefined);
    }
  });

  it("warns when the App is set and no Caller job passes it", () => {
    const { check } = doctor(APP);
    const r = check("github-app");
    assert.equal(r.status, "warn", text(r));
    assert.match(text(r), /agent\.yml:implement.*app_id/);
    assert.match(text(r), /agent\.yml:review-response/);
  });

  it("names the missing inputs, not the App setup, when the App is set but a job passes none", () => {
    const { check } = doctor({ ...APP });
    const r = check("ci-workflow");
    assert.equal(r.status, "warn", text(r));
    assert.match(text(r), /passes no app_id and app_private_key, though your GitHub App is set/);
    assert.match(text(r), /Fix: pass app_id and app_private_key in each job above/);
    assert.doesNotMatch(text(r), /set up your own GitHub App/);
    assert.doesNotMatch(text(r), /no GitHub App of your own/);
  });

  it("fails when a job passes one half, so its runs would fail", () => {
    for (const half of [{ inputs: [APP_ID] }, { secrets: [APP_KEY] }]) {
      const { check } = doctor({ ...APP, callers: { "agent.yml": caller(half) } });
      assert.equal(check("github-app").status, "fail", text(check("github-app")));
    }
  });

  it("warns when the pinned tag's workflows take no App", () => {
    const callers = { "agent.yml": caller({ tag: OLD_TAG }) };
    const { check } = doctor({ ...APP, callers });
    const r = check("github-app");
    assert.equal(r.status, "warn", text(r));
    assert.match(text(r), new RegExp(`${OLD_TAG}.*takes no GitHub App`));
  });

  it("is documented in docs/adopt.md under the titles it prints", () => {
    const adopt = readFileSync(new URL("../docs/adopt.md", import.meta.url), "utf8");
    const rows = adopt.split(/\n/).map((line) => line.split("|")[1]?.trim());
    const { report } = doctor({
      ...APP,
      installations: [...APP.installations, { slug: "claude", id: 1, selection: "all" }],
      callers: WIRED,
    });
    for (const id of ["github-app", "github-app-installed", "ci-workflow", "claude-app-unused"]) {
      const { title } = report.results.find((r) => r.id === id);
      assert.ok(rows.includes(title), `docs/adopt.md has no "${title}" row`);
    }
  });

  it("skips when an unreadable organization may hold the settings", () => {
    const { check } = doctor({ hiddenOrganization: true });
    assert.equal(check("github-app").status, "skip", text(check("github-app")));
  });

  it("skips a job whose with: or secrets: it cannot read, never calling it half set", () => {
    for (const hidden of [
      caller({ inputs: [APP_ID] }).replace(
        /    secrets:\n(?: {6}.*\n)+/g,
        `    secrets: { app_private_key: "\${{ secrets.AGENT_KIT_APP_PRIVATE_KEY }}" }\n`,
      ),
      caller({}).replace(/    with:\n(?: {6}.*\n)+/g, "    with: *shared\n"),
    ]) {
      const { check } = doctor({ ...APP, callers: { "agent.yml": hidden } });
      assert.equal(check("github-app").status, "skip", text(check("github-app")));
      assert.notEqual(check("ci-workflow").status, "warn", text(check("ci-workflow")));
    }
  });

  it("fails when the App is not installed on the organization", () => {
    const { check } = doctor({
      ...APP,
      installations: [{ slug: "claude", id: 1, selection: "all" }],
      callers: WIRED,
    });
    assert.equal(check("github-app-installed").status, "fail");
  });

  it("takes a client ID, and skips an installation on selected repositories", () => {
    const { check } = doctor({
      ...APP,
      variables: { AGENT_KIT_APP_ID: "Iv23abc" },
      installations: [{ slug: "p", id: 7, clientId: "Iv23abc", selection: "selected" }],
      callers: WIRED,
    });
    assert.equal(check("github-app-installed").status, "skip");
  });

  it("skips the installation check on a personal account", () => {
    const { check } = doctor({ ...APP, organization: false, callers: WIRED });
    const r = check("github-app-installed");
    assert.equal(r.status, "skip");
    assert.match(text(r), /personal account/);
  });
});

describe("rulesets and any GitHub App", () => {
  const update = (bypass) => ({
    enforcement: "active",
    target: "branch",
    conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
    rules: [{ type: "update" }],
    bypass_actors: bypass,
  });

  it("warns when the Consumer's App is on a bypass list", () => {
    const { check } = doctor({
      ...APP,
      callers: WIRED,
      rulesets: [update([{ actor_type: "Integration", actor_id: 12345 }])],
    });
    const r = check("ruleset-update");
    assert.equal(r.status, "warn");
    assert.match(text(r), /a GitHub App \(Integration 12345\)/);
  });

  it("names any GitHub App, not the Claude App alone, when there is no rule", () => {
    const { check } = doctor();
    assert.match(text(check("ruleset-update")), /any GitHub App/);
  });
});

describe("ci-workflow", () => {
  const withCi = (line, extra = {}) => ({
    "agent.yml": caller({ inputs: [line], ...extra }),
  });

  it("passes when both Callers name a workflow with a pull_request trigger", () => {
    for (const on of [
      "on:\n  pull_request:\n",
      "on: [push, pull_request]\n",
      "on: pull_request\n",
      "on:\n  - pull_request\n",
    ]) {
      const { check } = doctor({
        callers: withCi(CI),
        workflows: { "ci.yml": `${on}jobs: {}\n` },
      });
      assert.equal(check("ci-workflow").status, "pass", `${on}${text(check("ci-workflow"))}`);
    }
  });

  it("warns that CI waits for an approval with neither the App nor ci_workflow, naming the App", () => {
    const { check } = doctor();
    const r = check("ci-workflow");
    assert.equal(r.status, "warn", text(r));
    assert.match(r.summary, /manual approval/);
    assert.match(text(r), /"Approve workflows to run"/);
    assert.match(text(r), /Fix: set up your own GitHub App \(recommended/);
    assert.match(text(r), /agent\.yml:implement/);
    assert.match(text(r), /agent\.yml:review-response/);
  });

  for (const [what, line, workflows, pattern] of [
    ["a file that is not there", "ci_workflow: .github/workflows/none.yml", CI_FILE, /no such/],
    ["a path outside .github/workflows", "ci_workflow: ci.yml", CI_FILE, /directly under/],
    [
      "a workflow with no pull_request trigger",
      CI,
      { "ci.yml": "on:\n  push:\n  pull_request_target:\njobs: {}\n" },
      /no pull_request trigger/,
    ],
  ]) {
    it(`fails on ${what}`, () => {
      const { check } = doctor({ callers: withCi(line), workflows });
      const r = check("ci-workflow");
      assert.equal(r.status, "fail", text(r));
      assert.match(text(r), pattern);
    });
  }

  it("skips an expression it cannot read", () => {
    const { check } = doctor({ callers: withCi("ci_workflow: ${{ vars.CI }}") });
    assert.equal(check("ci-workflow").status, "skip");
  });

  it("skips a job passing the App when doctor cannot tell whether it is set", () => {
    for (const line of [[], [CI.replace("ci.yml", "none.yml")]]) {
      const callers = {
        "agent.yml": caller({ inputs: [APP_ID, ...line], secrets: [APP_KEY] }),
      };
      const { check } = doctor({ hiddenOrganization: true, callers });
      const r = check("ci-workflow");
      assert.equal(r.status, "skip", text(r));
      assert.match(text(r), /whether your GitHub App is set/);
    }
  });

  it("skips an implement job whose with: it cannot read, never passing it", () => {
    const callers = {
      "agent.yml": caller({ jobs: ["implement"] }).replace(
        /    with:\n(?: {6}.*\n)+/,
        "    with: *shared\n",
      ),
    };
    const { check } = doctor({ callers });
    assert.equal(check("ci-workflow").status, "skip", text(check("ci-workflow")));
    assert.match(text(check("ci-workflow")), /not checked/);
    const { check: unlisted } = doctor({ ...APP, callers });
    assert.notEqual(unlisted("github-app").status, "warn", text(unlisted("github-app")));
  });

  it("is not read where the job passes the App", () => {
    const { check } = doctor({ ...APP, ...{ callers: WIRED } });
    const r = check("ci-workflow");
    assert.equal(r.status, "pass", text(r));
    assert.match(text(r), /ignored/);
  });

  it("accepts the paths the release step accepts", () => {
    for (const path of [
      ".github/workflows/ci.yml",
      ".github/workflows/_a.b.yaml",
      ".github/workflows/.hidden.yml",
      ".github/workflows/a/b.yml",
      "ci.yml",
    ]) {
      let released = true;
      try {
        workflowPath(path);
      } catch {
        released = false;
      }
      assert.equal(WORKFLOW_PATH.test(path), released, path);
    }
  });

  it("asks nothing of a tag without the input", () => {
    const { check } = doctor({
      callers: { "agent.yml": caller({ jobs: ["implement"], tag: OLD_TAG }) },
    });
    assert.equal(check("ci-workflow").status, "pass", text(check("ci-workflow")));
  });

  it("passes with no job that pushes", () => {
    const { check } = doctor({ callers: { "agent.yml": caller({ jobs: ["plan"] }) } });
    assert.equal(check("ci-workflow").status, "pass");
  });
});

describe("claude-app-unused", () => {
  const claude = { slug: "claude", id: 1, selection: "all" };

  it("notes a Claude GitHub App still installed as one to remove, never warning", () => {
    const r = doctor({ installations: [claude] }).check("claude-app-unused");
    assert.equal(r.status, "pass", text(r));
    assert.match(r.summary, /no Stage uses it: you can remove it/);
    assert.match(text(r), /organizations\/acme\/settings\/installations/);
  });

  it("adds no row where it is not installed, cannot be seen, or the list cannot be read", () => {
    for (const opts of [
      {},
      { installations: [claude], organization: false },
      { installations: [claude], hiddenInstallations: true },
    ]) {
      assert.equal(doctor(opts).find("claude-app-unused"), undefined, JSON.stringify(opts));
    }
  });

  it("is not a local-only check that CI mode lists as skipped", () => {
    assert.ok(!LOCAL_ONLY_CHECKS.some(([id]) => id === "claude-app" || id === "claude-app-unused"));
  });
});

describe("a Factory build and ci_workflow", () => {
  const build = (edit = (yaml) => yaml) => ({
    "factory-build.yml": edit(
      caller({ jobs: ["implement"], inputs: ["factory: true", APP_ID], secrets: [APP_KEY] }),
    ),
  });

  it("has ci-workflow ask it for nothing", () => {
    const r = doctor({ ...APP, callers: build() }).check("ci-workflow");
    assert.equal(r.status, "pass", text(r));
    assert.match(text(r), /factory-build\.yml:implement: a Factory build does not use ci_workflow/);
  });

  it("has ci-workflow ask it for no ci_workflow on either harness, set or not", () => {
    for (const harness of ["claude-code", "codex"]) {
      for (const line of [[], ["ci_workflow: .github/workflows/none.yml"]]) {
        const callers = {
          "factory-build.yml": caller({ jobs: ["implement"], inputs: ["factory: true", ...line] }),
        };
        const variables = { AGENT_KIT_HARNESS: harness };
        const r = doctor({ variables, callers }).check("ci-workflow");
        assert.equal(r.status, "pass", text(r));
        assert.match(
          text(r),
          /factory-build\.yml:implement: a Factory build does not use ci_workflow/,
        );
        assert.doesNotMatch(text(r), /approve|no such file/);
      }
    }
  });
});

describe("github-app and a key in the factory-publish environment (#726)", () => {
  const KEY = "AGENT_KIT_APP_PRIVATE_KEY";
  const BUILD = {
    "factory-build.yml": caller({
      jobs: ["implement"],
      inputs: ["factory: true", APP_ID],
      secrets: [APP_KEY],
    }),
  };
  const factory = (opts = {}) =>
    doctor({
      variables: APP.variables,
      installations: APP.installations,
      environment: { secrets: [KEY] },
      callers: BUILD,
      ...opts,
    });
  const REPO_COPY = /gh secret set|repository secret instead/;

  it("counts it as set, agreeing with factory-environment", () => {
    const { check, report } = factory();
    const r = check("github-app");
    assert.equal(r.status, "pass", text(r));
    assert.match(r.summary, /each pushing Caller job passes them/);
    assert.match(text(r), /factory-publish environment secret/);
    assert.equal(check("github-app-installed").status, "pass");
    assert.notEqual(check("factory-environment").status, "fail");
    assert.doesNotMatch(formatReport(report), /gh secret set AGENT_KIT_APP_PRIVATE_KEY/);
  });

  it("fails on a key in neither place, and the fix is factory setup", () => {
    for (const [environment, pattern] of [
      [{ secrets: [] }, /the factory-publish environment does not hold it/],
      [{ status: 404 }, /there is no factory-publish environment/],
    ]) {
      const { check } = factory({ environment });
      const r = check("github-app");
      assert.equal(r.status, "fail", text(r));
      assert.match(r.summary, new RegExp(`${KEY} is not`));
      assert.match(text(r), pattern);
      assert.deepEqual(r.fix, ["agent-kit factory setup"]);
      assert.equal(check("factory-environment").status, "fail");
    }
  });

  it("passes on a repository secret as before, whatever the environment read gives", () => {
    const r = factory({ secrets: [KEY], environment: { status: 403 } }).check("github-app");
    assert.equal(r.status, "pass", text(r));
    assert.doesNotMatch(text(r), /factory-publish/);
  });

  it("skips on an environment it cannot read, never calling the key missing", () => {
    for (const environment of [{ status: 403 }, { secretsStatus: 403 }, { secretsStatus: 404 }]) {
      const { check } = factory({ environment });
      for (const id of ["github-app", "factory-environment"]) {
        const r = check(id);
        assert.equal(r.status, "skip", text(r));
        assert.match(r.summary, /factory-publish environment could not be read/);
        assert.deepEqual(r.fix, []);
      }
    }
  });

  const OUTSIDE = {
    ...BUILD,
    "agent.yml": caller({ jobs: ["review-response"], inputs: [APP_ID], secrets: [APP_KEY] }),
  };

  it("warns on a job outside the Factory that passes the key, which it cannot read", () => {
    const r = factory({ callers: OUTSIDE }).check("github-app");
    assert.equal(r.status, "warn", text(r));
    assert.match(text(r), /agent\.yml:review-response.*environment secret/);
    assert.doesNotMatch(text(r), /factory-build\.yml/);
    assert.deepEqual(r.fix, []);
    assert.doesNotMatch(text(r), REPO_COPY);
  });

  it("asks nothing of a job outside the Factory that cannot use the key", () => {
    // Neither input, as the warning advises, or the key alone, which resolves empty there.
    for (const secrets of [[], [APP_KEY]]) {
      const callers = {
        ...BUILD,
        "agent.yml": caller({ jobs: ["review-response"], secrets }),
      };
      const r = factory({ callers }).check("github-app");
      assert.equal(r.status, "pass", text(r));
      assert.match(text(r), /agent\.yml:review-response.*pushes with the job token/);
    }
  });

  it("words a job outside the Factory that passes app_id alone as one that cannot read the key", () => {
    const callers = {
      ...BUILD,
      "agent.yml": caller({ jobs: ["review-response"], inputs: [APP_ID] }),
    };
    const r = factory({ callers }).check("github-app");
    assert.equal(r.status, "warn", text(r));
    assert.match(
      text(r),
      /agent\.yml:review-response.*reads no factory-publish environment secret/,
    );
    assert.match(text(r), /Without app_id and app_private_key.*job token/);
    assert.doesNotMatch(text(r), /not the app_private_key secret/);
  });

  it("claims no failure there when the organization's secrets could not be read", () => {
    const r = factory({ callers: OUTSIDE, hiddenOrganization: true }).check("github-app");
    assert.equal(r.status, "skip", text(r));
    assert.match(text(r), /Organization secrets could not be read/);
  });

  it("fails on the environment key without the variable", () => {
    const r = factory({ variables: {} }).check("github-app");
    assert.equal(r.status, "fail", text(r));
    assert.match(r.summary, /AGENT_KIT_APP_ID is not/);
    assert.deepEqual(r.fix, ["gh variable set AGENT_KIT_APP_ID --repo acme/app"]);
  });

  it("reads no environment on a checkout with no Factory", () => {
    const r = doctor({
      variables: APP.variables,
      environment: { secrets: [KEY] },
      callers: WIRED,
    }).check("github-app");
    assert.equal(r.status, "fail", text(r));
    assert.doesNotMatch(text(r), /factory-publish|factory setup/);
    assert.ok(r.fix.includes(`gh secret set ${KEY} --repo acme/app`));
  });
});

describe("the agent:resolve-conflicts flow's job pushes with the App (#824)", () => {
  it("fails when it passes app_id and not the key", () => {
    const r = doctor({
      callers: { "resolve.yml": caller({ jobs: ["resolve-conflicts"], inputs: [APP_ID] }) },
      variables: { AGENT_KIT_APP_ID: "Iv1.x" },
      secrets: ["AGENT_KIT_APP_PRIVATE_KEY"],
    }).check("github-app");
    assert.equal(r.status, "fail", JSON.stringify(r));
    assert.match(
      r.details.join("\n"),
      /resolve-conflicts: passes app_id and not the app_private_key/,
    );
  });
});

describe("a resolve Caller with no GitHub App fails (#869)", () => {
  const resolve = (extra = {}) => ({
    callers: { "resolve.yml": caller({ jobs: ["resolve-conflicts"], ...extra }) },
  });

  it("fails with neither half set, saying what fails and how to set both", () => {
    const r = doctor(resolve()).check("github-app");
    assert.equal(r.status, "fail", text(r));
    assert.match(text(r), /required for the resolve flow/);
    assert.match(text(r), /resolve\.yml:resolve-conflicts/);
    assert.match(text(r), /GitHub App setup check/);
    assert.match(text(r), /nothing is pushed/);
    assert.ok(r.fix.some((cmd) => /gh variable set AGENT_KIT_APP_ID --repo /.test(cmd)));
    assert.ok(r.fix.some((cmd) => /gh secret set AGENT_KIT_APP_PRIVATE_KEY --repo /.test(cmd)));
  });

  it("still passes with no resolve job, and keeps the old summary", () => {
    const r = doctor().check("github-app");
    assert.equal(r.status, "pass");
    assert.match(r.summary, /No GitHub App of your own is set/);
  });

  it("leaves a Factory resolve job to factory-client-id", () => {
    const factory = [
      "on:",
      "  workflow_dispatch:",
      "jobs:",
      "  resolve:",
      `    uses: ${KIT}/.github/workflows/factory-resolve-reusable.yml@${TAG}`,
      "",
    ].join("\n");
    const r = doctor({ callers: { "factory-resolve.yml": factory } }).check("github-app");
    assert.equal(r.status, "pass", text(r));
  });

  it("fails a resolve job that passes factory: true, a workflow with no such input", () => {
    const r = doctor(resolve({ inputs: ["factory: true"] })).check("github-app");
    assert.equal(r.status, "fail", text(r));
  });
});

describe("a resolve Caller written by init (#868)", () => {
  const written = renderCaller("resolve", readRepo(FLOWS.resolve.example), {
    actors: ["alice"],
    tag: TAG,
    defaultBranch: "main",
    verify: "make test",
    preset: null,
    threatPackDir: ".security",
  });
  const settings = { ...APP, labels: ["agent:resolve-conflicts"] };

  it("passes the Stage, App and label checks with both App halves set", () => {
    const { report, check } = doctor({
      ...settings,
      callers: { "agent-resolve-conflicts.yml": written },
    });
    for (const id of ["stage-harness", "stage-credential", "github-app", "trigger-labels"]) {
      assert.equal(check(id).status, "pass", `${id}\n${formatReport(report)}`);
    }
    assert.equal(check("github-app-installed").status, "pass");
    assert.match(text(check("stage-harness")), /resolve/);
  });

  it("fails the App check when the key is not set, and the label check without the label", () => {
    const callers = { "agent-resolve-conflicts.yml": written };
    const half = doctor({ ...settings, secrets: ["CLAUDE_CODE_OAUTH_TOKEN"], callers });
    assert.equal(half.check("github-app").status, "fail", text(half.check("github-app")));
    const unlabelled = doctor({ ...settings, labels: [], callers });
    assert.equal(unlabelled.check("trigger-labels").status, "fail");
  });
});
