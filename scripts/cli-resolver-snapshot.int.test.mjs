// The resolver in approved snapshot mode on a copy of this tree with a made-up
// history: what it writes at the plan workflow's site, the held text of every
// region an admission does not name, each refusal of the admission, its scope,
// the snapshot and the candidate's ancestry, and that a refusal writes nothing
// and never falls back to a pin, another version or `latest`.

import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";

import { parseYamlSubset } from "../cli/src/yaml-subset.mjs";
import { sampleManifest } from "./candidate-manifest-fixtures.mjs";
import { serialise } from "./candidate-manifest.mjs";
import {
  CANDIDATE,
  CHECKS,
  CONFIDENTIAL,
  EXECUTION,
  INVENTORY,
  PLACES,
  PLAN,
  REGIONS,
  SITES,
  VERIFIER_FILES,
  commit,
  edit,
  expectRefusal,
  git,
  manifestBytes,
  observe,
  python,
  read,
  regionText,
  resultLines,
  runPlanContract,
  runResolver,
  sameValue,
  scratch,
  sha256,
  snapshotArgs,
  snapshotRepo,
  write,
  writeAdmission,
  writeSnapshot,
} from "./cli-resolver-fixtures.mjs";

const SKIP = process.platform === "win32" ? "the copies are POSIX repositories" : false;
const PY = python();

function setup(t, fields = {}) {
  const root = scratch(t, "cli-resolver-snap-");
  const { repo, at, manifest } = snapshotRepo(root);
  const admission = writeAdmission(root, {
    manifest_sha256: sha256(manifest),
    verifier_commit: at.verifier,
    ...fields,
  });
  return { root, repo, at, manifest, admission };
}

const blobAt = (root, repo, commitId, path) =>
  git(repo, ["rev-parse", `${commitId}:${path}`], { home: join(root, "home") }).trim();

/** The snapshot region's text for the setup's candidate, written by hand. */
function snapshotLines({ root, repo, at, manifest }) {
  const ids = VERIFIER_FILES.map((p) => blobAt(root, repo, at.verifier, p));
  const d = CANDIDATE;
  const pair = (path, id) => [
    `          test "$(git rev-parse --verify --quiet "$TRUSTED_SHA:${d}/verifier/${path}")" = "${id}" || exit 1`,
    `          git cat-file blob "${id}" > "$verifier/${path}"`,
  ];
  return [
    '          manifest="$RUNNER_TEMP/package-manifest"',
    '          tarball="$RUNNER_TEMP/package-archive"',
    '          verifier="$RUNNER_TEMP/package-verifier"',
    '          mkdir -m 755 "$prefix" "$manifest" "$tarball" "$verifier"',
    '          mkdir -p "$verifier/scripts" "$verifier/cli/src/harness/custom"',
    ...pair("scripts/verify-cli-package.mjs", ids[0]),
    ...pair("scripts/cli-package-expected.schema.json", ids[1]),
    ...pair("scripts/candidate-manifest.mjs", ids[2]),
    ...pair("scripts/candidate-manifest.schema.json", ids[3]),
    ...pair("cli/src/harness/custom/schema.mjs", ids[4]),
    `          git cat-file blob "$TRUSTED_SHA:${d}/manifest.json" > "$manifest/manifest.json"`,
    `          git cat-file blob "$TRUSTED_SHA:${d}/cli.tgz" > "$tarball/cli.tgz"`,
    '          cd "$RUNNER_TEMP"',
    '          node "$verifier/scripts/verify-cli-package.mjs" install --expected "$manifest/manifest.json" \\',
    `            --expected-sha256 "${sha256(manifest)}" --archive "$tarball/cli.tgz" --prefix "$prefix"`,
    "",
  ].join("\n");
}

/** The text of a check region for the setup's candidate, written by hand. */
function checkLines({ root, repo, at, manifest }) {
  const d = CANDIDATE;
  const pairs = VERIFIER_FILES.flatMap((path) => {
    const id = blobAt(root, repo, at.verifier, path);
    return [
      `          test "$(git --no-replace-objects rev-parse --verify --quiet "$TRUSTED_SHA:${d}/verifier/${path}")" = "${id}" || exit 1`,
      `          git --no-replace-objects cat-file blob "${id}" > "$verifier/${path}"`,
    ];
  });
  return [
    '          verifier="$RUNNER_TEMP/package-check/verifier"',
    '          rm -rf -- "$RUNNER_TEMP/package-check"',
    '          mkdir -m 700 "$RUNNER_TEMP/package-check"',
    '          mkdir -p "$verifier/scripts" "$verifier/cli/src/harness/custom"',
    ...pairs,
    `          git --no-replace-objects cat-file blob "$TRUSTED_SHA:${d}/manifest.json" > "$RUNNER_TEMP/package-check/manifest.json"`,
    '          cd "$RUNNER_TEMP"',
    '          node "$RUNNER_TEMP/package-check/verifier/scripts/verify-cli-package.mjs" check \\',
    `            --expected "$RUNNER_TEMP/package-check/manifest.json" --expected-sha256 "${sha256(manifest)}" \\`,
    '            --prefix "$RUNNER_TEMP/agent-kit-cli"',
    "",
  ].join("\n");
}

/** A held region's text, written by hand. */
const heldLines = (name) =>
  [`          echo "refused: region-held: ${name}" >&2`, "          exit 1", ""].join("\n");

/**
 * What `generate` prints in snapshot mode with the made-up free-cli site of
 * `fixture-free-reusable.yml` in the copy: its line comes after
 * record-security's, as that file comes after factory-security.yml.
 */
function withFree(admitted, free) {
  const lines = resultLines("written", admitted);
  const after = "\nrecord-security: written (held)\n";
  assert.equal(lines.split(after).length, 2);
  return lines.replace(after, `${after}free-cli: ${free}\n`);
}

function wrappers(text) {
  const parsed = parseYamlSubset(text);
  delete parsed.jobs.plan.steps.find((s) => s.id === "cli").run;
  return parsed;
}

describe("approved snapshot mode on a copy of the tree", { skip: SKIP }, () => {
  it("writes the snapshot region at the plan workflow's site, and nothing else in its file", (t) => {
    const ctx = setup(t);
    const { repo, admission } = ctx;
    const before = read(repo, PLAN);
    const run = runResolver(repo, snapshotArgs("generate", admission));
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, resultLines("written", ["plan-cli"]));
    const expected = [
      "          # generated:cli-resolver:plan-cli",
      `${snapshotLines(ctx)}          # /generated:cli-resolver:plan-cli`,
      '          echo "bin=$prefix/bin/agent-kit" >> "$GITHUB_OUTPUT"',
      '          "$prefix/bin/agent-kit" --version',
      "",
    ].join("\n");
    const after = read(repo, PLAN);
    assert.ok(after.includes(expected));
    sameValue(wrappers(after), wrappers(before));
    const rest = (text) =>
      text.replace(/# generated:cli-resolver:plan-cli\n[\s\S]*# \/generated/, "");
    sameValue(rest(after), rest(before));
    const again = runResolver(repo, snapshotArgs("generate", admission));
    assert.equal(again.stdout, resultLines("unchanged", ["plan-cli"]));
    assert.equal(runResolver(repo, snapshotArgs("check", admission)).status, 0);
  });

  it("fails check without options, and the plan workflow's install contract", (t) => {
    const { repo, admission } = setup(t);
    assert.equal(runResolver(repo, snapshotArgs("generate", admission)).status, 0);
    const check = runResolver(repo, ["check"]);
    assert.equal(check.status, 1);
    assert.equal(check.stderr, `refused: region-drift: ${REGIONS.join(", ")}\n`);
    if (PY) {
      const contract = runPlanContract(PY, repo);
      assert.notEqual(contract.status, 0);
      assert.match(contract.stderr, /AssertionError/);
    } else {
      t.diagnostic("no Python with PyYAML: the plan workflow's suite is not run here");
    }
  });

  it("returns to the pin text when ordinary pin mode runs again", (t) => {
    const { repo, admission } = setup(t);
    const before = read(repo, PLAN);
    assert.equal(runResolver(repo, snapshotArgs("generate", admission)).status, 0);
    assert.equal(runResolver(repo, ["generate"]).status, 0);
    sameValue(read(repo, PLAN), before);
  });
});

describe(
  "approved snapshot mode holds every region an admission does not name",
  { skip: SKIP },
  () => {
    const ALL = REGIONS.map((name) => [name, PLACES[name].file]);
    const marked = (t, regions) => {
      const ctx = setup(t);
      ctx.admission = writeAdmission(ctx.root, { ...ctx.admission.value, regions });
      return ctx;
    };
    // Every byte outside the markers, with each region's lines left out.
    const outside = (text) =>
      text.replace(/(# generated:cli-resolver:[a-z-]+\n)[\s\S]*?( *# \/generated)/g, "$1$2");

    for (const [name, regions] of [
      ["an admission of plan-cli alone", ["plan-cli"]],
      [
        "an admission of the two implement regions",
        ["implement-launch-cli", "implement-verify-cli"],
      ],
      ["an admission of the six regions of the confidential workflow", [...CONFIDENTIAL].sort()],
      ["an admission of every region but the records", [...EXECUTION, ...CONFIDENTIAL].sort()],
    ]) {
      it(`${name}: those regions take the candidate and every other one is held`, (t) => {
        const ctx = marked(t, regions);
        const files = [...new Set(ALL.map(([, f]) => f))];
        const before = Object.fromEntries(files.map((f) => [f, read(ctx.repo, f)]));
        const copy = observe(ctx.repo);
        const run = runResolver(ctx.repo, snapshotArgs("generate", ctx.admission));
        assert.equal(run.status, 0, run.stderr);
        const changed = observe(ctx.repo);
        sameValue(Object.keys(changed), Object.keys(copy));
        const differ = Object.keys(copy).filter((f) => changed[f] !== copy[f]);
        assert.ok(
          differ.every((f) => files.includes(f)),
          differ.join(", "),
        );
        const isHeld = (r) => !regions.includes(r);
        assert.equal(run.stdout, resultLines("written", regions));
        for (const [region, file] of ALL) {
          const text = regionText(ctx.repo, file, region);
          const admitted = Object.hasOwn(CHECKS, region) ? checkLines : snapshotLines;
          assert.equal(text, isHeld(region) ? heldLines(region) : admitted(ctx), region);
          assert.doesNotMatch(text, /latest|npm install|@mnaimfaizy|\d+\.\d+\.\d+/, region);
        }
        for (const file of files)
          sameValue(outside(read(ctx.repo, file)), outside(before[file]), file);
        const again = runResolver(ctx.repo, snapshotArgs("generate", ctx.admission));
        assert.equal(again.stdout, run.stdout.replaceAll(": written", ": unchanged"));
        const check = runResolver(ctx.repo, snapshotArgs("check", ctx.admission));
        assert.equal(check.status, 0, check.stderr);
        assert.equal(check.stdout, run.stdout.replaceAll(": written", ": ok"));
        assert.equal(runResolver(ctx.repo, ["generate"]).status, 0);
        for (const file of files) sameValue(read(ctx.repo, file), before[file], file);
        sameValue(observe(ctx.repo), copy);
      });
    }

    it("fails check for a held region that installs, naming it alone", (t) => {
      const ctx = marked(t, ["plan-cli"]);
      assert.equal(runResolver(ctx.repo, snapshotArgs("generate", ctx.admission)).status, 0);
      const file = SITES["record-build"].file;
      edit(ctx.repo, file, heldLines("record-build"), "          exit 0\n");
      const check = runResolver(ctx.repo, snapshotArgs("check", ctx.admission));
      assert.equal(check.status, 1);
      assert.equal(check.stderr, "refused: region-drift: record-build\n");
    });
  },
);

describe("approved snapshot mode refuses", { skip: SKIP }, () => {
  const refuse = (t, { fields, change, args, reason, watch }) => {
    const ctx = setup(t, fields);
    change?.(ctx);
    return expectRefusal(ctx.repo, args?.(ctx) ?? snapshotArgs("generate", ctx.admission), reason, {
      watch: watch?.(ctx) ?? [ctx.repo, ctx.root],
    });
  };

  describe("an absent admission", () => {
    it("--candidate with no admission", (t) =>
      refuse(t, {
        args: () => ["generate", "--candidate", CANDIDATE],
        reason: "admission-absent",
      }));
    it("a missing file", (t) =>
      refuse(t, {
        change: ({ admission }) => rmSync(admission.path),
        reason: "admission-absent",
        watch: ({ repo }) => [repo],
      }));
    it("a folder", (t) =>
      refuse(t, {
        args: ({ root, admission }) => {
          mkdirSync(join(root, "folder"));
          return snapshotArgs("generate", { ...admission, path: join(root, "folder") });
        },
        reason: "admission-absent",
      }));
    it("a link to the file", (t) =>
      refuse(t, {
        args: ({ root, admission }) => {
          symlinkSync(admission.path, join(root, "link.json"));
          return snapshotArgs("generate", { ...admission, path: join(root, "link.json") });
        },
        reason: "admission-absent",
      }));
  });

  describe("admission-digest", () => {
    const digest = (value) => ({
      args: ({ admission }) => snapshotArgs("check", { ...admission, digest: value }),
      reason: "admission-digest",
    });
    it("a short digest", (t) => refuse(t, digest("a".repeat(63))));
    it("an upper-case digest", (t) =>
      refuse(t, {
        args: ({ admission }) =>
          snapshotArgs("check", { ...admission, digest: admission.digest.toUpperCase() }),
        reason: "admission-digest",
      }));
    it("another file's digest", (t) => refuse(t, digest(sha256("other"))));
  });

  describe("admission-invalid", () => {
    it("an unknown key", (t) =>
      refuse(t, { fields: { approved: true }, reason: "admission-invalid" }));
    it("a missing key", (t) =>
      refuse(t, { fields: { state: undefined }, reason: "admission-invalid" }));
    it("another kind", (t) =>
      refuse(t, { fields: { kind: "candidate-approval" }, reason: "admission-invalid" }));
    it("a version 2", (t) => refuse(t, { fields: { version: 2 }, reason: "admission-invalid" }));
    it("a Host candidate approval in its place", (t) =>
      refuse(t, {
        change: (ctx) => {
          const raw = serialise({
            version: 1,
            kind: "host-candidate-approval",
            manifest_sha256: ctx.admission.value.manifest_sha256,
            verifier_commit: ctx.admission.value.verifier_commit,
            approver: "example-approver",
            approved: "2999-01-01T00:00:00Z",
            expires: "2999-01-10T00:00:00Z",
            state: "approved",
          });
          ctx.admission = writeAdmission(ctx.root, {}, { raw });
        },
        reason: "admission-invalid",
      }));
    it("an abbreviated verifier commit", (t) =>
      refuse(t, {
        change: (ctx) =>
          Object.assign(ctx, {
            admission: writeAdmission(ctx.root, {
              ...ctx.admission.value,
              verifier_commit: ctx.at.verifier.slice(0, 12),
            }),
          }),
        reason: "admission-invalid",
      }));
    it("bytes that are not canonical", (t) =>
      refuse(t, {
        change: (ctx) => {
          ctx.admission = writeAdmission(
            ctx.root,
            {},
            { raw: `${JSON.stringify(ctx.admission.value, null, 2)}\n` },
          );
        },
        reason: "admission-invalid",
      }));
    it("an expiry that names no real moment", (t) =>
      refuse(t, { fields: { expires: "2999-02-30T00:00:00Z" }, reason: "admission-invalid" }));
    it("an expiry in another time zone", (t) =>
      refuse(t, { fields: { expires: "2999-01-01T00:00:00+01:00" }, reason: "admission-invalid" }));
    it("an approver that is not a GitHub login", (t) =>
      refuse(t, { fields: { approver: "-someone" }, reason: "admission-invalid" }));
    it("regions out of order", (t) =>
      refuse(t, { fields: { regions: ["plan-cli", "free-cli"] }, reason: "admission-invalid" }));
    it("a region named twice", (t) =>
      refuse(t, { fields: { regions: ["plan-cli", "plan-cli"] }, reason: "admission-invalid" }));
    it("no region", (t) => refuse(t, { fields: { regions: [] }, reason: "admission-invalid" }));
  });

  it("a revoked admission", (t) =>
    refuse(t, { fields: { state: "revoked" }, reason: "admission-revoked" }));
  it("a stale admission", (t) =>
    refuse(t, { fields: { expires: "2000-01-01T00:00:00Z" }, reason: "admission-stale" }));

  describe("snapshot", () => {
    const missing = (path) => ({
      change: ({ repo }) => rmSync(join(repo, CANDIDATE, path)),
      reason: "snapshot",
    });
    it("a missing manifest.json", (t) => refuse(t, missing("manifest.json")));
    it("a missing cli.tgz", (t) => refuse(t, missing("cli.tgz")));
    for (const path of VERIFIER_FILES) {
      it(`a missing verifier copy of ${path}`, (t) => refuse(t, missing(`verifier/${path}`)));
    }
    it("a verifier copy that differs from the verifier commit", (t) =>
      refuse(t, {
        change: ({ repo }) =>
          edit(
            repo,
            `${CANDIDATE}/verifier/scripts/verify-cli-package.mjs`,
            "#!/usr/bin/env node\n",
            "#!/usr/bin/env node\n// changed\n",
          ),
        reason: "snapshot",
      }));
    it("a snapshot folder that is a link", (t) =>
      refuse(t, {
        change: ({ repo }) => {
          renameSync(join(repo, CANDIDATE), join(repo, "candidates/real"));
          symlinkSync("real", join(repo, CANDIDATE));
        },
        reason: "snapshot",
      }));
    const commitIs = (pick) => ({
      change: (ctx) => {
        ctx.admission = writeAdmission(ctx.root, {
          ...ctx.admission.value,
          verifier_commit: pick(ctx),
        });
      },
      reason: "snapshot",
    });
    it("a verifier commit the repository does not hold", (t) =>
      refuse(
        t,
        commitIs(() => "f".repeat(40)),
      ));
    it("a verifier commit in another object format", (t) =>
      refuse(
        t,
        commitIs(() => "f".repeat(64)),
      ));
    it("a tree id as the verifier commit", (t) =>
      refuse(
        t,
        commitIs(({ root, repo, at }) =>
          git(repo, ["rev-parse", `${at.verifier}^{tree}`], { home: join(root, "home") }).trim(),
        ),
      ));
    it("a verifier file's blob changed by a replace ref", (t) =>
      refuse(t, {
        change: (ctx) => {
          const home = { home: join(ctx.root, "home") };
          const run = (args, input) => git(ctx.repo, args, { ...home, input }).trim();
          const path = "scripts/verify-cli-package.mjs";
          const changed = `${read(ctx.repo, path)}// replaced\n`;
          const blob = run(["hash-object", "-w", "--stdin"], changed);
          const swap = (listing, name, id) =>
            listing.replace(new RegExp(`^(\\d+ \\w+ )[0-9a-f]+(\\t${name})$`, "m"), `$1${id}$2`);
          const scripts = run(
            ["mktree"],
            `${swap(run(["ls-tree", `${ctx.at.verifier}:scripts`]), "verify-cli-package\\.mjs", blob)}\n`,
          );
          const tree = run(
            ["mktree"],
            `${swap(run(["ls-tree", ctx.at.verifier]), "scripts", scripts)}\n`,
          );
          const fake = run(["commit-tree", tree, "-p", ctx.at.root, "-m", "replacement"]);
          run(["replace", ctx.at.verifier, fake]);
          assert.equal(run(["rev-parse", `${ctx.at.verifier}:${path}`]), blob);
          write(ctx.repo, `${CANDIDATE}/verifier/${path}`, changed);
        },
        reason: "snapshot",
      }));
    it("a verifier commit whose files differ", (t) =>
      refuse(t, {
        change: (ctx) => {
          edit(
            ctx.repo,
            "scripts/candidate-manifest.mjs",
            "#!/usr/bin/env node\n",
            "#!/usr/bin/env node\n// moved on\n",
          );
          const moved = commit(ctx.root, ctx.repo, "the verifier moves");
          ctx.admission = writeAdmission(ctx.root, {
            ...ctx.admission.value,
            verifier_commit: moved,
          });
        },
        reason: "snapshot",
      }));
  });

  it("an admission of another manifest", (t) =>
    refuse(t, {
      fields: { manifest_sha256: sha256("another manifest") },
      reason: "admission-mismatch",
    }));

  describe("manifest-invalid", () => {
    const manifest = (bytes) => ({
      change: (ctx) => {
        write(ctx.repo, `${CANDIDATE}/manifest.json`, bytes(ctx));
        ctx.admission = writeAdmission(ctx.root, {
          ...ctx.admission.value,
          manifest_sha256: sha256(bytes(ctx)),
        });
      },
      reason: "manifest-invalid",
    });
    it("bytes that are not canonical", (t) =>
      refuse(
        t,
        manifest(
          ({ at }) => `${JSON.stringify(JSON.parse(manifestBytes(at.candidate)), null, 2)}\n`,
        ),
      ));
    it("a manifest the schema refuses", (t) =>
      refuse(
        t,
        manifest(() => {
          const m = sampleManifest();
          delete m.subject.cli;
          return serialise(m);
        }),
      ));
    it("text that is not JSON", (t) =>
      refuse(
        t,
        manifest(() => "{"),
      ));
  });

  describe("self-verification, unless the verifier commit is a proper ancestor of the candidate", () => {
    const pair = (verifier, candidate) => ({
      change: (ctx) => {
        const bytes = manifestBytes(candidate(ctx.at));
        writeSnapshot(ctx.repo, bytes);
        ctx.admission = writeAdmission(ctx.root, {
          ...ctx.admission.value,
          manifest_sha256: sha256(bytes),
          verifier_commit: verifier(ctx.at),
        });
      },
      reason: "self-verification",
    });
    for (const [name, pick] of [
      ["the parent", (at) => at.verifier],
      ["a further ancestor", (at) => at.root],
    ]) {
      it(`passes for a proper ancestor: ${name}`, (t) => {
        const ctx = setup(t);
        const admission = writeAdmission(ctx.root, {
          ...ctx.admission.value,
          verifier_commit: pick(ctx.at),
        });
        const run = runResolver(ctx.repo, snapshotArgs("generate", admission));
        assert.equal(run.status, 0, run.stderr);
      });
    }
    it("the candidate itself", (t) =>
      refuse(
        t,
        pair(
          (at) => at.candidate,
          (at) => at.candidate,
        ),
      ));
    it("a descendant of the candidate", (t) =>
      refuse(
        t,
        pair(
          (at) => at.snapshot,
          (at) => at.candidate,
        ),
      ));
    it("a commit on diverged history", (t) =>
      refuse(
        t,
        pair(
          (at) => at.side,
          (at) => at.candidate,
        ),
      ));
    it("a commit on unrelated history", (t) =>
      refuse(
        t,
        pair(
          (at) => at.unrelated,
          (at) => at.candidate,
        ),
      ));
    it("a candidate the repository does not hold", (t) =>
      refuse(
        t,
        pair(
          (at) => at.verifier,
          () => "e".repeat(40),
        ),
      ));
    const graft = (how) => ({
      change: (ctx) => {
        const home = { home: join(ctx.root, "home") };
        if (how === "replace") {
          git(ctx.repo, ["replace", "--graft", ctx.at.candidate, ctx.at.side], home);
        } else {
          write(ctx.repo, ".git/info/grafts", `${ctx.at.candidate} ${ctx.at.side}\n`);
        }
        const answer = git(
          ctx.repo,
          ["merge-base", "--is-ancestor", ctx.at.side, ctx.at.candidate],
          home,
        );
        assert.equal(answer, "");
        ctx.admission = writeAdmission(ctx.root, {
          ...ctx.admission.value,
          verifier_commit: ctx.at.side,
        });
      },
      reason: "self-verification",
    });
    it("a diverged commit grafted in by a replace ref", (t) => refuse(t, graft("replace")));
    it("a diverged commit grafted in by info/grafts", (t) => refuse(t, graft("grafts")));
    it("a shallow clone", (t) => {
      const ctx = setup(t);
      const clone = join(ctx.root, "shallow");
      git(ctx.root, ["clone", "-q", "--depth", "3", `file://${ctx.repo}`, clone], {
        home: join(ctx.root, "home"),
      });
      const shallow = git(clone, ["rev-parse", "--is-shallow-repository"], {
        home: join(ctx.root, "home"),
      });
      assert.equal(shallow.trim(), "true");
      git(clone, ["cat-file", "-e", `${ctx.at.verifier}^{commit}`], {
        home: join(ctx.root, "home"),
      });
      expectRefusal(clone, snapshotArgs("generate", ctx.admission), "self-verification", {
        watch: [clone, dirname(ctx.admission.path)],
      });
    });
  });

  describe("admission-scope", () => {
    const named = (regions) => ({
      change: (ctx) => {
        ctx.admission = writeAdmission(ctx.root, { ...ctx.admission.value, regions });
      },
      reason: "admission-scope",
    });
    it("an admitted region that does not exist", (t) => {
      const run = refuse(t, {
        fields: { regions: ["other-cli", "plan-cli"] },
        reason: "admission-scope",
      });
      assert.equal(run.stderr, "refused: admission-scope: other-cli\n");
    });
    it("only regions that do not exist", (t) =>
      refuse(t, { fields: { regions: ["other-cli"] }, reason: "admission-scope" }));
    for (const region of ["record-build", "example-record-build"]) {
      it(`a record region, ${region}, which has no snapshot text`, (t) => {
        const run = refuse(t, named(["plan-cli", region].sort()));
        assert.equal(run.stderr, `refused: admission-scope: ${region}\n`);
      });
    }
    for (const [alone, other] of [
      ["implement-launch-cli", "implement-verify-cli"],
      ["implement-verify-cli", "implement-launch-cli"],
    ]) {
      it(`${alone} without ${other}`, (t) => {
        const run = refuse(t, named([alone, "plan-cli"]));
        assert.equal(run.stderr, `refused: admission-scope: ${other}\n`);
      });
    }

    it("one to five of the six regions of the confidential workflow", (t) => {
      const ctx = setup(t);
      const before = observe(ctx.repo);
      assert.equal(CONFIDENTIAL.length, 6);
      for (let set = 1; set < 63; set += 1) {
        const some = CONFIDENTIAL.filter((_, i) => set & (1 << i));
        const admission = writeAdmission(ctx.root, {
          ...ctx.admission.value,
          regions: ["plan-cli", ...some].sort(),
        });
        const run = runResolver(ctx.repo, snapshotArgs(set % 2 ? "generate" : "check", admission));
        assert.equal(run.status, 1);
        const missing = /^refused: admission-scope: (\S+)\n$/.exec(run.stderr)?.[1];
        assert.ok(CONFIDENTIAL.includes(missing) && !some.includes(missing), run.stderr);
      }
      sameValue(observe(ctx.repo), before);
    });

    for (const [name, fields, reason] of [
      ["an expired", { expires: "2000-01-01T00:00:00Z" }, "admission-stale"],
      ["a revoked", { state: "revoked" }, "admission-revoked"],
    ]) {
      it(`${name} admission of the six, by generate and by check`, (t) => {
        const ctx = setup(t, { regions: [...CONFIDENTIAL].sort() });
        assert.equal(runResolver(ctx.repo, snapshotArgs("generate", ctx.admission)).status, 0);
        const late = writeAdmission(ctx.root, { ...ctx.admission.value, ...fields });
        for (const command of ["generate", "check"]) {
          expectRefusal(ctx.repo, snapshotArgs(command, late), reason);
        }
      });
    }
  });

  describe("no-trusted-checkout", () => {
    const CHECKOUT = "      - uses: actions/checkout@0000000000000000000000000000000000000000";
    const freeSite = (ctx, { checkout, trusted, admitted = true }) => {
      const path = ".github/workflows/fixture-free-reusable.yml";
      write(
        ctx.repo,
        path,
        [
          "on:",
          "  workflow_call:",
          "jobs:",
          "  free:",
          "    runs-on: ubuntu-latest",
          ...(trusted === "job" ? ["    env:", "      TRUSTED_SHA: x"] : []),
          "    steps:",
          ...(checkout === true ? [CHECKOUT] : []),
          "      - name: Install",
          "        id: cli",
          ...(trusted === "step" ? ["        env:", "          TRUSTED_SHA: x"] : []),
          "        run: |",
          "          # generated:cli-resolver:free-cli",
          "          # /generated:cli-resolver:free-cli",
          ...(checkout === "after" ? [CHECKOUT] : []),
          "",
        ].join("\n"),
      );
      const inventory = JSON.parse(read(ctx.repo, INVENTORY));
      inventory.sites.push({
        key: { file: path, job: "free", step: "cli" },
        profile: "execution",
        forms: [{ form: "registry-pin", matches: 1, resolver: "free-cli" }],
      });
      write(ctx.repo, INVENTORY, JSON.stringify(inventory));
      commit(ctx.root, ctx.repo, "a second site");
      ctx.admission = writeAdmission(ctx.root, {
        ...ctx.admission.value,
        regions: admitted ? ["free-cli", "plan-cli"] : ["plan-cli"],
      });
    };
    it("a job with no checkout", (t) =>
      refuse(t, {
        change: (ctx) => freeSite(ctx, { checkout: false, trusted: "step" }),
        reason: "no-trusted-checkout",
      }));
    it("a job whose only checkout comes after the region's step", (t) => {
      const run = refuse(t, {
        change: (ctx) => freeSite(ctx, { checkout: "after", trusted: "step" }),
        reason: "no-trusted-checkout",
      });
      assert.equal(run.stderr, "refused: no-trusted-checkout: free-cli\n");
    });
    it("a job with no checkout and TRUSTED_SHA in the job's env", (t) =>
      refuse(t, {
        change: (ctx) => freeSite(ctx, { checkout: false, trusted: "job" }),
        reason: "no-trusted-checkout",
      }));
    it("a step with no TRUSTED_SHA, in neither the step's env nor the job's", (t) => {
      const run = refuse(t, {
        change: (ctx) => freeSite(ctx, { checkout: true, trusted: null }),
        reason: "no-trusted-checkout",
      });
      assert.equal(run.stderr, "refused: no-trusted-checkout: free-cli\n");
    });
    for (const trusted of ["step", "job"]) {
      it(`passes with a checkout and TRUSTED_SHA in the ${trusted}'s env`, (t) => {
        const ctx = setup(t);
        freeSite(ctx, { checkout: true, trusted });
        const run = runResolver(ctx.repo, snapshotArgs("generate", ctx.admission));
        assert.equal(run.status, 0, run.stderr);
        assert.equal(run.stdout, withFree(["free-cli", "plan-cli"], "written"));
        assert.equal(
          regionText(ctx.repo, ".github/workflows/fixture-free-reusable.yml", "free-cli"),
          snapshotLines(ctx),
        );
      });
    }
    it("holds, and does not refuse, a region it does not admit in a job with no checkout", (t) => {
      const ctx = setup(t);
      freeSite(ctx, { checkout: false, trusted: null, admitted: false });
      const run = runResolver(ctx.repo, snapshotArgs("generate", ctx.admission));
      assert.equal(run.status, 0, run.stderr);
      assert.equal(run.stdout, withFree(["plan-cli"], "written (held)"));
      assert.equal(
        regionText(ctx.repo, ".github/workflows/fixture-free-reusable.yml", "free-cli"),
        heldLines("free-cli"),
      );
    });
  });

  describe("template-invalid, with a hostile template in the copy's resolver", () => {
    const FIRST = 'text: String.raw`          manifest="$RUNNER_TEMP/package-manifest"\n';
    const HOSTILE = {
      "a line below the marker's indentation": "permissions: write-all",
      "a tab": "          \techo x",
      "an expression": '          echo "\\${{ github.token }}"',
      "a secrets reference": "          echo secrets.anthropic_api_key",
      GITHUB_ENV: '          echo "A=1" >> "$GITHUB_ENV"',
      GITHUB_PATH: '          echo "/x" >> "$GITHUB_PATH"',
      GITHUB_OUTPUT: '          echo "bin=/x" >> "$GITHUB_OUTPUT"',
      GITHUB_STATE: '          echo "a=1" >> "$GITHUB_STATE"',
      "a workflow command": "          ::add-mask::x",
      "an echoed workflow command": '          echo "::stop-commands::x"',
      "a marker": "          # generated:cli-resolver:other",
      "a placeholder too many": '          echo "{{manifest_sha256}}"',
    };
    for (const [name, line] of Object.entries(HOSTILE)) {
      it(name, (t) =>
        refuse(t, {
          change: ({ repo }) => edit(repo, "scripts/cli-resolver.mjs", FIRST, `${FIRST}${line}\n`),
          reason: "template-invalid",
        }),
      );
    }
  });

  describe("in the order of the table", () => {
    it("revoked before stale", (t) =>
      refuse(t, {
        fields: { state: "revoked", expires: "2000-01-01T00:00:00Z" },
        reason: "admission-revoked",
      }));
    it("admission-invalid before admission-revoked", (t) =>
      refuse(t, { fields: { state: "revoked", approver: "-x" }, reason: "admission-invalid" }));
    it("stale before snapshot", (t) =>
      refuse(t, {
        fields: { expires: "2000-01-01T00:00:00Z" },
        change: ({ repo }) => rmSync(join(repo, CANDIDATE, "cli.tgz")),
        reason: "admission-stale",
      }));
    it("snapshot before admission-mismatch", (t) =>
      refuse(t, {
        fields: { manifest_sha256: sha256("x") },
        change: ({ repo }) => rmSync(join(repo, CANDIDATE, "cli.tgz")),
        reason: "snapshot",
      }));
    it("admission-mismatch before manifest-invalid", (t) =>
      refuse(t, {
        change: (ctx) => {
          const pretty = `${JSON.stringify(JSON.parse(ctx.manifest), null, 2)}\n`;
          write(ctx.repo, `${CANDIDATE}/manifest.json`, pretty);
        },
        reason: "admission-mismatch",
      }));
    it("manifest-invalid before self-verification", (t) =>
      refuse(t, {
        change: (ctx) => {
          const pretty = `${JSON.stringify(JSON.parse(manifestBytes(ctx.at.side)), null, 2)}\n`;
          write(ctx.repo, `${CANDIDATE}/manifest.json`, pretty);
          ctx.admission = writeAdmission(ctx.root, {
            ...ctx.admission.value,
            manifest_sha256: sha256(pretty),
          });
        },
        reason: "manifest-invalid",
      }));
    it("self-verification before region-markers", (t) =>
      refuse(t, {
        change: (ctx) => {
          ctx.admission = writeAdmission(ctx.root, {
            ...ctx.admission.value,
            verifier_commit: ctx.at.side,
          });
          edit(ctx.repo, PLAN, "          # /generated:cli-resolver:plan-cli\n", "");
        },
        reason: "self-verification",
      }));
    // The plan step's TRUSTED_SHA, and the step without it.
    const UNTRUSTED = [
      "          # The default branch's commit the checkout holds.\n          TRUSTED_SHA: ${{ steps.path.outputs.trusted_sha }}\n",
      "",
    ];
    const profileless = (ctx) => {
      const inventory = JSON.parse(read(ctx.repo, INVENTORY));
      delete inventory.sites.find((s) => s.forms.some((f) => f.resolver === "record-build"))
        .profile;
      write(ctx.repo, INVENTORY, JSON.stringify(inventory));
    };
    it("region-profile before admission-scope, for a region the admission does not name", (t) => {
      const run = refuse(t, {
        fields: { regions: ["other-cli"] },
        change: profileless,
        reason: "region-profile",
      });
      assert.equal(run.stderr, "refused: region-profile: record-build\n");
    });
    it("region-misplaced before region-profile", (t) =>
      refuse(t, {
        change: (ctx) => {
          profileless(ctx);
          edit(
            ctx.repo,
            PLAN,
            "          # /generated:cli-resolver:plan-cli\n",
            "            # /generated:cli-resolver:plan-cli\n",
          );
        },
        reason: "region-misplaced",
      }));
    it("admission-scope before no-trusted-checkout", (t) =>
      refuse(t, {
        change: (ctx) => {
          edit(ctx.repo, PLAN, UNTRUSTED[0], UNTRUSTED[1]);
          ctx.admission = writeAdmission(ctx.root, {
            ...ctx.admission.value,
            regions: ["implement-launch-cli", "plan-cli"],
          });
        },
        reason: "admission-scope",
      }));
    it("no-trusted-checkout before template-invalid", (t) =>
      refuse(t, {
        change: (ctx) => {
          edit(ctx.repo, PLAN, UNTRUSTED[0], UNTRUSTED[1]);
          edit(
            ctx.repo,
            "scripts/cli-resolver.mjs",
            "text: String.raw`          manifest=",
            "text: String.raw`\tmanifest=",
          );
        },
        reason: "no-trusted-checkout",
      }));
    it("admission-scope before no-trusted-checkout and template-invalid", (t) =>
      refuse(t, {
        change: (ctx) => {
          ctx.admission = writeAdmission(ctx.root, {
            ...ctx.admission.value,
            regions: ["other-cli"],
          });
          edit(
            ctx.repo,
            "scripts/cli-resolver.mjs",
            "text: String.raw`          manifest=",
            "text: String.raw`\tmanifest=",
          );
        },
        reason: "admission-scope",
      }));
  });

  it("leaves the working tree and the history as they were on each refusal", (t) => {
    const ctx = setup(t, { state: "revoked" });
    const refs = () => git(ctx.repo, ["for-each-ref"], { home: join(ctx.root, "home") });
    const before = [observe(ctx.repo), refs()];
    expectRefusal(ctx.repo, snapshotArgs("generate", ctx.admission), "admission-revoked");
    sameValue([observe(ctx.repo), refs()], before);
  });
});
