// Contract for `agent-kit upgrade` (cli/): Kit-owned paths replaced whole
// from the new tag, paths only the old tag listed deleted, `uses:` pins
// rewritten byte for byte, the examples/ diff printed, doctor's file and pin
// checks run afterwards, and every refusal checked before anything on disk
// changes. git runs for real against local fixture repositories (no
// network); no test reaches GitHub.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { findKitPins, rewriteKitPins } from "../cli/src/callers.mjs";
import { PassThrough } from "node:stream";
import { sanitizeLine } from "../cli/src/checks/result.mjs";
import { main } from "../cli/src/cli.mjs";
import { RUNTIME_CLIS, runnerFor, systemRunner } from "../cli/src/exec.mjs";
import {
  ALLOWED_SHAPE,
  parseKitOwnedManifest,
  parseKitOwnedPaths,
} from "../cli/src/kit-owned-paths.mjs";
import { openKitRepo, openKitTag } from "../cli/src/kit-tag.mjs";
import { symlinkProblem } from "../cli/src/skill-links.mjs";
import { terminalPrompt } from "../cli/src/prompt.mjs";
import { caseCollisions, checkSafePath, fileDirConflicts } from "../cli/src/safe-paths.mjs";

const KIT = "mnaimfaizy/agent-kit";
const PRE = "v1.0.0-alpha.10"; // no kit-owned-paths.txt
const FROM = "v1.0.0-alpha.11";
const TO = "v1.0.0-alpha.12";
const BAD = {
  symlink: "v1.0.0-alpha.20",
  submodule: "v1.0.0-alpha.21",
  caseCollision: "v1.0.0-alpha.22",
  ghost: "v1.0.0-alpha.23",
  badManifest: "v1.0.0-alpha.24",
  fileDir: "v1.0.0-alpha.25",
};
// A tag whose manifest maps Portable skills from skills/ (format 2, ADR 0049),
// and one whose manifest is a format newer than this CLI reads.
const MAPPED = "v1.0.0-alpha.13";
const TOO_NEW = "v1.0.0-alpha.26";
// A tag whose manifest maps Portable skills into the canonical .agents/skills/
// (format 3, ADR 0052), and one more like it with a skill dropped.
const CANON = "v1.0.0-alpha.14";
const CANON_NEXT = "v1.0.0-alpha.15";
const CANON_MANIFEST = [
  "# manifest",
  "format-3: older agent-kit CLIs stop here. Update the agent-kit CLI first, then run upgrade again.",
  "skills/code-review/ -> .agents/skills/code-review/",
  "skills/new-skill/ -> .agents/skills/new-skill/",
  ".github/agent-runtime/",
  "",
].join("\n");
const MAPPED_MANIFEST = [
  "# manifest",
  "format-2: older agent-kit CLIs stop here. Update the agent-kit CLI first, then run upgrade again.",
  "skills/code-review/ -> .claude/skills/code-review/",
  "skills/new-skill/ -> .claude/skills/new-skill/",
  ".github/agent-runtime/",
  "",
].join("\n");
// A file at one tag that is a folder at the next.
const FILE_AT = "v1.0.0-alpha.30";
const FOLDER_AT = "v1.0.0-alpha.31";
// TO, plus the comment audit's starter config.
const STARTER = "v1.0.0-alpha.40";
const GIT_ID = [
  "-c",
  "user.name=t",
  "-c",
  "user.email=t@example.com",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "tag.gpgsign=false",
  "-c",
  "maintenance.auto=false",
  "-c",
  "gc.auto=0",
  "-c",
  "core.autocrlf=false",
];

function git(cwd, ...args) {
  const r = systemRunner("git", ["-C", cwd, ...GIT_ID, ...args]);
  assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function writeTree(dir, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/** Every file under `dir` except .git, as path → bytes (hex), to prove nothing changed. */
function snapshot(dir) {
  const out = {};
  const walk = (sub) => {
    for (const e of readdirSync(join(dir, sub), { withFileTypes: true })) {
      const rel = sub ? `${sub}/${e.name}` : e.name;
      if (rel === ".git") continue;
      if (e.isDirectory()) walk(rel);
      else if (e.isFile()) out[rel] = readFileSync(join(dir, rel)).toString("hex");
      else out[rel] = "(link)";
    }
  };
  walk("");
  return out;
}

const BINARY = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x0d, 0x0a, 0xc3, 0x28, 0x0a]);

const FROM_FILES = {
  "kit-owned-paths.txt":
    "# manifest\n.claude/skills/code-review/\n.claude/skills/old-skill/\n.github/agent-runtime/\n",
  ".claude/skills/code-review/SKILL.md": "# code review v11\n",
  ".claude/skills/code-review/notes/a.md": "removed in v12\n",
  ".claude/skills/old-skill/SKILL.md": "# dropped in v12\n",
  ".github/agent-runtime/hook.mjs": "export const v = 11;\n",
  "examples/caller.yml": "name: caller\n# setting: old\n",
};
const TO_FILES = {
  "kit-owned-paths.txt":
    "# manifest\n.claude/skills/code-review/\n.claude/skills/new-skill/\n.github/agent-runtime/\n",
  ".claude/skills/code-review/SKILL.md": "# code review v12\n",
  ".claude/skills/new-skill/SKILL.md": "# added in v12\n",
  ".github/agent-runtime/hook.mjs": "export const v = 12;\n",
  ".github/agent-runtime/bin.dat": BINARY,
  ".github/agent-runtime/run.sh": "#!/bin/sh\necho hi\n",
  "examples/caller.yml": "name: caller\n# setting: new\n",
};
const KIT_PATHS_OF = (files) =>
  Object.fromEntries(
    Object.entries(files).filter(([p]) => p.startsWith(".claude/") || p.startsWith(".github/")),
  );

let tmp;
let kitUrl;
const openRepo = (opts) => openKitRepo({ ...opts, remoteUrl: kitUrl });

/** Commit `edit(index)` on top of `base` with a temporary index, and tag it. No checkout. */
function plumbTag(kit, base, tag, edit) {
  const env = { GIT_INDEX_FILE: join(tmp, `index-${tag}`) };
  const run = (...args) => {
    const r = systemRunner("git", ["-C", kit, ...GIT_ID, ...args], { env });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  run("read-tree", base);
  const blob = (text) => {
    const file = join(tmp, `blob-${Math.random().toString(36).slice(2)}`);
    writeFileSync(file, text);
    return run("hash-object", "-w", "--", file);
  };
  edit({ run, blob });
  const tree = run("write-tree");
  const commit = run("commit-tree", tree, "-p", `${base}^{commit}`, "-m", tag);
  run("tag", "-a", tag, "-m", tag, commit);
}

before(() => {
  tmp = mkdtempSync(join(tmpdir(), "agent-kit-upgrade-test-"));
  const kit = join(tmp, "kit");
  mkdirSync(kit);
  git(kit, "init", "-q");
  writeTree(kit, { "README.md": "pre-manifest\n", "examples/caller.yml": "name: caller\n" });
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "pre");
  git(kit, "tag", "-a", PRE, "-m", PRE);

  writeTree(kit, FROM_FILES);
  git(kit, "add", "-A");
  git(kit, "commit", "-qm", "v11");
  git(kit, "tag", "-a", FROM, "-m", FROM);

  rmSync(join(kit, ".claude"), { recursive: true });
  rmSync(join(kit, ".github"), { recursive: true });
  writeTree(kit, TO_FILES);
  git(kit, "add", "-A");
  git(kit, "update-index", "--chmod=+x", ".github/agent-runtime/run.sh");
  git(kit, "commit", "-qm", "v12");
  git(kit, "tag", "-a", TO, "-m", TO);

  const add = (run, mode, sha, path) =>
    run("update-index", "--add", "--cacheinfo", `${mode},${sha},${path}`);
  plumbTag(kit, TO, BAD.symlink, ({ run, blob }) =>
    add(run, "120000", blob("../../etc/passwd"), ".github/agent-runtime/link"),
  );
  plumbTag(kit, TO, BAD.submodule, ({ run }) =>
    add(run, "160000", git(kit, "rev-parse", `${TO}^{commit}`), ".github/agent-runtime/sub"),
  );
  plumbTag(kit, TO, BAD.caseCollision, ({ run, blob }) => {
    add(run, "100644", blob("upper\n"), ".github/agent-runtime/README.md");
    add(run, "100644", blob("lower\n"), ".github/agent-runtime/readme.md");
  });
  plumbTag(kit, TO, BAD.ghost, ({ run, blob }) =>
    add(
      run,
      "100644",
      blob(`${TO_FILES["kit-owned-paths.txt"]}.claude/skills/ghost/\n`),
      "kit-owned-paths.txt",
    ),
  );
  plumbTag(kit, TO, BAD.badManifest, ({ run, blob }) =>
    add(run, "100644", blob(".github/agent-runtime/\ndocs/\n"), "kit-owned-paths.txt"),
  );
  plumbTag(kit, TO, BAD.fileDir, ({ run, blob }) => {
    // `x` is a file at the tag and `X/y` a file in a folder: the same name on Windows and macOS.
    add(run, "100644", blob("file\n"), ".github/agent-runtime/x");
    add(run, "100644", blob("nested\n"), ".github/agent-runtime/X/y");
  });
  plumbTag(kit, TO, FILE_AT, ({ run, blob }) =>
    add(run, "100644", blob("a file\n"), ".github/agent-runtime/x"),
  );
  plumbTag(kit, TO, FOLDER_AT, ({ run, blob }) =>
    add(run, "100644", blob("now in a folder\n"), ".github/agent-runtime/x/y"),
  );
  // The kit's own layout: sources in skills/, .claude/skills a symlink to .agents/skills.
  plumbTag(kit, TO, MAPPED, ({ run, blob }) => {
    run(
      "update-index",
      "--force-remove",
      ".claude/skills/code-review/SKILL.md",
      ".claude/skills/new-skill/SKILL.md",
    );
    add(run, "100644", blob(MAPPED_MANIFEST), "kit-owned-paths.txt");
    add(run, "100644", blob("# code review mapped\n"), "skills/code-review/SKILL.md");
    add(run, "100644", blob("# new skill mapped\n"), "skills/new-skill/SKILL.md");
    add(run, "120000", blob("../../skills/code-review"), ".agents/skills/code-review");
    add(run, "120000", blob("../../skills/new-skill"), ".agents/skills/new-skill");
    add(run, "120000", blob("../.agents/skills"), ".claude/skills");
  });
  plumbTag(kit, MAPPED, TOO_NEW, ({ run, blob }) =>
    add(
      run,
      "100644",
      blob(MAPPED_MANIFEST.replace("format-2:", "format-4:")),
      "kit-owned-paths.txt",
    ),
  );
  plumbTag(kit, MAPPED, CANON, ({ run, blob }) =>
    add(run, "100644", blob(CANON_MANIFEST), "kit-owned-paths.txt"),
  );
  plumbTag(kit, CANON, CANON_NEXT, ({ run, blob }) => {
    add(
      run,
      "100644",
      blob(CANON_MANIFEST.replace("skills/new-skill/ -> .agents/skills/new-skill/\n", "")),
      "kit-owned-paths.txt",
    );
    add(run, "100644", blob("# code review next\n"), "skills/code-review/SKILL.md");
  });
  plumbTag(kit, TO, STARTER, ({ run, blob }) =>
    add(run, "100644", blob("rules:\n"), "skills/comment-audit/starter.config.yml"),
  );
  kitUrl = pathToFileURL(kit).href;
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const callerYml = (tag) => `name: caller
on:
  issues:
    types: [labeled]
jobs:
  plan:
    uses: ${KIT}/.github/workflows/agent-plan-reusable.yml@${tag} # pinned
    with:
      trigger_label: "agent:plan"
`;

// CRLF, a byte-order mark, a quoted pin, a list-item pin, a non-kit action
// with the same ref, and the pin text inside a run: script (not a pin).
const otherYml = (tag) =>
  "\ufeff" +
  [
    "name: other",
    "on: push",
    "jobs:",
    "  audit:",
    `    "uses": "${KIT}/.github/workflows/security-audit-reusable.yml@${tag}"`,
    "  build:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    `      - uses: actions/checkout@${tag}`,
    "      - run: |",
    `          echo ${KIT}/.github/workflows/agent-plan-reusable.yml@${tag}`,
    "",
  ].join("\r\n");

let consumers = 0;
function makeConsumer({ tag = FROM, files = {}, kitFiles = KIT_PATHS_OF(FROM_FILES) } = {}) {
  const dir = join(tmp, `consumer-${++consumers}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  writeTree(dir, {
    ...kitFiles,
    ".claude/skills/mine/SKILL.md": "# my own skill\n",
    ".github/workflows/caller.yml": callerYml(tag),
    ".github/workflows/other.yml": otherYml(tag),
    ...files,
  });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "adopt");
  return dir;
}

async function upgrade(dir, args = ["--tag", TO, "--yes"], extra = {}) {
  const out = [];
  const code = await main(["upgrade", ...args], {
    cwd: dir,
    stdout: (s) => out.push(s),
    stderr: (s) => out.push(s),
    runner: systemRunner,
    openRepo,
    ...extra,
  });
  return { code, text: out.join("\n") };
}

const read = (dir, p) => readFileSync(join(dir, p), "utf8");

describe("upgrade: the happy path", () => {
  let dir;
  let res;
  before(async () => {
    dir = makeConsumer();
    res = await upgrade(dir);
  });

  it("exits 0 and reports doctor's file and pin checks as passing", () => {
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /PASS {2}uses: pins agree: 2 pins use .*@v1\.0\.0-alpha\.12/);
    assert.match(res.text, /PASS {2}Kit-owned paths match the pinned tag/);
  });

  it("replaces each Kit-owned path whole, so files the new tag dropped are gone", () => {
    assert.equal(read(dir, ".claude/skills/code-review/SKILL.md"), "# code review v12\n");
    assert.equal(existsSync(join(dir, ".claude/skills/code-review/notes")), false);
    assert.equal(read(dir, ".github/agent-runtime/hook.mjs"), "export const v = 12;\n");
    assert.equal(read(dir, ".claude/skills/new-skill/SKILL.md"), "# added in v12\n");
  });

  it("deletes a path only the old tag listed, and leaves the Consumer's own skill alone", () => {
    assert.equal(existsSync(join(dir, ".claude/skills/old-skill")), false);
    assert.match(res.text, /Delete \(no longer in .*\):\n {2}\.claude\/skills\/old-skill\//);
    assert.equal(read(dir, ".claude/skills/mine/SKILL.md"), "# my own skill\n");
  });

  it("copies a file that is not UTF-8 byte for byte", () => {
    assert.deepEqual(readFileSync(join(dir, ".github/agent-runtime/bin.dat")), BINARY);
  });

  it(
    "keeps the executable bit",
    {
      skip:
        process.platform === "win32" &&
        "Windows files have no executable bit; the core.fileMode test below covers the index",
    },
    () => {
      assert.ok(statSync(join(dir, ".github/agent-runtime/run.sh")).mode & 0o100);
      assert.equal(statSync(join(dir, ".github/agent-runtime/hook.mjs")).mode & 0o111, 0);
    },
  );

  it("stages the executable bit where git cannot see it (core.fileMode off)", async () => {
    const d = makeConsumer();
    git(d, "config", "core.fileMode", "false");
    const r = await upgrade(d);
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /Staged the tag's file mode for 1 file\(s\)/);
    assert.match(git(d, "ls-files", "-s", "--", ".github/agent-runtime/run.sh"), /^100755 /);
  });

  it("rewrites only the @ref of Agent-kit uses: pins, keeping every other byte", () => {
    assert.equal(read(dir, ".github/workflows/caller.yml"), callerYml(TO));
    const expected = otherYml(FROM).replace(
      `security-audit-reusable.yml@${FROM}"`,
      `security-audit-reusable.yml@${TO}"`,
    );
    assert.equal(read(dir, ".github/workflows/other.yml"), expected);
    // The BOM, the CRLFs, the non-kit action and the run: script are untouched.
    assert.ok(
      readFileSync(join(dir, ".github/workflows/other.yml"))
        .subarray(0, 3)
        .equals(Buffer.from([0xef, 0xbb, 0xbf])),
    );
    assert.match(read(dir, ".github/workflows/other.yml"), new RegExp(`checkout@${FROM}\r\n`));
  });

  it("prints the examples/ diff between the two tags for the Consumer to apply", () => {
    assert.match(res.text, /examples\/ changed between v1\.0\.0-alpha\.11 and v1\.0\.0-alpha\.12/);
    assert.match(res.text, /^-# setting: old$/m);
    assert.match(res.text, /^\+# setting: new$/m);
  });

  it("commits nothing", () => {
    assert.notEqual(git(dir, "status", "--porcelain"), "");
    assert.equal(git(dir, "rev-list", "--count", "HEAD"), "1");
  });
});

describe("upgrade: to a tag that maps skills from skills/ (format 2)", () => {
  let dir;
  let res;
  before(async () => {
    dir = makeConsumer();
    res = await upgrade(dir, ["--tag", MAPPED, "--yes"]);
  });

  it("exits 0 and doctor finds the Kit-owned paths matching the tag", () => {
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /PASS {2}Kit-owned paths match the pinned tag/);
  });

  it("copies each skill from its source into the Consumer's .claude/skills/", () => {
    assert.equal(read(dir, ".claude/skills/code-review/SKILL.md"), "# code review mapped\n");
    assert.equal(existsSync(join(dir, ".claude/skills/code-review/notes")), false);
    assert.equal(read(dir, ".claude/skills/new-skill/SKILL.md"), "# new skill mapped\n");
    assert.equal(existsSync(join(dir, ".claude/skills/old-skill")), false);
    assert.equal(read(dir, ".claude/skills/mine/SKILL.md"), "# my own skill\n");
  });

  it("writes nothing at the source paths or the kit's own symlinks", () => {
    assert.equal(existsSync(join(dir, "skills")), false);
    assert.equal(existsSync(join(dir, ".agents")), false);
    assert.equal(lstatSync(join(dir, ".claude/skills")).isDirectory(), true);
  });

  it("names the Consumer destinations in its plan", () => {
    assert.match(res.text, /\.claude\/skills\/code-review\/ \(1 file\)/);
    assert.doesNotMatch(res.text, /^ {2}skills\//m);
  });
});

/** What is at `path`: the link's target with / separators, or "folder", "file", null. */
function entryAt(dir, path) {
  const full = join(dir, path);
  if (!existsSync(full) && !lstatOrNullT(full)) return null;
  const st = lstatSync(full);
  if (st.isSymbolicLink()) return readlinkSync(full).replace(/\\/g, "/");
  return st.isDirectory() ? "folder" : "file";
}
function lstatOrNullT(full) {
  try {
    return lstatSync(full);
  } catch {
    return null;
  }
}
const CAN_LINK = symlinkProblem({ runner: systemRunner, root: process.cwd() }) === null;

describe(
  "upgrade: to a tag with canonical .agents/skills/ (format 3, ADR 0052)",
  { skip: !CAN_LINK && "no symbolic links here" },
  () => {
    let dir;
    let res;
    before(async () => {
      dir = makeConsumer();
      res = await upgrade(dir, ["--tag", CANON, "--yes"]);
    });

    it("exits 0 and doctor finds the Kit-owned paths and links as the tag expects", () => {
      assert.equal(res.code, 0, res.text);
      assert.match(res.text, /PASS {2}Kit-owned paths match the pinned tag.*2 skill link/);
    });

    it("copies each skill once, into .agents/skills/", () => {
      assert.equal(read(dir, ".agents/skills/code-review/SKILL.md"), "# code review mapped\n");
      assert.equal(read(dir, ".agents/skills/new-skill/SKILL.md"), "# new skill mapped\n");
      assert.equal(lstatSync(join(dir, ".agents/skills/code-review")).isDirectory(), true);
    });

    it("keeps Claude Code picked: the old copies become relative links", () => {
      assert.equal(entryAt(dir, ".claude/skills/code-review"), "../../.agents/skills/code-review");
      assert.equal(entryAt(dir, ".claude/skills/new-skill"), "../../.agents/skills/new-skill");
      assert.equal(read(dir, ".claude/skills/code-review/SKILL.md"), "# code review mapped\n");
      assert.equal(entryAt(dir, ".claude/skills/old-skill"), null);
    });

    it("leaves the Consumer's own skill alone", () => {
      assert.equal(read(dir, ".claude/skills/mine/SKILL.md"), "# my own skill\n");
    });

    it("names the pick and the links in its plan", () => {
      assert.match(res.text, /Skill links kept for: claude-code, as found here/);
      assert.match(
        res.text,
        /\.claude\/skills\/code-review -> \.\.\/\.\.\/\.agents\/skills\/code-review/,
      );
    });

    it("keeps the links on the next upgrade and removes a dropped skill's link", async () => {
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "canon");
      const next = await upgrade(dir, ["--tag", CANON_NEXT, "--yes"]);
      assert.equal(next.code, 0, next.text);
      assert.equal(read(dir, ".claude/skills/code-review/SKILL.md"), "# code review next\n");
      assert.equal(entryAt(dir, ".agents/skills/new-skill"), null);
      // The dropped skill's link goes with its canonical folder, never left dangling.
      assert.match(next.text, /Remove links:\n {2}\.claude\/skills\/new-skill/);
      assert.equal(entryAt(dir, ".claude/skills/new-skill"), null);
      assert.equal(entryAt(dir, ".claude/skills/code-review"), "../../.agents/skills/code-review");
    });
  },
);

describe("upgrade --skills-for", { skip: !CAN_LINK && "no symbolic links here" }, () => {
  it("leaves Claude Code out: no links, only the canonical copy", async () => {
    const dir = makeConsumer();
    const res = await upgrade(dir, ["--tag", CANON, "--yes", "--skills-for", "codex"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(entryAt(dir, ".claude/skills/code-review"), null);
    assert.equal(entryAt(dir, ".agents/skills/code-review"), "folder");
    assert.equal(read(dir, ".claude/skills/mine/SKILL.md"), "# my own skill\n");
  });

  it("removes only the Agent-kit links when Claude Code is dropped later", async () => {
    const dir = makeConsumer();
    assert.equal((await upgrade(dir, ["--tag", CANON, "--yes"])).code, 0);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "canon");
    const res = await upgrade(dir, ["--tag", CANON, "--yes", "--skills-for", "cursor"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(entryAt(dir, ".claude/skills/code-review"), null);
    assert.equal(entryAt(dir, ".claude/skills/new-skill"), null);
    assert.equal(read(dir, ".claude/skills/mine/SKILL.md"), "# my own skill\n");
  });

  it("adds the links when Claude Code is picked later", async () => {
    const dir = makeConsumer();
    assert.equal((await upgrade(dir, ["--tag", CANON, "--yes", "--skills-for", "codex"])).code, 0);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "canon");
    const res = await upgrade(dir, ["--tag", CANON, "--yes", "--skills-for", "claude-code"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(entryAt(dir, ".claude/skills/code-review"), "../../.agents/skills/code-review");
  });

  it("refuses a name it does not know", async () => {
    const dir = makeConsumer();
    const res = await upgrade(dir, ["--tag", CANON, "--yes", "--skills-for", "vim"]);
    assert.equal(res.code, 2, res.text);
    assert.match(res.text, /--skills-for takes claude-code, codex/);
  });
});

describe("upgrade: refusals change nothing", () => {
  const refused = async (dir, args, pattern, extra) => {
    const before = snapshot(dir);
    const res = await upgrade(dir, args, extra);
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /REFUSED/);
    assert.match(res.text, pattern);
    assert.match(res.text, /Nothing was changed\./);
    assert.deepEqual(snapshot(dir), before);
    return res;
  };

  it("refuses when the pins disagree", async () => {
    const dir = makeConsumer({ files: { ".github/workflows/caller.yml": callerYml(TO) } });
    await refused(dir, undefined, /same Release-line tag.*pins disagree/s);
  });

  it("refuses an old tag with no manifest, with the message doctor uses", async () => {
    const dir = makeConsumer({ tag: PRE });
    await refused(
      dir,
      undefined,
      /v1\.0\.0-alpha\.10 has no kit-owned-paths\.txt.*blob\/v1\.0\.0-alpha\.10\/docs\/adopt\.md/,
    );
  });

  it("refuses a manifest format newer than the CLI reads, telling the user to update it", async () => {
    const dir = makeConsumer();
    await refused(
      dir,
      ["--tag", TOO_NEW, "--yes"],
      /format 4, newer than this CLI reads.*update the CLI first/,
    );
  });

  it("refuses to take over a skill of the Consumer's own in .agents/skills/", async () => {
    const dir = makeConsumer({
      files: { ".agents/skills/code-review/SKILL.md": "# mine, by npx skills\n" },
    });
    await refused(
      dir,
      ["--tag", CANON, "--yes"],
      /makes 1 path\(s\) Kit-owned that already exist.*\.agents\/skills\/code-review\//s,
    );
  });

  it("refuses to put a link where a real folder is that it does not delete", async () => {
    const dir = makeConsumer({
      files: { ".claude/skills/new-skill/SKILL.md": "# mine, same name\n" },
    });
    await refused(
      dir,
      ["--tag", CANON, "--yes"],
      /skill link\(s\) would replace something that is not a link.*\.claude\/skills\/new-skill/s,
    );
  });

  it("refuses a new tag with no manifest", async () => {
    const dir = makeConsumer();
    await refused(dir, ["--tag", PRE, "--yes"], /has no kit-owned-paths\.txt/);
  });

  it("refuses uncommitted changes in a path it would replace, before touching any other path", async () => {
    const dir = makeConsumer();
    writeFileSync(join(dir, ".github/agent-runtime/hook.mjs"), "local edit\n");
    const res = await refused(dir, undefined, /uncommitted changes.*--force/s);
    assert.match(res.text, /M \.github\/agent-runtime\/hook\.mjs/);
  });

  it("counts an untracked file in a path only the old tag lists", async () => {
    const dir = makeConsumer();
    writeFileSync(join(dir, ".claude/skills/old-skill/mine.md"), "mine\n");
    const res = await refused(dir, undefined, /uncommitted changes/);
    assert.match(res.text, /\? \.claude\/skills\/old-skill\/mine\.md/);
  });

  it("--force goes ahead and discards those changes", async () => {
    const dir = makeConsumer();
    writeFileSync(join(dir, ".github/agent-runtime/hook.mjs"), "local edit\n");
    const res = await upgrade(dir, ["--tag", TO, "--yes", "--force"]);
    assert.equal(res.code, 0, res.text);
    assert.match(res.text, /--force: discarding uncommitted changes in 1 file/);
    assert.equal(read(dir, ".github/agent-runtime/hook.mjs"), "export const v = 12;\n");
  });

  for (const [name, tag, pattern] of [
    ["a symbolic link", BAD.symlink, /"\.github\/agent-runtime\/link" as a symbolic link/],
    ["a submodule", BAD.submodule, /"\.github\/agent-runtime\/sub" as a submodule/],
    [
      "files that differ only in case",
      BAD.caseCollision,
      /differ only in case.*README\.md and .*readme\.md/,
    ],
    [
      "a file and a folder with one name on Windows",
      BAD.fileDir,
      /differ only in case|both a file and a folder/,
    ],
    [
      "a listed path with no files",
      BAD.ghost,
      /lists \.claude\/skills\/ghost\/, but the tag has no files/,
    ],
    [
      "a manifest path upgrade may not delete",
      BAD.badManifest,
      /"docs\/" is not a permitted Kit-owned path/,
    ],
  ]) {
    it(`refuses a tag with ${name}`, async () => {
      const dir = makeConsumer();
      await refused(dir, ["--tag", tag, "--yes"], pattern);
    });
  }

  const junction = (target, path) => {
    try {
      symlinkSync(target, path, "junction");
      return true;
    } catch {
      return false;
    }
  };

  it("refuses a Kit-owned path that is a link, and leaves its target alone", async (t) => {
    const outside = join(tmp, `outside-${consumers}`);
    writeTree(outside, { "keep.md": "keep\n" });
    const dir = makeConsumer();
    rmSync(join(dir, ".claude/skills/code-review"), { recursive: true });
    if (!junction(outside, join(dir, ".claude/skills/code-review"))) return t.skip("no links");
    await refused(
      dir,
      ["--tag", TO, "--yes", "--force"],
      /code-review is a symbolic link or junction/,
    );
    assert.equal(readFileSync(join(outside, "keep.md"), "utf8"), "keep\n");
  });

  it("refuses when a parent folder is a link", async (t) => {
    const outside = join(tmp, `outside-parent-${consumers}`);
    writeTree(outside, { "skills/code-review/keep.md": "keep\n" });
    const dir = makeConsumer();
    rmSync(join(dir, ".claude"), { recursive: true });
    if (!junction(outside, join(dir, ".claude"))) return t.skip("no links");
    await refused(
      dir,
      ["--tag", TO, "--yes", "--force"],
      /\.claude is a symbolic link or junction/,
    );
    assert.equal(readFileSync(join(outside, "skills/code-review/keep.md"), "utf8"), "keep\n");
  });

  it("refuses a link inside a Kit-owned path", async (t) => {
    const outside = join(tmp, `outside-inner-${consumers}`);
    writeTree(outside, { "keep.md": "keep\n" });
    const dir = makeConsumer();
    if (!junction(outside, join(dir, ".github/agent-runtime/linked"))) return t.skip("no links");
    await refused(
      dir,
      ["--tag", TO, "--yes", "--force"],
      /holds a symbolic link or junction.*linked/,
    );
    assert.equal(readFileSync(join(outside, "keep.md"), "utf8"), "keep\n");
  });

  it("refuses a workflow file that is not valid UTF-8 rather than corrupting it", async () => {
    const dir = makeConsumer({
      files: {
        ".github/workflows/bad.yml": Buffer.concat([
          Buffer.from(`jobs:\n  a:\n    uses: ${KIT}/.github/workflows/x.yml@${FROM}\n# `),
          Buffer.from([0xff, 0x0a]),
        ]),
      },
    });
    await refused(dir, undefined, /bad\.yml is not valid UTF-8/);
  });

  it("refuses outside a git repository", async () => {
    const dir = join(tmp, "not-a-repo");
    mkdirSync(dir);
    const res = await upgrade(dir);
    assert.equal(res.code, 1);
    assert.match(res.text, /is not a git repository/);
  });
});

describe("upgrade: the comment audit config is the Consumer's", () => {
  const CONFIG = "comment-audit.config.yml";

  it("writes none, though the new tag ships a starter", async () => {
    const dir = makeConsumer();
    const res = await upgrade(dir, ["--tag", STARTER, "--yes"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(existsSync(join(dir, CONFIG)), false);
    const gate = new URL("../skills/comment-audit/gate.mjs", import.meta.url);
    writeTree(dir, { "src/a.mjs": "x();\n// ---- previously #1 ----\n" });
    git(dir, "add", "-A");
    const args = [fileURLToPath(gate), "--repo", dir, "--staged"];
    const run = spawnSync(process.execPath, args, { encoding: "utf8" });
    assert.equal(run.status, 0, run.stdout + run.stderr);
  });

  it("leaves an existing one byte for byte, even with --force", async () => {
    const dir = makeConsumer({ files: { [CONFIG]: "# mine\n" } });
    const res = await upgrade(dir, ["--tag", STARTER, "--yes", "--force"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, CONFIG), "# mine\n");
  });
});

describe("upgrade: after a Dependabot pin bump", () => {
  // The pins already name the new tag; the files are still the old tag's.
  const bumped = () => makeConsumer({ tag: TO });

  it("without --from, re-copies the new tag's paths but cannot know what to delete, and says so", async () => {
    const dir = bumped();
    const res = await upgrade(dir, ["--tag", TO, "--yes"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, ".github/agent-runtime/hook.mjs"), "export const v = 12;\n");
    assert.equal(existsSync(join(dir, ".claude/skills/old-skill")), true);
    assert.match(res.text, /run again with --from <that tag>/);
  });

  it("--from deletes paths only the old tag listed and prints the examples/ diff, leaving the pins", async () => {
    const dir = bumped();
    const res = await upgrade(dir, ["--tag", TO, "--from", FROM, "--yes"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(existsSync(join(dir, ".claude/skills/old-skill")), false);
    assert.match(res.text, /The uses: pins already name v1\.0\.0-alpha\.12\./);
    assert.match(res.text, /^\+# setting: new$/m);
    assert.equal(read(dir, ".github/workflows/caller.yml"), callerYml(TO));
  });

  it("refuses --from when the pins name a third tag", async () => {
    const dir = makeConsumer({ tag: FROM });
    const before = snapshot(dir);
    const res = await upgrade(dir, ["--tag", TO, "--from", BAD.ghost, "--yes"]);
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /neither --from/);
    assert.deepEqual(snapshot(dir), before);
  });

  it("rejects a --from that is not a Release-line tag", async () => {
    const res = await upgrade(bumped(), ["--tag", TO, "--from", "main", "--yes"]);
    assert.equal(res.code, 2, res.text);
  });
});

describe("upgrade: ignored files", () => {
  it("lists ignored files it will delete with a path, without needing --force", async () => {
    const dir = makeConsumer({ files: { ".gitignore": "*.log\n" } });
    writeFileSync(join(dir, ".github/agent-runtime/debug.log"), "noise\n");
    const res = await upgrade(dir);
    assert.equal(res.code, 0, res.text);
    assert.match(
      res.text,
      /Also deleted: 1 ignored file\(s\) or folder\(s\)[^\n]*\n {2}\.github\/agent-runtime\/debug\.log/,
    );
    assert.equal(existsSync(join(dir, ".github/agent-runtime/debug.log")), false);
  });
});

describe("upgrade: file modes and Consumer file names", () => {
  it("with core.fileMode off, stages a file that loses its executable bit as 100644", async () => {
    // hook.mjs is committed as executable; the new tag ships it as a regular file.
    const d = makeConsumer();
    git(d, "config", "core.fileMode", "false");
    git(d, "update-index", "--chmod=+x", ".github/agent-runtime/hook.mjs");
    git(d, "commit", "-qm", "executable hook");
    const r = await upgrade(d);
    assert.equal(r.code, 0, r.text);
    assert.match(git(d, "ls-files", "-s", "--", ".github/agent-runtime/hook.mjs"), /^100644 /);
    assert.match(git(d, "ls-files", "-s", "--", ".github/agent-runtime/run.sh"), /^100755 /);
    assert.match(r.text, /PASS {2}Kit-owned paths match the pinned tag/);
  });

  it("rewrites pins in a workflow file whose name is outside the tag-path rules", async () => {
    const dir = makeConsumer({ files: { ".github/workflows/deploy+review.yml": callerYml(FROM) } });
    const res = await upgrade(dir);
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, ".github/workflows/deploy+review.yml"), callerYml(TO));
  });
});

describe("upgrade: a file that becomes a folder", () => {
  it("replaces the file with the folder, since the old path is deleted first", async () => {
    const dir = makeConsumer({
      tag: FILE_AT,
      kitFiles: { ...KIT_PATHS_OF(TO_FILES), ".github/agent-runtime/x": "a file\n" },
    });
    const res = await upgrade(dir, ["--tag", FOLDER_AT, "--yes"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, ".github/agent-runtime/x/y"), "now in a folder\n");
  });
});

describe("prompts", () => {
  it("Ctrl-D answers empty instead of throwing", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    input.isTTY = true;
    output.isTTY = true;
    const ask = terminalPrompt({ input, output });
    const answer = ask("Go ahead? [y/N] ");
    input.end();
    assert.equal(await answer, "");
  });

  it("a declined or abandoned confirmation stops upgrade with nothing changed", async () => {
    const dir = makeConsumer();
    const before = snapshot(dir);
    const res = await upgrade(dir, ["--tag", TO], { prompt: async () => "" });
    assert.equal(res.code, 1, res.text);
    assert.match(res.text, /Stopped\. Nothing was changed\./);
    assert.deepEqual(snapshot(dir), before);
  });
});

describe("upgrade: hardening", () => {
  it("counts a file marked assume-unchanged or skip-worktree as changed", async () => {
    for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
      const dir = makeConsumer();
      git(dir, "update-index", flag, ".github/agent-runtime/hook.mjs");
      writeFileSync(join(dir, ".github/agent-runtime/hook.mjs"), "hidden local edit\n");
      const before = snapshot(dir);
      const res = await upgrade(dir);
      assert.equal(res.code, 1, res.text);
      assert.match(res.text, /hook\.mjs \(marked (?:assume-unchanged|skip-worktree)\)/);
      assert.deepEqual(snapshot(dir), before);
    }
  });

  it("prints the repository root it will change before asking", async () => {
    const dir = makeConsumer();
    const res = await upgrade(dir, ["--tag", TO], { prompt: async () => "n" });
    assert.match(res.text, /Upgrading .* in .+\./);
  });

  it("escapes bidirectional and invisible characters in what it prints", () => {
    for (const c of ["\u202e", "\u2066", "\u200b", "\u200f", "\ufeff"]) {
      assert.doesNotMatch(sanitizeLine(`a${c}b`), new RegExp(c));
    }
  });
});

describe("upgrade: questions and flags", () => {
  it("with no terminal and no --yes, stops before any git runs and names the flags", async () => {
    const calls = [];
    const runner = (...a) => (calls.push(a), systemRunner(...a));
    for (const [args, flags] of [
      [["--tag", TO], /pass --yes\./],
      [[], /pass --tag <vY> and --yes\./],
    ]) {
      const dir = makeConsumer();
      const before = snapshot(dir);
      const res = await upgrade(dir, args, { runner });
      assert.equal(res.code, 2, res.text);
      assert.match(res.text, flags);
      assert.deepEqual(snapshot(dir), before);
    }
    assert.equal(calls.length, 0);
  });

  it("asks before writing, and a no changes nothing", async () => {
    const dir = makeConsumer();
    const before = snapshot(dir);
    const asked = [];
    const prompt = async (q) => (asked.push(q), "n");
    const res = await upgrade(dir, ["--tag", TO], { prompt });
    assert.equal(res.code, 1, res.text);
    assert.match(asked.join(), /Go ahead\? \[y\/N\]/);
    assert.match(res.text, /Stopped\. Nothing was changed\./);
    assert.deepEqual(snapshot(dir), before);
  });

  it("asks for a missing tag, and a yes goes ahead", async () => {
    const dir = makeConsumer();
    const answers = [TO, "y"];
    const res = await upgrade(dir, [], { prompt: async () => answers.shift() });
    assert.equal(res.code, 0, res.text);
    assert.equal(read(dir, ".github/workflows/caller.yml"), callerYml(TO));
  });

  it("rejects a tag that is not a Release-line tag, and flags of other commands", async () => {
    for (const args of [
      ["--tag", "main", "--yes"],
      ["--tag", "--upload-pack=x", "--yes"],
      ["--tag", TO, "--yes", "--ci"],
      ["--tag", TO, "--yes", "--repo", "a/b"],
      ["--tag", TO, "--yes", "extra"],
    ]) {
      const res = await upgrade(makeConsumer(), args);
      assert.equal(res.code, 2, `${args.join(" ")}: ${res.text}`);
    }
  });

  it("re-copies from the pinned tag when --tag names it, with no pin edits or examples diff", async () => {
    const dir = makeConsumer();
    writeFileSync(join(dir, ".claude/skills/code-review/stale.md"), "stale\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "drift");
    const res = await upgrade(dir, ["--tag", FROM, "--yes"]);
    assert.equal(res.code, 0, res.text);
    assert.equal(existsSync(join(dir, ".claude/skills/code-review/stale.md")), false);
    assert.match(res.text, /The uses: pins already name v1\.0\.0-alpha\.11\./);
    assert.match(res.text, /no examples\/ diff to show/);
    assert.equal(read(dir, ".github/workflows/caller.yml"), callerYml(FROM));
  });

  it("runs no filter command the checkout configures", async () => {
    const dir = makeConsumer({ files: { ".gitattributes": "*.mjs filter=probe\n" } });
    git(dir, "config", "filter.probe.clean", "echo ran > probe-ran.txt; cat");
    git(dir, "config", "filter.probe.smudge", "cat");
    const res = await upgrade(dir, ["--tag", TO, "--yes", "--force"]);
    assert.equal(existsSync(join(dir, "probe-ran.txt")), false, res.text);
  });

  it("sanitizes what it prints from tag files", async () => {
    const dir = makeConsumer();
    const res = await upgrade(dir);
    // eslint-disable-next-line no-control-regex
    assert.doesNotMatch(res.text, /[\u0000-\u0009\u000b-\u001f]/);
  });
});

describe("tag reading", () => {
  it("one bare repository holds two tags and diffs them", () => {
    const kit = openRepo({ runner: systemRunner, repo: KIT });
    try {
      const a = kit.fetchTag(FROM);
      const b = kit.fetchTag(TO);
      assert.notEqual(a.commit, b.commit);
      assert.match(kit.diff(a, b, "examples/"), /^\+# setting: new$/m);
      assert.deepEqual(
        b.listFiles(".github/agent-runtime/").map((f) => [f.path, f.mode]),
        [
          [".github/agent-runtime/bin.dat", "100644"],
          [".github/agent-runtime/hook.mjs", "100644"],
          [".github/agent-runtime/run.sh", "100755"],
        ],
      );
    } finally {
      kit.cleanup();
    }
  });

  it("readBlob returns raw bytes; readFile still returns text", () => {
    const snap = openKitTag({ runner: systemRunner, repo: KIT, tag: TO, remoteUrl: kitUrl });
    try {
      const bin = snap.listFiles(".github/agent-runtime/").find((f) => f.path.endsWith("bin.dat"));
      assert.deepEqual(snap.readBlob(bin.oid), BINARY);
      assert.throws(() => snap.readBlob("HEAD"), /not a git object id/);
      assert.equal(snap.readFile("examples/caller.yml"), TO_FILES["examples/caller.yml"]);
    } finally {
      snap.cleanup();
    }
  });

  it("runs every git with background maintenance off, so cleanup cannot race a detached git", () => {
    // A detached `git maintenance run --auto` left by `git fetch` can still be
    // writing in the throwaway repository when cleanup() removes it (ENOTEMPTY).
    const calls = [];
    const runner = (...a) => (calls.push(a[1]), systemRunner(...a));
    const kit = openRepo({ runner, repo: KIT });
    let dir;
    try {
      const a = kit.fetchTag(FROM);
      const b = kit.fetchTag(TO);
      kit.diff(a, b, "examples/");
      dir = calls[0].at(-1);
    } finally {
      kit.cleanup();
    }
    assert.ok(calls.length > 1);
    for (const args of calls) {
      const configs = args.filter((_, i) => args[i - 1] === "-c");
      assert.ok(configs.includes("maintenance.auto=false"), `git ${args.join(" ")}`);
      assert.ok(configs.includes("gc.auto=0"), `git ${args.join(" ")}`);
    }
    assert.equal(existsSync(dirname(dir)), false);
  });

  it("systemRunner's buffer mode returns stdout as a Buffer", () => {
    const r = systemRunner("git", ["--version"], { encoding: "buffer" });
    assert.ok(Buffer.isBuffer(r.stdout));
    assert.equal(typeof systemRunner("git", ["--version"]).stdout, "string");
  });
});

describe("the shipped manifest", () => {
  // The fixtures above build their own manifests, so this is the one test that
  // holds the CLI's deletion rule to this repository's real kit-owned-paths.txt
  // (#301: a runtime folder the Python contract allowed but the CLI refused).
  it("ALLOWED_SHAPE is the Python contract's pattern, in both directions", () => {
    const py = readFileSync(
      new URL("./kit-owned-paths-contract.test.py", import.meta.url),
      "utf8",
    ).match(/^ALLOWED_SHAPE = re\.compile\(\s*r"([^"]+)"\s*\)/m);
    assert.ok(py, 'kit-owned-paths-contract.test.py: no ALLOWED_SHAPE = re.compile(r"...")');
    assert.equal(ALLOWED_SHAPE.flags, "");
    assert.equal(ALLOWED_SHAPE.source.replaceAll("\\/", "/"), py[1]);
  });

  it("parses for deletion, every entry accepted", () => {
    const text = readFileSync(new URL("../kit-owned-paths.txt", import.meta.url), "utf8");
    const listed = text
      .split("\n")
      .map((l) => l.replace(/\r$/, ""))
      .filter((l) => l && !l.startsWith("#"));
    assert.deepEqual(
      parseKitOwnedPaths(text, { forDeletion: true }),
      listed.filter((l) => !l.startsWith("format-")).map((l) => l.split(" -> ").at(-1)),
    );
  });

  it("stops an older CLI with a line that tells the user to update it first", () => {
    // The parser every CLI up to v1.0.0-beta.18 ships: any line that is not a
    // permitted Kit-owned path is refused, quoted.
    const legacyParse = (text) => {
      const legacyShape =
        /^(?:\.claude\/skills\/[A-Za-z0-9._-]+\/|\.github\/(?:agent-runtime|agent-pipeline|security-audit|agent-review-response|agent-factory)\/)$/;
      for (const raw of text.split("\n")) {
        const line = raw.replace(/\r$/, "");
        if (!line || line.startsWith("#")) continue;
        if (!legacyShape.test(line)) {
          throw new Error(
            `kit-owned-paths.txt: ${JSON.stringify(line)} is not a permitted Kit-owned path`,
          );
        }
      }
    };
    const text = readFileSync(new URL("../kit-owned-paths.txt", import.meta.url), "utf8");
    assert.throws(() => legacyParse(text), /"format-3:[^"]*Update the agent-kit CLI first/);
  });

  it("stops a format 2 CLI with the update line too", () => {
    // The format 2 parser refuses a newer format by number, and quotes no path.
    const text = readFileSync(new URL("../kit-owned-paths.txt", import.meta.url), "utf8");
    const format = Number(/^format-(\d+):/m.exec(text)?.[1]);
    assert.ok(format > 2, "the shipped manifest is newer than format 2");
  });

  it("maps every Portable skill from skills/<name>/ to the canonical .agents/skills/<name>/", () => {
    const text = readFileSync(new URL("../kit-owned-paths.txt", import.meta.url), "utf8");
    const skills = parseKitOwnedManifest(text).filter((e) => e.source.startsWith("skills/"));
    assert.ok(skills.length > 0);
    for (const { source, destination } of skills) {
      assert.equal(destination, `.agents/${source}`);
    }
  });

  it("holds each format to its own skill destination", () => {
    assert.throws(
      () => parseKitOwnedManifest("format-3: x\nskills/a/ -> .claude/skills/a/\n"),
      /is not a permitted Kit-owned path/,
    );
    assert.throws(
      () => parseKitOwnedManifest("format-2: x\nskills/a/ -> .agents/skills/a/\n"),
      /is not a permitted Kit-owned path/,
    );
    assert.deepEqual(parseKitOwnedManifest("format-3: x\nskills/a/ -> .agents/skills/a/\n"), [
      { source: "skills/a/", destination: ".agents/skills/a/" },
    ]);
  });

  it("refuses a mapping before the format line, to another name, or to another place", () => {
    for (const bad of [
      "skills/a/ -> .claude/skills/a/\n",
      "format-2: x\nskills/a/ -> .claude/skills/b/\n",
      "format-2: x\nskills/a/ -> .github/agent-runtime/\n",
      "format-2: x\ndocs/ -> .claude/skills/docs/\n",
      "format-2: x\nskills/../ -> .claude/skills/x/\n",
      "format-2: x\nskills/../ -> .claude/skills/../\n",
      "format-2: x\nskills/./ -> .claude/skills/./\n",
      "format-2: x\nskills/.git/ -> .claude/skills/.git/\n",
    ]) {
      assert.throws(() => parseKitOwnedManifest(bad), /is not a permitted Kit-owned path/, bad);
      assert.throws(
        () => parseKitOwnedManifest(bad, { forDeletion: false }),
        /is not a permitted Kit-owned path/,
        bad,
      );
    }
    assert.throws(
      () => parseKitOwnedManifest(".github/agent-runtime/\nformat-2: x\n"),
      /format line must come before every path/,
    );
  });

  it("still refuses paths upgrade may not delete", () => {
    for (const bad of [".github/", ".github/workflows/", "docs/", ".claude/skills/", "a/../b/"]) {
      assert.throws(
        () => parseKitOwnedPaths(`${bad}\n`, { forDeletion: true }),
        /is not a permitted Kit-owned path/,
        bad,
      );
    }
  });
});

describe("path safety", () => {
  it("checkSafePath refuses anything unsafe to write on Linux, macOS or Windows", () => {
    for (const ok of [
      ".github/agent-runtime/hook.mjs",
      ".claude/skills/a-b_c.d/x",
      "a/.gitignore",
    ]) {
      assert.equal(checkSafePath(ok), ok);
    }
    for (const bad of [
      "",
      "/abs",
      "a/",
      "a/../b",
      "./a",
      "a/./b",
      "a/.git/config",
      "a/.GIT/config",
      "a/.Git",
      "a/git~1/config",
      "a/PROGRA~1",
      "a/.git./x",
      "a/name.",
      "a/nul",
      "a/CON.txt",
      "a/com1",
      "a/lpt9.md",
      "a b",
      "a\\b",
      "a:b",
      "a/\u0000",
      "a\nb",
    ]) {
      assert.throws(() => checkSafePath(bad), JSON.stringify(bad));
    }
  });

  it("caseCollisions and fileDirConflicts find names one file system would merge", () => {
    assert.deepEqual(caseCollisions(["a/README.md", "a/readme.md", "a/b"]), [
      ["a/README.md", "a/readme.md"],
    ]);
    assert.deepEqual(caseCollisions(["a", "b"]), []);
    assert.deepEqual(fileDirConflicts(["a/x", "a/X/y"]), [["a/X", "a/X/y"]]);
    assert.deepEqual(fileDirConflicts(["a/x", "a/y/z"]), []);
  });
});

describe("rewriteKitPins", () => {
  it("changes only the ref, on pin lines only", () => {
    const text = [
      `on: push # ${KIT}/.github/workflows/a.yml@${FROM}`,
      "jobs:",
      "  a:",
      `    uses: ${KIT}/.github/workflows/a.yml@${FROM}   # keep this comment`,
      "  b:",
      `    uses: '${KIT}/.github/workflows/b.yml@${FROM}'`,
      "  c:",
      "    steps:",
      `      - uses: other/agent-kit-ish/.github/workflows/a.yml@${FROM}`,
      "      - run: >-",
      `          ${KIT}/.github/workflows/a.yml@${FROM}`,
      "",
    ].join("\r");
    const { text: out, count } = rewriteKitPins(text, TO);
    assert.equal(count, 2);
    const lines = out.split("\r");
    assert.equal(lines[0], text.split("\r")[0]);
    assert.equal(lines[3], `    uses: ${KIT}/.github/workflows/a.yml@${TO}   # keep this comment`);
    assert.equal(lines[5], `    uses: '${KIT}/.github/workflows/b.yml@${TO}'`);
    assert.deepEqual(lines.slice(6), text.split("\r").slice(6));
    assert.equal(
      findKitPins(out).every((p) => p.ref === TO),
      true,
    );
  });

  it("leaves a file with no pins untouched", () => {
    assert.deepEqual(rewriteKitPins("name: x\n", TO), { text: "name: x\n", count: 0 });
  });
});

describe("the process allowlist (ADR 0019)", () => {
  it("runs upgrade through git and gh only, never a sandbox runtime CLI", async () => {
    const seen = [];
    const spawn = (cmd) => {
      seen.push(cmd);
      return { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.from("fatal: not a repository") };
    };
    const dir = mkdtempSync(join(tmpdir(), "agent-kit-allowlist-"));
    try {
      await main(["upgrade", "--tag", "v1.0.0", "--yes"], {
        cwd: dir,
        stdout: () => {},
        stderr: () => {},
        spawn,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    assert.ok(seen.length > 0, "upgrade ran a command through the spawn");
    assert.deepEqual(
      seen.filter((c) => c !== "git" && c !== "gh"),
      [],
    );
    const runner = runnerFor("upgrade", { spawn });
    for (const cli of [...RUNTIME_CLIS, "op"]) {
      assert.throws(
        () => runner(cli, []),
        new RegExp(`refusing to run ${cli}: upgrade may run only git and gh`),
      );
    }
  });
});
