// Contract for `agent-kit doctor` and the Consumer's optional GitHub App (ADR
// 0026): the variable and the secret both set and passed, the App installed,
// the rulesets closed to any GitHub App; without it, a `ci_workflow` that can
// start CI; and the Claude App asked for only while a Stage runs on
// claude-code-action. git runs for real against a local fixture repository (no
// network); gh is always a fake, so no test reaches GitHub.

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

// A tag released before v1.0.0-beta.20 (#843): each agent Stage had a
// claude-code-action step, and only the implement Stage's took the Claude GitHub
// App's token.
const withActionStep = (file, text) => {
  if (!file.startsWith("agent-")) return text;
  const input = file.startsWith("agent-implement") ? "prompt: x" : "github_token: x";
  const job = ["  action:", "    runs-on: ubuntu-latest", "    steps:"];
  job.push("      - uses: anthropics/claude-code-action@v1", "        with:", `          ${input}`);
  return `${text.trimEnd()}\n\n${job.join("\n")}\n`;
};

// The first tag with no claude-code-action step.
const NO_ACTION_TAG = "v1.0.0-beta.20";

let tmp;
let kitUrl;
let consumers = 0;
const openTag = (opts) => openKitTag({ ...opts, remoteUrl: kitUrl });

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-doctor-app-"));
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  const workflows = (edit, tagged = withActionStep) =>
    Object.fromEntries(
      REUSABLES.map((f) => [
        `.github/workflows/${f}`,
        edit(tagged(f, readRepo(".github/workflows", f))),
      ]),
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
  writeTree(
    kit,
    workflows(
      (text) => text,
      (_, text) => text,
    ),
  );
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "no action");
  git(kit, "tag", "-a", NO_ACTION_TAG, "-m", NO_ACTION_TAG);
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
  rulesets = [],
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
    if (endpoint === "repos/acme/app/labels") return ok("");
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

/** The same repository with its Stages on the Launcher, so implement pushes with the App. */
const onCodex = (opts) => ({
  ...opts,
  variables: { ...opts.variables, AGENT_KIT_HARNESS: "codex" },
});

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

  it("passes with no App, and asks about no installation", () => {
    const { check, find } = doctor();
    assert.equal(check("github-app").status, "pass");
    assert.match(check("github-app").summary, /optional/i);
    assert.equal(find("github-app-installed"), undefined);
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
    const { check } = doctor(onCodex(APP));
    const r = check("github-app");
    assert.equal(r.status, "warn", text(r));
    assert.match(text(r), /agent\.yml:implement.*app_id/);
    assert.match(text(r), /agent\.yml:review-response/);
  });

  it("fails when a job passes one half, so its runs would fail", () => {
    for (const half of [{ inputs: [APP_ID] }, { secrets: [APP_KEY] }]) {
      const { check } = doctor({ ...APP, callers: { "agent.yml": caller(half) } });
      assert.equal(check("github-app").status, "fail", text(check("github-app")));
    }
  });

  it("warns when the pinned tag's workflows take no App", () => {
    const callers = { "agent.yml": caller({ tag: OLD_TAG }) };
    const { check } = doctor(onCodex({ ...APP, callers }));
    const r = check("github-app");
    assert.equal(r.status, "warn", text(r));
    assert.match(text(r), new RegExp(`${OLD_TAG}.*takes no GitHub App`));
  });

  it("asks no App of an implement job on claude-code-action", () => {
    const callers = {
      "implement.yml": caller({ jobs: ["implement"] }),
      "respond.yml": caller({ jobs: ["review-response"], inputs: [APP_ID], secrets: [APP_KEY] }),
    };
    const r = doctor({ ...APP, callers }).check("github-app");
    assert.equal(r.status, "pass", text(r));
    assert.match(text(r), /implement\.yml:implement.*claude-code-action.*not used/);
  });

  it("says nothing uses the App when only claude-code-action implementers push", () => {
    const callers = { "agent.yml": caller({ jobs: ["implement"] }) };
    const r = doctor({ ...APP, callers }).check("github-app");
    assert.equal(r.status, "pass", text(r));
    assert.match(r.summary, /no Caller job uses them/);
  });

  it("is documented in docs/adopt.md under the titles it prints", () => {
    const adopt = readFileSync(new URL("../docs/adopt.md", import.meta.url), "utf8");
    const rows = adopt.split(/\n/).map((line) => line.split("|")[1]?.trim());
    const { report } = doctor({ ...APP, callers: WIRED });
    for (const id of ["github-app", "github-app-installed", "ci-workflow"]) {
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
  const codex = { variables: { AGENT_KIT_HARNESS: "codex" } };

  it("passes when both Callers name a workflow with a pull_request trigger", () => {
    for (const on of [
      "on:\n  pull_request:\n",
      "on: [push, pull_request]\n",
      "on: pull_request\n",
      "on:\n  - pull_request\n",
    ]) {
      const { check } = doctor({
        ...codex,
        callers: withCi(CI),
        workflows: { "ci.yml": `${on}jobs: {}\n` },
      });
      assert.equal(check("ci-workflow").status, "pass", `${on}${text(check("ci-workflow"))}`);
    }
  });

  it("warns that CI needs a manual approval when ci_workflow is empty", () => {
    const { check } = doctor(codex);
    const r = check("ci-workflow");
    assert.equal(r.status, "warn", text(r));
    assert.match(r.summary, /manual approval/);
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
      const { check } = doctor({ ...codex, callers: withCi(line), workflows });
      const r = check("ci-workflow");
      assert.equal(r.status, "fail", text(r));
      assert.match(text(r), pattern);
    });
  }

  it("skips an expression it cannot read", () => {
    const { check } = doctor({ ...codex, callers: withCi("ci_workflow: ${{ vars.CI }}") });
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

  it("skips an implement job whose harness it cannot read, never passing it", () => {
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

  it("asks nothing of an implement job on claude-code-action", () => {
    const { check } = doctor({ callers: { "agent.yml": caller({ jobs: ["implement"] }) } });
    const r = check("ci-workflow");
    assert.equal(r.status, "pass", text(r));
    assert.match(text(r), /Claude/);
  });

  it("is not read where the job passes the App", () => {
    const { check } = doctor({ ...APP, ...{ callers: WIRED } });
    const r = check("ci-workflow");
    assert.equal(r.status, "pass", text(r));
    assert.match(text(r), /ignored/);
  });

  it("names the Claude App, not yours, for an implement job on claude-code-action", () => {
    const callers = {
      "agent.yml": caller({ jobs: ["implement"], inputs: [APP_ID], secrets: [APP_KEY] }),
    };
    const r = doctor({ ...APP, callers }).check("ci-workflow");
    assert.match(text(r), /pushes as the Claude GitHub App/);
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
      ...codex,
      callers: { "agent.yml": caller({ jobs: ["implement"], tag: OLD_TAG }) },
    });
    assert.equal(check("ci-workflow").status, "pass", text(check("ci-workflow")));
  });

  it("passes with no job that pushes", () => {
    const { check } = doctor({ callers: { "agent.yml": caller({ jobs: ["plan"] }) } });
    assert.equal(check("ci-workflow").status, "pass");
  });
});

describe("claude-app", () => {
  const claude = { slug: "claude", id: 1, selection: "all" };

  it("runs while a Stage runs on claude-code-action", () => {
    assert.equal(doctor({ installations: [claude] }).check("claude-app").status, "pass");
    assert.equal(doctor({}).check("claude-app").status, "fail");
  });

  it("is not needed once every Stage is on another harness", () => {
    const r = doctor({ variables: { AGENT_KIT_HARNESS: "codex" } }).check("claude-app");
    assert.equal(r.status, "skip", text(r));
    assert.match(r.summary, /No Stage runs on claude-code-action/);
  });

  it("runs when a Stage's harness cannot be read", () => {
    const callers = {
      "agent.yml": caller({ jobs: ["implement"] }).replace(
        /harness: .*/,
        "harness: ${{ inputs.harness }}",
      ),
    };
    assert.equal(doctor({ callers }).check("claude-app").status, "fail");
  });
});

describe("claude-app: only a Stage that takes the Claude App's token needs it", () => {
  const claude = { slug: "claude", id: 1, selection: "all" };
  const JOB_TOKEN_JOBS = ["plan", "review", "review-response"];

  it("is not needed while every Stage on claude-code-action is given the job token", () => {
    const callers = { "agent.yml": caller({ jobs: JOB_TOKEN_JOBS }) };
    const r = doctor({ callers }).check("claude-app");
    assert.equal(r.status, "skip", text(r));
    assert.match(r.summary, /No Stage runs on claude-code-action/);
  });

  it("is needed once the implement Stage is among them", () => {
    const callers = { "agent.yml": caller({ jobs: [...JOB_TOKEN_JOBS, "implement"] }) };
    assert.equal(doctor({ callers }).check("claude-app").status, "fail");
    assert.equal(doctor({ callers, installations: [claude] }).check("claude-app").status, "pass");
  });

  it("is needed where the harness of a job that takes it cannot be read", () => {
    const callers = {
      "agent.yml": caller({ jobs: ["implement"] }).replace(
        /harness: .*/,
        "harness: ${{ inputs.harness }}",
      ),
    };
    assert.equal(doctor({ callers }).check("claude-app").status, "fail");
  });
});

describe("a tag whose agent Stages have no claude-code-action step (#843)", () => {
  const callers = {
    "agent.yml": caller({
      jobs: ["plan", "implement", "review", "review-response"],
      tag: NO_ACTION_TAG,
    }),
  };

  it("asks claude-code Callers for no Claude GitHub App", () => {
    const r = doctor({ callers }).check("claude-app");
    assert.equal(r.status, "skip", text(r));
    assert.match(r.summary, /No Stage runs on claude-code-action/);
  });

  it("reads no job of theirs as one on claude-code-action", () => {
    const { check } = doctor({ ...APP, callers });
    assert.doesNotMatch(text(check("github-app")), /claude-code-action/);
    assert.doesNotMatch(text(check("ci-workflow")), /claude-code-action/);
  });
});

describe("a Factory build on claude-code runs on the Launcher, not claude-code-action (#746)", () => {
  const build = (edit = (yaml) => yaml) => ({
    "factory-build.yml": edit(
      caller({ jobs: ["implement"], inputs: ["factory: true", APP_ID], secrets: [APP_KEY] }),
    ),
  });

  it("asks for no Claude App", () => {
    const r = doctor({ callers: build() }).check("claude-app");
    assert.equal(r.status, "skip", text(r));
    assert.match(r.summary, /No Stage runs on claude-code-action/);
  });

  it("asks for none where its harness cannot be read, as it runs the Launcher on any", () => {
    const callers = build((yaml) => yaml.replace(/harness: .*/, "harness: ${{ inputs.harness }}"));
    const r = doctor({ callers }).check("claude-app");
    assert.equal(r.status, "skip", text(r));
  });

  it("has ci-workflow never read it as a push by the Claude App", () => {
    const r = doctor({ ...APP, callers: build() }).check("ci-workflow");
    assert.equal(r.status, "pass", text(r));
    assert.match(text(r), /factory-build\.yml:implement: a Factory build does not use ci_workflow/);
    assert.doesNotMatch(text(r), /Claude|claude-code-action/);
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
    // The Factory's build is on the Launcher, though its harness is claude-code.
    assert.match(r.summary, /each pushing Caller job passes them/);
    assert.doesNotMatch(text(r), /claude-code-action/);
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
