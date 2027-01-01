// `check` of the host-package tool over a made-up place: a pass for each kind
// of package, then each refusal alone, the order of the reasons, `--after` and
// the comparison with a Consumer.

import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  constants,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test as nodeTest } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import { serialise } from "./candidate-manifest.mjs";
import { writeAdmission } from "./cli-resolver-fixtures.mjs";
import { KIT, NOW, SKIP, TAG, VERSION, makePlace, sha256, tool } from "./host-package-fixtures.mjs";
import { statusText } from "./root-rule-fixtures.mjs";
import { fakeTool, listing, realTool } from "./verify-cli-package-fixtures.mjs";

// A Candidate admission of the same manifest and verifier commit.
function admission(of) {
  const value = {
    manifest_sha256: sha256(of.manifestBytes),
    verifier_commit: of.verifier,
  };
  const written = writeAdmission(of.root, value);
  assert.deepEqual(problems(ADMISSION, written.value), []);
  return { bytes: readFileSync(written.path) };
}

const test = (name, fn) => nodeTest(name, { skip: SKIP }, fn);
const SCHEMA = JSON.parse(
  readFileSync(new URL("./host-package-result.schema.json", import.meta.url), "utf8"),
);

const ADMISSION = JSON.parse(
  readFileSync(new URL("./candidate-admission.schema.json", import.meta.url), "utf8"),
);

let world;
let restore;
before(() => {
  if (SKIP) return;
  world = makePlace();
  world.candidate();
  restore = world.keep();
});
after(() => world?.remove());

// Runs `change` on the place, then puts it back.
function broken(change, use) {
  try {
    change();
    return use();
  } finally {
    restore();
  }
}

const check = (more = [], options) => tool(world, ["check", ...more], options);

function refused(reason, detail, more, options) {
  const out = check(more, options);
  assert.deepEqual([out.reason, out.detail], [reason, detail], out.line);
  return out;
}

function passes(more, options) {
  const out = check(more, options);
  assert.equal(out.reason, undefined, `${out.reason}: ${out.detail}`);
  const value = JSON.parse(out.line);
  assert.deepEqual(problems(SCHEMA, value), []);
  assert.equal(serialise(value).toString("utf8"), out.line);
  return value;
}

const consumerArgs = ({ path, commit }) => ["--consumer", path, "--consumer-commit", commit];
const root = (of) => join(of.prefix, "lib/node_modules/@mnaimfaizy/agent-kit");
const WORKFLOW = ".github/workflows/demo.yml";
const pinned = (tag) =>
  `on: push\njobs:\n  demo:\n    uses: mnaimfaizy/agent-kit/.github/workflows/demo-reusable.yml@${tag}\n`;

test("a candidate's check gives its line, writes nothing in the place and judges all of it", () => {
  const sha = world.candidate();
  const before = listing(world.place);
  const value = passes();
  assert.deepEqual(value, {
    version: 1,
    kind: "host-package",
    archive: { sha256: world.manifest.build.archive.sha256 },
    package: "candidate",
    product: { name: "@mnaimfaizy/agent-kit", version: VERSION },
    expected_sha256: world.installs.candidate.digest,
    approval_sha256: sha,
    verifier_commit: world.verifier,
    consumer_commit: null,
    package_root: root(world.installs.candidate),
  });
  assert.deepEqual(listing(world.place), before);
  const { seen } = check();
  for (const entry of before) {
    const path = join(world.place, entry.slice(2));
    assert.ok(seen.includes(path), path);
  }
});

test("a release's check gives its line", () => {
  broken(
    () => {},
    () => {
      const sha = world.release();
      const value = passes();
      assert.equal(value.package, "release");
      assert.equal(value.approval_sha256, sha);
      assert.equal(value.expected_sha256, world.installs.release.digest);
      assert.equal(value.package_root, root(world.installs.release));
    },
  );
});

test("the Consumer is compared, for both kinds, with and without pins", () => {
  for (const kind of ["candidate", "release"]) {
    broken(
      () => world[kind](),
      () => {
        for (const files of [KIT, { ...KIT, [WORKFLOW]: pinned(TAG) }]) {
          const consumer = world.consumer(files);
          assert.equal(passes(consumerArgs(consumer)).consumer_commit, consumer.commit, kind);
        }
        const other = world.consumer({ ...KIT, [WORKFLOW]: pinned("v7.0.0") });
        refused("consumer", "consumer-incompatible: .github/workflows", consumerArgs(other));
        const trees = world.consumer({ other: "x" });
        refused("consumer", "consumer-incompatible: .agents/skills/demo/", consumerArgs(trees));
        const absent = { path: join(world.root, "absent"), commit: trees.commit };
        refused("consumer", "consumer-incompatible: --consumer", consumerArgs(absent));
      },
    );
  }
});

test("a release's check takes a clone of another owner", () => {
  const bin = join(world.root, "foreign-release");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
case "$PWD/" in '${world.clone}'/*) export GIT_TEST_ASSUME_DIFFERENT_OWNER=1 ;; esac
exec '${realTool("git")}' "$@"
`,
    { mode: 0o755 },
  );
  broken(
    () => world.release(),
    () => {
      assert.equal(passes([], { path: `${bin}:${process.env.PATH}` }).package, "release");
    },
  );
});

test("no call in the Consumer's clone names it to git, and each one in ours does", () => {
  const consumer = world.consumer();
  const bin = join(world.root, "record-git");
  mkdirSync(bin, { recursive: true });
  const record = join(bin, "calls");
  writeFileSync(record, "");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
printf '%s|%s\\n' "$PWD" "$*" >> '${record}'
case "$PWD/" in '${world.clone}'/*) export GIT_TEST_ASSUME_DIFFERENT_OWNER=1 ;; esac
exec '${realTool("git")}' "$@"
`,
    { mode: 0o755 },
  );
  const value = passes(consumerArgs(consumer), { path: `${bin}:${process.env.PATH}` });
  assert.equal(value.verifier_commit, world.verifier);
  const calls = readFileSync(record, "utf8").split("\n").filter(Boolean);
  const inClone = calls.filter((c) => `${c.split("|")[0]}/`.startsWith(`${world.clone}/`));
  const theirs = calls.filter((c) => c.startsWith(`${consumer.path}|`));
  assert.ok(inClone.length > 10 && theirs.length > 3);
  for (const call of inClone) assert.ok(call.includes(`-c safe.directory=${world.clone} `), call);
  for (const call of theirs) assert.doesNotMatch(call, /safe\.directory/);
});

const ACCOUNTS = [
  ["the engine's account", { uid: 1000, gid: 1000 }],
  ["the publisher's account", { uid: 997, gid: 985 }],
];

for (const [who, ids] of ACCOUNTS) {
  const status = statusText(ids);
  const mine = { uid: ids.uid };

  test(`root, a capability and an unreadable status refuse as account: ${who}`, () => {
    refused("account", "Uid", [], { rules: { status: statusText({ ...ids, uid: 0 }) } });
    const cap = statusText({ ...ids, lines: { CapEff: "0000000000000001" } });
    refused("account", "CapEff", [], { rules: { status: cap } });
    refused("account", "Uid", [], { rules: { status: "" } });
  });

  test(`each part of the place that the account owns or could write refuses alone: ${who}`, () => {
    const scripts = join(world.clone, "scripts");
    const { prefix } = world.installs.candidate;
    const link = join(prefix, "bin", "agent-kit");
    const target = join(root(world.installs.candidate), "bin", "x.mjs");
    const parts = [
      world.root,
      world.place,
      scripts,
      join(scripts, "host-package.mjs"),
      join(world.clone, ".git", "HEAD"),
      world.approval,
      join(world.approval, "host-candidate.json"),
      join(prefix, "lib"),
      target,
    ];
    for (const path of parts) {
      refused("place", path, [], { rules: { status, change: { [path]: mine } } });
      refused("place", path, [], { rules: { status, change: { [path]: { mode: 0o020 } } } });
      refused("place", path, [], { rules: { status, writable: { [path]: true } } });
    }
    refused("place", link, [], { rules: { status, change: { [link]: mine } } });
    refused("place", target, [], { rules: { status, denied: { [target]: constants.R_OK } } });
    refused("place", scripts, [], { rules: { status, missing: [scripts] } });
  });

  test(`node, npm and git that the account owns or could write refuse as tools: ${who}`, () => {
    for (const name of ["node", "npm", "git"]) {
      const found = name === "node" ? process.execPath : realTool(name);
      const tools = (path, more) => {
        const out = check([], { rules: { status, ...more } });
        const what = `${name} ${path} ${JSON.stringify(more)}: ${out.reason} ${out.detail}`;
        assert.equal(out.reason, "tools", what);
      };
      for (const path of [found, realpathSync(found), dirname(found)]) {
        tools(path, { change: { [path]: mine } });
      }
      // A link's own mode says nothing, so these are asked of what it leads to.
      for (const path of [realpathSync(found), dirname(found)]) {
        tools(path, { writable: { [path]: true } });
        tools(path, { change: { [path]: { mode: 0o020 } } });
      }
    }
  });
}

test("the place may hold agent-kit, approval and installs named by a digest alone", () => {
  for (const name of ["other", "packages/notes", `packages/${"a".repeat(63)}`]) {
    const path = join(world.place, name);
    broken(
      () => writeFileSync(path, "x"),
      () => refused("place", path),
    );
  }
});

test("a program PATH does not hold, and a git older than 2.41, refuse as tools", () => {
  const bin = join(world.root, "no-git");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, join(bin, "node"));
  symlinkSync(realpathSync(realTool("npm")), join(bin, "npm"));
  refused("tools", "git", [], { path: bin });

  const old = join(world.root, "old-git");
  mkdirSync(old, { recursive: true });
  writeFileSync(join(old, "git"), "#!/bin/sh\necho 'git version 2.40.9'\n", { mode: 0o755 });
  refused("tools", "git version", [], { path: `${old}:${process.env.PATH}` });
});

// Each change to the candidate's approval, with the detail it ends in.
const APPROVALS = [
  [{ change: { extra: 1 } }, "host-candidate.json: host-candidate"],
  [{ change: { regions: ["x"] } }],
  [{ change: { version: 2 } }],
  [{ change: { kind: "candidate-admission" } }],
  [{ change: { verifier_commit: "abc" } }],
  [{ change: { state: "admitted" } }],
  [{ change: { approver: "a b" } }, "host-candidate.json: approver"],
  [{ change: { approved: "2026-02-30T00:00:00Z" } }, "host-candidate.json: approved"],
  [{ change: { expires: "2026-03-15T24:00:00Z" } }, "host-candidate.json: expires"],
  [{ change: { expires: "2026-03-01T00:00:00Z" } }, "host-candidate.json: expires"],
  [{ change: { expires: "2026-03-15T00:00:01Z" } }, "host-candidate.json: expires"],
  [{ change: { state: "revoked" } }, "host-candidate.json: state"],
  [{ bytes: Buffer.from("{") }, "host-candidate.json: JSON"],
  [{ change: { manifest_sha256: "0".repeat(64) } }, "host-candidate.json: manifest_sha256"],
];

test("a candidate's approval that is wrong in one point refuses as approval", () => {
  for (const [how, detail] of APPROVALS) {
    broken(
      () => world.candidate(how),
      () => {
        const out = check();
        assert.equal(out.reason, "approval", `${JSON.stringify(how)}: ${out.line}`);
        if (detail && !detail.endsWith(": host-candidate")) assert.equal(out.detail, detail);
        else assert.match(out.detail, /^host-candidate\.json: /);
      },
    );
  }
  const file = join(world.approval, "host-candidate.json");
  broken(
    () => writeFileSync(file, `${readFileSync(file, "utf8")}\n`),
    () => refused("approval", "host-candidate.json: canonical bytes"),
  );
});

test("a Candidate admission is no approval of a host", () => {
  const { bytes } = admission(world);
  broken(
    () => world.candidate({ bytes }),
    () => refused("approval", "host-candidate.json: the file"),
  );
});

test("the folder holds the approval and the manifest alone, each a real file", () => {
  const manifest = join(world.approval, "manifest.json");
  broken(
    () => writeFileSync(join(world.approval, "note"), "x"),
    () => refused("approval", "files"),
  );
  broken(
    () => rmSync(manifest),
    () => refused("approval", "files"),
  );
  broken(
    () => {
      renameSync(manifest, join(world.place, "..", "held"));
      symlinkSync(join(world.root, "held"), manifest);
    },
    () => refused("approval", "manifest.json"),
  );
  broken(
    () => rmSync(join(world.approval, "host-candidate.json")),
    () => refused("approval", "approval.json"),
  );
  broken(
    () => rmSync(world.approval, { recursive: true }),
    () => refused("approval", "approval"),
  );
});

test("a manifest that is no candidate's, and the candidate's own commit, refuse", () => {
  const release = readFileSync(world.installs.release.expected);
  broken(
    () => world.candidate({ manifest: release }),
    () => refused("approval", "manifest.json"),
  );
  broken(
    () => world.candidate({ manifest: Buffer.from("{}") }),
    () => refused("approval", "manifest.json"),
  );
  broken(
    () => world.candidate({ change: { verifier_commit: world.commit } }),
    () => refused("approval", "host-candidate.json: verifier_commit"),
  );
});

test("the dates hold by the clock: from approved, until before expires", () => {
  const at = (now) => check([], { now: Date.parse(now) });
  assert.equal(at("2026-02-28T23:59:59Z").detail, "host-candidate.json: approved");
  assert.equal(at("2026-03-01T00:00:00Z").reason, undefined);
  assert.equal(at("2026-03-14T23:59:59Z").reason, undefined);
  assert.equal(at("2026-03-15T00:00:00Z").detail, "host-candidate.json: expires");
  broken(
    () => world.candidate({ change: { expires: "2026-03-15T00:00:00Z" } }),
    () => assert.equal(at("2026-03-10T00:00:00Z").reason, undefined),
  );
});

test("--after leaves out the end date of a candidate, for the same approval file alone", () => {
  const sha = world.candidate();
  const late = { now: Date.parse("2027-01-01T00:00:00Z") };
  assert.equal(passes(["--after", sha], late).approval_sha256, sha);
  refused("approval", "host-candidate.json: expires", [], late);
  const early = { now: Date.parse("2026-01-01T00:00:00Z") };
  refused("approval", "host-candidate.json: approved", ["--after", sha], early);
  refused("approval-changed", sha, ["--after", "0".repeat(64)]);
  broken(
    () => world.candidate({ change: { state: "revoked" } }),
    () => refused("approval", "host-candidate.json: state", ["--after", sha]),
  );
  // An end date that is not after the start is wrong also when it is left out.
  for (const expires of ["2026-03-01T00:00:00Z", "2026-02-28T00:00:00Z"]) {
    broken(
      () => {},
      () => {
        const wrong = world.candidate({ change: { expires } });
        refused("approval", "host-candidate.json: expires", ["--after", wrong]);
      },
    );
  }
  broken(
    () => world.candidate({ change: { approver: "someone-else" } }),
    () => assert.equal(check(["--after", sha]).reason, "approval-changed"),
  );
  broken(
    () => {},
    () => {
      const set = world.release();
      assert.equal(passes(["--after", set]).approval_sha256, set);
      refused("approval-changed", set, ["--after", sha]);
    },
  );
});

test("each refusal of a release's set that needs no history refuses as approval", () => {
  const schema = "cli/src/harness/custom/schema.mjs";
  const cases = [
    [{ change: (a) => (a.state = "withdrawn") }, "withdrawn: approval.json: state"],
    [
      { change: (a) => (a.signature = "x") },
      "approval-invalid: approval.json: signature, expires, use",
    ],
    [{ change: (a) => (a.approver = "a b") }, "approval-invalid: approval.json: approver"],
    [
      { change: (a) => (a.product.name = "other") },
      "approval-invalid: approval.json: product.name",
    ],
    [{ change: (a) => (a.expected_sha256 = "0".repeat(64)) }, "digest: expected.json"],
    [
      { change: (a) => (a.verifier.files[0].sha256 = "0".repeat(64)) },
      `digest: verifier/${schema}`,
    ],
    [{ identity: (e) => (e.tag = "v7.0.0") }, "expected-identity: expected.json: tag"],
    [
      { change: (a) => (a.verifier.commit = world.commit) },
      "verifier-commit: approval.json: verifier.commit: the release's own commit",
    ],
  ];
  for (const [how, detail] of cases) {
    broken(
      () => world.release(how),
      () => refused("approval", detail),
    );
  }
  broken(
    () => {
      world.release();
      writeFileSync(join(world.approval, "extra"), "x");
    },
    () => refused("approval", "set-files: extra"),
  );
  broken(
    () => {
      world.release();
      rmSync(join(world.approval, "expected.json"));
    },
    () => refused("approval", "set-files: expected.json"),
  );
});

test("a clone that is not whole, not clean or at another commit refuses as clone", () => {
  const dotGit = join(world.clone, ".git");
  const git = (...args) => world.run(world.clone, ...args);
  const cases = [
    ["HEAD", () => git("checkout", "-q", "-b", "branch")],
    ["verifier_commit", () => git("commit", "-q", "--allow-empty", "-m", "another")],
    ["not clean", () => appendFileSync(join(world.clone, "scripts/host-approval.mjs"), "\n")],
    ["not clean", () => writeFileSync(join(world.clone, "stray"), "x")],
    ["partial clone", () => git("config", "extensions.partialclone", "origin")],
    ["partial clone", () => git("config", "remote.origin.promisor", "true")],
    ["refs/replace/", () => git("replace", world.verifier, world.commit)],
    ["info/grafts", () => writeFileSync(join(dotGit, "info", "grafts"), `${world.commit}\n`)],
    ["shallow", () => writeFileSync(join(dotGit, "shallow"), `${world.verifier}\n`)],
    [".git/commondir", () => writeFileSync(join(dotGit, "commondir"), ".\n")],
    [
      ".git/objects/info/alternates",
      () => writeFileSync(join(dotGit, "objects", "info", "alternates"), "\n"),
    ],
    [
      ".git",
      () => {
        const moved = join(world.place, "..", "moved-git");
        rmSync(moved, { recursive: true, force: true });
        renameSync(dotGit, moved);
        writeFileSync(dotGit, `gitdir: ${moved}\n`);
      },
    ],
    [
      ".git",
      () => {
        const moved = join(world.place, "..", "linked-git");
        rmSync(moved, { recursive: true, force: true });
        renameSync(dotGit, moved);
        symlinkSync(moved, dotGit);
      },
    ],
  ];
  for (const [detail, change] of cases) {
    broken(change, () => refused("clone", detail));
  }
  refused("clone", "agent-kit", [], { script: join(world.source, "scripts/host-package.mjs") });
});

test("the package's commit, tree and object format have to be in the clone", () => {
  const manifest = (change) => {
    const value = structuredClone(world.manifest);
    Object.assign(value.subject.repository, change);
    return serialise(value);
  };
  const absent = "e".repeat(40);
  const cases = [
    ["repository.commit", { commit: absent }],
    ["repository.tree", { tree: absent }],
    // A manifest of the other format holds together with ids of its length alone.
    [
      "repository.object_format",
      { object_format: "sha256", commit: "e".repeat(64), tree: "e".repeat(64) },
    ],
  ];
  for (const [detail, change] of cases) {
    broken(
      () => world.candidate({ manifest: manifest(change) }),
      () => refused("clone", detail),
    );
  }
});

test("a release's verifier files have to be the clone's", () => {
  const path = "cli/src/harness/custom/schema.mjs";
  const other = `${readFileSync(join(world.source, path), "utf8")}\n`;
  broken(
    () => world.release({ files: { [path]: other } }),
    () => refused("clone", path),
  );
});

test("a changed, missing or extra file, and another package under the digest, refuse", () => {
  const { prefix } = world.installs.candidate;
  const readme = join(root(world.installs.candidate), "package.json");
  broken(
    () => appendFileSync(readme, "\n"),
    () => refused("package", "installed-content-differs"),
  );
  broken(
    () => rmSync(readme),
    () => refused("package", "installed-content-differs"),
  );
  broken(
    () => writeFileSync(join(prefix, "extra"), "x"),
    () => refused("package", "installed-dependency"),
  );
  broken(
    () => rmSync(prefix, { recursive: true }),
    () => refused("package", "usage"),
  );
  // Another version, installed where the approved one belongs.
  broken(
    () => world.installOther(prefix),
    () => refused("package", "installed-content-differs"),
  );
  // Another digest is approved, and only the first install is there.
  broken(
    () => {
      world.fetchOther();
      world.candidate({ manifest: world.otherManifest() });
    },
    () => refused("package", "usage"),
  );
});

test("--after judges the package, the clone and the Consumer again", () => {
  const sha = world.candidate();
  const consumer = world.consumer();
  const use = () => check([...consumerArgs(consumer), "--after", sha]);
  assert.equal(use().reason, undefined);
  broken(
    () => appendFileSync(join(root(world.installs.candidate), "package.json"), "\n"),
    () => assert.equal(use().reason, "package"),
  );
  broken(
    () => appendFileSync(join(world.clone, "scripts/host-package.mjs"), "\n"),
    () => assert.equal(use().reason, "clone"),
  );
  // A changed file is also caught by the verifier's own commit, further on.
  // A clone that is left on a branch is seen by the look at the clone alone.
  broken(
    () => world.run(world.clone, "checkout", "-q", "-b", "branch"),
    () => assert.equal(use().reason, "clone"),
  );
  const other = world.consumer({ other: "x" });
  assert.equal(check([...consumerArgs(other), "--after", sha]).reason, "consumer");
});

test("a git that is ended by a signal is the clone's fault, output over the limit whose it is", () => {
  const stand = (name, when, what) => {
    const bin = join(world.root, name);
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh
case "$PWD|$*" in ${when}) ${what} ;; esac
exec '${realTool("git")}' "$@"
`,
      { mode: 0o755 },
    );
    return `${bin}:${process.env.PATH}`;
  };
  const consumer = world.consumer();
  const killed = stand("killed", "*for-each-ref*", "kill -9 $$");
  refused("clone", "git", [], { path: killed });
  const loud = stand("loud", `'${consumer.path}|'*config*`, "exec head -c 70000000 /dev/zero");
  refused("consumer", "git", consumerArgs(consumer), { path: loud });
  const theirs = stand("theirs", `'${consumer.path}|'*config*`, "kill -9 $$");
  refused("clone", "git", consumerArgs(consumer), { path: theirs });
});

test("a fault of our own clone is clone, also when the Consumer is compared", () => {
  const consumer = world.consumer();
  const bin = join(world.root, "no-manifest");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
case "$*" in *kit-owned-paths.txt*) exit 1 ;; esac
exec '${realTool("git")}' "$@"
`,
    { mode: 0o755 },
  );
  refused("clone", "consumer-incompatible: kit-owned-paths.txt", consumerArgs(consumer), {
    path: `${bin}:${process.env.PATH}`,
  });
});

test("a git that cannot be run at all refuses as tools, before the approval", () => {
  const bin = join(world.root, "broken-git");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "git"), "#!/nowhere\n", { mode: 0o755 });
  broken(
    () => world.candidate({ change: { state: "revoked" } }),
    () => refused("tools", "git version", [], { path: `${bin}:${process.env.PATH}` }),
  );
});

test("two wrong points give the earlier reason", () => {
  const bad = join(world.place, "other");
  const rules = (more) => ({ rules: more });
  broken(
    () => writeFileSync(bad, "x"),
    () => {
      refused("account", "Uid", [], rules({ status: statusText({ uid: 0 }) }));
      refused("place", bad, [], rules({ change: { [process.execPath]: { uid: 1000 } } }));
    },
  );
  broken(
    () => world.candidate({ change: { state: "revoked" } }),
    () => {
      assert.equal(
        check([], rules({ change: { [process.execPath]: { uid: 1000 } } })).reason,
        "tools",
      );
      assert.equal(check(["--after", "0".repeat(64)]).reason, "approval");
    },
  );
  const stray = () => writeFileSync(join(world.clone, "stray"), "x");
  broken(stray, () => assert.equal(check(["--after", "0".repeat(64)]).reason, "approval-changed"));
  broken(
    () => {
      stray();
      writeFileSync(join(world.installs.candidate.prefix, "extra"), "x");
    },
    () => refused("clone", "not clean"),
  );
  const consumer = world.consumer({ other: "x" });
  broken(
    () => writeFileSync(join(world.installs.candidate.prefix, "extra"), "x"),
    () => refused("package", "installed-dependency", consumerArgs(consumer)),
  );
});

test("the command takes its own options alone, each once and in its form", () => {
  const sha = "a".repeat(40);
  const by = (argv, detail) => {
    const out = tool(world, argv);
    assert.deepEqual([out.reason, out.detail], ["usage", detail], argv.join(" "));
    assert.deepEqual(out.seen, [], "nothing is judged");
  };
  by([], "command");
  by(["start"], "command");
  by(["approve-check", "--after", sha], "option");
  by(["check", "--place", "/x"], "option");
  by(["check", "--owner", "root"], "option");
  by(["check", "extra"], "option");
  by(["check", "--consumer", "/x"], "--consumer-commit");
  by(["check", "--consumer-commit", sha], "--consumer");
  by(["check", "--consumer", "x", "--consumer-commit", sha], "--consumer");
  by(["check", "--consumer", "/x", "--consumer-commit", "abc"], "--consumer-commit");
  by(["check", "--after", sha], "--after");
  by(["check", "--after="], "--after");
  by(["check", "--after"], "--after");
  by(["check", "--after", "a".repeat(64), "--after", "a".repeat(64)], "--after");
});

test("a fake npm does not run for a check", () => {
  const record = join(world.root, "npm-record");
  const bin = fakeTool(world.root, "npm", { record });
  passes([], { path: `${bin}:${process.env.PATH}`, now: NOW });
  assert.deepEqual(listing(record), []);
  chmodSync(join(bin, "npm"), 0o755);
});
