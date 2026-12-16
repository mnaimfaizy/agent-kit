// Contract for the Cursor CLI Harness adapter (cli/src/harness/cursor.mjs) and
// the weaker form of ADR 0025 around it: the launch plan, the allowlist route
// that stands in for the model proxy, the key-in-result check, the refusals
// and the `tried` cap.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { agentScript } from "../cli/src/deep-scan/agent.mjs";
import { dockerDriver } from "../cli/src/deep-scan/docker-driver.mjs";
import { sbxDriver } from "../cli/src/deep-scan/sbx-driver.mjs";
import { ADAPTERS } from "../cli/src/harness/adapters.mjs";
import { cursor, FACTS, GROK_VERSION, HOSTS, VERSION_FORM } from "../cli/src/harness/cursor.mjs";
import { withoutCredentials } from "../cli/src/deep-scan/credential.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { buildHarnesses, readHarnesses } from "../cli/src/harness/facts.mjs";
import { resolveHarness } from "../cli/src/harness/resolve.mjs";
import { LEVEL_CAPS, SUPPORT_LEVELS, SUPPORT_TABLE } from "../cli/src/harness/support-levels.mjs";
import {
  egressHosts,
  holdsKey,
  keyForms,
  openEgressRoute,
  refuseHeldKey,
  routeSentence,
  scanBundleForKey,
} from "../cli/src/stage/egress-route.mjs";
import { briefPreamble as implementBrief } from "../cli/src/stage/implement.mjs";
import { briefPreamble as planBrief } from "../cli/src/stage/plan.mjs";
import { briefPreamble as reviewBrief } from "../cli/src/stage/review.mjs";

const KEY = "crsr_0123456789abcdef0123456789abcdef0123456789abcdef";
const REQUEST = {
  stage: "plan",
  proxyUrl: "http://10.0.0.1:5",
  briefPath: "/agent-kit/in/prompt.md",
  kitDir: "/agent-kit",
  callerKey: KEY,
};

describe("the Cursor CLI launch plan", () => {
  const plan = cursor(REQUEST);

  it("is registered as the cursor harness, pinned by image", () => {
    assert.equal(ADAPTERS.cursor, cursor);
    assert.match(
      plan.installLayer.image,
      /^ghcr\.io\/mnaimfaizy\/agent-kit-sandbox-cursor@sha256:[0-9a-f]{64}$/,
    );
    assert.equal(plan.identity.name, "cursor");
  });

  it("has no model proxy: its route is the egress allowlist, to Cursor's hosts", () => {
    assert.equal(plan.modelRoute.profile, null);
    assert.deepEqual(egressHosts(plan), [...HOSTS]);
    assert.ok(
      HOSTS.every((h) => /^([a-z0-9]+\.)+cursor\.sh$/.test(h)),
      "exact Cursor hosts, no wildcard",
    );
    assert.ok(!HOSTS.includes("downloads.cursor.com"), "no update host");
    assert.ok(
      HOSTS.every((h) => !/(^|\.)(x\.ai|grok\.com|spacexsi\.com)$/.test(h)),
      "no host of grok 2.x or of browser sign-in",
    );
    assert.equal(egressHosts(ADAPTERS.gemini({})), null);
  });

  it("allows the one NAL host a live run needed, agentn.global.api5, and not its siblings", () => {
    assert.ok(HOSTS.includes("agentn.global.api5.cursor.sh"));
    assert.ok(egressHosts(plan).includes("agentn.global.api5.cursor.sh"));
    for (const sibling of ["agent.api5.cursor.sh", "agentn.api5.cursor.sh"]) {
      assert.ok(!HOSTS.includes(sibling), sibling);
      assert.ok(!egressHosts(plan).includes(sibling), sibling);
    }
  });

  it("puts the one secret, the key itself, in the sandbox, and scrubs it from the Launcher", () => {
    assert.deepEqual(plan.credentials.accepted["api-key"], {
      secret: "cursor_api_key",
      env: "CURSOR_API_KEY",
      placeholder: KEY,
    });
    assert.deepEqual(plan.credentials.scrub, ["CURSOR_API_KEY"]);
    assert.ok(plan.launch.env.includes(`CURSOR_API_KEY=${KEY}`));
    assert.ok(!JSON.stringify(cursor({})).includes("crsr_"), "no key without one passed");
    assert.throws(() => cursor({ credentialKind: "subscription" }), /credential kind/);
  });

  it("sends its traffic through the allowlist proxy and loads no checkout config", () => {
    for (const v of ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY"]) {
      assert.ok(plan.launch.env.includes(`${v}=http://10.0.0.1:5`));
    }
    assert.equal(plan.launch.removeCheckoutConfig, true);
    assert.deepEqual(plan.checkoutConfig, [".cursor", ".cursorrules", ".agents/skills", ".env"]);
    const config = JSON.parse(plan.launch.files[0].text);
    assert.deepEqual(config.permissions.deny, ["WebFetch(*)", "WebSearch(*)"]);
    assert.equal(plan.launch.files[0].path, "/agent-kit/cursor/cli-config.json");
    assert.ok(plan.launch.env.includes("CURSOR_CONFIG_DIR=/agent-kit/cursor"));
  });

  it("launches headless with the prompt as its one argument, and has no turn limit", () => {
    const [sh, c, script] = plan.launch.argv;
    assert.deepEqual([sh, c], ["sh", "-c"]);
    assert.equal(
      script,
      'exec cursor-agent -p --force --trust --output-format text "$(cat /agent-kit/in/prompt.md)"',
    );
    assert.match(cursor({ ...REQUEST, model: "gpt-5" }).launch.argv[2], / --model 'gpt-5' /);
    assert.equal(plan.stops.turnCap, null);
    assert.equal(plan.launch.stdin, null);
  });

  it("runs under the Launcher's agent script", () => {
    const script = agentScript({ plan, report: "/agent-kit/out/r.json", workspace: "/workspace" });
    assert.match(script, /rm -rf -- \.\/\.cursor /);
    assert.match(script, /cursor\/cli-config\.json/);
  });

  it("publishes a secret with where to get it, on the Grok Build dashboard", () => {
    const { whereToGet } = FACTS.secrets[0];
    assert.match(whereToGet, /^Create .*https:\/\/grok\.com\/dashboard\/api-keys/);
    assert.match(whereToGet, /"Sign in to the Cursor CLI and SDK"/);
  });

  it("pins the legacy Cursor CLI, never grok 2.x, and leaves no channel switch record", () => {
    assert.match(plan.identity.version, VERSION_FORM);
    assert.doesNotMatch("2.0.9", VERSION_FORM);
    assert.match("2.0.9", GROK_VERSION);
    assert.doesNotMatch(plan.identity.version, GROK_VERSION);
    assert.deepEqual(
      plan.launch.files.map((f) => f.path),
      ["/agent-kit/cursor/cli-config.json"],
      "the run's CURSOR_CONFIG_DIR holds no grok-switch.json",
    );
  });

  it("checks the image build with the same version patterns", () => {
    const dockerfile = readFileSync("docker/harness-images/cursor.Dockerfile", "utf8");
    assert.ok(dockerfile.includes(`grep -Eqx '${VERSION_FORM.source.slice(1, -1)}'`));
    assert.ok(dockerfile.includes(`grep -Eqi '${GROK_VERSION.source}'`));
  });

  it("is the host list the docs and the threat model name", () => {
    const named = (path, from, to) => {
      const text = readFileSync(path, "utf8");
      const start = text.indexOf(from);
      assert.ok(start >= 0, `${path}: ${from}`);
      const span = text.slice(start, text.indexOf(to, start));
      return [...span.matchAll(/`([a-z0-9.]+\.cursor\.sh)`/g)].map((m) => m[1]);
    };
    assert.deepEqual(named("docs/harnesses.md", "allowlist proxy: `", "port 443"), [...HOSTS]);
    assert.deepEqual(
      named("security/threat-model.md", "egress reaching anything but", "on port 443"),
      [...HOSTS],
    );
  });
});

describe("Cursor CLI's Support Level", () => {
  it("is capped at tried, and the table holds the cap", () => {
    assert.equal(LEVEL_CAPS.cursor, "tried");
    for (const [stage, cell] of Object.entries(SUPPORT_TABLE.cursor)) {
      assert.ok(SUPPORT_LEVELS.indexOf(cell.level) <= SUPPORT_LEVELS.indexOf("tried"));
      assert.equal(cell.level, stage === "plan" ? "tried" : "documented", stage);
    }
  });

  it("holds plan at tried on the real-backend run", () => {
    assert.match(SUPPORT_TABLE.cursor.plan.run, /\/actions\/runs\/47244849657$/);
  });

  it("is wired for plan, implement and review alone, and published so", () => {
    const wired = Object.entries(SUPPORT_TABLE.cursor)
      .filter(([, c]) => c.wired)
      .map(([s]) => s);
    assert.deepEqual(wired.sort(), ["implement", "plan", "review"]);
    assert.deepEqual(readHarnesses(), buildHarnesses(), "harnesses.json is the generator's");
    assert.equal(readHarnesses().harnesses.cursor.levelCap, "tried");
  });
});

describe("Cursor CLI's refusals", () => {
  const env = { AGENT_KIT_HARNESS: "cursor" };
  it("runs plan, implement and review", () => {
    for (const stage of ["plan", "implement", "review"]) {
      assert.deepEqual(resolveHarness({ stage, env }), {
        harness: "cursor",
        from: "AGENT_KIT_HARNESS",
      });
    }
  });
  it("is refused, with a named cause, on review response, security audit and Deep scan", () => {
    assert.match(
      resolveHarness({ stage: "review-response", env }).refused,
      /no Review response.*beside the key/,
    );
    assert.match(resolveHarness({ stage: "security-audit", env }).refused, /static security audit/);
    assert.match(resolveHarness({ stage: "deep-scan", env }).refused, /Deep scan/);
  });
});

describe("the key in a result", () => {
  it("is found verbatim and in the usual encodings, and not in clean text", () => {
    for (const leak of [
      `token ${KEY} here`,
      [...KEY].reverse().join(""),
      Buffer.from(KEY).toString("hex"),
      encodeURIComponent(KEY),
      Buffer.from(KEY).toString("base64"),
      Buffer.from(`x${KEY}`).toString("base64"),
      Buffer.from(`xy${KEY}`).toString("base64"),
      Buffer.from(KEY).toString("base64url"),
      [...KEY].join(" "),
    ]) {
      assert.ok(holdsKey(Buffer.from(leak), KEY), leak.slice(0, 20));
    }
    assert.ok(!holdsKey(Buffer.from('{"verdict":"approve","notes":"all good"}'), KEY));
    assert.ok(keyForms(KEY).every((f) => f.length >= 8));
  });
});

describe("the egress route", () => {
  it("is the allowlist proxy, to Cursor's hosts alone, and fails if the driver finds more open", async () => {
    let started;
    const driver = {
      async openModelRoute(start) {
        started = await start("127.0.0.1");
        return { url: `http://127.0.0.1:${started.port}`, note: "n" };
      },
      egressLeft: async () => null,
    };
    const { route, proxy } = await openEgressRoute({ driver, hosts: [...HOSTS] });
    // A plain request for a host off the list is refused, and named.
    const statusOf = (url) =>
      new Promise((resolve) => {
        request({ host: "127.0.0.1", port: started.port, path: url }, (res) => {
          res.resume();
          resolve(res.statusCode);
        }).end();
      });
    assert.equal(await statusOf("http://example.com/x"), 403);
    assert.match(proxy.summary(), /refused example\.com/);
    // agentn.global.api5 is on the list; its siblings are not.
    for (const sibling of ["agent.api5.cursor.sh", "agentn.api5.cursor.sh"]) {
      assert.equal(await statusOf(`http://${sibling}/x`), 403, sibling);
      assert.match(proxy.summary(), new RegExp(`[ ,]${sibling.replaceAll(".", "\\.")}(,|$)`));
    }
    assert.equal(proxy.credentialRefused(), false);
    assert.match(route.url, /^http:\/\/127\.0\.0\.1:/);
    await proxy.close();
    await assert.rejects(
      openEgressRoute({
        driver: { ...driver, egressLeft: async () => "port 80 is open" },
        hosts: ["api2.cursor.sh"],
      }),
      /more than the allowlist route is open/,
    );
    await started.close(); // the proxy the failed route left, which a driver closes
  });
});

describe("the host scan's environment", () => {
  it("is git's variables alone: no credential from the process reaches the git processes", async () => {
    const seen = [];
    const base = systemRunner;
    const runner = withoutCredentials(
      Object.assign((cmd, args, opts) => base(cmd, args, opts), {
        start: (cmd, args, opts) => {
          seen.push(opts.env);
          return base.start(cmd, args, opts);
        },
      }),
      [process.env],
      ["MY_OTHER_SECRET"],
    );
    const had = [process.env.CURSOR_API_KEY, process.env.MY_OTHER_SECRET];
    process.env.CURSOR_API_KEY = KEY;
    process.env.MY_OTHER_SECRET = "s3cret-value";
    try {
      await assert.rejects(
        scanBundleForKey({
          runner,
          bundle: Buffer.from("garbage"),
          root: ".",
          commit: "abc",
          credential: KEY,
        }),
      );
    } finally {
      for (const [name, v] of [
        ["CURSOR_API_KEY", had[0]],
        ["MY_OTHER_SECRET", had[1]],
      ]) {
        if (v === undefined) delete process.env[name];
        else process.env[name] = v;
      }
    }
    assert.ok(seen.length > 0);
    for (const env of seen) {
      for (const name of ["CURSOR_API_KEY", "MY_OTHER_SECRET"]) assert.equal(env[name], undefined);
      assert.ok(Object.values(env).every((v) => v === undefined || !String(v).includes(KEY)));
      assert.equal(env.GIT_NO_REPLACE_OBJECTS, "1");
    }
  });
});

describe("refusing a held key", () => {
  const definition = { WRITES_BUNDLE: true };
  it("fails a Stage result that holds the key, naming nothing of it", async () => {
    await assert.rejects(
      () =>
        refuseHeldKey({
          runner: systemRunner,
          definition,
          root: ".",
          commit: "abc",
          credential: KEY,
          result: Buffer.from(`## Agent plan
${KEY}`),
          bundle: null,
        }),
      (e) => e.lines.join("\n").includes("Stage result") && !e.lines.join("\n").includes(KEY),
    );
  });

  it("checks no commits for a Stage that writes none, or made none", async () => {
    for (const [def, bundle] of [
      [{ WRITES_BUNDLE: false }, Buffer.from("not read")],
      [definition, null],
    ]) {
      await refuseHeldKey({
        runner: systemRunner,
        definition: def,
        root: "/nowhere",
        commit: "abc",
        credential: KEY,
        result: Buffer.from("ok"),
        bundle,
      });
    }
  });

  it("never runs through the sandbox driver: the signature takes none", () => {
    assert.equal(refuseHeldKey.length, 1);
    assert.ok(!/driver/.test(refuseHeldKey.toString()));
    assert.ok(!/driver/.test(scanBundleForKey.toString()));
  });
});

describe("what the Stage briefs say of the route out", () => {
  it("names the allowlist proxy and the key's rule on Cursor, the model proxy elsewhere", () => {
    assert.match(routeSentence(cursor({})), /allowlist proxy.*never write it/);
    assert.equal(
      routeSentence(ADAPTERS.gemini({})),
      "Your only network route is the Launcher's model proxy",
    );
    for (const stage of [planBrief, reviewBrief, implementBrief]) {
      assert.match(stage(cursor({})), /allowlist proxy/);
      assert.match(stage(ADAPTERS.codex({})), /Launcher's model proxy, and the harness's own/);
    }
  });
});

describe("the key stays off every spawned command line", () => {
  const run = async (make, envFlag) => {
    const spawned = [];
    const call = async (cmd, args, opts = {}) => {
      spawned.push({ cmd, args, env: opts.env ?? {} });
      return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    };
    const plan = cursor(REQUEST);
    const driver = make({ call, plan });
    await driver.exec("true", { env: plan.launch.env });
    const exec = spawned.find((c) => c.args.includes("exec"));
    assert.ok(exec.args.includes(envFlag));
    assert.ok(exec.args.includes("CURSOR_API_KEY"), "the name alone");
    assert.equal(exec.env.CURSOR_API_KEY, KEY, "the value, in that child's environment");
    for (const c of spawned) assert.ok(!c.args.join(" ").includes(KEY), `${c.cmd} argv`);
  };

  it("on docker", () =>
    run(
      ({ call, plan }) =>
        dockerDriver({ runtime: { id: "gvisor", dockerRuntime: "runsc" }, id: "0123", call, plan }),
      "--env",
    ));
  it("on sbx", () => run(({ call, plan }) => sbxDriver({ id: "0123", call, plan }), "-e"));
});

describe("the commit key check, run for real on the host", () => {
  const git = (cwd, ...args) => {
    const r = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const scan = async (files, attributes, tamper) => {
    const dir = mkdtempSync(join(tmpdir(), "key-scan-"));
    try {
      git(dir, "init", "-q");
      git(dir, "config", "user.email", "a@b.c");
      git(dir, "config", "user.name", "a");
      writeFileSync(join(dir, "README"), "base\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "base");
      const base = git(dir, "rev-parse", "HEAD");
      for (const [name, data] of Object.entries(files)) {
        mkdirSync(join(dir, name, ".."), { recursive: true });
        writeFileSync(join(dir, name), data);
      }
      if (attributes) writeFileSync(join(dir, ".gitattributes"), attributes);
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "agent");
      tamper?.(dir, (...a) => git(dir, ...a));
      const bundle = join(dir, "..", `agent-${Date.now()}-${Math.random()}.bundle`);
      git(dir, "bundle", "create", "-q", bundle, `^${base}`, "HEAD");
      const data = readFileSync(bundle);
      rmSync(bundle, { force: true });
      return await scanBundleForKey({
        runner: systemRunner,
        bundle: data,
        root: dir,
        commit: base,
        credential: KEY,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("finds the key in a text file, a binary file, and behind a -diff attribute", async () => {
    assert.equal(await scan({ "a.txt": `k=${KEY}\n` }), "key");
    assert.equal(
      await scan({ "a.bin": Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(KEY)]) }),
      "key",
    );
    assert.equal(await scan({ "secret.txt": `k=${KEY}\n` }, "secret.txt -diff\n"), "key");
    assert.equal(await scan({ "a.txt": "nothing here\n" }), null);
  });

  it("finds the key in a replaced blob, and in a commit message, as the real bytes", async () => {
    assert.equal(
      await scan({ "a.txt": `k=${KEY}\n` }, undefined, (dir, g) => {
        writeFileSync(join(dir, "c.tmp"), "clean\n");
        g("replace", g("rev-parse", "HEAD:a.txt"), g("hash-object", "-w", "c.tmp"));
      }),
      "key",
    );
    assert.equal(
      await scan({ "a.txt": "fine\n" }, undefined, (_dir, g) => {
        const msg = g(
          "commit-tree",
          g("rev-parse", "HEAD^{tree}"),
          "-p",
          g("rev-parse", "HEAD^"),
          "-m",
          `msg ${KEY}`,
        );
        g("reset", "-q", "--hard", msg);
      }),
      "key",
    );
  });

  it("removes its temporary repository, clean or not", async () => {
    const before = readdirSync(tmpdir()).filter((n) => n.startsWith("agent-kit-key-scan-"));
    await scan({ "a.txt": `k=${KEY}\n` });
    await scan({ "a.txt": "x\n" });
    const after = readdirSync(tmpdir()).filter((n) => n.startsWith("agent-kit-key-scan-"));
    assert.deepEqual(after, before);
  });

  it("refuses a bundle that ships refs/replace, and fails closed on one it cannot read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "key-scan-"));
    try {
      git(dir, "init", "-q");
      git(dir, "config", "user.email", "a@b.c");
      git(dir, "config", "user.name", "a");
      writeFileSync(join(dir, "f"), "1\n");
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "base");
      const base = git(dir, "rev-parse", "HEAD");
      writeFileSync(join(dir, "f"), "2\n");
      git(dir, "commit", "-qam", "agent");
      const other = git(
        dir,
        "commit-tree",
        git(dir, "rev-parse", "HEAD^{tree}"),
        "-p",
        base,
        "-m",
        "x",
      );
      const head = git(dir, "rev-parse", "HEAD");
      git(dir, "replace", head, other);
      git(
        dir,
        "bundle",
        "create",
        "-q",
        join(dir, "b"),
        `^${base}`,
        "HEAD",
        `refs/replace/${head}`,
      );
      assert.equal(
        await scanBundleForKey({
          runner: systemRunner,
          bundle: readFileSync(join(dir, "b")),
          root: dir,
          commit: base,
          credential: KEY,
        }),
        "replaced",
      );
      await assert.rejects(
        () =>
          scanBundleForKey({
            runner: systemRunner,
            bundle: Buffer.from("garbage"),
            root: dir,
            commit: base,
            credential: KEY,
          }),
        /could not be read/,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
