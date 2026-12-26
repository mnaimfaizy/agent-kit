// Contract for the CLI resolver's marker lines in the Factory Callers, with the
// real blueprints of examples/factory/: `init --factory` copies the marker lines as plain
// comments, `upgrade` moves the two kinds of pin (`uses: ...@vX` and `@mnaimfaizy/agent-kit@X`)
// and no other byte whether the Consumer edited outside the region, inside it or removed the
// markers, and `doctor`'s factory-callers check reads the pins alone, with or without the
// markers. A fixture Kit repository with two tags runs under real git; no gh call is made.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { main } from "../cli/src/cli.mjs";
import { systemRunner } from "../cli/src/exec.mjs";
import { TRUSTED_READS } from "../cli/src/factory/run/pipelines.mjs";
import { openKitRepo, openKitTag } from "../cli/src/kit-tag.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const readRepo = (p) => readFileSync(join(repoRoot, p), "utf8");
const OLD_TAG = "v1.0.0-beta.30";
const NEW_TAG = "v1.0.0-beta.31";
const STAGES = ["build", "ci-repair", "plan", "qa", "resolve", "review", "security"];
const OPEN = (stage) => `          # generated:cli-resolver:example-record-${stage}`;
const CLOSE = (stage) => `          # /generated:cli-resolver:example-record-${stage}`;
const GIT_ID = [
  ["user.name", "t"],
  ["user.email", "t@example.com"],
  ["commit.gpgsign", "false"],
  ["tag.gpgsign", "false"],
  ["maintenance.auto", "false"],
  ["gc.auto", "0"],
].flatMap(([k, v]) => ["-c", `${k}=${v}`]);
// Every git here, the suite's and the CLI's, the Kit repository's through
// openKitTag and openKitRepo included, has a HOME of its own, no system
// configuration and none of the machine's GIT_CONFIG_* or template variables,
// so no hook, template or setting of the machine reaches it. The runner puts
// `env` over the process's, and an undefined value leaves the variable out.
let home;
const isolated = (opts = {}) => ({
  ...opts,
  env: {
    ...opts.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: undefined,
    GIT_CONFIG_COUNT: undefined,
    GIT_CONFIG_PARAMETERS: undefined,
    GIT_TEMPLATE_DIR: undefined,
  },
});
const git = (cwd, ...args) => {
  const r = systemRunner("git", ["-C", cwd, ...GIT_ID, ...args], isolated());
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const writeTree = (dir, files) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
};

/** `text` with both kinds of pin set to `tag`, as a release of the Kit at `tag` ships it. */
const atTag = (text, tag) =>
  text
    .replaceAll(
      /(\/agent-kit\/\.github\/workflows\/[A-Za-z0-9._-]+\.ya?ml)@v[0-9][^\s"'#]*/g,
      `$1@${tag}`,
    )
    .replaceAll(/(@mnaimfaizy\/agent-kit)@[0-9][0-9A-Za-z.+-]*/g, `$1@${tag.slice(1)}`);

const blueprintFiles = readdirSync(join(repoRoot, "examples/factory")).map(
  (f) => `examples/factory/${f}`,
);
const CALLERS = blueprintFiles
  .filter((p) => p.endsWith(".yml"))
  .map((p) => p.replace("examples/factory/", ""));
const blueprintAt = (tag) =>
  Object.fromEntries(blueprintFiles.map((p) => [p, atTag(readRepo(p), tag)]));
const KIT_FILES = {
  "kit-owned-paths.txt":
    "# manifest\n.github/agent-runtime/\n.github/agent-pipeline/\n.github/agent-factory/\n.github/security-audit/\n.agents/skills/security-audit/\n.agents/skills/code-review/\n.agents/skills/resolve-merge-conflicts/\n",
  ".github/agent-runtime/hook.mjs": "export const x = 1;\n",
  ".github/agent-factory/sweep.mjs": "// the bundle\n",
  ...Object.fromEntries(TRUSTED_READS.map((path) => [path, readRepo(path)])),
  ...Object.fromEntries(
    ["threat-model", "findings-ledger"].map((f) => [
      `examples/threat-pack/${f}.md`,
      readRepo(`examples/threat-pack/${f}.md`),
    ]),
  ),
};

let tmp;
let kitUrl;
const openTag = (opts) => openKitTag({ ...opts, runner, remoteUrl: kitUrl });
const openRepo = (opts) => openKitRepo({ ...opts, runner, remoteUrl: kitUrl });
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-factory-callers-resolver-"));
  home = join(tmp, "home");
  mkdirSync(home);
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  for (const tag of [OLD_TAG, NEW_TAG]) {
    writeTree(kit, { "README.md": "kit\n", ...KIT_FILES, ...blueprintAt(tag) });
    git(kit, "add", "-A");
    git(kit, "commit", "-qm", tag);
    git(kit, "tag", "-a", tag, "-m", tag);
  }
  kitUrl = pathToFileURL(kit).href;
});
after(() => rmSync(tmp, { recursive: true, force: true }));

let n = 0;
const makeConsumer = () => {
  const dir = join(tmp, `consumer-${++n}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "trunk");
  writeTree(dir, { "README.md": "app\n" });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "app");
  return dir;
};

// These commands write and read local files only: a gh call fails the case where it happens.
const runner = (cmd, args, opts) => {
  assert.notEqual(cmd, "gh", `no gh call is expected: gh ${args.join(" ")}`);
  return systemRunner(cmd, args, isolated(opts));
};
async function run(dir, args) {
  const out = [];
  const code = await main(args, {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    runner,
    openTag,
    openRepo,
  });
  return { code, text: out.join("\n") };
}
const INIT = [
  "init",
  "--factory",
  "--tag",
  OLD_TAG,
  "--codeowners",
  "@alice",
  "--ci-checks",
  "test",
  "--yes",
];
const read = (dir, p) => readFileSync(join(dir, p), "utf8");
const write = (dir, p, text) => writeFileSync(join(dir, p), text);
const callerPath = (stage) => `.github/workflows/factory-${stage}.yml`;
const CHECK_LINE = /^(PASS|WARN|FAIL|SKIP) {2}Factory Callers are present and pinned:.*$/m;
const callersCheck = (text) => {
  const m = CHECK_LINE.exec(text);
  assert.ok(m, `no factory-callers line in the report:\n${text}`);
  return m[1];
};
const lineCount = (text, line) => text.split("\n").filter((l) => l === line).length;

/** `before` with every pin of OLD_TAG moved to NEW_TAG, and nothing else. */
const movedPins = (before) =>
  before
    .replaceAll("@mnaimfaizy/agent-kit@1.0.0-beta.30", "@mnaimfaizy/agent-kit@1.0.0-beta.31")
    .replaceAll(".yml@v1.0.0-beta.30", ".yml@v1.0.0-beta.31");

const OUTSIDE = "build";
const INSIDE = "plan";
const REMOVED = "qa";
const edits = {
  [OUTSIDE]: (t) => t.replace("name: factory-build\n", "name: factory-build\n# ours: kept\n"),
  [INSIDE]: (t) =>
    t
      .replace(`${OPEN("plan")}\n`, `${OPEN("plan")}\n          # ours: inside the region\n`)
      .replace("--no-fund \\\n", "--no-fund --loglevel error \\\n"),
  [REMOVED]: (t) => t.replace(`${OPEN("qa")}\n`, "").replace(`${CLOSE("qa")}\n`, ""),
};

describe("the suite's git", () => {
  it("reads no configuration of the machine, in the suite's own calls and the CLI's", () => {
    const dir = makeConsumer();
    const probe = ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"];
    const saved = probe.map((k) => process.env[k]);
    let outputs;
    try {
      Object.assign(process.env, {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "agentkit.machineprobe",
        GIT_CONFIG_VALUE_0: "set",
      });
      outputs = [
        git(dir, "config", "--list", "--show-scope"),
        runner("git", ["-C", dir, "config", "--list", "--show-scope"]).stdout,
      ];
    } finally {
      probe.forEach((k, i) => {
        if (saved[i] === undefined) delete process.env[k];
        else process.env[k] = saved[i];
      });
    }
    for (const out of outputs) {
      assert.ok(!out.includes("agentkit.machineprobe"), out);
      const scopes = new Set(
        out
          .split("\n")
          .filter(Boolean)
          .map((l) => l.split(/\s/)[0]),
      );
      assert.ok(scopes.has("local"), out);
      assert.deepEqual(
        [...scopes].filter((s) => s !== "local" && s !== "command"),
        [],
        out,
      );
    }
  });
});

describe("the CLI resolver's marker lines in the real Factory Callers", () => {
  let dir;
  let initRes;
  let upRes;
  let doctorRes;
  const beforeUpgrade = {};
  before(async () => {
    dir = makeConsumer();
    initRes = await run(dir, INIT);
    if (initRes.code !== 0) return;
    for (const [stage, edit] of Object.entries(edits)) {
      write(dir, callerPath(stage), edit(read(dir, callerPath(stage))));
    }
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "adopt the Factory");
    for (const c of CALLERS) beforeUpgrade[c] = read(dir, `.github/workflows/${c}`);
    upRes = await run(dir, ["upgrade", "--tag", NEW_TAG, "--yes"]);
    doctorRes = await run(dir, ["doctor", "--ci"]);
  });

  it("init --factory writes each Caller's marker lines as the blueprint has them", async () => {
    assert.equal(initRes.code, 0, initRes.text);
    const blueprint = blueprintAt(OLD_TAG);
    for (const stage of STAGES) {
      const shipped = blueprint[`examples/factory/factory-${stage}.yml`];
      assert.equal(lineCount(shipped, OPEN(stage)), 1, `${stage}: the blueprint opens one region`);
      assert.equal(lineCount(shipped, CLOSE(stage)), 1, `${stage}: the blueprint closes it`);
    }
    // Read again from a fresh init: the Callers above have since been edited and upgraded.
    const fresh = makeConsumer();
    const res = await run(fresh, INIT);
    assert.equal(res.code, 0, res.text);
    for (const stage of STAGES) {
      const written = read(fresh, callerPath(stage));
      assert.equal(lineCount(written, OPEN(stage)), 1, `${stage}: opening marker`);
      assert.equal(lineCount(written, CLOSE(stage)), 1, `${stage}: closing marker`);
      assert.ok(
        written === blueprint[`examples/factory/factory-${stage}.yml`],
        `${stage}: the Caller is the blueprint at ${OLD_TAG}, byte for byte`,
      );
    }
  });

  it("upgrade moves the pins of the Caller edited outside the region and no other byte", () => {
    assert.equal(upRes.code, 0, upRes.text);
    const was = beforeUpgrade[`factory-${OUTSIDE}.yml`];
    const now = read(dir, callerPath(OUTSIDE));
    assert.ok(was.includes("# ours: kept\n") && was !== now, "the edit is there and pins moved");
    assert.ok(now === movedPins(was), `${OUTSIDE}: only the two kinds of pin changed`);
  });

  it("upgrade moves the pins of the Caller edited inside the region and no other byte", () => {
    assert.equal(upRes.code, 0, upRes.text);
    const was = beforeUpgrade[`factory-${INSIDE}.yml`];
    const now = read(dir, callerPath(INSIDE));
    assert.ok(was.includes("# ours: inside the region\n") && was.includes("--loglevel error"));
    assert.ok(was !== now, "its pins moved");
    assert.ok(now === movedPins(was), `${INSIDE}: only the two kinds of pin changed`);
    assert.equal(lineCount(now, OPEN(INSIDE)), 1);
    assert.equal(lineCount(now, CLOSE(INSIDE)), 1);
  });

  it("upgrade moves the pins of the Caller with its markers removed and no other byte", () => {
    assert.equal(upRes.code, 0, upRes.text);
    const was = beforeUpgrade[`factory-${REMOVED}.yml`];
    const now = read(dir, callerPath(REMOVED));
    assert.ok(!was.includes("generated:cli-resolver") && was !== now);
    assert.ok(now === movedPins(was), `${REMOVED}: only the two kinds of pin changed`);
    assert.ok(!now.includes("generated:cli-resolver"), "upgrade puts no marker back");
  });

  it("upgrade moves only the pins of every other Caller too, and leaves none at the old tag", () => {
    for (const c of CALLERS) {
      const now = read(dir, `.github/workflows/${c}`);
      assert.ok(now === movedPins(beforeUpgrade[c]), `${c}: only the two kinds of pin changed`);
      assert.ok(!now.includes("beta.30"), `${c}: no pin is left at ${OLD_TAG}`);
    }
    assert.match(upRes.text, /Rewrite the CLI pins of the Factory Callers to @1\.0\.0-beta\.31:/);
    assert.match(upRes.text, /\.github\/workflows\/factory-qa\.yml \(1 pin\)/);
  });

  it("doctor's factory-callers check passes with the markers kept, edited and removed", () => {
    assert.equal(callersCheck(upRes.text), "PASS", upRes.text);
    assert.equal(callersCheck(doctorRes.text), "PASS", doctorRes.text);
    assert.match(
      doctorRes.text,
      /All 10 Factory Callers are present, and their 16 pins name v1\.0\.0-beta\.31\./,
    );
  });

  for (const stage of [INSIDE, REMOVED]) {
    it(`doctor's factory-callers check fails on a stale CLI pin (${stage}, markers ${stage === INSIDE ? "kept" : "removed"})`, async () => {
      const path = callerPath(stage);
      const current = read(dir, path);
      try {
        const stale = current.replace(
          '"@mnaimfaizy/agent-kit@1.0.0-beta.31"',
          '"@mnaimfaizy/agent-kit@1.0.0-beta.30"',
        );
        assert.ok(stale !== current, "the CLI pin was there to make stale");
        write(dir, path, stale);
        const res = await run(dir, ["doctor", "--ci"]);
        assert.equal(callersCheck(res.text), "FAIL", res.text);
        assert.notEqual(res.code, 0);
        assert.ok(
          res.text.includes(
            `${path} installs the CLI at 1.0.0-beta.30, not 1.0.0-beta.31 (v1.0.0-beta.31).`,
          ),
          res.text,
        );
      } finally {
        write(dir, path, current);
      }
    });
  }
});
