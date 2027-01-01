// The maintainer's tool for signed files, run as a person runs it in a made-up
// clone with a key made for the run: what `make`, `attach` and `show` write,
// print and refuse. The clock is the real one, so each border of a time is
// tried a minute to either side of it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe as nodeDescribe, it } from "node:test";

import { serialise } from "./candidate-manifest.mjs";
import { write } from "./cli-resolver-fixtures.mjs";
import { SKIP } from "./release-approval-fixtures.mjs";
import {
  CANDIDATE,
  DAY,
  flags,
  git,
  makeArgs,
  readJson,
  releaseSet,
  runTool,
  setKey,
  sha256,
  stamp,
  world,
} from "./signed-files-tool-fixtures.mjs";

const describe = (name, fn) => nodeDescribe(name, { skip: SKIP }, fn);

const SESSION_NS = "agent-kit-qualification-session-v1";
const APPROVAL_NS = "agent-kit-release-approval-v1";
const MINUTE = 60 * 1000;

function passes(w, args, how) {
  const run = runTool(w, args, how);
  assert.equal(run.stderr, "");
  assert.equal(run.status, 0);
  return run.stdout.split("\n").slice(0, -1);
}

function refused(w, args, line, how) {
  const before = readdirSync(w.root).sort();
  const run = runTool(w, args, how);
  assert.equal(run.stdout, "");
  assert.equal(run.stderr, `refused: ${line}\n`);
  assert.equal(run.status, line.startsWith("usage: ") ? 2 : 1);
  assert.deepEqual(readdirSync(w.root).sort(), before.concat(), "nothing is left");
}

/** A PATH whose first `git` runs `first` and then the real one. */
function gitFirst(w, first) {
  const bin = join(w.root, "bin");
  mkdirSync(bin);
  const git = spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim();
  writeFileSync(join(bin, "git"), `#!/bin/sh\n${first}\nexec '${git}' "$@"\n`, { mode: 0o755 });
  return `${bin}:${process.env.PATH}`;
}

/** Signs `file` with the suite's key and returns the path of OpenSSH's file. */
function sign(w, file, namespace = SESSION_NS, key = w.key) {
  const copy = join(w.root, `to-sign-${Math.random().toString(16).slice(2)}`);
  writeFileSync(copy, readFileSync(file));
  const run = spawnSync("ssh-keygen", ["-q", "-Y", "sign", "-f", key.path, "-n", namespace, copy], {
    env: { PATH: process.env.PATH, HOME: w.root },
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stderr);
  return `${copy}.sig`;
}

const attachArgs = (w, kind, file, signature, out = join(w.root, "signed.json")) => [
  "attach",
  ...flags({ kind, file, signature, out }),
];

/** A session to be signed, made on the local path. */
function toSign(w, over = {}) {
  const out = over.out ?? join(w.root, "session.json");
  passes(
    w,
    makeArgs(w, {
      path: "local",
      shown: "teardown-first,publisher-isolation,notification-containment",
      admission: undefined,
      "admission-sha256": undefined,
      "copy-commit": undefined,
      ...over,
      out,
    }),
  );
  return out;
}

const signedSession = (w, over) => {
  const file = toSign(w, over);
  const out = join(w.root, "signed.json");
  passes(w, attachArgs(w, "session", file, sign(w, file), out));
  return out;
};

const show = (w, path, how) => {
  const run = runTool(w, ["show", path], how);
  return { ...run, lines: run.stdout.split("\n").slice(0, -1) };
};

const approvalArgs = (w, set, over = {}) => [
  "approval",
  "make",
  ...flags({
    set,
    use: "test",
    expires: stamp(Date.now() + 30 * DAY),
    approver: "other-login",
    out: join(w.root, "approval.json"),
    ...over,
  }),
];

describe("the command line", () => {
  it("takes --name=value, and refuses an option with no value", () => {
    const w = world();
    const words = makeArgs(w, { path: "local" });
    const local = words.filter(
      (_, i) => !/^--(admission|admission-sha256|copy-commit)$/.test(words[i - (i % 2)]),
    );
    const joined = local.slice(0, 2);
    for (let i = 2; i < local.length; i += 2) joined.push(`${local[i]}=${local[i + 1]}`);
    joined[joined.findIndex((word) => word.startsWith("--shown="))] =
      "--shown=teardown-first,publisher-isolation,notification-containment";
    passes(w, joined);
    refused(w, [...words.slice(0, 2), "--path"], "usage: --path");
    refused(w, ["approval", "make", "--set"], "usage: --set");
  });

  it("takes a local candidate relative to the working folder", () => {
    const w = world();
    const args = makeArgs(w, {
      path: "local",
      candidate: CANDIDATE,
      shown: "teardown-first,publisher-isolation,notification-containment",
      admission: undefined,
      "admission-sha256": undefined,
      "copy-commit": undefined,
    });
    refused(w, args, "unreadable: manifest.json");
    passes(w, args, { cwd: w.repo });
  });

  it("prints no message of an error that it does not know", () => {
    const w = world();
    const file = toSign(w);
    // The copy loses the schema, so reading a session throws with the file's path.
    rmSync(join(w.repo, "cli/qualification-session.schema.json"));
    const run = runTool(w, ["show", file]);
    assert.deepEqual([run.status, run.stdout, run.stderr], [1, "", "failed: unexpected error\n"]);
  });
});

describe("session make", () => {
  it("writes the canonical bytes to sign, and prints what show does", () => {
    const w = world();
    const out = join(w.root, "session.json");
    const lines = passes(w, [
      ...makeArgs(w, {
        path: "local",
        shown: "teardown-first,publisher-isolation",
        "under-test": "notification-containment",
        admission: undefined,
        "admission-sha256": undefined,
        "copy-commit": undefined,
        subject: "findings",
        out,
      }),
    ]);
    const value = readJson(out);
    assert.deepEqual(readFileSync(out, "utf8"), serialise(value).toString());
    assert.deepEqual(value.candidate, { sha256: sha256(w.manifest) });
    assert.deepEqual(value.subject, { kind: "fixed-report", case: "findings" });
    assert.deepEqual(value.shown, ["publisher-isolation", "teardown-first"]);
    assert.equal(value.commit, w.at.prepared);
    assert.equal(value.package.kind, "candidate");
    assert.equal(value.signature, null);
    const shown = show(w, out);
    assert.equal(shown.status, 3);
    assert.deepEqual(lines, [
      ...shown.lines,
      "",
      "Read it again from a fresh clone before you sign it:",
      `  node scripts/signed-files.mjs show '${out}'`,
    ]);
  });

  it("takes a release from a signed approval that has not ended", () => {
    const w = world();
    const set = releaseSet(w, { sign: {} });
    const out = join(w.root, "session.json");
    const args = makeArgs(w, {
      set,
      candidate: undefined,
      admission: undefined,
      "admission-sha256": undefined,
      "copy-commit": undefined,
    });
    passes(w, args);
    const value = readJson(out);
    const expected = readJson(join(set, "expected.json"));
    assert.deepEqual(value.package, {
      kind: "release",
      version: "7.1.0-beta.1",
      sha256: expected.archive.sha256,
    });
    assert.equal(value.commit, w.at.prepared);
    assert.equal(value.candidate, null);
    rmSync(out);
    refused(w, [...args, "--candidate", CANDIDATE], "usage: --candidate");
    refused(w, [...args, "--copy-commit", w.at.copy], "usage: --copy-commit");
  });

  const sets = [
    ["an approval with no signature", {}, "approval: not signed by this build's key: unsigned"],
    [
      "a signature that does not fit",
      { sign: {}, approval: (v) => (v.approver = "changed") },
      "approval: not signed by this build's key: signature",
    ],
    [
      "an approval that has ended",
      { sign: { expires: stamp(Date.now() - MINUTE) } },
      "approval: it has ended",
    ],
  ];
  for (const [name, change, line] of sets) {
    it(`refuses ${name}`, () => {
      const w = world();
      const set = releaseSet(w, change);
      const args = makeArgs(w, {
        set,
        candidate: undefined,
        admission: undefined,
        "admission-sha256": undefined,
        "copy-commit": undefined,
      });
      refused(w, args, line);
    });
  }

  // The check asks git before it reads the set, so a git of the test's own changes a file there.
  const changed = [
    ["approval", "approval.json"],
    ["expected identity", "expected.json"],
  ];
  for (const [name, file] of changed) {
    it(`refuses a set whose ${name} changes while the check runs`, () => {
      const w = world();
      const set = releaseSet(w, { sign: {} });
      // What the check reads, kept beside the set that the tool reads first.
      const judged = join(w.root, "judged");
      if (file === "approval.json") {
        const other = releaseSet(w, { sign: {}, approval: (v) => (v.approver = "other-login") });
        writeFileSync(judged, readFileSync(join(other, file)));
      } else {
        writeFileSync(judged, readFileSync(join(set, file)));
        writeFileSync(join(set, file), "{}");
      }
      const path = gitFirst(w, `cp '${judged}' '${join(set, file)}'`);
      const args = makeArgs(w, {
        set,
        candidate: undefined,
        admission: undefined,
        "admission-sha256": undefined,
        "copy-commit": undefined,
      });
      refused(w, args, "set: it changed", { path });
    });
  }

  it("refuses a withdrawn set, and a set the check refuses", () => {
    const w = world();
    const over = {
      candidate: undefined,
      admission: undefined,
      "admission-sha256": undefined,
      "copy-commit": undefined,
    };
    const withdrawn = releaseSet(w, { sign: {}, approval: (v) => (v.state = "withdrawn") });
    const run = runTool(w, makeArgs(w, { set: withdrawn, ...over }));
    assert.match(run.stderr, /^refused: set: withdrawn[^\n]*\n$/);
    assert.equal(run.status, 1);
    const partial = releaseSet(w, { sign: {}, files: { "expected.json": null } });
    refused(w, makeArgs(w, { set: partial, ...over }), "unreadable: expected.json");
  });

  const forms = [
    [{ shown: "publisher-isolation" }, "form: shown"],
    [{ runs: "0" }, "form: runs"],
    [{ runs: "3x" }, "form: runs"],
    [{ source: "1e3" }, "form: source"],
    [{ subject: "banana" }, "form: subject"],
  ];
  for (const [over, line] of forms) {
    it(`refuses ${JSON.stringify(over)}`, () => {
      const w = world();
      const args = makeArgs(w, {
        path: "local",
        admission: undefined,
        "admission-sha256": undefined,
        "copy-commit": undefined,
        shown: "teardown-first,publisher-isolation,notification-containment",
        ...over,
      });
      const run = runTool(w, args);
      assert.equal(run.status, 1);
      assert.match(run.stderr, new RegExp(`^refused: ${line.replace(": ", ": ")}[^\\n]*\\n$`));
      assert.equal(existsSync(join(w.root, "session.json")), false);
    });
  }

  it("takes the options each path needs and no other", () => {
    const w = world();
    const local = makeArgs(w, { path: "local" });
    refused(w, local, "usage: --admission");
    refused(w, makeArgs(w, { admission: undefined }), "usage: --admission");
    refused(w, makeArgs(w, { shown: undefined }), "usage: --shown");
    refused(w, makeArgs(w, { "under-test": undefined }), "usage: --under-test");
    refused(w, makeArgs(w, { candidate: undefined }), "usage: --candidate");
    refused(w, [...makeArgs(w), "--key", "x"], "usage: option");
    refused(w, [...makeArgs(w), "--runs", "2"], "usage: --runs");
    refused(w, ["session", "sign"], "usage: command");
    refused(w, ["show"], "usage: one file");
    for (const name of ["approver", "candidate", "out"]) {
      refused(w, makeArgs(w, { [name]: "" }), `usage: --${name}`);
    }
  });
});

describe("approval make", () => {
  for (const [name, change] of [
    ["an unsigned", {}],
    ["a signed", { sign: {} }],
  ]) {
    it(`starts from ${name} approval and changes the use, the end and the approver`, () => {
      const w = world();
      const set = releaseSet(w, change);
      const out = join(w.root, "approval.json");
      const expires = stamp(Date.now() + 30 * DAY);
      const lines = passes(w, approvalArgs(w, set, { use: "general", expires }));
      assert.deepEqual(readJson(out), {
        ...readJson(join(set, "approval.json")),
        use: "general",
        expires,
        approver: "other-login",
        signature: null,
      });
      assert.equal(lines[0], "NOT SIGNED: Release approval");
      assert.ok(lines.includes("use: for general use"));
      assert.ok(
        lines.includes(`  ssh-keygen -Y sign -f '<your key file>' -n ${APPROVAL_NS} '${out}'`),
      );
    });
  }

  it("takes an end from now to 184 days ahead", () => {
    const w = world();
    const set = releaseSet(w);
    const at = (ms) => approvalArgs(w, set, { expires: stamp(Date.now() + ms) });
    refused(w, at(-MINUTE), "expires: it has passed");
    refused(w, at(184 * DAY + MINUTE), "expires: it is more than 184 days ahead");
    for (const ms of [MINUTE, 184 * DAY - MINUTE]) {
      passes(w, at(ms));
      rmSync(join(w.root, "approval.json"));
    }
  });

  it("refuses a withdrawn set and a use or a time of another form", () => {
    const w = world();
    const withdrawn = releaseSet(w, { approval: (v) => (v.state = "withdrawn") });
    const run = runTool(w, approvalArgs(w, withdrawn));
    assert.match(run.stderr, /^refused: set: withdrawn[^\n]*\n$/);
    const set = releaseSet(w);
    for (const over of [{ use: "all" }, { expires: "2027-02-30T00:00:00Z" }]) {
      const bad = runTool(w, approvalArgs(w, set, over));
      assert.match(bad.stderr, /^refused: form: (use|expires)[^\n]*\n$/);
    }
    assert.equal(existsSync(join(w.root, "approval.json")), false);
  });
});

describe("attach", () => {
  it("puts a signature of the file into a third file, which show accepts", () => {
    const w = world();
    const file = toSign(w);
    const before = readFileSync(file, "utf8");
    const signature = sign(w, file);
    const out = join(w.root, "signed.json");
    const lines = passes(w, attachArgs(w, "session", file, signature, out));
    assert.deepEqual(lines, [
      `written: ${out}`,
      `SHA-256: ${sha256(readFileSync(out))}`,
      "",
      "Read it again from a fresh clone:",
      `  node scripts/signed-files.mjs show '${out}'`,
    ]);
    assert.equal(readFileSync(file, "utf8"), before);
    const value = readJson(out);
    assert.equal(value.signature.length, 272);
    assert.deepEqual({ ...value, signature: null }, JSON.parse(before));
  });

  it("reports a path with a line break or a turned direction on one line", () => {
    const w = world();
    const file = toSign(w);
    const out = join(w.root, "two\n\u202elines.json");
    const lines = passes(w, attachArgs(w, "session", file, sign(w, file), out));
    assert.equal(lines.length, 5);
    assert.equal(lines[0], `written: ${join(w.root, "two\\u{a}\\u{202e}lines.json")}`);
    assert.equal(/[\p{C}\p{Zl}\p{Zp}]/u.test(lines.join("")), false);
  });

  it("takes a signature file with CRLF line ends", () => {
    const w = world();
    const file = toSign(w);
    const signature = sign(w, file);
    writeFileSync(signature, readFileSync(signature, "utf8").replaceAll("\n", "\r\n"));
    passes(w, attachArgs(w, "session", file, signature));
  });

  it("signs an approval as show's command says", () => {
    const w = world();
    const out = join(w.root, "approval.json");
    passes(w, approvalArgs(w, releaseSet(w)));
    passes(w, attachArgs(w, "approval", out, sign(w, out, APPROVAL_NS)));
    assert.equal(show(w, join(w.root, "signed.json")).status, 0);
  });

  const bad = [
    [
      "a signature for another purpose of the same length",
      (w, file) => sign(w, file, "agent-kit-qualification-session-v2"),
      "signature: the signature was made for another purpose",
    ],
    [
      "a signature made for the other purpose",
      (w, file) => sign(w, file, APPROVAL_NS),
      "signature: not a signature for this kind of file",
    ],
    [
      "a signature by another key",
      (w, file) => sign(w, file, SESSION_NS, w.keys.key()),
      "signature: the signature is by another key",
    ],
    [
      "a signature of another file",
      (w) => {
        const other = join(w.root, "other.json");
        toSign(w, { runs: 4, out: other });
        return sign(w, other);
      },
      "signature: the signature does not fit the file",
    ],
    ["a file that is no signature", (w, file) => file, "unreadable: --signature"],
    [
      "a signature file without its first line",
      (w, file) => {
        const signature = sign(w, file);
        writeFileSync(signature, readFileSync(signature, "utf8").replace(/^-----BEGIN.*\n/, ""));
        return signature;
      },
      "signature: not a signature file of ssh-keygen",
    ],
    [
      "a signature file without its last line",
      (w, file) => {
        const signature = sign(w, file);
        writeFileSync(signature, readFileSync(signature, "utf8").replace(/-----END.*\n$/, ""));
        return signature;
      },
      "signature: not a signature file of ssh-keygen",
    ],
    [
      "a signature with a character that is not base64",
      (w, file) => {
        const signature = sign(w, file);
        writeFileSync(signature, readFileSync(signature, "utf8").replace("U1NI", "U1N!"));
        return signature;
      },
      "signature: not a signature for this kind of file",
    ],
  ];
  for (const [name, signatureOf, line] of bad) {
    it(`refuses ${name} and writes no third file`, () => {
      const w = world();
      const file = toSign(w);
      let signature = signatureOf(w, file);
      if (signature === file) {
        signature = join(w.root, "long.sig");
        writeFileSync(signature, "x".repeat(4097));
      }
      refused(w, attachArgs(w, "session", file, signature), line);
    });
  }

  it("refuses a session's signature for an approval", () => {
    const w = world();
    const out = join(w.root, "approval.json");
    passes(w, approvalArgs(w, releaseSet(w)));
    const signature = sign(w, out, SESSION_NS);
    refused(
      w,
      attachArgs(w, "approval", out, signature),
      "signature: not a signature for this kind of file",
    );
  });

  it("refuses an approval's signature for another purpose of the same length", () => {
    const w = world();
    const out = join(w.root, "approval.json");
    passes(w, approvalArgs(w, releaseSet(w)));
    const signature = sign(w, out, "agent-kit-release-approval-v2");
    refused(
      w,
      attachArgs(w, "approval", out, signature),
      "signature: the signature was made for another purpose",
    );
  });

  it("judges an approval's end again, and show says so before it is signed", () => {
    const w = world();
    const out = join(w.root, "approval.json");
    passes(w, approvalArgs(w, releaseSet(w)));
    const made = readJson(out);
    const cases = [
      [-MINUTE, "it has passed"],
      [184 * DAY + MINUTE, "it is more than 184 days ahead"],
      [184 * DAY - MINUTE, null],
    ];
    for (const [ms, problem] of cases) {
      writeFileSync(out, serialise({ ...made, expires: stamp(Date.now() + ms) }));
      const signature = sign(w, out, APPROVAL_NS);
      const shown = show(w, out);
      assert.equal(shown.status, 3);
      const warnings = shown.lines.filter((line) => line.startsWith("DO NOT SIGN"));
      assert.equal(shown.stdout.includes("ssh-keygen"), problem === null);
      if (problem === null) {
        assert.deepEqual(warnings, []);
        passes(w, attachArgs(w, "approval", out, signature));
      } else {
        assert.deepEqual(warnings, [
          `DO NOT SIGN: the end is refused, ${problem}; attach refuses it.`,
        ]);
        assert.equal(shown.lines.at(-1), warnings[0]);
        refused(w, attachArgs(w, "approval", out, signature), `expires: ${problem}`);
      }
    }
  });

  it("refuses the other kind, and a file that is signed already", () => {
    const w = world();
    const signed = signedSession(w);
    const file = join(w.root, "session.json");
    const signature = sign(w, file);
    const out = join(w.root, "again.json");
    const other = runTool(w, attachArgs(w, "approval", file, signature, out));
    assert.match(other.stderr, /^refused: form: [^\n]+\n$/);
    refused(w, attachArgs(w, "session", signed, signature, out), "form: signature");
    refused(w, attachArgs(w, "sessions", file, signature, out), "usage: --kind");
    assert.equal(existsSync(out), false);
  });
});

describe("the files that are written", () => {
  it("never replace a file or follow a link", () => {
    const w = world();
    const file = toSign(w);
    const signature = sign(w, file);
    const target = join(w.root, "target");
    const link = join(w.root, "link.json");
    const dangling = join(w.root, "dangling.json");
    writeFileSync(target, "kept\n");
    symlinkSync(target, link);
    symlinkSync(join(w.root, "absent"), dangling);
    const local = {
      path: "local",
      shown: "teardown-first,publisher-isolation,notification-containment",
      admission: undefined,
      "admission-sha256": undefined,
      "copy-commit": undefined,
    };
    for (const out of [target, link, dangling, file, w.root]) {
      refused(w, attachArgs(w, "session", file, signature, out), "out: it exists already");
      refused(w, makeArgs(w, { ...local, out }), "out: it exists already");
    }
    refused(w, approvalArgs(w, releaseSet(w), { out: target }), "out: it exists already");
    assert.equal(readFileSync(target, "utf8"), "kept\n");
    assert.equal(lstatSync(dangling).isSymbolicLink(), true);
    assert.equal(existsSync(join(w.root, "absent")), false);
    refused(
      w,
      attachArgs(w, "session", file, signature, join(w.root, "no/file")),
      "out: it cannot be written",
    );
  });

  it("are not left half written", () => {
    const w = world();
    const file = toSign(w);
    const signature = sign(w, file);
    const out = join(w.root, "signed.json");
    const tool = join(w.repo, "scripts/signed-files.mjs");
    // No file may grow past nothing, so the write fails after the file exists.
    const run = spawnSync(
      "sh",
      [
        "-c",
        'trap "" XFSZ; ulimit -f 0; exec "$@"',
        "sh",
        process.execPath,
        tool,
        ...attachArgs(w, "session", file, signature, out),
      ],
      { env: { PATH: process.env.PATH, HOME: w.root }, encoding: "utf8" },
    );
    assert.equal(run.stderr, "refused: out: it cannot be written\n");
    assert.equal(existsSync(out), false);
  });
});

describe("show", () => {
  const head = (w, path, how) => {
    const run = show(w, path, how);
    return [run.status, ...run.lines.slice(0, 2)];
  };

  it("says first that a file is not signed, and ends with the command", () => {
    const w = world();
    const out = toSign(w);
    const run = show(w, out);
    assert.equal(run.status, 3);
    assert.equal(run.lines[0], "NOT SIGNED: Qualification session");
    assert.equal(
      run.lines.at(-1),
      `  ssh-keygen -Y sign -f '<your key file>' -n ${SESSION_NS} '${out}'`,
    );
    assert.match(
      run.lines.at(-2),
      /private key's file.*public half.*SSH agent.*as that system names it/,
    );
    for (const line of [
      "path: local",
      "source repository id: 7340001",
      "destination repository id: 7340002",
      "subject: a model",
      "facts under test: none",
      "This tool does not know whether a fact was really shown.",
      "planned runs: 3 (no program counts them)",
      "approver: made-up-login",
      "from: 2027-03-01T00:00:00Z",
      "to: 2027-03-08T00:00:00Z",
      `key of this build: ${w.key.fingerprint()}`,
      `file SHA-256: ${sha256(readFileSync(out))}`,
    ]) {
      assert.ok(run.lines.includes(line), line);
    }
  });

  it("says whether the time has not come, runs or has passed", () => {
    const w = world();
    const now = Date.now();
    const cases = [
      [MINUTE, DAY, "the time has not come"],
      [-MINUTE, DAY, "the time runs now"],
      [-DAY, -MINUTE, "the time has passed"],
    ];
    for (const [i, [start, end, words]] of cases.entries()) {
      const out = join(w.root, `${i}.json`);
      toSign(w, { start: stamp(now + start), end: stamp(now + end), out });
      assert.ok(show(w, out).lines.includes(words), words);
    }
  });

  it("accepts a good signature, and says so first", () => {
    const w = world();
    const signed = signedSession(w);
    const run = show(w, signed);
    assert.equal(run.status, 0);
    assert.equal(run.lines[0], "SIGNED by the key of this build: Qualification session");
    assert.equal(run.stdout.includes("ssh-keygen"), false);
    assert.equal(run.stdout.includes(readJson(signed).signature.slice(40, 80)), false);
  });

  it("never shows a bad signature like a good one", () => {
    const w = world();
    const signed = signedSession(w);
    const value = readJson(signed);
    const changed = join(w.root, "changed.json");
    writeFileSync(changed, serialise({ ...value, runs: 4 }));
    assert.deepEqual(head(w, changed), [
      1,
      "NOT SIGNED BY THE KEY OF THIS BUILD: Qualification session",
      "signature: the signature does not fit the file. Do not rely on what follows.",
    ]);
    const other = join(w.root, "other.json");
    const file = join(w.root, "session.json");
    const key = w.keys.key();
    const lines = readFileSync(sign(w, file, SESSION_NS, key), "utf8")
      .trim()
      .split("\n");
    writeFileSync(other, serialise({ ...value, signature: lines.slice(1, -1).join("") }));
    assert.equal(
      head(w, other)[2],
      "signature: the signature is by another key. Do not rely on what follows.",
    );
  });

  it("says that a build with no key can check no signature", () => {
    const w = world();
    const signed = signedSession(w);
    setKey(w.repo, null);
    const run = runTool(w, ["show", signed]);
    assert.equal(run.status, 1);
    const lines = run.stdout.split("\n");
    assert.equal(lines[0], "NOT SIGNED BY THE KEY OF THIS BUILD: Qualification session");
    assert.match(lines[1], /^signature: this build holds no public key/);
    assert.ok(lines.includes("key of this build: none, this build holds no key"));
  });

  it("says only that a withdrawn approval allows nothing", () => {
    const w = world();
    for (const change of [{}, { sign: {} }]) {
      const set = releaseSet(w, { ...change, approval: (v) => (v.state = "withdrawn") });
      const run = show(w, join(set, "approval.json"));
      assert.equal(run.status, 1);
      assert.equal(run.stdout, "WITHDRAWN: Release approval. It allows nothing.\n");
    }
  });

  it("shows an approval with no signature, and a signed one", () => {
    const w = world();
    const unsigned = show(w, join(releaseSet(w), "approval.json"));
    assert.equal(unsigned.status, 1);
    assert.equal(unsigned.lines[0], "NOT SIGNED: Release approval");
    assert.ok(unsigned.lines.includes("use: none, so it admits no audit"));
    assert.equal(unsigned.stdout.includes("ssh-keygen"), false);
    const signed = show(w, join(releaseSet(w, { sign: {} }), "approval.json"));
    assert.equal(signed.status, 0);
    assert.ok(signed.lines.includes("use: for tests"));
    assert.ok(signed.lines.includes(`release commit: ${w.at.prepared}`));
    assert.ok(signed.lines.includes("the time runs now"));
  });

  it("refuses what is no session and no approval, without what it held", () => {
    const w = world();
    const path = join(w.root, "given.json");
    const cases = [
      ["MARKER-no-json", "not-json: the file"],
      ['{"kind":"MARKER"}', "kind: neither a session nor an approval"],
      ['{"kind":"__proto__"}', "kind: neither a session nor an approval"],
      ["null", "kind: neither a session nor an approval"],
      [`{"kind":"release-approval","MARKER":1}`, undefined],
      ["x".repeat(65537), "too-large: the file"],
    ];
    for (const [text, line] of cases) {
      writeFileSync(path, text);
      const run = runTool(w, ["show", path]);
      assert.equal(run.status, 1);
      assert.equal(run.stdout, "");
      assert.match(run.stderr, /^refused: [^\n]+\n$/);
      if (line) assert.equal(run.stderr, `refused: ${line}\n`);
      assert.equal(run.stderr.includes("MARKER"), false);
    }
    refused(w, ["show", join(w.root, "absent")], "unreadable: the file");
    assert.equal(spawnSync("mkfifo", [join(w.root, "pipe")]).status, 0);
    refused(w, ["show", join(w.root, "pipe")], "unreadable: the file");
  });
});

describe("the printed command", () => {
  const names = [
    "with space.json",
    "it's.json",
    "-leading.json",
    "two\nlines.json",
    "turned\u202e\u2066'\\.json",
    "$(touch made)`x`.json",
  ];
  for (const name of names) {
    it(`signs ${JSON.stringify(name)} in a real shell, on one line`, () => {
      const w = world();
      const folder = join(w.root, "a folder");
      mkdirSync(folder);
      toSign(w, { out: join(folder, name) });
      const run = show(w, join(folder, name));
      assert.equal(run.status, 3);
      assert.equal(/[\p{C}\p{Zl}\p{Zp}]/u.test(run.stdout.replaceAll("\n", "")), false);
      const command = run.lines.at(-1).trim().replace("'<your key file>'", '"$KEY"');
      const done = spawnSync("bash", ["-c", command], {
        cwd: w.root,
        env: { PATH: process.env.PATH, HOME: w.root, KEY: w.key.path },
        encoding: "utf8",
      });
      assert.equal(done.status, 0, done.stderr);
      assert.equal(existsSync(join(w.root, "made")), false);
      passes(w, attachArgs(w, "session", join(folder, name), `${join(folder, name)}.sig`));
    });
  }

  it("takes a relative path with a leading hyphen", () => {
    const w = world();
    const out = join(w.root, "-x.json");
    toSign(w, { out });
    const run = show(w, "-x.json", { cwd: w.root });
    assert.equal(run.status, 3);
    assert.ok(run.lines.at(-1).endsWith(`'${out}'`));
  });

  it("escapes what a refusal of another tool quotes", () => {
    const w = world();
    write(w.repo, "notes/plain.txt", "a tracked file\n");
    git(
      w,
      "update-index",
      "--add",
      "--cacheinfo",
      `100644,${git(w, "rev-parse", "HEAD:notes/plain.txt")},notes/a\u202eb`,
    );
    const run = runTool(w, makeArgs(w));
    assert.equal(run.stderr, "refused: clone: notes/a\\u{202e}b is not the commit's\n");
  });
});
