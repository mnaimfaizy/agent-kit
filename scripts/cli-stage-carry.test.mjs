// Contract for what crosses from the setup container to the agent's (ADR
// 0047, #597): `--setup-paths` as the Launcher reads it, the script that takes
// the archive out, and the host's check of that archive, which is setup's
// output.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tarOf } from "../cli/src/deep-scan/tar.mjs";
import {
  carryScript,
  checkCarry,
  pathsIn,
  REFUSED_IN_HOME,
  REFUSED_PATHS,
  setupPathsOf,
} from "../cli/src/stage/implement/carry.mjs";

/** An archive of `entries`, with each header `patch` names changed and re-summed. */
function archive(entries, patch = {}) {
  const buf = tarOf(entries);
  let o = 0;
  let i = 0;
  while (o + 512 <= buf.length && !buf.subarray(o, o + 512).every((b) => b === 0)) {
    const h = buf.subarray(o, o + 512);
    const size = parseInt(
      h.subarray(124, 136).toString("latin1").replace(/\0.*$/s, "").trim() || "0",
      8,
    );
    const isPax = h[156] === 0x78;
    if (!isPax && patch[i]) {
      for (const [at, text] of patch[i]) h.write(text, at, "latin1");
      h.fill(0x20, 148, 156);
      let sum = 0;
      for (const b of h) sum += b;
      h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
    }
    if (!isPax) i++;
    o += 512 + Math.ceil(size / 512) * 512;
  }
  return buf;
}

const WS = { path: "workspace", dir: true };
const file = (path, text = "x") => ({ path, data: Buffer.from(text) });

describe("--setup-paths", () => {
  it("declares none when empty", () => {
    assert.deepEqual(setupPathsOf(""), { paths: [] });
    assert.deepEqual(setupPathsOf(undefined), { paths: [] });
  });

  it("takes one path per line, trailing slashes and blank lines dropped, nested ones folded", () => {
    assert.deepEqual(
      setupPathsOf(
        "/root/.cache/ms-playwright/\r\n\n  /usr/local/go\n/usr/local/go/bin\n/root/.cargo\n",
      ),
      { paths: ["/root/.cache/ms-playwright", "/root/.cargo", "/usr/local/go"] },
    );
  });

  it("keeps toolchains and caches outside the refused locations", () => {
    for (const ok of [
      "/opt/flutter",
      "/home/agent/.cache/pip",
      "/root/.rustup",
      "/root/.local/share/pnpm",
      "/var/cache/apt-mirror",
      "/srv/data",
    ]) {
      assert.deepEqual(setupPathsOf(ok), { paths: [ok] }, ok);
    }
  });

  it("refuses every refused location, what lies under it and what holds it", () => {
    for (const p of REFUSED_PATHS) {
      assert.ok("error" in setupPathsOf(p), p);
      assert.ok("error" in setupPathsOf(`${p}/x`), `${p}/x`);
    }
    for (const holder of ["/usr", "/usr/local", "/var", "/opt"]) {
      assert.ok("error" in setupPathsOf(holder), holder);
    }
  });

  it("refuses a home folder and the shell's and every harness's and git's config in it", () => {
    for (const home of ["/root", "/home/agent", "/home/node"]) {
      assert.ok("error" in setupPathsOf(home), home);
      for (const entry of REFUSED_IN_HOME) {
        assert.ok("error" in setupPathsOf(`${home}/${entry}`), `${home}/${entry}`);
        assert.ok("error" in setupPathsOf(`${home}/${entry}/x`), `${home}/${entry}/x`);
      }
    }
    assert.ok("error" in setupPathsOf("/home"));
    assert.ok("error" in setupPathsOf("/root/.local"), "it holds .local/bin");
  });

  it("refuses what is no plain absolute path", () => {
    for (const bad of [
      "rel",
      "/a/../etc",
      "/a/./b",
      "/a b",
      "/a;rm",
      "/$HOME",
      "/",
      "//",
      "~/.cache",
    ]) {
      assert.match(setupPathsOf(bad).error ?? "", /takes absolute paths/, bad);
    }
  });
});

describe("the archive script", () => {
  it("takes the workspace without .git/, and each declared path setup made", () => {
    const script = carryScript(["/root/.cargo", "/opt/it's"]);
    assert.match(script, /^cd \/ \|\| exit 1$/m);
    assert.match(script, /^for p in 'root\/\.cargo' 'opt\/it'\\''s'; do$/m);
    assert.match(script, /^exec tar -c -f - --exclude=workspace\/\.git "\$@"$/m);
  });

  it("takes the workspace alone when nothing is declared", () => {
    assert.doesNotMatch(carryScript([]), /for p/);
  });
});

describe("the host's check of the archive", () => {
  it("passes the workspace and the declared paths, and names what setup did not make", () => {
    const r = checkCarry(
      archive([WS, file("workspace/node_modules/a.js"), file("root/.cargo/bin/cargo")]),
      ["/root/.cargo", "/opt/flutter"],
    );
    assert.equal(r.entries, 3);
    assert.deepEqual(r.missing, ["/opt/flutter"]);
  });

  it("takes a long name from a PAX header", () => {
    const long = `workspace/${"d/".repeat(80)}f.js`;
    assert.equal(checkCarry(archive([WS, file(long)]), []).entries, 2);
  });

  it("takes a long name from a GNU long-name entry", () => {
    const name = `workspace/${"n".repeat(150)}`;
    const data = Buffer.from(`${name}\0`);
    const gnu = archive([{ path: "././@LongLink", data }], { 0: [[156, "L"]] }).subarray(
      0,
      512 + 512,
    );
    const body = archive([file("workspace/short")]);
    const buf = Buffer.concat([archive([WS]).subarray(0, 512), gnu, body]);
    const r = checkCarry(buf, []);
    assert.equal(r.entries, 2, r.error);
  });

  describe("an entry's name is read as GNU tar reads it", () => {
    const outside = `root/.claude/${"n".repeat(120)}`;
    const inside = `workspace/${"n".repeat(150)}`;
    /** The PAX header `tarOf` writes for a long name, without its entry. */
    const paxFor = (path) => tarOf([file(path)]).subarray(0, 1024);
    /** A GNU long-name entry (`L`, or `K` for a link target) naming `name`. */
    const gnuFor = (name, kind = "L") =>
      archive([{ path: "././@LongLink", data: Buffer.from(`${name}\0`) }], {
        0: [[156, kind]],
      }).subarray(0, 1024);
    const head = archive([WS]).subarray(0, 512);
    const tail = archive([file("workspace/short")]);

    it("refuses a PAX name followed by a GNU long name", () => {
      const r = checkCarry(Buffer.concat([head, paxFor(outside), gnuFor(inside), tail]), []);
      assert.match(r.error ?? "", /given twice/);
    });

    it("refuses a GNU long name followed by a PAX name", () => {
      const r = checkCarry(Buffer.concat([head, gnuFor(inside), paxFor(outside), tail]), []);
      assert.match(r.error ?? "", /given twice/);
    });

    it("refuses two GNU long names for one entry", () => {
      const r = checkCarry(Buffer.concat([head, gnuFor(outside), gnuFor(inside), tail]), []);
      assert.match(r.error ?? "", /given twice/);
    });

    it("refuses a link target given by both a GNU long link and a PAX linkpath", () => {
      const pax = tarOf([{ path: "workspace/l", link: `/${"t/".repeat(60)}x` }]).subarray(0, 1024);
      const r = checkCarry(Buffer.concat([head, gnuFor("workspace/short", "K"), pax, tail]), []);
      assert.match(r.error ?? "", /given twice/);
    });

    it("joins the name prefix of a POSIX ustar header", () => {
      const r = checkCarry(archive([WS, file("a")], { 1: [[345, "workspace\0"]] }), []);
      assert.equal(r.entries, 2, r.error);
    });

    it("refuses a name prefix under a ustar version other than 00", () => {
      const r = checkCarry(
        archive([WS, file("workspace/a")], {
          1: [
            [345, "etc\0"],
            [263, "  "],
          ],
        }),
        [],
      );
      assert.match(r.error ?? "", /unknown ustar version/);
    });
  });

  for (const [what, entries, patch, why] of [
    [
      "an entry outside the roots",
      [WS, file("root/.claude/settings.json")],
      {},
      /outside the workspace and setup_paths: \/root\/\.claude/,
    ],
    ["a sibling sharing a root's prefix", [WS, file("workspace2/x")], {}, /outside/],
    ["the workspace's .git/", [WS, file("workspace/.git/hooks/pre-commit")], {}, /\.git\//],
    ["the .git file itself", [WS, file("workspace/.git", "gitdir: /x")], {}, /\.git\//],
    [
      "an entry under a symbolic link",
      [WS, { path: "workspace/l", link: "/etc" }, file("workspace/l/passwd")],
      {},
      /under a symbolic link/,
    ],
    [
      "an entry replacing a symbolic link",
      [WS, { path: "workspace/l", link: "/etc" }, file("workspace/l")],
      {},
      /under a symbolic link/,
    ],
    [
      "a hard link to no earlier file",
      [WS, { path: "workspace/h", link: "etc/passwd" }],
      { 1: [[156, "1"]] },
      /hard link names no earlier file/,
    ],
    [
      "a device",
      [WS, file("workspace/dev", "")],
      { 1: [[156, "3"]] },
      /neither a file, a folder nor a link/,
    ],
    ["a FIFO", [WS, file("workspace/fifo", "")], { 1: [[156, "6"]] }, /neither/],
    ["a global PAX header", [WS, file("workspace/g", "")], { 1: [[156, "g"]] }, /neither/],
    [
      "a parent part",
      [WS, file("workspace/a")],
      { 1: [[0, "workspace/../etc\0"]] },
      /not a plain relative path/,
    ],
    [
      "an absolute name",
      [WS, file("workspace/a")],
      { 1: [[0, "/etc/passwd\0"]] },
      /not a plain relative path/,
    ],
    ["no workspace", [file("root/.cargo/x")], {}, /holds no workspace/],
  ]) {
    it(`refuses ${what}`, () => {
      const r = checkCarry(archive(entries, patch), ["/root/.cargo"]);
      assert.match(r.error ?? "", why);
    });
  }

  it("takes a hard link to an earlier file", () => {
    const r = checkCarry(
      archive([WS, file("workspace/a"), { path: "workspace/b", link: "workspace/a" }], {
        2: [[156, "1"]],
      }),
      [],
    );
    assert.equal(r.entries, 3, r.error);
  });

  it("takes a symbolic link, wherever it points, when nothing lies under it", () => {
    const r = checkCarry(
      archive([WS, { path: "workspace/node_modules/.bin/x", link: "../x/cli.js" }]),
      [],
    );
    assert.equal(r.entries, 2, r.error);
  });

  it("clears setuid, setgid and sticky bits, with a checksum that still holds", () => {
    const buf = archive([WS, file("workspace/suid")], { 1: [[100, "0004755\0"]] });
    const r = checkCarry(buf, []);
    assert.equal(r.entries, 2, r.error);
    const h = r.tar.subarray(512, 1024);
    assert.equal(h.subarray(100, 107).toString("latin1"), "0000755");
    assert.equal(checkCarry(r.tar, []).entries, 2, "it checks again");
  });

  it("refuses a wrong checksum, a short archive and a size past the end", () => {
    const bad = archive([WS]);
    bad[0] = 0x78;
    assert.match(checkCarry(bad, []).error, /checksum/);
    assert.match(checkCarry(archive([WS]).subarray(0, 512), []).error, /end blocks/);
    const long = archive([WS, file("workspace/a", "abc")], { 1: [[124, "77777777777\0"]] });
    assert.match(checkCarry(long, []).error, /past the end/);
  });
});

describe("the paths a restore writes", () => {
  it("names each entry and every folder above it, a long name included", () => {
    const long = `workspace/${"d".repeat(120)}/f.txt`;
    const paths = pathsIn(
      tarOf([
        { path: "workspace", dir: true },
        { path: "workspace/src/app.js", data: Buffer.from("x") },
        { path: "workspace/link", link: "src" },
        { path: long, data: Buffer.from("y") },
      ]),
    );
    for (const path of [
      "workspace",
      "workspace/src",
      "workspace/src/app.js",
      "workspace/link",
      `workspace/${"d".repeat(120)}`,
      long,
    ]) {
      assert.ok(paths.has(path), path);
    }
    assert.ok(!paths.has("workspace/node_modules"));
  });
});

describe("the drivers' side of the carry", () => {
  const plan = {
    identity: { displayName: "Fake" },
    installLayer: { env: [] },
    launch: { secretEnv: [] },
  };
  const ok = (stdout = "") => ({
    status: 0,
    signal: null,
    stdout: Buffer.from(stdout),
    stderr: "",
  });

  it("Docker: takes the archive through docker exec as root, and renews the sandbox by its name", async () => {
    const { dockerDriver } = await import("../cli/src/deep-scan/docker-driver.mjs");
    const calls = [];
    const call = async (cmd, args, opts = {}) => {
      calls.push({ cmd, args, opts });
      if (args[0] === "container" && args[1] === "inspect") return ok("{}\n");
      return ok("TAR");
    };
    const driver = dockerDriver({ runtime: { dockerRuntime: "runsc" }, id: "abc", call, plan });
    const taken = await driver.carryOut("SCRIPT", { maxBytes: 99 });
    assert.equal(taken.data.toString(), "TAR");
    assert.deepEqual(calls[0].args, [
      "exec",
      "--user",
      "0:0",
      "--workdir",
      "/",
      "agent-kit-deep-abc",
      "sh",
      "-c",
      "SCRIPT",
    ]);
    assert.equal(calls[0].opts.maxOutput, 99);
    calls.length = 0;
    await driver.renew();
    assert.deepEqual(calls[0].args, ["rm", "--force", "agent-kit-deep-abc"]);
    assert.equal(calls[1].args[0], "run");
    assert.ok(calls[1].args.includes("agent-kit-deep-abc"));
    assert.deepEqual(
      calls[1].args.slice(
        calls[1].args.indexOf("--runtime"),
        calls[1].args.indexOf("--runtime") + 2,
      ),
      ["--runtime", "runsc"],
    );
    assert.ok(calls[1].args.includes("no-new-privileges"));
    // The name was registered when the sandbox started: renew adds no second entry.
    assert.equal(driver.teardown().filter((t) => t.args.includes("agent-kit-deep-abc")).length, 0);
  });

  it("Docker Sandboxes: a copy made with loosen: false runs no chmod or find, as root or otherwise", async () => {
    const { sbxDriver } = await import("../cli/src/deep-scan/sbx-driver.mjs");
    const calls = [];
    const call = async (_bin, args) => {
      calls.push(args);
      return ok();
    };
    const driver = sbxDriver({ id: "abc", call, plan });
    await driver.copyIn(Buffer.from("TAR"), "copying the Snapshot in", { loosen: false });
    const live = calls.map((a) => a.at(-1)).filter((x) => typeof x === "string");
    assert.ok(live.some((x) => x === "tar -x -f - -C /"));
    assert.ok(!live.some((x) => /chmod|find /.test(x)), live.join(" | "));
    calls.length = 0;
    await driver.copyIn(Buffer.from("TAR"), "copying in");
    assert.match(calls.at(-1).at(-1), /chmod -R a\+rwX \/workspace/);
  });

  it("Docker: says why when the archive is too large or tar fails", async () => {
    const { dockerDriver } = await import("../cli/src/deep-scan/docker-driver.mjs");
    let reply = { ...ok(), truncated: true };
    const driver = dockerDriver({ runtime: {}, id: "abc", call: async () => reply, plan });
    assert.match(
      (await driver.carryOut("S", { maxBytes: 2 * 1024 ** 3 })).error,
      /larger than 2 GiB/,
    );
    reply = { status: 2, stdout: Buffer.alloc(0), stderr: "tar: x\n" };
    assert.match((await driver.carryOut("S", { maxBytes: 1 })).error, /tar exited 2: tar: x/);
  });

  it("Docker Sandboxes: streams the archive out on sbx exec's output as root, and renews the sandbox with no rule", async () => {
    const reply = { truncated: false };
    const { sbxDriver } = await import("../cli/src/deep-scan/sbx-driver.mjs");
    const calls = [];
    const call = async (cmd, args, opts = {}) => {
      calls.push({ cmd, args, opts });
      if (args[1] === "exec" && args.at(-1) === "SCRIPT")
        return { ...ok("TAR"), truncated: reply.truncated };
      if (args[1] === "policy" && args[2] === "ls") {
        return ok(
          JSON.stringify({
            rules: [
              {
                id: "default-deny-all",
                resource_type: "network",
                decision: "deny",
                status: "active",
              },
            ],
          }),
        );
      }
      return ok();
    };
    const driver = sbxDriver({ id: "abc", call, plan });
    try {
      const taken = await driver.carryOut("SCRIPT", { maxBytes: 99 });
      assert.equal(taken.data?.toString(), "TAR", taken.error);
      const exec = calls[0].args;
      assert.deepEqual(exec.slice(0, 4), ["--no-input", "exec", "-u", "root"]);
      // Streamed on stdout as root: no file in the sandbox, no /tmp path, no sbx cp.
      assert.equal(exec.at(-1), "SCRIPT");
      assert.equal(calls[0].opts.maxOutput, 99);
      assert.ok(!calls.some((c) => c.args.includes("cp")));
      assert.ok(!calls.some((c) => c.args.some((x) => /\/tmp\//.test(String(x)))));
      reply.truncated = true;
      assert.match(
        (await driver.carryOut("SCRIPT", { maxBytes: 2 * 1024 ** 3 })).error,
        /larger than 2 GiB/,
      );
      calls.length = 0;
      await driver.renew();
      assert.deepEqual(calls[0].args, ["--no-input", "rm", "--force", "agent-kit-deep-abc"]);
      assert.deepEqual(calls[1].args.slice(0, 4), [
        "--no-input",
        "create",
        "--name",
        "agent-kit-deep-abc",
      ]);
      assert.deepEqual(calls[2].args, [
        "--no-input",
        "policy",
        "ls",
        "agent-kit-deep-abc",
        "--json",
      ]);
    } finally {
      driver.cleanup();
    }
  });
});
