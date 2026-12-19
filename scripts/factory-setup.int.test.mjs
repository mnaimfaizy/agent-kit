// Contract for `agent-kit factory setup` (ADR 0043, #519). It runs against a
// fake `gh`: a small in-memory GitHub that records every call. No test reaches
// the real repository or the network. It covers each write and its
// confirmation, rerun idempotence, the refusals (CI, no terminal, no admin),
// the private-Free fallback, the Orchestrate engine, and that the Kill switch
// is never touched, only printed last.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, before, describe, it } from "node:test";
import { main } from "../cli/src/cli.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { buildRuleset, RULESET_PATH } from "../cli/src/factory/init/blueprint.mjs";
import { buildManifest, runManifestFlow } from "../cli/src/factory/setup/app.mjs";
import {
  PAT_PERMISSIONS,
  nameList,
  patPermissionsSummary,
  runFactorySetup,
} from "../cli/src/factory/setup/command.mjs";
import { CREDENTIAL_VARS } from "../cli/src/deep-scan/credential.mjs";
import {
  RECORDS_SINK_VAR,
  RECORDS_TOKEN_VAR,
  S3_KEY_ID_VAR,
  S3_SECRET_VAR,
  TOKEN_VAR,
} from "../cli/src/factory/run/secrets.mjs";
import { SINK_DOCS } from "../cli/src/factory/setup/sink.mjs";
import { secretPrompt } from "../cli/src/factory/setup/secret-prompt.mjs";
import { SETUP_LABELS } from "../cli/src/factory/setup/labels.mjs";

const PEM = "-----BEGIN RSA PRIVATE KEY-----\nSECRETKEYBYTES\n-----END RSA PRIVATE KEY-----\n";
const KILL = "AGENT_KIT_FACTORY_ENABLED";
const WIZARD_FILE = "scripts/factory-live-run-wizard.sh";

/** A fake GitHub behind `gh`. `calls` holds every call as `{ args, stdin }`. */
function fakeGitHub({
  admin = true,
  private: isPrivate = false,
  free = false,
  org = false,
  sinks = {},
  // The login cannot list the repository's Actions secrets (only an admin can).
  secretsUnlistable = false,
  // The factory config on the default branch: null is no file, else the text GitHub serves.
  config = null,
} = {}) {
  const state = {
    labels: new Set(["bug"]),
    issues: [],
    pinned: [],
    locked: new Set(),
    lockRefused: false,
    variables: new Map(),
    secrets: new Map(), // "repo" or "env:<name>" -> Map
    environments: new Set(),
    policyRefusal: null, // stderr of a refused deployment-branch-policy POST
    policies: [], // the environment's deployment branches; null: they cannot be read
    rulesets: [],
    botId: "98765",
    // Repositories other than acme/app: `{ "acme/records": { private: true } }`, or `{ error: "..." }`.
    sinks,
    orgVariables: new Set(),
    orgSecrets: new Set(),
    orgUnreadable: false,
    // The Threat pack on the default branch (#804): the paths `GET contents` finds; null: it cannot be read.
    pack: new Set(["security/threat-model.md", "security/findings-ledger.md"]),
  };
  const calls = [];
  const secretMap = (key) => {
    if (!state.secrets.has(key)) state.secrets.set(key, new Map());
    return state.secrets.get(key);
  };
  const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
  const fail = (stderr) => ({ status: 1, stdout: "", stderr });
  const opt = (args, flag) => args[args.indexOf(flag) + 1];
  function gh(args, stdin) {
    calls.push({ args, stdin });
    const [a, b] = args;
    if (a === "repo" && b === "view" && args[2] !== "--json") {
      const sink = state.sinks[args[2]];
      if (sink?.error) return fail(sink.error);
      if (!sink)
        return fail("GraphQL: Could not resolve to a Repository with the name 'x'. (repository)");
      return ok(JSON.stringify({ nameWithOwner: args[2], isPrivate: sink.private }));
    }
    if (a === "repo" && b === "view") {
      return ok(
        JSON.stringify({
          nameWithOwner: "acme/app",
          viewerPermission: admin ? "ADMIN" : "WRITE",
          isPrivate: isPrivate,
          isInOrganization: org,
          defaultBranchRef: { name: "trunk" },
          url: "https://github.com/acme/app",
        }),
      );
    }
    if (
      a === "api" &&
      /organization-(variables|secrets)$/.test(args.find((x) => /^repos\//.test(x)) ?? "")
    ) {
      if (state.orgUnreadable) return fail("gh: Resource not accessible (HTTP 403)");
      const kind = /secrets$/.test(args.find((x) => /^repos\//.test(x)));
      return ok(`${[...(kind ? state.orgSecrets : state.orgVariables)].join("\n")}\n`);
    }
    if (
      a === "api" &&
      args.some((x) => /contents\/\.github\/factory\/config\.json\?ref=trunk$/.test(x))
    ) {
      return config === null
        ? fail("gh: Not Found (HTTP 404)")
        : ok(`${Buffer.from(config).toString("base64")}\n`);
    }
    if (a === "label" && b === "list")
      return ok(JSON.stringify([...state.labels].map((name) => ({ name }))));
    if (a === "label" && b === "create") {
      if (state.labels.has(args[2])) return fail("already exists");
      state.labels.add(args[2]);
      return ok();
    }
    if (a === "issue" && b === "list") return ok(JSON.stringify(state.issues));
    if (a === "issue" && b === "create") {
      const number = state.issues.length + 1;
      state.issues.push({ number, title: opt(args, "--title"), body: opt(args, "--body") });
      return ok(`https://github.com/acme/app/issues/${number}\n`);
    }
    if (a === "issue" && b === "pin") {
      const n = Number(args[2]);
      if (state.pinned.includes(n)) return fail("issue is already pinned");
      state.pinned.push(n);
      return ok();
    }
    if (a === "api" && b === "graphql") {
      return ok(
        JSON.stringify({
          data: {
            repository: {
              pinnedIssues: { nodes: state.pinned.map((number) => ({ issue: { number } })) },
            },
          },
        }),
      );
    }
    if (a === "variable" && b === "list") {
      return ok(JSON.stringify([...state.variables.keys()].map((name) => ({ name }))));
    }
    if (a === "variable" && b === "set") {
      if (state.refuse?.has(args[2])) return fail("gh: Resource not accessible (HTTP 403)");
      state.variables.set(args[2], opt(args, "--body"));
      return ok();
    }
    if (a === "secret" && b === "list") {
      const env = args.includes("--env") ? `env:${opt(args, "--env")}` : "repo";
      return ok(JSON.stringify([...secretMap(env).keys()].map((name) => ({ name }))));
    }
    if (a === "secret" && b === "set") {
      const env = args.includes("--env") ? `env:${opt(args, "--env")}` : "repo";
      secretMap(env).set(args[2], stdin);
      return ok();
    }
    if (a === "api" && /^users\//.test(b ?? "")) {
      // GET /users/<slug>[bot]: the App's bot, public. `state.botId` null means GitHub has none.
      return b === "users/app-factory%5Bbot%5D" && state.botId
        ? ok(`${state.botId}\n`)
        : fail("gh: Not Found (HTTP 404)");
    }
    if (a === "api") {
      const method = args.includes("--method") ? opt(args, "--method") : "GET";
      const issue = /^repos\/acme\/app\/issues\/(\d+)(\/lock)?$/.exec(
        args[1] === "--method" ? args[3] : args[1],
      );
      if (issue && method === "GET" && !issue[2])
        return ok(`${state.locked.has(Number(issue[1]))}\n`);
      if (issue && method === "PUT" && issue[2]) {
        if (state.lockRefused) return fail("gh: Must have admin rights to Repository. (HTTP 403)");
        state.locked.add(Number(issue[1]));
        return ok();
      }
      const path = args.find((x, i) => i > 0 && /^(repos|app-manifests)\//.test(x));
      const contents = /^repos\/acme\/app\/contents\/([^?]+)\?ref=trunk$/.exec(path ?? "");
      if (method === "GET" && contents) {
        if (state.pack === null) return fail("gh: Resource not accessible (HTTP 403)");
        return state.pack.has(contents[1])
          ? ok(JSON.stringify({ type: "file", path: contents[1] }))
          : fail("gh: Not Found (HTTP 404)");
      }
      const listed = /^repos\/acme\/app\/actions\/(secrets|variables)$/.exec(path ?? "");
      if (method === "GET" && listed) {
        // What doctor reads: the names (and, for variables, their values) as jq prints them.
        if (listed[1] === "secrets") {
          return secretsUnlistable
            ? fail("gh: Resource not accessible by personal access token (HTTP 403)")
            : ok(`${[...secretMap("repo").keys()].join("\n")}\n`);
        }
        return ok(`${[...state.variables].map(([n, v]) => JSON.stringify([n, v])).join("\n")}\n`);
      }
      const env = /environments\/([^/]+)$/.exec(path ?? "")?.[1];
      if (method === "GET" && env) {
        if (args.includes(".deployment_branch_policy.custom_branch_policies")) return ok("true\n");
        return state.environments.has(env) ? ok(env) : fail("gh: Not Found (HTTP 404)");
      }
      if (method === "PUT" && env) {
        if (isPrivate && free)
          return fail("gh: Upgrade to GitHub Pro or make this repository public (HTTP 403)");
        state.environments.add(env);
        return ok("{}");
      }
      if (method === "POST" && /deployment-branch-policies$/.test(path)) {
        if (state.policyRefusal) return fail(state.policyRefusal);
        state.policies?.push("trunk");
        return ok("{}");
      }
      if (method === "GET" && /deployment-branch-policies$/.test(path)) {
        return state.policies
          ? ok(state.policies.join("\n"))
          : fail("gh: Resource not accessible (HTTP 403)");
      }
      if (method === "GET" && path.endsWith("/rulesets")) return ok(JSON.stringify(state.rulesets));
      if (method === "POST" && path.endsWith("/rulesets")) {
        state.rulesets.push(JSON.parse(readFileSync(opt(args, "--input"), "utf8")));
        return ok("{}");
      }
      if (method === "POST" && /conversions$/.test(path)) {
        return ok(JSON.stringify({ id: 7, slug: "app-factory", client_id: "Iv1.abc", pem: PEM }));
      }
    }
    return fail(`fake gh: unhandled ${args.join(" ")}`);
  }
  const runner = (cmd, args, opts) => (cmd === "gh" ? gh(args) : systemRunner(cmd, args, opts));
  runner.start = async (cmd, args, opts) => {
    const r = gh(args, opts?.stdin);
    return { ...r, stdout: Buffer.from(r.stdout), aborted: false, signal: null };
  };
  const writes = () =>
    calls.filter(({ args }) => {
      const [a, b] = args;
      if (a === "api") return args.includes("--method") && opt(args, "--method") !== "GET";
      return (
        (a === "label" && b === "create") ||
        (a === "issue" && (b === "create" || b === "pin")) ||
        (a === "variable" && b === "set") ||
        (a === "secret" && b === "set")
      );
    });
  return { state, calls, runner, writes };
}

let tmp;
let consumer;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-factory-setup-"));
  consumer = join(tmp, "app");
  mkdirSync(join(consumer, ".github/factory"), { recursive: true });
  systemRunner("git", ["-C", consumer, "init", "-q"]);
  writeFileSync(
    join(consumer, RULESET_PATH),
    `${JSON.stringify(buildRuleset({ ciChecks: ["test"] }), null, 2)}\n`,
  );
});
after(() => rmSync(tmp, { recursive: true, force: true }));

async function setup(fake, { args = [], answers = "y", env = {}, terminal = true, appFlow } = {}) {
  const out = [];
  const questions = [];
  const prompt = terminal
    ? async (q) => {
        questions.push(q);
        return typeof answers === "function" ? answers(q) : answers;
      }
    : null;
  const code = await main(["factory", "setup", ...args], {
    cwd: consumer,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    runner: fake.runner,
    env,
    prompt,
    appFlow:
      appFlow ??
      (async ({ announce }) => {
        announce("http://127.0.0.1:1/");
        return { code: "abcdef1234567890" };
      }),
  });
  return { code, text: out.join("\n"), questions };
}

describe("factory setup refusals", () => {
  it("refuses in CI before it reads or writes anything", async () => {
    for (const env of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }]) {
      const fake = fakeGitHub();
      const r = await setup(fake, { env });
      assert.equal(r.code, 2);
      assert.match(r.text, /refusing to run in CI/);
      assert.equal(fake.calls.length, 0);
    }
  });

  it("refuses with no terminal", async () => {
    const fake = fakeGitHub();
    const r = await setup(fake, { terminal: false });
    assert.equal(r.code, 2);
    assert.match(r.text, /no terminal to confirm on/);
    assert.equal(fake.calls.length, 0);
  });

  it("refuses a login that is not an admin, and writes nothing", async () => {
    const fake = fakeGitHub({ admin: false });
    const r = await setup(fake);
    assert.equal(r.code, 1);
    assert.match(r.text, /not an admin on acme\/app/);
    assert.equal(fake.writes().length, 0);
  });

  it("refuses an unknown engine and --dry-run", async () => {
    const fake = fakeGitHub();
    assert.equal((await setup(fake, { args: ["--engine", "cloud"] })).code, 2);
    assert.equal((await setup(fake, { args: ["--dry-run"] })).code, 2);
    assert.equal(fake.calls.length, 0);
  });
});

describe("factory setup and the repair state's label (dr15)", () => {
  const created = (fake) =>
    fake.calls
      .filter(({ args }) => args[0] === "label" && args[1] === "create")
      .map(({ args }) => args[2]);

  it("creates factory:repairing-ci only when the config on the default branch turns repairs on", async () => {
    for (const config of [
      null,
      "not json",
      "[]",
      JSON.stringify({ ci_repair: { enabled: false } }),
      JSON.stringify({ ci_repair: { enabled: "true" } }),
      JSON.stringify({ ci_repair: { enabled: 1 } }),
    ]) {
      const fake = fakeGitHub({ config });
      assert.equal((await setup(fake)).code, 0);
      assert.ok(!created(fake).includes("factory:repairing-ci"), String(config));
      assert.equal(created(fake).length, SETUP_LABELS.length, String(config));
    }
    const on = fakeGitHub({ config: JSON.stringify({ ci_repair: { enabled: true } }) });
    assert.equal((await setup(on)).code, 0);
    assert.ok(created(on).includes("factory:repairing-ci"));
    assert.equal(created(on).length, SETUP_LABELS.length + 1);
  });

  it("leaves a label that is there alone, with repairs on or off", async () => {
    const fake = fakeGitHub({ config: JSON.stringify({ ci_repair: { enabled: true } }) });
    fake.state.labels.add("factory:repairing-ci");
    assert.equal((await setup(fake)).code, 0);
    assert.ok(!created(fake).includes("factory:repairing-ci"));
  });
});

describe("factory setup on the Workflow engine", () => {
  let fake;
  let first;
  before(async () => {
    fake = fakeGitHub();
    first = await setup(fake);
  });

  it("exits 0", () => assert.equal(first.code, 0, first.text));

  it("creates each missing label, and only those", () => {
    for (const { name } of SETUP_LABELS) assert.ok(fake.state.labels.has(name), name);
    assert.ok(fake.state.labels.has("bug"));
    const created = fake.calls.filter(({ args }) => args[0] === "label" && args[1] === "create");
    assert.equal(created.length, SETUP_LABELS.length);
  });

  it("creates factory:spec among them", () => {
    assert.ok(fake.state.labels.has("factory:spec"));
  });

  it("creates factory:review-responding by name", () => {
    assert.ok(fake.state.labels.has("factory:review-responding"));
  });

  it("creates the control issue with its marker, and pins it", () => {
    assert.equal(fake.state.issues.length, 1);
    assert.match(fake.state.issues[0].body, /<!-- factory:control v=1 -->/);
    assert.deepEqual(fake.state.pinned, [1]);
  });

  it("locks the new control issue to collaborators", () => {
    assert.deepEqual([...fake.state.locked], [1]);
    assert.ok(first.questions.some((q) => /Go ahead/.test(q)));
    assert.match(first.text, /Lock the control issue #1/);
  });

  it("puts the key in the factory-publish environment, from stdin, and the client ID in a variable", () => {
    assert.ok(fake.state.environments.has("factory-publish"));
    assert.equal(
      fake.state.secrets.get("env:factory-publish").get("AGENT_KIT_APP_PRIVATE_KEY"),
      PEM,
    );
    assert.equal(fake.state.secrets.get("repo")?.size ?? 0, 0);
    assert.equal(fake.state.variables.get("AGENT_KIT_APP_ID"), "Iv1.abc");
  });

  it("sets the App bot's user ID, read from its public user, for the Dispatcher", () => {
    assert.equal(fake.state.variables.get("AGENT_KIT_APP_BOT_ID"), "98765");
    const read = fake.calls.find(({ args }) => args.some((a) => /^users\//.test(a)));
    assert.ok(read.args.includes("users/app-factory%5Bbot%5D"), "the brackets are URL-encoded");
  });

  it("never lets the key into an argument or the output", () => {
    assert.ok(!JSON.stringify(fake.calls.map((c) => c.args)).includes("SECRETKEYBYTES"));
    assert.ok(!first.text.includes("SECRETKEYBYTES"));
  });

  it("limits the environment to the default branch", () => {
    const policy = fake.calls.find(({ args }) =>
      args.some((a) => /deployment-branch-policies$/.test(a)),
    );
    assert.ok(policy.args.includes("name=trunk"));
  });

  it("imports the ruleset from the file init wrote", () => {
    assert.equal(fake.state.rulesets.length, 1);
    assert.equal(fake.state.rulesets[0].name, "Agent-kit Factory: default branch");
    assert.deepEqual(fake.state.rulesets[0].bypass_actors, []);
  });

  it("confirms each write before it makes it", () => {
    assert.ok(first.questions.length >= 8, first.questions.join("|"));
    for (const q of [
      /Create the environment factory-publish/,
      /Store the App's key/,
      /Set the repository variable AGENT_KIT_APP_ID/,
      /Create the App now/,
      /installed it/,
    ]) {
      assert.ok(
        first.questions.some((x) => q.test(x)),
        String(q),
      );
    }
  });

  it("prints no note about the build's publish job not finding the key", () => {
    assert.doesNotMatch(first.text, /publish job still reads/);
    assert.doesNotMatch(first.text, /will not find this key/);
  });

  it("never sets the Kill switch, and prints it as the last step", () => {
    assert.ok(!JSON.stringify(fake.calls.map((c) => c.args)).includes(KILL));
    assert.ok(!fake.state.variables.has(KILL));
    const lines = first.text.trimEnd().split("\n");
    assert.match(lines.at(-1), new RegExp(`\\$ gh variable set ${KILL} --body true`));
    assert.match(lines.at(-2), /^Last, only when you have reviewed/);
  });

  it("is idempotent: a second run asks nothing and writes nothing", async () => {
    const before_ = fake.writes().length;
    const again = await setup(fake);
    assert.equal(again.code, 0, again.text);
    assert.equal(fake.writes().length, before_);
    // The optional Run Record offer is asked on every run until it is set: nothing else is.
    assert.deepEqual(
      again.questions.filter((q) => !/Run Record|Sink repository/.test(q)),
      [],
    );
    assert.match(again.text, /Labels: all present/);
    assert.match(again.text, /Control issue: pinned/);
    assert.match(again.text, /Control issue: locked/);
    assert.match(again.text, /left as they are/);
    assert.match(again.text, /exists; left as it is/);
  });
});

describe("factory setup locks the control issue", () => {
  const MARKER = "<!-- factory:control v=1 -->";
  const lockWrites = (fake) =>
    fake.calls.filter(({ args }) => args.some((a) => /\/issues\/\d+\/lock$/.test(a)));

  it("locks an existing, unlocked control issue (a rerun fixes an older setup)", async () => {
    const fake = fakeGitHub();
    fake.state.issues.push({ number: 7, title: "Factory control", body: MARKER });
    fake.state.pinned.push(7);
    const r = await setup(fake, { args: ["--engine", "orchestrate"] });
    assert.equal(r.code, 0, r.text);
    assert.deepEqual([...fake.state.locked], [7]);
    assert.match(r.text, /Lock the control issue #7/);
  });

  it("leaves a locked control issue as it is: no question, no write", async () => {
    const fake = fakeGitHub();
    fake.state.issues.push({ number: 7, title: "Factory control", body: MARKER });
    fake.state.pinned.push(7);
    fake.state.locked.add(7);
    const r = await setup(fake, { args: ["--engine", "orchestrate"] });
    assert.equal(lockWrites(fake).length, 0);
    assert.match(r.text, /Control issue: locked/);
    assert.doesNotMatch(r.text, /Lock the control issue/);
  });

  it("counts a refused lock as a failed step, and exits 1", async () => {
    const fake = fakeGitHub();
    fake.state.issues.push({ number: 7, title: "Factory control", body: MARKER });
    fake.state.pinned.push(7);
    fake.state.lockRefused = true;
    const r = await setup(fake, { args: ["--engine", "orchestrate"] });
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /FAILED {2}lock issue 7: .*403/);
    assert.match(r.text, /1 step\(s\) failed/);
  });

  it("stops without writing when the lock state cannot be read", async () => {
    const fake = fakeGitHub();
    fake.state.issues.push({ number: 7, title: "Factory control", body: MARKER });
    fake.state.pinned.push(7);
    const inner = fake.runner;
    const runner = (cmd, args, o) =>
      cmd === "gh" && args[1] === "repos/acme/app/issues/7"
        ? { status: 1, stdout: "", stderr: "gh: boom (HTTP 500)" }
        : inner(cmd, args, o);
    runner.start = inner.start;
    const r = await setup({ ...fake, runner }, { args: ["--engine", "orchestrate"] });
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /read issue #7: .*boom/);
    assert.equal(fake.state.locked.size, 0);
  });

  it("skips the lock when it is declined, and says so", async () => {
    const fake = fakeGitHub();
    fake.state.issues.push({ number: 7, title: "Factory control", body: MARKER });
    fake.state.pinned.push(7);
    const r = await setup(fake, { args: ["--engine", "orchestrate"], answers: "n" });
    assert.equal(fake.state.locked.size, 0);
    assert.match(r.text, /Skipped: .*Lock the control issue #7/);
  });
});

describe("factory setup confirmations", () => {
  it("writes nothing when every answer is no, and says what it skipped", async () => {
    const fake = fakeGitHub();
    const r = await setup(fake, { answers: "n" });
    assert.equal(r.code, 0, r.text);
    assert.equal(fake.writes().length, 0);
    assert.match(r.text, /Skipped: Create labels, Create the Factory control issue/);
  });

  it("makes no App when the key's or the variable's write is declined", async () => {
    const fake = fakeGitHub();
    let flows = 0;
    const r = await setup(fake, {
      answers: (q) => (/Set the repository variable/.test(q) ? "n" : "y"),
      appFlow: async () => {
        flows += 1;
        return { code: "x" };
      },
    });
    assert.equal(flows, 0);
    assert.ok(!fake.state.variables.has("AGENT_KIT_APP_ID"));
    assert.equal(fake.state.environments.size, 0);
    assert.match(r.text, /Skipped the App/);
  });

  it("prints the commands, and sets no bot ID, when GitHub gives none", async () => {
    const fake = fakeGitHub();
    fake.state.botId = null;
    const r = await setup(fake);
    assert.ok(!fake.state.variables.has("AGENT_KIT_APP_BOT_ID"));
    assert.equal(fake.state.variables.get("AGENT_KIT_APP_ID"), "Iv1.abc");
    assert.match(r.text, /\$ gh api users\/app-factory%5Bbot%5D --jq \.id/);
    assert.match(r.text, /\$ gh variable set AGENT_KIT_APP_BOT_ID --repo acme\/app --body/);
  });

  it("counts a refused write of the bot ID as a failure, and still prints the commands", async () => {
    const fake = fakeGitHub();
    fake.state.refuse = new Set(["AGENT_KIT_APP_BOT_ID"]);
    const r = await setup(fake);
    assert.equal(r.code, 1, r.text);
    assert.equal(fake.state.variables.get("AGENT_KIT_APP_ID"), "Iv1.abc");
    assert.match(r.text, /FAILED {2}gh variable set AGENT_KIT_APP_BOT_ID/);
    assert.match(r.text, /\$ gh variable set AGENT_KIT_APP_BOT_ID --repo acme\/app --body/);
    assert.match(r.text, /Install the App on acme\/app only/, "setup goes on to the installation");
  });

  it("tells an existing App's owner how to set the bot ID, and never guesses it", async () => {
    const fake = fakeGitHub();
    fake.state.variables.set("AGENT_KIT_APP_ID", "Iv1.old");
    fake.state.environments.add("factory-publish");
    fake.state.secrets.set("env:factory-publish", new Map([["AGENT_KIT_APP_PRIVATE_KEY", PEM]]));
    const r = await setup(fake);
    assert.match(r.text, /are set; left as they are/);
    assert.match(r.text, /\$ gh api users\/<app-slug>%5Bbot%5D --jq \.id/);
    assert.match(
      r.text,
      /slug is in its page's address, https:\/\/github\.com\/settings\/apps\/<app-slug>/,
    );
    assert.ok(!fake.state.variables.has("AGENT_KIT_APP_BOT_ID"));
    assert.ok(!fake.calls.some(({ args }) => args.some((a) => /^users\//.test(a))));
  });

  it("leaves a half-set App alone", async () => {
    const fake = fakeGitHub();
    fake.state.variables.set("AGENT_KIT_APP_ID", "Iv1.old");
    const r = await setup(fake);
    assert.match(r.text, /only part of it is set \(AGENT_KIT_APP_ID\)/);
    assert.equal(fake.state.variables.get("AGENT_KIT_APP_ID"), "Iv1.old");
    assert.equal(fake.state.environments.size, 0);
  });
});

describe("factory setup failures", () => {
  it("exits 1 and stores no key when the App flow fails", async () => {
    const fake = fakeGitHub();
    const r = await setup(fake, {
      appFlow: async () => {
        throw new Error("nobody clicked Create");
      },
    });
    assert.equal(r.code, 1);
    assert.match(r.text, /the App was not created: nobody clicked Create/);
    assert.equal(fake.state.secrets.get("env:factory-publish")?.size ?? 0, 0);
    assert.match(r.text, /Run this again/);
  });

  it("exits 1 and says how to repair when the environment cannot be limited to the default branch", async () => {
    for (const isPrivate of [false, true]) {
      const fake = fakeGitHub({ private: isPrivate });
      fake.state.policyRefusal = "gh: Validation Failed (HTTP 422)";
      const r = await setup(fake);
      assert.equal(r.code, 1, r.text);
      assert.match(
        r.text,
        /FAILED {2}limit environment factory-publish to trunk: gh: Validation Failed/,
      );
      assert.match(r.text, /add trunk to its deployment branches, or delete the environment/);
      assert.doesNotMatch(r.text, /paid plan/);
      assert.ok(!r.questions.some((q) => /repository secret/.test(q)));
      assert.equal(fake.state.secrets.get("env:factory-publish")?.size ?? 0, 0);
      assert.equal(fake.state.secrets.get("repo")?.size ?? 0, 0);
    }
  });

  it("says on a second run that the environment still lets no default branch deploy", async () => {
    const fake = fakeGitHub();
    fake.state.policyRefusal = "gh: Validation Failed (HTTP 422)";
    await setup(fake);
    const warning = /factory-publish does not let trunk deploy: add trunk/;
    const again = await setup(fake);
    assert.match(again.text, warning);
    // Set up, and still unrepaired: said again. Repaired, or unreadable: not said.
    assert.match((await setup(fake)).text, warning);
    for (const policies of [["trunk"], null]) {
      fake.state.policies = policies;
      assert.doesNotMatch((await setup(fake)).text, warning);
    }
  });

  it("goes on when the default branch's policy already exists", async () => {
    const fake = fakeGitHub();
    fake.state.policyRefusal = "gh: Branch policy already exists (HTTP 422)";
    const r = await setup(fake);
    assert.equal(r.code, 0, r.text);
    assert.equal(
      fake.state.secrets.get("env:factory-publish").get("AGENT_KIT_APP_PRIVATE_KEY"),
      PEM,
    );
  });

  it("refuses a ruleset file with a bypass actor or a factory/* context, and writes no ruleset", async () => {
    for (const edit of [
      (r) => ({
        ...r,
        bypass_actors: [{ actor_id: 1, actor_type: "Integration", bypass_mode: "always" }],
      }),
      (r) => {
        r.rules
          .find((x) => x.type === "required_status_checks")
          .parameters.required_status_checks.push({ context: "factory/review" });
        return r;
      },
    ]) {
      const dir = join(tmp, "bad");
      mkdirSync(join(dir, ".github/factory"), { recursive: true });
      systemRunner("git", ["-C", dir, "init", "-q"]);
      writeFileSync(
        join(dir, RULESET_PATH),
        JSON.stringify(edit(buildRuleset({ ciChecks: ["test"] }))),
      );
      const fake = fakeGitHub();
      const out = [];
      const code = await main(["factory", "setup"], {
        cwd: dir,
        stdout: (s) => out.push(s),
        stderr: (s) => out.push(s),
        runner: fake.runner,
        env: {},
        prompt: async () => "y",
        appFlow: async () => ({ code: "abcdef1234567890" }),
      });
      assert.equal(code, 1, out.join("\n"));
      assert.equal(fake.state.rulesets.length, 0);
    }
  });
});

describe("factory setup with a runner that cannot pass stdin", () => {
  it("fails loudly instead of storing a key with no value", async () => {
    const fake = fakeGitHub();
    delete fake.runner.start;
    const r = await setup(fake);
    assert.equal(r.code, 1);
    assert.match(r.text, /cannot pass a secret on stdin/);
    assert.equal(fake.state.secrets.get("env:factory-publish")?.size ?? 0, 0);
  });
});

describe("factory setup on a private repository of a Free plan", () => {
  it("falls back to a repository secret when asked", async () => {
    const fake = fakeGitHub({ private: true, free: true });
    const r = await setup(fake);
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /Store the key as a repository secret instead|paid plan/);
    assert.equal(fake.state.secrets.get("repo").get("AGENT_KIT_APP_PRIVATE_KEY"), PEM);
    assert.equal(fake.state.environments.size, 0);
    assert.ok(r.questions.some((q) => /repository secret instead/.test(q)));
    assert.doesNotMatch(r.text, /publish job still reads/);
  });

  it("makes no App when the fallback is declined", async () => {
    const fake = fakeGitHub({ private: true, free: true });
    const r = await setup(fake, { answers: (q) => (/instead/.test(q) ? "n" : "y") });
    assert.equal(fake.state.variables.size, 0);
    assert.match(r.text, /Skipped the App/);
  });
});

describe("factory setup on the Orchestrate engine", () => {
  it("creates labels, the control issue and the ruleset, and no App or environment", async () => {
    const fake = fakeGitHub();
    const r = await setup(fake, { args: ["--engine", "orchestrate"] });
    assert.equal(r.code, 0, r.text);
    for (const l of SETUP_LABELS) assert.ok(fake.state.labels.has(l.name), l.name);
    assert.equal(fake.state.issues.length, 1);
    assert.equal(fake.state.rulesets.length, 1);
    assert.equal(fake.state.environments.size, 0);
    assert.equal(fake.state.variables.size, 0);
    assert.equal(fake.state.secrets.size, 0);
    for (const [name, level] of PAT_PERMISSIONS)
      assert.ok(r.text.includes(`${name}: ${level}`), r.text);
    assert.ok(!JSON.stringify(fake.calls.map((c) => c.args)).includes(KILL));
  });

  it("builds one summary of the PAT's permissions, one wording each, and a new permission changes it", () => {
    assert.equal(
      patPermissionsSummary(),
      "Contents, Issues, Pull requests, Commit statuses and Repository security advisories: Read and write; Variables: Read-only",
    );
    const more = [...PAT_PERMISSIONS, ["Widgets", "Read and write", "repos/{repo}/widgets"]];
    assert.match(
      patPermissionsSummary(more),
      /Repository security advisories and Widgets: Read and write/,
    );
    assert.equal(nameList(["A"]), "A");
    assert.equal(nameList(["A", "B", "C"]), "A, B and C");
  });

  it("types no permission out in any CLI file that restates the list: each builds it from PAT_PERMISSIONS", () => {
    const files = [
      "cli/src/cli.mjs",
      "cli/src/factory/init/index.mjs",
      "cli/src/factory/doctor/orchestrate.mjs",
      "cli/src/factory/run/token.mjs",
    ];
    for (const file of files) {
      const text = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      for (const [name] of PAT_PERMISSIONS) {
        assert.ok(
          !text.includes(name),
          `${file} types "${name}" out; build it from PAT_PERMISSIONS`,
        );
      }
    }
    const setup = readFileSync(
      new URL("../cli/src/factory/setup/command.mjs", import.meta.url),
      "utf8",
    );
    assert.equal(
      setup.match(/"Repository security advisories"/g).length,
      1,
      "only PAT_PERMISSIONS names it",
    );
  });

  it("keeps the live-run wizard's token line to the one summary", () => {
    const wizard = readFileSync(new URL("./factory-live-run-wizard.sh", import.meta.url), "utf8");
    assert.ok(wizard.includes(patPermissionsSummary()), "update the wizard's token line");
  });

  it("prints the PAT steps: one repository, the exact permissions, where it is read from", async () => {
    const fake = fakeGitHub();
    const r = await setup(fake, { args: ["--engine", "orchestrate"] });
    assert.equal(r.code, 0, r.text);
    const lines = r.text.split("\n");
    const at = lines.findIndex((l) => /fine-grained PAT/.test(l));
    assert.ok(at >= 0, r.text);
    const pat = lines.slice(at, at + 14).join("\n");
    assert.match(pat, /1\. .*github\.com\/settings\/personal-access-tokens\/new/);
    assert.match(pat, /2\. .*Only select repositories.*acme\/app/);
    for (const perm of [
      "Contents",
      "Issues",
      "Pull requests",
      "Commit statuses",
      "Repository security advisories",
    ]) {
      assert.match(pat, new RegExp(`${perm}: Read and write`));
    }
    assert.match(pat, /Variables: Read-only/);
    assert.doesNotMatch(pat, /(Actions|Workflows|Administration|Secrets|Environments)\b/);
    assert.match(pat, /AGENT_KIT_GITHUB_TOKEN/);
    assert.match(pat, /op:\/\//);
    assert.match(pat, /never `gh auth token`/i);
    assert.match(pat, /docs\/factory\/host\.md/);
    // The last step is engine-aware: nothing here says Callers.
    assert.doesNotMatch(r.text, /pushed the Callers/);
  });

  it("prints no PAT steps on the Workflow engine", async () => {
    const r = await setup(fakeGitHub());
    assert.doesNotMatch(r.text, /fine-grained PAT|AGENT_KIT_GITHUB_TOKEN/);
    assert.match(r.text, /pushed the Callers/);
  });
});

describe("factory setup offers the optional Run Record sink", () => {
  const TOKEN = "github_pat_11SECRETSECRETSECRET";
  const SINK = "AGENT_KIT_RECORDS_SINK";
  const TOKEN_NAME = "AGENT_KIT_RECORDS_TOKEN";

  /** A fake whose App, labels, control issue and ruleset are done, so only Run Records is left. */
  async function settled(opts) {
    const fake = fakeGitHub(opts);
    await setup(fake);
    fake.calls.length = 0;
    return fake;
  }
  /** Run setup directly, answering the Run Record questions; `token` is typed at the hidden prompt. */
  async function sinkRun(
    fake,
    {
      offer = "y",
      sink = "acme/records",
      go = "y",
      token = TOKEN,
      engine = "workflow",
      hidden,
    } = {},
  ) {
    const out = [];
    const questions = [];
    const hiddenQuestions = [];
    const prompt = async (q) => {
      questions.push(q);
      if (/^Keep Run Records/.test(q)) return offer;
      if (/^Sink repository/.test(q)) return sink;
      return go;
    };
    const promptSecret =
      hidden === null
        ? null
        : (hidden ??
          (async (q) => {
            hiddenQuestions.push(q);
            return token;
          }));
    const code = await runFactorySetup({
      runner: fake.runner,
      env: {},
      cwd: consumer,
      engine,
      prompt,
      promptSecret,
      out: (t) => out.push(t),
      err: (t) => out.push(t),
    });
    return { code, text: out.join("\n"), questions, hiddenQuestions };
  }
  const sinkWrites = (fake) =>
    fake.writes().filter(({ args }) => args.some((a) => /AGENT_KIT_RECORDS/.test(a)));

  it("sets the token from the hidden prompt and then the sink, only after a private repository is checked", async () => {
    const fake = await settled({ sinks: { "acme/records": { private: true } } });
    const r = await sinkRun(fake);
    assert.equal(r.code, 0, r.text);
    assert.equal(fake.state.variables.get(SINK), "acme/records");
    assert.equal(fake.state.secrets.get("repo").get(TOKEN_NAME), TOKEN);
    const order = sinkWrites(fake).map(({ args }) => `${args[0]} ${args[1]} ${args[2]}`);
    assert.deepEqual(order, [`secret set ${TOKEN_NAME}`, `variable set ${SINK}`]);
    assert.ok(r.hiddenQuestions.length === 1);
    assert.match(r.text, /Contents/);
  });

  it("never puts the token in an argument, the output, a question or a logged call", async () => {
    const fake = await settled({ sinks: { "acme/records": { private: true } } });
    const r = await sinkRun(fake);
    assert.equal(r.code, 0, r.text);
    const seen = JSON.stringify([
      fake.calls.map((c) => c.args),
      r.text,
      r.questions,
      r.hiddenQuestions,
    ]);
    assert.ok(!seen.includes(TOKEN), "the token reached an argument, the output or a question");
    // It travels on stdin and nowhere else.
    const withToken = fake.calls.filter((c) => c.stdin === TOKEN);
    assert.equal(withToken.length, 1);
    assert.deepEqual(withToken[0].args.slice(0, 3), ["secret", "set", TOKEN_NAME]);
  });

  it("is quiet when declined: no question after it, no write, nothing in the skipped list", async () => {
    const fake = await settled();
    const r = await sinkRun(fake, { offer: "n" });
    assert.equal(r.code, 0, r.text);
    assert.equal(sinkWrites(fake).length, 0);
    assert.equal(r.questions.length, 1);
    assert.doesNotMatch(r.text, /Skipped/);
    assert.ok(!fake.state.variables.has(SINK));
  });

  it("leaves both unset when no repository is given", async () => {
    const fake = await settled();
    const r = await sinkRun(fake, { sink: "" });
    assert.equal(r.code, 0, r.text);
    assert.equal(sinkWrites(fake).length, 0);
  });

  it("refuses a public sink, and sets neither value", async () => {
    const fake = await settled({ sinks: { "acme/records": { private: false } } });
    const r = await sinkRun(fake);
    assert.equal(sinkWrites(fake).length, 0);
    assert.match(r.text, /acme\/records is public/);
    assert.match(r.text, /Nothing was set/);
    assert.equal(r.hiddenQuestions.length, 0);
  });

  it("refuses a sink that does not exist, naming both causes GitHub cannot tell apart", async () => {
    const fake = await settled();
    const r = await sinkRun(fake, { sink: "acme/nowhere" });
    assert.equal(sinkWrites(fake).length, 0);
    assert.match(r.text, /acme\/nowhere does not exist, or this gh login cannot see it/);
    assert.equal(r.hiddenQuestions.length, 0);
  });

  it("does not say a sink is missing or public when gh failed for another reason", async () => {
    const fake = await settled({
      sinks: { "acme/records": { error: "gh: HTTP 502: Bad Gateway" } },
    });
    const r = await sinkRun(fake);
    assert.equal(sinkWrites(fake).length, 0);
    assert.match(r.text, /could not read acme\/records: gh: HTTP 502/);
    assert.doesNotMatch(r.text, /does not exist|is public/);
  });

  it("refuses a name that is not owner/name before it reaches gh", async () => {
    const fake = await settled();
    for (const bad of ["records", "--web", "a/b/c", "acme/..", "acme/rec ords"]) {
      const r = await sinkRun(fake, { sink: bad });
      assert.match(r.text, /not an owner\/name/, bad);
    }
    assert.ok(!fake.calls.some(({ args }) => args[0] === "repo" && args[2] !== "--json"));
    assert.equal(sinkWrites(fake).length, 0);
  });

  it("sets nothing when the token is left empty, or is not one line of printable characters", async () => {
    const fake = await settled({ sinks: { "acme/records": { private: true } } });
    const empty = await sinkRun(fake, { token: "" });
    assert.equal(sinkWrites(fake).length, 0, empty.text);
    const bad = "github_pat_with a space";
    const r = await sinkRun(fake, { token: bad });
    assert.equal(sinkWrites(fake).length, 0);
    assert.match(r.text, /not a token/);
    assert.ok(!r.text.includes(bad));
  });

  it("sets nothing when the write is declined at 'Go ahead?'", async () => {
    const fake = await settled({ sinks: { "acme/records": { private: true } } });
    const r = await sinkRun(fake, { go: "n" });
    assert.equal(sinkWrites(fake).length, 0);
    assert.equal(r.hiddenQuestions.length, 0);
  });

  it("counts a refused token write as a failure, sets no sink, and prints no value", async () => {
    const fake = await settled({ sinks: { "acme/records": { private: true } } });
    const real = fake.runner.start;
    fake.runner.start = async (cmd, args, opts) =>
      args[0] === "secret" && args[2] === TOKEN_NAME
        ? { status: 1, stdout: Buffer.alloc(0), stderr: "gh: HTTP 403", aborted: false }
        : real(cmd, args, opts);
    const r = await sinkRun(fake);
    assert.equal(r.code, 1);
    assert.ok(!fake.state.variables.has(SINK));
    assert.match(r.text, /FAILED/);
    assert.ok(!r.text.includes(TOKEN));
  });

  it("tells the truth when the token is set but the sink variable is refused", async () => {
    const fake = await settled({ sinks: { "acme/records": { private: true } } });
    fake.state.refuse = new Set([SINK]);
    const r = await sinkRun(fake);
    assert.equal(r.code, 1);
    assert.match(r.text, new RegExp(`${TOKEN_NAME} is set, but ${SINK} was refused`));
    assert.ok(!r.text.includes(TOKEN));
  });

  it("leaves both settings alone when both are already set, and asks nothing", async () => {
    const fake = await settled();
    fake.state.variables.set(SINK, "acme/records");
    fake.state.secrets.get("repo").set(TOKEN_NAME, "x");
    const r = await sinkRun(fake);
    assert.equal(r.questions.length, 0);
    assert.match(r.text, /Run Records: .*left as they are/);
  });

  it("counts an organization's shared values as set, and asks nothing", async () => {
    const fake = await settled({ org: true });
    fake.state.orgVariables.add(SINK);
    fake.state.orgSecrets.add(TOKEN_NAME);
    const r = await sinkRun(fake);
    assert.equal(r.questions.length, 0);
    assert.match(r.text, /are set for acme\/app \(on it or by its organization\)/);
    assert.equal(sinkWrites(fake).length, 0);
  });

  it("does not call a half-set pair 'set on the repository' when the organization holds one half", async () => {
    const fake = await settled({ org: true });
    fake.state.orgVariables.add(SINK);
    const r = await sinkRun(fake);
    assert.equal(r.questions.length, 0);
    assert.match(r.text, new RegExp(`only ${SINK} is set for acme/app`));
    assert.doesNotMatch(r.text, /could not be read/);
  });

  it("says so, and still offers, when the organization's shared values cannot be read", async () => {
    const fake = await settled({ org: true, sinks: { "acme/records": { private: true } } });
    fake.state.orgUnreadable = true;
    const r = await sinkRun(fake);
    assert.match(r.questions[0], /the organization's shared settings could not be read/);
    assert.ok(r.hiddenQuestions.length === 1);
  });

  it("names the missing one when only one is set, and changes nothing", async () => {
    const onlySink = await settled();
    onlySink.state.variables.set(SINK, "acme/records");
    const a = await sinkRun(onlySink);
    assert.equal(a.questions.length, 0);
    assert.match(a.text, new RegExp(`only ${SINK} is set`));
    assert.match(a.text, new RegExp(`gh secret set ${TOKEN_NAME} --repo acme/app`));
    const onlyToken = await settled();
    onlyToken.state.secrets.get("repo").set(TOKEN_NAME, "x");
    const b = await sinkRun(onlyToken);
    assert.equal(b.questions.length, 0);
    assert.match(b.text, new RegExp(`only ${TOKEN_NAME} is set`));
    assert.equal(sinkWrites(onlySink).length + sinkWrites(onlyToken).length, 0);
  });

  it("with no hidden prompt, sets nothing and prints the two commands to run by hand", async () => {
    const fake = await settled({ sinks: { "acme/records": { private: true } } });
    const r = await sinkRun(fake, { hidden: null });
    assert.equal(sinkWrites(fake).length, 0);
    assert.match(r.text, new RegExp(`gh secret set ${TOKEN_NAME} --repo acme/app`));
    assert.match(r.text, new RegExp(`gh variable set ${SINK} --repo acme/app --body acme/records`));
  });

  it("on the Orchestrate engine sets nothing and says the engine reads its environment", async () => {
    const fake = fakeGitHub();
    const first = await sinkRun(fake, { engine: "orchestrate" });
    assert.equal(first.questions.filter((q) => /Run Record|Sink/.test(q)).length, 0);
    assert.equal(sinkWrites(fake).length, 0);
    assert.match(first.text, /AGENT_KIT_RECORDS_SINK/);
    assert.match(first.text, /AGENT_KIT_RECORDS_TOKEN/);
    assert.match(first.text, /its own environment|environment/);
    assert.doesNotMatch(first.text, /gh secret set AGENT_KIT_RECORDS_TOKEN/);
  });
});

describe("the hidden token prompt", () => {
  it("is none without a terminal", () => {
    assert.equal(secretPrompt({ input: new PassThrough(), output: new PassThrough() }), null);
  });

  it("returns what was typed and never writes it to the terminal", async () => {
    const input = new PassThrough();
    input.isTTY = true;
    input.setRawMode = () => input;
    const output = new PassThrough();
    output.isTTY = true;
    const written = [];
    output.on("data", (b) => written.push(String(b)));
    const ask = secretPrompt({ input, output });
    const pending = ask("Token: ");
    input.write("github_pat_TYPED\n");
    assert.equal(await pending, "github_pat_TYPED");
    assert.ok(!written.join("").includes("github_pat_TYPED"));
    assert.match(written.join(""), /Token: /);
  });

  it("answers an empty string on end of input", async () => {
    const input = new PassThrough();
    input.isTTY = true;
    input.setRawMode = () => input;
    const output = new PassThrough();
    output.isTTY = true;
    const pending = secretPrompt({ input, output })("Token: ");
    input.end();
    assert.equal(await pending, "");
  });
});

describe("the setup page's one table of Factory secrets and variables", () => {
  const root = join(import.meta.dirname, "..");
  const page = readFileSync(join(root, "docs/factory/setup.md"), "utf8");
  const section = page.slice(
    page.indexOf("## Secrets and variables"),
    page.indexOf("## The Kill switch"),
  );
  const documented = (name) => section.includes(`\`${name}\``);

  function callerNames() {
    const names = new Set();
    const dir = join(root, "examples", "factory");
    for (const file of readdirSync(dir).filter((f) => /^factory-.*\.yml$/.test(f))) {
      for (const m of readFileSync(join(dir, file), "utf8").matchAll(
        /\b(?:vars|secrets)\.([A-Za-z_]+)/g,
      ))
        names.add(m[1]);
    }
    names.delete("GITHUB_TOKEN");
    return names;
  }
  function engineNames() {
    const raw = readFileSync(join(root, "cli/src/factory/run/secrets.mjs"), "utf8");
    return new Set([
      TOKEN_VAR,
      RECORDS_SINK_VAR,
      RECORDS_TOKEN_VAR,
      S3_KEY_ID_VAR,
      S3_SECRET_VAR,
      "AGENT_KIT_FACTORY_ENABLED",
      "AGENT_KIT_FACTORY_DAILY_TOKENS",
      ...CREDENTIAL_VARS,
      ...[...raw.matchAll(/"(AGENT_KIT_RAW_SINK_[A-Z]+)"/g)].map((m) => m[1]),
    ]);
  }

  it("names every vars. and secrets. name in the example Callers, and every engine name", () => {
    const names = new Set([...callerNames(), ...engineNames()]);
    assert.ok(names.size > 30, [...names].join(", "));
    const missing = [...names].filter((n) => !documented(n));
    assert.deepEqual(missing, [], `not in the table: ${missing.join(", ")}`);
  });

  it("lists no name that nothing reads: every name in its first column is a Caller or engine name", () => {
    const read = new Set(callerNames());
    for (const n of engineNames()) read.add(n);
    const rows = section.split("\n").filter((l) => l.startsWith("| `"));
    assert.ok(rows.length > 10);
    const stale = [];
    for (const row of rows) {
      const first = row.split("|")[1];
      for (const m of first.matchAll(/`([A-Z][A-Z0-9_]*)`/g)) {
        // A prefix such as `AGENT_KIT_PLAN_` stands for several names, not one.
        if (!m[1].endsWith("_") && !read.has(m[1])) stale.push(m[1]);
      }
    }
    assert.deepEqual(
      stale,
      [],
      `in the table, read by no Caller or engine code: ${stale.join(", ")}`,
    );
  });

  it("states each Caller's harness default, the stages that have it", () => {
    const dir = join(root, "examples", "factory");
    const byDefault = new Map();
    for (const [stage, file] of [
      ["plan", "factory-plan.yml"],
      ["build", "factory-build.yml"],
      ["review", "factory-review.yml"],
      ["security", "factory-security.yml"],
      ["resolve", "factory-resolve.yml"],
    ]) {
      const line = readFileSync(join(dir, file), "utf8")
        .split("\n")
        .find((l) => /^\s+harness: \$\{\{ vars\./.test(l));
      const dflt = /\|\| '([^']+)' \}\}\s*$/.exec(line)?.[1];
      assert.ok(dflt, `${file} has a harness default`);
      byDefault.set(dflt, [...(byDefault.get(dflt) ?? []), stage]);
    }
    for (const [dflt, stages] of byDefault) {
      assert.ok(
        section.includes(`\`${dflt}\` for ${nameList(stages)}`),
        `the table does not say \`${dflt}\` for ${nameList(stages)}`,
      );
    }
  });

  it("is the only table of them: no other doc page lists the Run Record settings as a table row", () => {
    for (const file of ["docs/factory/records.md", "docs/factory/doctor.md"]) {
      const text = readFileSync(join(root, file), "utf8");
      assert.doesNotMatch(text, /^\| `AGENT_KIT_RECORDS_(SINK|TOKEN)`/m, file);
    }
    assert.match(
      readFileSync(join(root, "docs/factory/records.md"), "utf8"),
      /setup\.md#secrets-and-variables/,
    );
    assert.match(readFileSync(join(root, WIZARD_FILE), "utf8"), /setup\.md#secrets-and-variables/);
  });
});

describe("the App manifest and its flow", () => {
  it("holds Contents and Pull requests write only, with no Workflows and no events", () => {
    const m = buildManifest({
      repo: "acme/app",
      url: "https://github.com/acme/app",
      redirectUrl: "http://127.0.0.1:1/callback",
    });
    assert.deepEqual(m.default_permissions, { contents: "write", pull_requests: "write" });
    assert.deepEqual(m.default_events, []);
    assert.equal(m.public, false);
    assert.equal(m.hook_attributes.active, false);
  });

  it("serves the form on 127.0.0.1, and takes the code only with its own state", async () => {
    const info = {
      repo: "acme/app",
      url: "https://github.com/acme/app",
      host: "github.com",
      owner: "acme",
      inOrganization: true,
    };
    let url;
    const flow = runManifestFlow({ repoInfo: info, announce: (u) => (url = u), timeoutMs: 5000 });
    await new Promise((r) => setTimeout(r, 100));
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    const html = await (await fetch(url)).text();
    const action = /action="([^"]+)"/.exec(html)[1];
    assert.match(
      action,
      /^https:\/\/github\.com\/organizations\/acme\/settings\/apps\/new\?state=[0-9a-f]{32}$/,
    );
    const manifest = JSON.parse(
      /name="manifest" value="([^"]+)"/.exec(html)[1].replaceAll("&quot;", '"'),
    );
    assert.equal(manifest.redirect_url, `${url}callback`);
    assert.ok(!("workflows" in manifest.default_permissions));
    const bad = await fetch(`${url}callback?state=nope&code=abcdef1234567890`);
    assert.equal(bad.status, 400);
    const state = action.split("state=")[1];
    const good = await fetch(`${url}callback?state=${state}&code=abcdef1234567890`);
    assert.equal(good.status, 200);
    assert.deepEqual(await flow, { code: "abcdef1234567890" });
  });

  it("rejects on a timeout", async () => {
    const info = {
      repo: "acme/app",
      url: "https://github.com/acme/app",
      host: "github.com",
      owner: "acme",
      inOrganization: false,
    };
    await assert.rejects(
      runManifestFlow({ repoInfo: info, announce: () => {}, timeoutMs: 50 }),
      /nobody clicked Create/,
    );
  });
});

describe("factory setup ends with a list of what each Stage still lacks (#681)", () => {
  const TAG = "v1.0.0-beta.17";
  const here = (...p) => join(import.meta.dirname, "..", ...p);
  /** The pinned tag, as a snapshot: the reusables and the shipped harness facts, read from this checkout. */
  const openTag = () => ({
    tag: TAG,
    // The shipped harness facts and every reusable workflow, read from this checkout; nothing else.
    readFile: (path) => {
      if (path !== "cli/harnesses.json" && !/^\.github\/workflows\/[\w.-]+\.yml$/.test(path)) {
        return null;
      }
      try {
        return readFileSync(here(path), "utf8");
      } catch {
        return null;
      }
    },
    cleanup() {},
  });
  let withCallers;
  before(() => {
    withCallers = join(tmp, "app-with-callers");
    mkdirSync(join(withCallers, ".github/workflows"), { recursive: true });
    systemRunner("git", ["-C", withCallers, "init", "-q"]);
    for (const name of ["plan", "build", "review", "security", "resolve"]) {
      writeFileSync(
        join(withCallers, `.github/workflows/factory-${name}.yml`),
        readFileSync(here("examples/factory", `factory-${name}.yml`), "utf8").replace(
          /(\.yml)@v[\w.-]+/g,
          `$1@${TAG}`,
        ),
      );
    }
  });

  async function run(fake, { engine = "workflow", answers = "n" } = {}) {
    const out = [];
    const hidden = [];
    const code = await runFactorySetup({
      runner: fake.runner,
      env: {},
      cwd: withCallers,
      engine,
      prompt: async () => answers,
      promptSecret: async (q) => (hidden.push(q), ""),
      openTag,
      out: (t) => out.push(t),
      err: (t) => out.push(t),
    });
    const text = out.join("\n");
    return { code, text, hidden, list: text.slice(text.indexOf("Still to set")) };
  }
  /** A repository with the labels, the control issue and the model key set; options change one thing. */
  function repository({
    secrets = ["CLAUDE_CODE_OAUTH_TOKEN", "AGENT_KIT_ADVISORIES_TOKEN"],
    variables = {},
    ...rest
  } = {}) {
    const fake = fakeGitHub(rest);
    for (const l of SETUP_LABELS) fake.state.labels.add(l.name);
    fake.state.issues.push({
      number: 1,
      title: "Factory control",
      body: "<!-- factory:control v=1 -->",
    });
    fake.state.pinned.push(1);
    fake.state.locked.add(1);
    fake.state.variables.set("AGENT_KIT_APP_ID", "Iv1.x");
    fake.state.variables.set("AGENT_KIT_APP_BOT_ID", "1");
    fake.state.environments.add("factory-publish");
    fake.state.secrets.set("env:factory-publish", new Map([["AGENT_KIT_APP_PRIVATE_KEY", "x"]]));
    fake.state.secrets.set("repo", new Map(secrets.map((n) => [n, "x"])));
    fake.state.variables.set("AGENT_KIT_FACTORY_SECURITY_HARNESS", "claude-code");
    for (const [n, v] of Object.entries(variables)) fake.state.variables.set(n, v);
    return fake;
  }

  it("names a Stage whose harness lacks its key: the Stage, the harness and where it came from, the secret and its command", async () => {
    const fake = repository({ variables: { AGENT_KIT_REVIEW_HARNESS: "codex" } });
    const r = await run(fake);
    assert.equal(r.code, 0, r.text);
    assert.match(r.list, /^Still to set \(read from your Callers at v1\.0\.0-beta\.17/);
    const review = r.list.split("\n").filter((l) => l.startsWith("  review:"));
    assert.equal(review.length, 1, r.list);
    assert.match(
      review[0],
      /review: harness codex \(repository variable AGENT_KIT_REVIEW_HARNESS\) needs openai_api_key/,
    );
    assert.match(
      r.list,
      /\$ gh secret set OPENAI_API_KEY --repo acme\/app {3}\(gh asks for the value\)/,
    );
    // Plan, build and the security Stage are satisfied: one line only.
    assert.doesNotMatch(r.list, /^  (plan|build|security):/m);
  });

  it("names the resolve Stage when its harness lacks its key (#832)", async () => {
    const r = await run(repository({ variables: { AGENT_KIT_RESOLVE_HARNESS: "codex" } }));
    assert.match(
      r.list,
      /^  resolve: harness codex \(repository variable AGENT_KIT_RESOLVE_HARNESS\) needs openai_api_key/m,
    );
    assert.doesNotMatch(r.list, /^  (plan|build|review|security):/m);
  });

  it("says where a harness came from when it is the Caller's default", async () => {
    // The security Caller defaults to claude-code, whose key is not set here.
    const fake = repository({
      secrets: ["OPENAI_API_KEY"],
      variables: { AGENT_KIT_FACTORY_SECURITY_HARNESS: "" },
    });
    const r = await run(fake);
    assert.match(
      r.list,
      /security: harness claude-code \(the Caller's default\) needs claude_code_oauth_token/,
    );
  });

  it("names the missing advisories token for the security Stage", async () => {
    const fake = repository({ secrets: ["CLAUDE_CODE_OAUTH_TOKEN"] });
    const r = await run(fake);
    assert.match(r.list, /security: the advisories token AGENT_KIT_ADVISORIES_TOKEN is not set/);
    assert.match(r.list, /holds every audit without it/);
    assert.match(r.list, /\$ gh secret set AGENT_KIT_ADVISORIES_TOKEN --repo acme\/app/);
    assert.doesNotMatch(r.list, /^  (plan|build|review):/m);
  });

  it("does not call the advisories token missing when the organization's secrets could not be read", async () => {
    const fake = repository({ secrets: ["CLAUDE_CODE_OAUTH_TOKEN"], org: true });
    fake.state.orgUnreadable = true;
    const r = await run(fake);
    assert.match(
      r.list,
      /security: not checked: AGENT_KIT_ADVISORIES_TOKEN is not among the secrets/,
    );
    assert.doesNotMatch(r.list, /gh secret set AGENT_KIT_ADVISORIES_TOKEN/);
  });

  it("says plainly that nothing is missing", async () => {
    const r = await run(repository());
    assert.match(r.list, /^Still to set: nothing\./);
  });

  it("names the Threat pack when it is not on the default branch, and only then (#804)", async () => {
    const fake = repository();
    fake.state.pack.delete("security/findings-ledger.md");
    const r = await run(fake);
    assert.match(
      r.list,
      /security: the Threat pack is not on trunk: security\/findings-ledger\.md \(agent-kit init --factory writes starters/,
    );
    assert.doesNotMatch(r.list, /security\/threat-model\.md \(/);
    assert.match(r.list, /needs threat pack/);
    assert.doesNotMatch((await run(repository())).list, /Threat pack is not/);
  });

  it("does not call the Threat pack missing when it could not be read (#804)", async () => {
    const fake = repository();
    fake.state.pack = null;
    const r = await run(fake);
    assert.match(r.list, /security: not checked: the Threat pack could not be read on trunk/);
    assert.doesNotMatch(r.list, /is not on trunk/);
  });

  it("names the Threat pack on the Orchestrate engine too (#804)", async () => {
    const fake = repository();
    fake.state.pack.clear();
    const r = await run(fake, { engine: "orchestrate" });
    assert.match(
      r.list,
      /security: the Threat pack is not on trunk: security\/threat-model\.md, security\/findings-ledger\.md/,
    );
    assert.match(r.list, /Threat pack \(security\/threat-model\.md/);
  });

  it("says so, and guesses nothing, when the login cannot list secrets", async () => {
    const r = await run(repository({ secretsUnlistable: true }));
    assert.match(r.list, /^Still to set: not checked, repository secrets could not be listed/);
    assert.match(r.list, /Nothing is guessed/);
    assert.doesNotMatch(r.list, /gh secret set/);
    assert.equal(r.code, 0);
  });

  it("never asks for a key, sets nothing of its own and prints no value", async () => {
    const fake = repository({ variables: { AGENT_KIT_REVIEW_HARNESS: "codex" } });
    const before = fake.writes().length;
    const r = await run(fake);
    assert.equal(r.hidden.length, 0, "no hidden prompt for a value");
    // Declining every question, the list adds no write of its own.
    assert.equal(fake.writes().length, before);
    assert.doesNotMatch(r.text, /sk-|x{3}/);
  });

  it("on the Orchestrate engine points at the engine's own start-up check", async () => {
    const r = await run(repository(), { engine: "orchestrate" });
    assert.match(
      r.list,
      /^Still to set: on the Orchestrate engine the model keys are not repository secrets/,
    );
    assert.match(r.list, /before its first Claim/);
    assert.match(r.list, /naming each Stage \(plan, build, review, security, resolve\)/);
  });

  it("with no Callers says there is nothing to read, and the rest of setup is unaffected", async () => {
    const out = [];
    const fake = repository();
    const code = await runFactorySetup({
      runner: fake.runner,
      env: {},
      cwd: consumer,
      prompt: async () => "n",
      promptSecret: null,
      openTag,
      out: (t) => out.push(t),
      err: (t) => out.push(t),
    });
    assert.equal(code, 0, out.join("\n"));
    assert.match(out.join("\n"), /Still to set: not checked, no single Agent-kit tag is pinned/);
  });
});
