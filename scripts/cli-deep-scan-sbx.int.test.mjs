// Contract for `agent-kit deep-scan` (cli/): the same lifecycle on Docker Sandboxes.
// Fixtures and the fakes behind every run: scripts/cli-deep-scan-fixtures.mjs.

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { MAX_REPORT_BYTES } from "../cli/src/deep-scan/lifecycle.mjs";
import { tarOf } from "../cli/src/deep-scan/tar.mjs";
import {
  COPY_OUT,
  VALID,
  tmp,
  makeRepo,
  TEMPLATE_ID,
  REPORT_TEXT,
  docker,
  SBX_DENY_ALL,
  sbxAnswers,
  makeHost,
  run,
  recipeRepo,
  recipe,
  tarEntries,
  isAgentStep,
  sbxCalls,
  sbxHost,
  dockerCalls,
  untemplated,
  sbxVerb,
  withRule,
  sandboxName,
  HARNESS_IMAGE,
  reportTar,
  HEADER_REPORT,
  workflowStatus,
} from "./cli-deep-scan-fixtures.mjs";

describe("Docker Sandboxes runs the same lifecycle, on a deny-all global policy", () => {
  it("checks the policy, loads the layered template, creates a mountless sandbox, sets up, cuts, runs the agent, copies out and removes both", async () => {
    const res = await run(recipeRepo(VALID), [], { host: sbxHost() });
    assert.equal(res.code, 0, res.text);
    const calls = sbxCalls(res);
    assert.deepEqual(calls.map(sbxVerb), [
      "version",
      "policy ls",
      "secret ls",
      "template",
      "template",
      "create",
      // Each copy-in is a tar streamed to `tar -x` over `sbx exec -i`, never `sbx cp`.
      "exec",
      "policy allow network",
      // setup, then what crosses, streamed out as a tar.
      "exec",
      "exec",
      // The cut, checked; the setup sandbox removed and a fresh one made.
      "policy rm network",
      "policy ls",
      "rm",
      "create",
      "policy ls",
      // What crossed and the grounding go in, then start, ready and seed run.
      "exec",
      "exec",
      "exec",
      "exec",
      "exec",
      "policy allow network",
      "policy ls",
      "exec",
      "exec",
      // The report, checked in the sandbox and streamed out as a tar, never `sbx cp`.
      "exec",
      "policy rm network",
      "rm",
      "template",
    ]);
    assert.deepEqual(calls[2], ["secret", "ls", "--global", "--json"]);
    assert.deepEqual(calls[3].slice(0, 2), ["template", "load"]);
    assert.deepEqual(calls[4], ["template", "ls", "--json"]);
    assert.deepEqual(calls.at(-1).slice(0, 2), ["template", "rm"]);
    assert.equal(readFileSync(join(res.reportDir, "report.md"), "utf8"), REPORT_TEXT);
    assert.ok(isAgentStep(calls[23]), calls[23].join(" "));
    assert.match(res.out, /Network policy: Docker Sandboxes' global policy is deny-all/);
  });

  it("creates the sandbox mountless, from the template layered on the recipe's image, with the auto-updater off", async () => {
    const res = await run(recipeRepo(VALID), [], { host: sbxHost() });
    const create = sbxCalls(res).find((a) => a[0] === "create");
    const name = sandboxName(sbxCalls(res));
    assert.match(name, /^agent-kit-deep-[0-9a-f]{12}$/);
    assert.equal(create[create.indexOf("-t") + 1], `${name}:sbx`);
    // The template is the one just loaded: sbx never pulls it.
    assert.equal(create[create.indexOf("--pull") + 1], "never");
    assert.equal(create[create.indexOf("-e") + 1], "DISABLE_AUTOUPDATER=1");
    assert.equal(create.at(-1), "shell", "the agent, and no workspace path after it");
    for (const flag of ["--mount", "-v", "--volume", "--env-file", "--clone", "--cloud"]) {
      assert.ok(!create.includes(flag), `create uses ${flag}`);
    }
  });

  it("layers the pinned Claude Code and /home/agent on the recipe's image with Docker on the host, and loads it as the template", async () => {
    const res = await run(recipeRepo(VALID), [], { host: sbxHost() });
    assert.equal(res.code, 0, res.text);
    const name = sandboxName(sbxCalls(res));
    const tag = `${name}:sbx`;
    const docker = dockerCalls(res);
    const strings = (a) => a.filter((x) => typeof x === "string");
    assert.deepEqual(
      docker.map((a) => (a[0] === "image" ? a.slice(0, 2).join(" ") : a[0])),
      ["pull", "build", "save", "image rm"],
    );
    assert.deepEqual(docker[0], ["pull", "node:22-bookworm"]);
    assert.deepEqual(strings(docker[1]), [
      "build",
      "--label",
      `agent-kit.deep-scan=${name.slice("agent-kit-deep-".length)}`,
      "--tag",
      tag,
      "--network",
      "none",
      "-",
    ]);
    // The layer: the Docker driver's, then what Docker's docs require of a
    // Sandboxes template image (run evidence sbx-docs-custom-images.txt).
    const stdin = docker[1].find((x) => x && typeof x === "object" && x.stdin);
    const dockerfile = readFileSync(join(res.host.dir, stdin.stdin), "utf8");
    assert.match(dockerfile, /^FROM node:22-bookworm\n/);
    assert.ok(dockerfile.includes(`COPY --from=${HARNESS_IMAGE} /opt/agent-kit /opt/agent-kit`));
    assert.doesNotMatch(dockerfile, /\bnpm\b/);
    assert.match(dockerfile, /managed-settings\.json/);
    // Tools are checked, never installed: the build reaches no package mirror.
    for (const tool of ["curl", "git", "bash", "sh"]) {
      assert.match(dockerfile, new RegExp(`for tool in [^;]*\\b${tool}\\b`), tool);
    }
    assert.match(dockerfile, /ca-certificates\.crt/);
    assert.ok(!/apt-get|apk add|dnf |yum /.test(dockerfile), "nothing is installed");
    // A non-root agent at uid 1000 with home /home/agent: an existing uid
    // 1000 user (node, in node images) is renamed, not doubled.
    assert.match(dockerfile, /usermod -l agent -d \/home\/agent -m "\$existing"/);
    assert.match(dockerfile, /useradd -u 1000 -g 1000 -m -d \/home\/agent -s \/bin\/bash agent/);
    assert.match(dockerfile, /\nUSER agent\n$/, "the image's last word is USER agent");
    assert.ok(dockerfile.indexOf("USER agent") > dockerfile.indexOf("COPY --from="));
    // Saved to a private host file, loaded by its name, then gone.
    assert.deepEqual(docker[2].slice(0, 2), ["save", "--output"]);
    assert.equal(docker[2][3], tag);
    const load = sbxCalls(res).find((a) => a[0] === "template" && a[1] === "load");
    assert.deepEqual(load, ["template", "load", docker[2][2]]);
    assert.ok(!/[\\/]/.test(docker[2][2]), "relative to the private folder");
    // Teardown: the sandbox, then its template by image id, which removes
    // the assembled tag sbx gave it as well, then the layered image.
    assert.deepEqual(sbxCalls(res).at(-1), ["template", "rm", "--force", TEMPLATE_ID.slice(7)]);
    assert.deepEqual(docker.at(-1), ["image", "rm", "--force", tag]);
    assert.match(
      res.out,
      /Image: layering the pinned Claude Code on node:22-bookworm with Docker on this machine/,
    );
  });

  it("builds the template from the Harness image alone when the recipe names no image", async () => {
    const res = await run(recipeRepo(recipe({ drop: ["image"] })), [], { host: sbxHost() });
    assert.equal(res.code, 0, res.text);
    const docker = dockerCalls(res);
    assert.deepEqual(docker[0], ["pull", HARNESS_IMAGE]);
    const stdin = docker[1].find((x) => x && typeof x === "object" && x.stdin);
    const dockerfile = readFileSync(join(res.host.dir, stdin.stdin), "utf8");
    assert.ok(dockerfile.startsWith(`FROM ${HARNESS_IMAGE}\nUSER root\n`), dockerfile);
    assert.doesNotMatch(dockerfile, /\bnpm\b|COPY --from/);
    assert.match(dockerfile, /\nUSER agent\n$/);
  });

  it("refuses a musl recipe image in preflight, naming why", async () => {
    const host = sbxHost({}, { build: { status: 1, stderr: "agent-kit-musl-image\n" } });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /REFUSED {2}The recipe's image node:22-bookworm is musl Linux/);
    assert.ok(!sbxCalls(res).some((a) => a[0] === "create" || a[0] === "template"));
  });

  it("runs no install and opens no registry.npmjs.org rule in the sandbox", async () => {
    const res = await run(recipeRepo(VALID), [], { host: sbxHost() });
    assert.equal(res.code, 0, res.text);
    const calls = sbxCalls(res);
    assert.ok(!calls.some((a) => a[0] === "exec" && /claude-code@/.test(a.at(-1))));
    assert.ok(!calls.some((a) => a.includes("registry.npmjs.org:443")));
  });

  it("ends before any sandbox when the layer build fails, removing the layered image and leaving no template", async () => {
    const host = sbxHost(
      {},
      { build: { status: 1, stderr: "failed to resolve source metadata\n" } },
    );
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /FAILED {2}layering Claude Code on node:22-bookworm/);
    assert.ok(!sbxCalls(res).some((a) => a[0] === "create" || a[0] === "template"));
    assert.deepEqual(dockerCalls(res).at(-1).slice(0, 3), ["image", "rm", "--force"]);
  });

  it("refuses, before any sandbox, when Docker is not installed to build the template", async () => {
    const host = makeHost("win32", { sbx: sbxAnswers() });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /Docker Sandboxes' template is built with Docker on this machine/);
    assert.ok(!sbxCalls(res).some((a) => a[0] === "create" || a[0] === "template"));
  });

  it("removes the template by its tag when sbx does not list it, and still removes the image", async () => {
    const host = sbxHost({ "--no-input template ls --json": { status: 0, stdout: "[]" } });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 0, res.text);
    const name = sandboxName(sbxCalls(res));
    assert.deepEqual(sbxCalls(res).at(-1), ["template", "rm", "--force", `${name}:sbx`]);
    assert.deepEqual(dockerCalls(res).at(-1), ["image", "rm", "--force", `${name}:sbx`]);
  });

  it("removes the layered image when the template load fails, and creates no sandbox", async () => {
    const host = sbxHost({ "--no-input template load": { status: 1, stderr: "no space left\n" } });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /loading the layered image into Docker Sandboxes/);
    const calls = sbxCalls(res);
    assert.ok(!calls.some((a) => a[0] === "create"));
    assert.ok(!calls.some((a) => a[0] === "template" && a[1] === "rm"), "no template was loaded");
    assert.deepEqual(dockerCalls(res).at(-1).slice(0, 3), ["image", "rm", "--force"]);
  });

  it("allows only the registries for setup, per sandbox, and removes them before the agent step", async () => {
    const res = await run(recipeRepo(VALID), [], { host: sbxHost() });
    const calls = sbxCalls(res);
    const name = sandboxName(calls);
    // The setup rule is the last before the cut's check; the model route's
    // comes after it.
    const check = calls.findIndex((a) => a[0] === "policy" && a[1] === "ls" && a[2] === name);
    const allows = calls.slice(0, check).filter((a) => a[0] === "policy" && a[1] === "allow");
    assert.deepEqual(allows.at(-1), [
      "policy",
      "allow",
      "network",
      "--sandbox",
      name,
      "registry.npmjs.org:80,registry.npmjs.org:443",
    ]);
    for (const a of calls.filter((x) => x[0] === "policy")) {
      assert.ok(a.includes("--sandbox") || a[1] === "ls", `sbx ${a.join(" ")} is not per sandbox`);
      assert.ok(!["init", "reset"].includes(a[1]), "never changes the global policy");
    }
    const cut = calls.slice(0, check).findLastIndex((a) => a[0] === "policy" && a[1] === "rm");
    const agent = calls.findIndex(isAgentStep);
    assert.deepEqual(calls[cut].slice(-3), [
      "--resource",
      "registry.npmjs.org:80,registry.npmjs.org:443",
      "--force",
    ]);
    assert.deepEqual(calls[check], ["policy", "ls", name, "--json"]);
    assert.ok(cut < check && check < agent);
    assert.ok(!calls.some((a) => a[0] === "reset"));
    // Setup steps get no proxy variables: sbx's own host proxy enforces it.
    for (const a of calls.filter((x) => x[0] === "exec")) {
      assert.ok(!a.some((x) => /PROXY=/.test(x)), a.join(" "));
    }
  });

  it("copies in the default branch's tree through a private host file, never a mount", async () => {
    const dir = makeRepo({
      committed: { ".security/scan-recipe.yml": VALID, "src/app.js": "committed\n" },
      working: { "src/app.js": "edited\n" },
    });
    const res = await run(dir, [], { host: sbxHost() });
    assert.equal(res.code, 0, res.text);
    // Streamed to `tar -x` as root over `sbx exec -i`: never through a file in the sandbox that
    // its own user could pre-create or link, never `sbx cp`, never a mount.
    const unpack = sbxCalls(res).find((a) => /^tar -x -f - -C \//.test(a.at(-1)));
    assert.ok(unpack, "no streamed unpack");
    assert.ok(unpack.includes("-i") && unpack.includes("root"), unpack.join(" "));
    assert.ok(!res.shims.some((c) => c[0] === "sbx" && c[2] === "cp" && /in-\d+\.tar/.test(c[3])));
    assert.doesNotMatch(unpack.at(-1), /\/tmp\/agent-kit-in/);
    const stdin = res.shims.find((c) => c[0] === "sbx" && c.some((x) => x?.stdin));
    const tree = tarEntries(readFileSync(join(res.host.dir, stdin.find((x) => x?.stdin).stdin)));
    const app = tree.find((e) => e.name === "workspace/src/app.js");
    assert.equal(app.data.toString("utf8"), "committed" + String.fromCharCode(10));
    // The sandbox's user may write the kit's folders, but never a factory-mode Snapshot or Outbox.
    assert.match(
      unpack.at(-1),
      /-path \/agent-kit\/snapshots .*-path \/agent-kit\/outbox .*-prune/,
    );
    assert.doesNotMatch(unpack.at(-1), /chmod -R a\+rwX [^;]*\/agent-kit/);
    // /agent-kit itself is never loosened: -mindepth 1 keeps it out of the find, so it is never
    // 0777 without the sticky bit between the unpack and the root link script.
    assert.match(unpack.at(-1), /find \/agent-kit -mindepth 1 /);
  });

  it("ends before the agent step when unpacking the copied-in tree fails", async () => {
    const host = sbxHost({ "~tar -x -f -": { status: 2, stderr: "tar: not found\n" } });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /FAILED {2}copying the repository in: tar: not found/);
    assert.ok(!sbxCalls(res).some(isAgentStep));
    assert.equal(untemplated(sbxCalls(res)).at(-1)[0], "rm");
  });

  it("refuses an uninitialised global policy, says what to run, and starts nothing", async () => {
    const host = sbxHost({
      "--no-input policy ls --json": {
        status: 1,
        stderr:
          "error: global network policy has not been initialized\n  try: sbx policy init <allow-all|balanced|deny-all>\n",
      },
    });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(
      res.err,
      /REFUSED {2}Docker Sandboxes' global network policy has not been initialized/,
    );
    assert.match(res.err, /Run `sbx policy init deny-all` yourself/);
    assert.deepEqual(sbxCalls(res).map(sbxVerb), ["version", "policy ls"]);
  });

  it("refuses a global policy with a network allow rule, naming it, and starts nothing", async () => {
    const host = sbxHost({
      "--no-input policy ls --json": {
        status: 0,
        stdout: withRule({ id: "balanced-npm", decision: "allow" }),
      },
    });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /global network policy is not deny-all/);
    assert.match(res.err, /Global allow rules: balanced-npm\./);
    assert.ok(!sbxCalls(res).some((a) => a[0] === "create"));
  });

  it("refuses a policy without the active deny-all rule, or one it cannot read", async () => {
    const noDeny = JSON.parse(SBX_DENY_ALL);
    noDeny.rules = noDeny.rules.filter((r) => r.id !== "default-deny-all");
    for (const stdout of [JSON.stringify(noDeny), "not json\n", '{"rules": "x"}']) {
      const host = sbxHost({ "--no-input policy ls --json": { status: 0, stdout } });
      const res = await run(recipeRepo(VALID), [], { host });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /REFUSED {2}/);
      assert.ok(!sbxCalls(res).some((a) => a[0] === "create"));
    }
  });

  it("refuses an sbx older than 0.55.0, naming the version and the minimum, and starts nothing", async () => {
    for (const stdout of ["sbx version v0.54.0 4bec4a5c\n", "sbx version 0.9.12\n"]) {
      const host = sbxHost({ version: { status: 0, stdout } });
      const res = await run(recipeRepo(VALID), [], { host });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /Docker Sandboxes \(sbx\) 0\.\d+\.\d+ is older than 0\.55\.0/);
      assert.match(res.err, /CVE-2026-136998/);
      assert.deepEqual(sbxCalls(res).map(sbxVerb), ["version"]);
    }
  });

  it("an old sbx, on any platform, is told to upgrade, never to install it or use Docker Desktop", async () => {
    for (const platform of ["darwin", "win32", "linux"]) {
      const host = makeHost(platform, {
        sbx: sbxAnswers({ version: { status: 0, stdout: "sbx version v0.54.0 abc\n" } }),
        docker: docker({ os: "Docker Desktop", kernel: "6.10.14-linuxkit" }),
      });
      const res = await run(recipeRepo(VALID), [], { host });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /Upgrade Docker Sandboxes \(sbx\) to 0\.55\.0 or later/);
      assert.doesNotMatch(res.err, /install it|Install |Docker Desktop/, platform);
    }
  });

  it("refuses an sbx version it cannot read, and accepts 0.55.0 and later", async () => {
    const bad = sbxHost({ version: { status: 0, stdout: "sbx version dev\n" } });
    const res = await run(recipeRepo(VALID), [], { host: bad });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /Could not read the Docker Sandboxes version/);
    const rc = sbxHost({ version: { status: 0, stdout: "sbx version v0.55.0-rc.1 abc\n" } });
    const rcRes = await run(recipeRepo(VALID), [], { host: rc });
    assert.equal(rcRes.code, 1, rcRes.text);
    assert.match(rcRes.err, /0\.55\.0-rc\.1 is older than 0\.55\.0/);
    for (const stdout of [
      "sbx version v0.55.0 abc\n",
      "sbx version v0.55.1-rc.1 abc\n",
      "sbx version v0.60.2 abc\n",
      "sbx version v1.0.0\n",
    ]) {
      const ok = await run(recipeRepo(VALID), [], {
        host: sbxHost({ version: { status: 0, stdout } }),
      });
      assert.equal(ok.code, 0, ok.text);
    }
  });

  it("refuses global sbx secrets, naming the services and never a value, and creates nothing", async () => {
    const stdout = JSON.stringify({
      secrets: [
        { service: "github", scope: "global", value: "ghp_SECRETVALUE123" },
        { service: "anthropic", token: "sk-ant-SECRETVALUE" },
      ],
      custom_secrets: [],
      shadowed_services: [],
      env_only_count: 0,
    });
    const res = await run(recipeRepo(VALID), [], {
      host: sbxHost({ "--no-input secret ls --global --json": { status: 0, stdout } }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /Docker Sandboxes holds credentials/);
    assert.match(res.err, /Global secrets: github, anthropic/);
    assert.match(res.err, /sbx secret set <service> --sandbox <name>/);
    assert.match(res.err, /sbx secret rm <service>/);
    assert.doesNotMatch(res.text, /SECRETVALUE/);
    assert.deepEqual(sbxCalls(res).map(sbxVerb), ["version", "policy ls", "secret ls"]);
  });

  it("refuses shadowed services (named) and host-environment credentials (counted), and a missing or odd field", async () => {
    const base = { secrets: [], custom_secrets: [], shadowed_services: [], env_only_count: 0 };
    const cases = [
      [{ ...base, shadowed_services: ["github"] }, /Shadowed services: github\./, /sbx secret rm/],
      [{ ...base, env_only_count: 2 }, /host environment: 2 /, /unset the API key variables/],
    ];
    for (const [body, want, fix] of cases) {
      const res = await run(recipeRepo(VALID), [], {
        host: sbxHost({
          "--no-input secret ls --global --json": { status: 0, stdout: JSON.stringify(body) },
        }),
      });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, want);
      assert.match(res.err, fix);
      assert.deepEqual(sbxCalls(res).map(sbxVerb), ["version", "policy ls", "secret ls"]);
    }
    const { shadowed_services: _s, ...noShadow } = base;
    const { env_only_count: _e, ...noEnv } = base;
    for (const body of [
      noShadow,
      noEnv,
      { ...base, env_only_count: "0" },
      { ...base, env_only_count: -1 },
    ]) {
      const res = await run(recipeRepo(VALID), [], {
        host: sbxHost({
          "--no-input secret ls --global --json": { status: 0, stdout: JSON.stringify(body) },
        }),
      });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /Could not read the Docker Sandboxes global secrets/);
    }
  });

  it("reports every kind of credential found in one refusal, each with its own fix", async () => {
    const stdout = JSON.stringify({
      secrets: [{ service: "github" }],
      custom_secrets: [],
      shadowed_services: ["openai"],
      env_only_count: 3,
    });
    const res = await run(recipeRepo(VALID), [], {
      host: sbxHost({ "--no-input secret ls --global --json": { status: 0, stdout } }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /Global secrets: github/);
    assert.match(res.err, /sbx secret set <service> --sandbox <name>/);
    assert.match(res.err, /Shadowed services: openai\./);
    assert.match(res.err, /host environment: 3 /);
    assert.match(res.err, /unset the API key variables/);
  });

  it("refuses unreadable sbx secret output, and passes when there are none", async () => {
    for (const answer of [
      { status: 0, stdout: "not json\n" },
      { status: 0, stdout: "" },
      { status: 0, stdout: '{"secrets": "x"}' },
      { status: 1, stderr: "error: daemon not running\n" },
    ]) {
      const res = await run(recipeRepo(VALID), [], {
        host: sbxHost({ "--no-input secret ls --global --json": answer }),
      });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, /Could not read the Docker Sandboxes global secrets/);
      assert.ok(!sbxCalls(res).some((a) => a[0] === "create"));
    }
    const none = await run(recipeRepo(VALID), [], { host: sbxHost() });
    assert.equal(none.code, 0, none.text);
    assert.match(
      none.out,
      /holds no global secrets, shadowed services or credentials from the host environment/,
    );
  });

  it("refuses a dockerfile recipe, whose build would run on the host's Docker, before touching anything", async () => {
    const text = recipe({ drop: ["image"], add: "dockerfile: docker/scan.Dockerfile" });
    const res = await run(recipeRepo(text), [], { host: sbxHost() });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /on Docker Sandboxes its build steps would run on this machine's Docker/);
    assert.deepEqual(sbxCalls(res).map(sbxVerb), ["version"]);
    assert.deepEqual(dockerCalls(res), [], "nothing is pulled or built");
  });

  it("ends before the agent step when the sandbox's policy still allows a host", async () => {
    const host = sbxHost({
      "--no-input policy ls agent-kit-deep-": {
        status: 0,
        stdout: withRule({ scope: "local", decision: "allow", resources: ["evil.example:443"] }),
      },
    });
    const res = await run(recipeRepo(VALID), [], { host });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /the network is not cut: sbx policy ls still allows evil\.example:443/);
    assert.ok(!sbxCalls(res).some(isAgentStep));
    assert.equal(untemplated(sbxCalls(res)).at(-1)[0], "rm");
  });

  it("removes the setup rule and the sandbox on an interrupt during setup", async () => {
    const host = sbxHost({ "~npm ci": { hang: true } });
    const signals = new EventEmitter();
    const res = await run(recipeRepo(VALID), [], {
      host,
      signals,
      onSpawn: (cmd, args, child) => {
        if (cmd === "sbx" && args.at(-1) === "npm ci") {
          child.stdout.once("data", () => signals.emit("SIGINT"));
        }
      },
    });
    assert.equal(res.code, 130, res.text);
    const calls = sbxCalls(res);
    assert.deepEqual(untemplated(calls).slice(-2).map(sbxVerb), ["policy rm network", "rm"]);
    assert.deepEqual(untemplated(calls).at(-1).slice(0, 2), ["rm", "--force"]);
  });

  const outs = [
    ["a folder", tarOf([{ path: "report.md", dir: true }]), /report\.md\/ is not a regular file/],
    [
      "two files",
      tarOf([
        { path: "report.md", data: Buffer.from("a") },
        { path: "x.sh", data: Buffer.from("b") },
      ]),
      /holds 2 files, not one/,
    ],
    [
      "past the report's size",
      Buffer.alloc(MAX_REPORT_BYTES + 1024 * 1024, 0x61),
      /larger than 10 MiB \(read on the host\)/,
    ],
  ];
  for (const [what, tar, why] of outs) {
    it(`refuses a copy-out that is ${what}, and writes no report`, async () => {
      const host = sbxHost({ [COPY_OUT]: { status: 0, base64: tar.toString("base64") } });
      const res = await run(recipeRepo(VALID), [], { host });
      assert.equal(res.code, 1, res.text);
      assert.match(res.err, why);
      assert.equal(readdirSync(res.reportDir).length, 0);
      assert.equal(untemplated(sbxCalls(res)).at(-1)[0], "rm");
    });
  }

  it("streams the report out on sbx exec's output, never through sbx cp", async () => {
    const res = await run(recipeRepo(VALID), [], { host: sbxHost() });
    const calls = sbxCalls(res);
    assert.ok(!calls.some((a) => a[0] === "cp"), calls.map((a) => a.join(" ")).join("\n"));
    const out = calls.filter(
      (a) => a[0] === "exec" && a.at(-1).includes("tar -c -f - -C /agent-kit/out report.md"),
    );
    assert.equal(out.length, 1);
    assert.equal(readFileSync(join(res.reportDir, "report.md"), "utf8"), REPORT_TEXT);
  });
});

describe("on Docker Sandboxes, setup's sandbox is replaced before any service starts (ADR 0047)", () => {
  const STEP = (text) => (a) => a[0] === "exec" && String(a.at(-1)).includes(text);

  it("runs setup alone with the registries, then cuts, renews the sandbox and runs start, ready and seed in the fresh one", async () => {
    const res = await run(recipeRepo(VALID), [], { host: sbxHost() });
    assert.equal(res.code, 0, res.text);
    const calls = sbxCalls(res);
    const at = (pred) => calls.findIndex(pred);
    const setup = at(STEP("npm ci"));
    const cut = at((a) => a[0] === "policy" && a[1] === "rm");
    const removed = at((a) => a[0] === "rm");
    const created = calls.findIndex((a, i) => i > removed && a[0] === "create");
    const start = at(STEP("npm run start"));
    assert.ok(
      setup >= 0 && setup < cut && cut < removed && removed < created && created < start,
      JSON.stringify(calls.map(sbxVerb)),
    );
    for (const text of ["npm run start", "curl --fail", "npm run seed"]) {
      assert.ok(at(STEP(text)) > created, text);
    }
    const rules = calls.filter((a) => a[0] === "policy" && a[1] === "allow").map((a) => a.at(-1));
    assert.equal(rules.length, 2);
    assert.match(rules[1], /^localhost:\d+$/);
    assert.ok(calls.findIndex((a, i) => i > cut && a[0] === "policy" && a[1] === "allow") > start);
    assert.match(
      res.out,
      /the setup sandbox is removed, with every process and connection setup left/,
    );
  });

  it("carries the workspace and the recipe's setup_paths over, and the grounding goes into the fresh sandbox", async () => {
    const res = await run(
      recipeRepo(recipe({ add: "setup_paths:\n  - /root/.cache/ms-playwright" })),
      [],
      { host: sbxHost() },
    );
    assert.equal(res.code, 0, res.text);
    const calls = sbxCalls(res);
    const carry = calls.find(STEP("exec tar -c -f - --exclude=workspace/.git"));
    assert.match(String(carry.at(-1)), /'root\/.cache\/ms-playwright'/);
    const created = calls.findLastIndex((a) => a[0] === "create");
    const groundingIn = res.out.indexOf("grounding source(s) to");
    assert.ok(groundingIn > res.out.indexOf("the setup sandbox is removed"), res.out);
    assert.ok(created > calls.indexOf(carry));
  });
});

describe("the workflow's final status, on the sbx driver", () => {
  const empty = tarOf([{ path: "report.md", data: Buffer.alloc(0) }]).toString("base64");

  it("fails a scan whose agent exits 0 leaving an empty report", async () => {
    const res = await run(recipeRepo(VALID), [], {
      host: sbxHost({ [COPY_OUT]: { status: 0, base64: empty } }),
    });
    assert.equal(res.code, 0, res.text);
    assert.equal(readFileSync(join(res.reportDir, "report.md")).length, 0);
    assert.deepEqual(workflowStatus(res), {
      code: 1,
      lines: ["Deep scan: the scan ended without writing a report; nothing was filed."],
    });
  });

  it("still exits 3 when a limit stops a run with an empty report, and fails the status", async () => {
    const res = await run(recipeRepo(VALID), ["--max-turns", "7"], {
      host: sbxHost({
        [COPY_OUT]: { status: 0, base64: empty },
        "~set -eu": {
          status: 1,
          stdout: "agent-kit-deep-scan: Claude Code reached its turn limit\n",
          stderr: "Error: Reached max turns (7)\n",
        },
      }),
    });
    assert.equal(res.code, 3, res.text);
    assert.equal(
      readFileSync(join(res.reportDir, "report.md"), "utf8"),
      "- **Stopped:** turns\n\n",
    );
    const status = workflowStatus(res);
    assert.equal(status.code, 1);
    assert.ok(
      status.lines.includes(
        "Deep scan: a limit stopped the run (its Stopped: line above names it).",
      ),
    );
  });

  it("passes a valid report once it is filed, and fails when the publisher reports a mismatch", async () => {
    const res = await run(recipeRepo(VALID), [], {
      host: sbxHost({ [COPY_OUT]: { status: 0, base64: reportTar(HEADER_REPORT) } }),
    });
    assert.equal(res.code, 0, res.text);
    assert.deepEqual(workflowStatus(res), {
      code: 0,
      lines: ["Deep scan: the report was filed as a private draft advisory."],
    });
    assert.deepEqual(workflowStatus(res, { mismatch: true }), {
      code: 1,
      lines: [
        "Deep scan: the report was filed as a private draft advisory.",
        "Deep scan: the filed report does not follow report-format.md; read the draft advisory.",
      ],
    });
  });
});
