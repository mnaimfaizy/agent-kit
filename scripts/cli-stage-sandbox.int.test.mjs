// Contract for the Sandbox image and the setup inside the sandbox (#468,
// ADRs 0025 and 0029): `agent-kit stage implement` with `--sandbox-image`,
// `--setup-registries` and `--setup-commands`, and its verify run
// (`--verify-commands`), which starts no agent. Git runs for real and the
// runtime CLIs are fake shims behind the CLI's real process allowlist.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { claudeCode } from "../cli/src/harness/claude-code.mjs";
import {
  copiedIn,
  CUT_PASS,
  isAgentStep,
  lifecycle,
  MODEL_PASS,
  PROBE_PASS,
  probeOut,
  REAL_KEY,
  stdinOf,
  tmp,
} from "./cli-deep-scan-fixtures.mjs";
import { auditRepo, CARRY, carryTar, runStage, stageHost } from "./cli-stage-fixtures.mjs";

const RESULT = JSON.stringify({ title: "Add the thing", body: "It adds the thing." });
const BUNDLE = "# v2 git bundle\nBUNDLE-MARKER\n";
const DIGEST = `node@sha256:${"a".repeat(64)}`;
const PRIVATE = `ghcr.io/acme/toolchain@sha256:${"b".repeat(64)}`;

let n = 0;
const file = (text) => {
  const path = join(tmp, `commands-${n++}.sh`);
  writeFileSync(path, text);
  return path;
};

const inspect = (...digests) => ({
  "image inspect": { status: 0, stdout: `${JSON.stringify(digests)}\n` },
});

const registryProbes = {
  "~-probe-setup --label": { status: 0, stdout: probeOut(PROBE_PASS) },
  "~-probe-cut --label": { status: 0, stdout: probeOut(CUT_PASS) },
  "~-probe-model --label": { status: 0, stdout: probeOut(MODEL_PASS) },
};

const host = (extra = {}) =>
  stageHost({
    report: RESULT,
    resultName: "implement.json",
    bundle: BUNDLE,
    extra,
  });

const implement = (args = [], options = {}) =>
  runStage(auditRepo(), args, {
    command: ["stage", "implement"],
    host: host(),
    provingRun: false,
    bundle: true,
    ...options,
  });

/** The script of each `docker exec`, in order. */
const scripts = (res) =>
  lifecycle(res)
    .filter((a) => a[0] === "exec")
    .map((a) => a.at(-1));
const at = (res, text) => scripts(res).findIndex((s) => s.includes(text));
const SETUP_RUN = "/agent-kit/setup/setup.sh >";
const VERIFY_RUN = "/agent-kit/setup/verify.sh >";

describe("the Sandbox image", () => {
  it("is the kit's Harness image when none is named", async () => {
    const res = await implement();
    assert.equal(res.code, 0, res.text);
    const { image } = claudeCode({ stage: "implement" }).installLayer;
    assert.deepEqual(lifecycle(res)[3], ["pull", image]);
    assert.ok(
      !lifecycle(res).some(
        (a) => a[0] === "build" && a.includes("--tag") && a.some((x) => /-base$/.test(x)),
      ),
    );
  });

  it("logs the digest a tag resolves to and layers the harness on it, once", async () => {
    const res = await implement(["--sandbox-image", "node:22-bookworm"], {
      host: host(inspect(DIGEST)),
    });
    assert.equal(res.code, 0, res.text);
    assert.ok(res.out.includes(`Sandbox image: node:22-bookworm resolved to ${DIGEST}.`), res.out);
    const layers = lifecycle(res).filter(
      (a) => a[0] === "build" && !a.some((x) => String(x).includes("relay")),
    );
    const layered = layers.filter((a) =>
      stdinOf(res, (b) => b.join(" ") === a.join(" "))
        ?.toString("utf8")
        .startsWith(`FROM ${DIGEST}\n`),
    );
    assert.equal(layered.length, 1, "one local build");
    const dockerfile = stdinOf(res, (b) => b.join(" ") === layered[0].join(" ")).toString("utf8");
    assert.match(
      dockerfile,
      /COPY --from=\S+@sha256:[0-9a-f]{64} \/opt\/agent-kit \/opt\/agent-kit/,
    );
    // Pulled once, by the Launcher; the driver's own pull is not repeated.
    assert.equal(lifecycle(res).filter((a) => a[0] === "pull" && a[1] === DIGEST).length, 0);
  });

  it("uses the copy a trusted step pulled when the registry refuses the Launcher", async () => {
    const res = await implement(["--sandbox-image", PRIVATE], {
      host: host({
        ...inspect(PRIVATE),
        [`pull ${PRIVATE}`]: { status: 1, stderr: "unauthorized" },
      }),
    });
    assert.equal(res.code, 0, res.text);
    assert.match(res.out, /already on this machine/);
  });

  it("fails when the image can neither be pulled nor found", async () => {
    const res = await implement(["--sandbox-image", "ghcr.io/acme/gone:1"], {
      host: host({
        "pull ghcr.io/acme/gone:1": { status: 1, stderr: "not found" },
        "image inspect": { status: 1, stderr: "No such image" },
      }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /^FAILED {2}.*ghcr\.io\/acme\/gone:1/m);
    assert.ok(!lifecycle(res).some(isAgentStep));
  });

  it("refuses a reference that is not one image", async () => {
    for (const bad of ["--help", "node:22 alpine", "node\nRUN x"]) {
      const res = await implement([`--sandbox-image=${bad}`]);
      assert.equal(res.code, 2, res.text);
      assert.match(res.err, /--sandbox-image/);
    }
  });

  it("is refused on a Stage that takes none", async () => {
    const res = await runStage(auditRepo(), ["--sandbox-image", "node:22"]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /takes no --sandbox-image/);
  });
});

describe("setup inside the sandbox", () => {
  const setup = (extra = []) => [
    "--setup-commands",
    file("npm ci\n"),
    "--setup-registries",
    "registry.npmjs.org\npypi.org\n",
    ...extra,
  ];

  it("runs setup_commands before the cut, with egress to the registries alone", async () => {
    const res = await implement(setup(), { host: host(registryProbes) });
    assert.equal(res.code, 0, res.text);
    const calls = lifecycle(res);
    const run = calls.findIndex((a) => a.at(-1).includes(SETUP_RUN));
    const cut = calls.findIndex((a) => a[0] === "rm" && a.at(-1).endsWith("-relay-setup"));
    const agent = calls.findIndex(isAgentStep);
    assert.ok(run !== -1 && run < cut && cut < agent, `${run} ${cut} ${agent}`);
    assert.ok(
      calls[run].some((x) => /^HTTPS_PROXY=http:\/\//.test(x)),
      "the proxy's variables",
    );
    assert.ok(calls[run].includes("CI=true"));
    assert.ok(!calls[run].some((x) => x.includes(REAL_KEY)));
    assert.ok(!calls[agent].some((x) => /^HTTPS?_PROXY=/i.test(x)), "no proxy for the agent");
    assert.match(res.out, /egress limited to registry\.npmjs\.org, pypi\.org/);
    const copied = copiedIn(res).find((e) => e.name === "agent-kit/setup/setup.sh");
    assert.equal(copied.data.toString("utf8"), "npm ci\n");
  });

  it("puts the checkout back, without any harness config setup made, before the agent", async () => {
    const res = await implement(setup(), { host: host(registryProbes) });
    const restore = at(res, "-prune -exec rm -rf");
    assert.ok(restore > at(res, SETUP_RUN));
    assert.ok(restore < at(res, "set -eu\n"));
    assert.match(scripts(res)[restore], /\.claude/);
    assert.match(scripts(res)[restore], /CLAUDE\.md/);
    const workspaces = copiedIn(res).filter((e) => e.name === "workspace/src/app.js");
    assert.equal(workspaces.length, 2);
  });

  it("gives setup no network without registries", async () => {
    const res = await implement(["--setup-commands", file("make\n")]);
    assert.equal(res.code, 0, res.text);
    const call = lifecycle(res).find((a) => a.at(-1).includes(SETUP_RUN));
    assert.ok(!call.some((x) => /^HTTPS?_PROXY=/i.test(x)));
    assert.ok(!lifecycle(res).some((a) => a.join(" ").includes("-relay-setup")));
  });

  it("opens no network where there is no setup to use it", async () => {
    const res = await implement(["--setup-registries", "registry.npmjs.org"]);
    assert.equal(res.code, 0, res.text);
    assert.ok(!lifecycle(res).some((a) => a.join(" ").includes("-relay-setup")));
  });

  it("stops the run, starting no agent, when setup fails", async () => {
    const res = await implement(["--setup-commands", file("false\n")], {
      host: host({ [`~${SETUP_RUN}`]: { status: 7, stdout: "SETUP-OUTPUT\n" } }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /^FAILED {2}setup_commands exited 7/m);
    assert.match(res.out, /SETUP-OUTPUT/);
    assert.ok(!lifecycle(res).some(isAgentStep));
  });

  it("keeps output from being read as a workflow command", async () => {
    const res = await implement(["--setup-commands", file("x\n")], {
      host: host({ [`~${SETUP_RUN}`]: { status: 0, stdout: "::add-mask::x\n" } }),
    });
    assert.doesNotMatch(res.out, /^::add-mask::/m);
    assert.match(res.out, /add-mask::x/);
  });

  it("tells the agent the setup has run", async () => {
    const res = await implement(["--setup-commands", file("x\n")]);
    const brief = copiedIn(res).find((e) => e.name === "agent-kit/in/brief.md");
    const text = brief.data.toString("utf8");
    assert.match(text, /setup commands ran in a container of their own/);
    // What crossed is named, and nothing more is claimed of it.
    assert.match(
      text,
      /Only the workspace, with what they installed in it, and the paths the caller declared came over/,
    );
  });

  for (const bad of ["https://evil.example/x", "-h", "a b/c"]) {
    it(`refuses ${JSON.stringify(bad)} as a registry`, async () => {
      const res = await implement([`--setup-registries=${bad}`]);
      assert.equal(res.code, 2, res.text);
      assert.match(res.err, /--setup-registries/);
    });
  }

  it("refuses a setup file that is not there", async () => {
    const res = await implement(["--setup-commands", join(tmp, "nothing.sh")]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /--setup-commands/);
  });
});

describe("setup in a container of its own (ADR 0047)", () => {
  const setup = (extra = []) => ["--setup-commands", file("npm ci\n"), ...extra];
  const SANDBOX_RUN = (a) => a[0] === "run" && a.includes("sleep");
  const carryAt = (res) =>
    lifecycle(res).findIndex((a) => a.at(-1).includes("--exclude=workspace/.git"));

  it("takes what crosses out, cuts the network, removes the setup container and starts a fresh one", async () => {
    const res = await implement(setup(), {});
    assert.equal(res.code, 0, res.text);
    const calls = lifecycle(res);
    const run = calls.findIndex((a) => a.at(-1).includes(SETUP_RUN));
    const carry = carryAt(res);
    // The cut, checked from the host: no relay was started, so the probe alone.
    const cut = calls.findIndex((a) => a.some((x) => x.endsWith("-probe-cut")));
    const removed = calls.findIndex(
      (a, i) =>
        i > cut &&
        a[0] === "rm" &&
        a.includes("--force") &&
        /^agent-kit-deep-[0-9a-f]{12}$/.test(a.at(-1)),
    );
    const starts = calls.map((a, i) => (SANDBOX_RUN(a) ? i : -1)).filter((i) => i !== -1);
    const agent = calls.findIndex(isAgentStep);
    assert.equal(starts.length, 2, "two containers");
    assert.ok(
      starts[0] < run && run < carry && carry < cut && cut < removed,
      `${run} ${carry} ${cut} ${removed}`,
    );
    assert.ok(removed < starts[1] && starts[1] < agent, `${removed} ${starts[1]} ${agent}`);
    // The second starts from the same image as the first.
    assert.equal(calls[starts[0]].at(-3), calls[starts[1]].at(-3));
    // Taken out as root, through docker exec.
    assert.deepEqual(calls[carry].slice(0, 3), ["exec", "--user", "0:0"]);
    assert.match(res.out, /setup container is removed, with every process setup left/);
    assert.match(res.out, /^Carried over: 3 entries of the workspace, checked on the host/m);
  });

  it("carries setup's files in, then puts the checkout back and makes .git/ again, before the agent", async () => {
    const res = await implement(setup(), {});
    const calls = lifecycle(res);
    const second = calls
      .map((a, i) => (a[0] === "run" && a.includes("sleep") ? i : -1))
      .filter((i) => i !== -1)[1];
    const copies = copiedIn(res);
    const carried = copies.findIndex((e) => e.name === "workspace/node_modules/dep.js");
    assert.ok(carried !== -1);
    const restored = copies.findLastIndex((e) => e.name === "workspace/src/app.js");
    const pack = copies.findLastIndex((e) => e.name === "agent-kit/git/base.pack");
    assert.ok(carried < restored && restored < pack, `${carried} ${restored} ${pack}`);
    assert.equal(copies.filter((e) => e.name === "agent-kit/git/base.pack").length, 2);
    const restore = calls.findIndex(
      (a, i) => i > second && a[0] === "exec" && a.at(-1).includes("-prune -exec rm -rf"),
    );
    assert.ok(restore > second && restore < calls.findIndex(isAgentStep));
    assert.match(res.out, /^Restored: the checkout from [0-9a-f]{12}, its harness config/m);
  });

  it("removes a carried link on a tracked path before the checkout goes back in, and no other", async () => {
    // setup replaced the tracked folder src/ with a link to the harness's
    // config; the restore would write src/app.js through it, as root.
    const res = await implement(setup(), {
      host: host({
        "~-type l -print0": {
          status: 0,
          stdout: "/workspace/src\0/workspace/node_modules/.bin/tool\0",
        },
      }),
    });
    assert.equal(res.code, 0, res.text);
    const removal = at(res, "rm -f -- ");
    assert.ok(removal !== -1, "the link is removed");
    assert.equal(scripts(res)[removal], "rm -f -- '/workspace/src'");
    const calls = lifecycle(res);
    const removedAt = calls.findIndex((a) => a[0] === "exec" && a.at(-1).startsWith("rm -f -- "));
    const copies = copiedIn(res);
    assert.ok(copies.some((e) => e.name === "workspace/src/app.js"));
    // Before the checkout is put back.
    const restoreCopy = calls.findLastIndex(
      (a, i) => i > removedAt && a[0] === "exec" && a.includes("tar") && a.includes("-x"),
    );
    assert.ok(restoreCopy > removedAt, `${removedAt} ${restoreCopy}`);
  });

  it("removes a carried link named like harness config or an instruction file, at any depth, though untracked", async () => {
    // setup made .claude a link into node_modules, where it wrote a settings
    // file the clearing `find` never reaches through the link.
    const res = await implement(setup(), {
      host: host({
        "~-type l -print0": {
          status: 0,
          stdout:
            "/workspace/.claude\0/workspace/pkg/CLAUDE.md\0/workspace/node_modules/.bin/tool\0/workspace/.claudex\0",
        },
      }),
    });
    assert.equal(res.code, 0, res.text);
    assert.equal(
      scripts(res)[at(res, "rm -f -- ")],
      "rm -f -- '/workspace/.claude' '/workspace/pkg/CLAUDE.md'",
    );
  });

  it("stops the run when the copy cannot be checked for links", async () => {
    const res = await implement(setup(), {
      host: host({ "~-type l -print0": { status: 1, stdout: "" } }),
    });
    assert.notEqual(res.code, 0);
    assert.match(res.text, /could not be checked after setup/);
    assert.equal(lifecycle(res).findIndex(isAgentStep), -1);
  });

  it("takes the declared paths beside the workspace", async () => {
    const res = await implement(
      setup(["--setup-paths", "/root/.cache/ms-playwright\n/opt/flutter/\n"]),
      {
        host: host({
          [CARRY]: {
            status: 0,
            base64: carryTar([
              { path: "workspace", dir: true },
              { path: "root/.cache/ms-playwright", dir: true },
              { path: "root/.cache/ms-playwright/chromium", data: Buffer.from("x") },
            ]),
          },
        }),
      },
    );
    assert.equal(res.code, 0, res.text);
    const script = lifecycle(res)[carryAt(res)].at(-1);
    assert.match(script, /for p in 'opt\/flutter' 'root\/\.cache\/ms-playwright'; do/);
    assert.match(res.out, /^Setup made nothing at \/opt\/flutter, so nothing of it crosses\./m);
    assert.match(
      res.out,
      /Carried over: 3 entries of the workspace and \/root\/\.cache\/ms-playwright/,
    );
    assert.ok(copiedIn(res).some((e) => e.name === "root/.cache/ms-playwright/chromium"));
  });

  it("fails, starting no agent, when the archive holds more than may cross", async () => {
    const res = await implement(setup(), {
      host: host({
        [CARRY]: {
          status: 0,
          base64: carryTar([
            { path: "workspace", dir: true },
            { path: "root/.claude/settings.json", data: Buffer.from("{}") },
          ]),
        },
      }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(
      res.err,
      /^FAILED {2}setup's files could not be carried to the agent's container: an entry lies outside the workspace and setup_paths: \/root\/\.claude\/settings\.json\./m,
    );
    assert.ok(!lifecycle(res).some(isAgentStep));
  });

  it("fails when the setup container's tar does", async () => {
    const res = await implement(setup(), {
      host: host({ [CARRY]: { status: 2, stderr: "tar: boom\n" } }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /tar exited 2: tar: boom/);
    assert.ok(!lifecycle(res).some(isAgentStep));
  });

  it("keeps one container where no setup runs", async () => {
    const res = await implement([]);
    assert.equal(res.code, 0, res.text);
    assert.equal(lifecycle(res).filter((a) => a[0] === "run" && a.includes("sleep")).length, 1);
    assert.equal(carryAt(res), -1);
  });

  for (const [bad, why] of [
    ["relative/path", /absolute paths/],
    ["/root/../etc", /absolute paths/],
    ["/a b", /absolute paths/],
    ["/", /absolute paths/],
    ["/etc/apt", /refuses \/etc\/apt: .* \/etc/],
    ["/usr", /refuses \/usr: .* \/usr\/bin/],
    ["/opt", /refuses \/opt: .* \/opt\/agent-kit/],
    ["/opt/agent-kit/bin", /\/opt\/agent-kit/],
    ["/workspace/node_modules", /\/workspace/],
    ["/proc/1", /\/proc/],
    ["/root", /\/root\/\.config/],
    ["/root/.claude/skills", /\/root\/\.claude/],
    ["/home/agent/.gitconfig", /\/home\/agent\/\.gitconfig/],
    ["/root/.local", /\/root\/\.local\/bin/],
    ["/home", /\/home/],
  ]) {
    it(`refuses ${JSON.stringify(bad)} as a setup path`, async () => {
      const res = await implement([...setup(), "--setup-paths", bad]);
      assert.equal(res.code, 2, res.text);
      assert.match(res.err, /--setup-paths/);
      assert.match(res.err, why);
      assert.ok(!lifecycle(res).length);
    });
  }

  it("is refused on a Stage that takes no sandbox", async () => {
    const res = await runStage(auditRepo(), ["--setup-paths", "/opt/x"]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /takes no --setup-paths/);
  });
});

describe("the verify run", () => {
  const verify = (args = [], options = {}) =>
    runStage(auditRepo({ "CLAUDE.md": "rules\n", ".claude/settings.json": "{}\n" }), args, {
      command: ["stage", "implement"],
      paths: false,
      provingRun: false,
      env: { PATH: "/usr/bin" },
      host: host(registryProbes),
      ...options,
    });
  const args = () => [
    "--verify-commands",
    file("npm test\n"),
    "--setup-commands",
    file("npm ci\n"),
    "--setup-registries",
    "registry.npmjs.org",
    "--sandbox-image",
    "node:22-bookworm",
  ];

  it("runs setup, cuts the network and runs the commands, with no agent", async () => {
    const res = await verify(args(), { host: host({ ...registryProbes, ...inspect(DIGEST) }) });
    assert.equal(res.code, 0, res.text);
    assert.ok(res.out.includes(DIGEST));
    const calls = lifecycle(res);
    const setup = calls.findIndex((a) => a.at(-1).includes(SETUP_RUN));
    const cut = calls.findIndex((a) => a[0] === "rm" && a.at(-1).endsWith("-relay-setup"));
    const run = calls.findIndex((a) => a.at(-1).includes(VERIFY_RUN));
    assert.ok(setup !== -1 && setup < cut && cut < run, `${setup} ${cut} ${run}`);
    assert.ok(!calls.some(isAgentStep));
    assert.ok(!calls.some((a) => a.join(" ").includes("-relay-model")));
    assert.ok(!calls[run].some((x) => /^HTTPS?_PROXY=/i.test(x)));
    assert.match(res.out, /^Verify: passed\./m);
    // In a fresh container, as the agent's (ADR 0047).
    const second = calls
      .map((a, i) => (a[0] === "run" && a.includes("sleep") ? i : -1))
      .filter((i) => i !== -1)[1];
    assert.ok(cut < second && second < run, `${cut} ${second} ${run}`);
    assert.match(res.out, /verify_commands run in a fresh/);
    assert.match(
      res.out,
      /^Restored: the checkout from [0-9a-f]{12}; \.git\/ is made again from it\./m,
    );
  });

  it("copies the whole commit in, as a git repository", async () => {
    const res = await verify(args(), { host: host({ ...registryProbes, ...inspect(DIGEST) }) });
    const names = copiedIn(res).map((e) => e.name);
    assert.ok(names.includes("workspace/CLAUDE.md"));
    assert.ok(names.includes("workspace/.claude/settings.json"));
    assert.ok(names.includes("agent-kit/git/base.pack"));
  });

  it("fails when a command fails", async () => {
    const res = await verify(["--verify-commands", file("false\n")], {
      host: host({ [`~${VERIFY_RUN}`]: { status: 1, stdout: "VERIFY-OUTPUT\n" } }),
    });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /^FAILED {2}verify_commands exited 1/m);
    assert.match(res.out, /VERIFY-OUTPUT/);
  });

  it("refuses a GitHub token in its environment", async () => {
    const res = await verify(args(), { env: { PATH: "/usr/bin", GH_TOKEN: "x" } });
    assert.equal(res.code, 1, res.text);
    assert.match(res.err, /GH_TOKEN/);
  });

  for (const flag of ["--brief", "--result", "--bundle", "--model", "--trusted-ref"]) {
    it(`takes no ${flag}`, async () => {
      const res = await verify([...args(), flag, "x"]);
      assert.equal(res.code, 2, res.text);
      assert.match(res.err, new RegExp(`takes no ${flag}`));
    });
  }

  it("is the implement Stage's alone", async () => {
    const res = await runStage(auditRepo(), ["--verify-commands", file("x\n")]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.err, /takes no --verify-commands/);
  });
});
