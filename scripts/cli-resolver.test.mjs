// The resolver's pure parts: `render` with each template rule and its hostile
// template, the templates of each profile, `rewrite`, and the marker rules of
// `regionsOf`. The expected region texts are written by hand here, never
// taken from the templates, but for the two texts of an approved release: the
// suites security-confidential-* run those as written.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  APPROVED_FETCH,
  PROFILE_TEMPLATES,
  Refusal,
  TEMPLATES,
  isCheckText,
  regionsOf,
  render,
  rewrite,
  templatesOf,
} from "./cli-resolver.mjs";

const PIN = { mode: "pin", name: "@mnaimfaizy/agent-kit", version: "9.8.7-beta.3" };
const BLOBS = {
  "scripts/verify-cli-package.mjs": "1".repeat(40),
  "scripts/cli-package-expected.schema.json": "2".repeat(40),
  "scripts/candidate-manifest.mjs": "3".repeat(40),
  "scripts/candidate-manifest.schema.json": "4".repeat(40),
  "cli/src/harness/custom/schema.mjs": "5".repeat(40),
};
const CANDIDATE = {
  mode: "candidate",
  manifest_sha256: "a".repeat(64),
  verifier_commit: "b".repeat(40),
  verifier_blobs: BLOBS,
  candidate: "candidates/plan-cli",
};
const HELD = { mode: "held", region: "record-build" };

const refusedWith = (reason, fn) =>
  assert.throws(fn, (e) => e instanceof Refusal && e.reason === reason, reason);

describe("render", () => {
  it("writes today's three pin lines in ordinary pin mode", () => {
    assert.equal(
      render(TEMPLATES.pin, PIN),
      [
        '          cd "$RUNNER_TEMP"',
        '          npm install --global --prefix "$prefix" --ignore-scripts --no-audit --no-fund \\',
        '            "@mnaimfaizy/agent-kit@9.8.7-beta.3"',
        "",
      ].join("\n"),
    );
  });

  it("writes the four steps of approved snapshot mode, the blob ids and digest in place", () => {
    const d = "candidates/plan-cli";
    const read = (path, id) => [
      `          test "$(git rev-parse --verify --quiet "$TRUSTED_SHA:${d}/verifier/${path}")" = "${id}" || exit 1`,
      `          git cat-file blob "${id}" > "$verifier/${path}"`,
    ];
    assert.equal(
      render(TEMPLATES.candidate, CANDIDATE),
      [
        '          manifest="$RUNNER_TEMP/package-manifest"',
        '          tarball="$RUNNER_TEMP/package-archive"',
        '          verifier="$RUNNER_TEMP/package-verifier"',
        '          mkdir -m 755 "$prefix" "$manifest" "$tarball" "$verifier"',
        '          mkdir -p "$verifier/scripts" "$verifier/cli/src/harness/custom"',
        ...read("scripts/verify-cli-package.mjs", "1".repeat(40)),
        ...read("scripts/cli-package-expected.schema.json", "2".repeat(40)),
        ...read("scripts/candidate-manifest.mjs", "3".repeat(40)),
        ...read("scripts/candidate-manifest.schema.json", "4".repeat(40)),
        ...read("cli/src/harness/custom/schema.mjs", "5".repeat(40)),
        `          git cat-file blob "$TRUSTED_SHA:${d}/manifest.json" > "$manifest/manifest.json"`,
        `          git cat-file blob "$TRUSTED_SHA:${d}/cli.tgz" > "$tarball/cli.tgz"`,
        '          cd "$RUNNER_TEMP"',
        '          node "$verifier/scripts/verify-cli-package.mjs" install --expected "$manifest/manifest.json" \\',
        `            --expected-sha256 "${"a".repeat(64)}" --archive "$tarball/cli.tgz" --prefix "$prefix"`,
        "",
      ].join("\n"),
    );
  });

  it("writes the two lines of an operational records step in ordinary pin mode", () => {
    assert.equal(
      render(TEMPLATES.records, PIN),
      [
        '          npm install --global --prefix "$RUNNER_TEMP/kit" --ignore-scripts --no-audit --no-fund \\',
        '            "@mnaimfaizy/agent-kit@9.8.7-beta.3"',
        "",
      ].join("\n"),
    );
  });

  it("writes a held region's two lines, which name the region and install nothing", () => {
    const held = render(TEMPLATES.held, HELD);
    assert.equal(
      held,
      ['          echo "refused: region-held: record-build" >&2', "          exit 1", ""].join(
        "\n",
      ),
    );
    assert.doesNotMatch(held, /npm|node|latest|@|\d+\.\d+/);
  });

  it("refuses a template of the other mode, or an identity it cannot read", () => {
    refusedWith("template-invalid", () => render(TEMPLATES.pin, CANDIDATE));
    refusedWith("template-invalid", () => render(TEMPLATES.candidate, PIN));
    refusedWith("template-invalid", () => render(TEMPLATES.records, CANDIDATE));
    refusedWith("template-invalid", () => render(TEMPLATES.held, PIN));
    refusedWith("template-invalid", () => render(TEMPLATES.pin, HELD));
    refusedWith("template-invalid", () => render(TEMPLATES.held, { mode: "held" }));
    refusedWith("template-invalid", () => render(TEMPLATES.pin, { mode: "latest" }));
    refusedWith("template-invalid", () => render(TEMPLATES.pin, { mode: "pin", name: "x" }));
  });

  // Each mode's template with one hostile line added after its first line.
  const hostile = (template, line) => {
    const [first, ...rest] = template.text.split("\n");
    return { ...template, text: [first, line, ...rest].join("\n") };
  };
  const HOSTILE = {
    "a line below the marker's indentation": "permissions: write-all",
    "a line one space below": "         echo x",
    "an empty line": "",
    "a tab": "          \techo x",
    "an expression": '          echo "${{ github.token }}"',
    "a secrets reference": "          echo secrets.anthropic_api_key",
    "a write to GITHUB_ENV": '          echo "A=1" >> "$GITHUB_ENV"',
    "a write to GITHUB_PATH": '          echo "/x" >> "$GITHUB_PATH"',
    "a write to GITHUB_OUTPUT": '          echo "bin=/x" >> "$GITHUB_OUTPUT"',
    "a write to GITHUB_STATE": '          echo "a=1" >> "$GITHUB_STATE"',
    "a workflow command": "          ::add-mask::x",
    "an echoed workflow command": '          echo "::stop-commands::x"',
    "a marker": "          # /generated:cli-resolver:plan-cli",
    "a mistyped marker": "          # generated: cli_resolver:plan-cli",
    "a CR": "          echo x\r",
    "a byte-order mark": "          \uFEFFecho x",
  };
  for (const [mode, identity] of [
    ["pin", PIN],
    ["candidate", CANDIDATE],
    ["records", PIN],
    ["held", HELD],
    ["release", PIN],
    ["candidate-check", CANDIDATE],
  ]) {
    for (const [name, line] of Object.entries(HOSTILE)) {
      it(`refuses ${name} in the ${mode} template`, () => {
        refusedWith("template-invalid", () => render(hostile(TEMPLATES[mode], line), identity));
      });
    }
    it(`refuses one placeholder too many or too few, or an unknown one, in the ${mode} template`, () => {
      const t = TEMPLATES[mode];
      const [name] = Object.keys(t.counts);
      refusedWith("template-invalid", () =>
        render(hostile(t, `          echo "{{${name}}}"`), identity),
      );
      refusedWith("template-invalid", () =>
        render({ ...t, text: t.text.replace(`{{${name}}}`, "x") }, identity),
      );
      refusedWith("template-invalid", () =>
        render(hostile(t, "          echo {{nope}}"), identity),
      );
      refusedWith("template-invalid", () =>
        render({ ...t, counts: { ...t.counts, [name]: t.counts[name] + 1 } }, identity),
      );
    });
    it(`refuses ${mode} output that still holds a placeholder`, () => {
      const t = TEMPLATES[mode];
      const values = {
        pin: { ...PIN, version: "{{version}}" },
        records: { ...PIN, version: "{{version}}" },
        candidate: { ...CANDIDATE, candidate: "{{x}}" },
        held: { ...HELD, region: "{{x}}" },
        release: { ...PIN, version: "{{version}}" },
        "candidate-check": { ...CANDIDATE, candidate: "{{x}}" },
      }[mode];
      refusedWith("template-invalid", () => render(t, values));
    });
    it(`refuses ${mode} output without a final line feed`, () => {
      const t = TEMPLATES[mode];
      refusedWith("template-invalid", () => render({ ...t, text: t.text.slice(0, -1) }, identity));
    });
  }
});

describe("PROFILE_TEMPLATES", () => {
  it("gives each profile on the resolver its templates, and no other profile one", () => {
    const names = Object.fromEntries(
      Object.entries(PROFILE_TEMPLATES).map(([p, t]) => [
        p,
        [t.pin.name, t.candidate?.name ?? null],
      ]),
    );
    assert.deepEqual(names, {
      execution: ["pin", "candidate"],
      "operational records": ["records", null],
      "confidential publisher": ["pin", "candidate"],
    });
    for (const profile of ["publisher", "internal"]) {
      assert.ok(!Object.hasOwn(PROFILE_TEMPLATES, profile), profile);
    }
  });
});

describe("templatesOf", () => {
  const names = (...of) => {
    const t = templatesOf(...of);
    return t && [t.pin.name, t.candidate?.name ?? null];
  };

  it("gives an approved install and its checks their own texts, at the two profiles that have them", () => {
    for (const profile of ["execution", "confidential publisher"]) {
      assert.deepEqual(names(profile, "registry-pin"), ["pin", "candidate"]);
      assert.deepEqual(names(profile, APPROVED_FETCH), ["release", "candidate"]);
      assert.deepEqual(names(profile, APPROVED_FETCH, true), ["release-check", "candidate-check"]);
    }
    assert.deepEqual(names("operational records", "registry-pin"), ["records", null]);
  });

  it("gives none to a record site's approved install, to a check of an ordinary pin, or to no profile", () => {
    for (const of of [
      ["operational records", APPROVED_FETCH],
      ["operational records", APPROVED_FETCH, true],
      ["execution", "registry-pin", true],
      ["execution", undefined, true],
      ["internal", APPROVED_FETCH],
      ["toString", APPROVED_FETCH],
      [undefined, undefined, true],
      [["execution"], APPROVED_FETCH],
    ]) {
      assert.equal(names(...of), null, JSON.stringify(of));
    }
  });
});

describe("isCheckText", () => {
  const NAME = "some-check";
  const RELEASE = render(TEMPLATES["release-check"], PIN);
  const CHECK = render(TEMPLATES["candidate-check"], CANDIDATE);
  const HELD_CHECK = render(TEMPLATES.held, { mode: "held", region: NAME });
  const other = (change) => render(TEMPLATES["candidate-check"], { ...CANDIDATE, ...change });

  it("knows the release's check, a candidate's with any values, and the region held", () => {
    for (const text of [
      RELEASE,
      CHECK,
      HELD_CHECK,
      other({ candidate: "a" }),
      other({ candidate: "a.b/c_d/e-f" }),
      other({ manifest_sha256: "0".repeat(64) }),
      other({ verifier_blobs: { ...BLOBS, "scripts/candidate-manifest.mjs": "9".repeat(64) } }),
    ]) {
      assert.equal(isCheckText(NAME, text), true);
    }
  });

  it("does not know an install, or another region held", () => {
    for (const text of [
      "",
      render(TEMPLATES.pin, PIN),
      render(TEMPLATES.release, PIN),
      render(TEMPLATES.candidate, CANDIDATE),
      render(TEMPLATES.held, HELD),
    ]) {
      assert.equal(isCheckText(NAME, text), false);
    }
  });

  it("does not know a text with a byte more, less or different, at any place", () => {
    for (const text of [RELEASE, HELD_CHECK]) {
      for (let i = 0; i <= text.length; i += 1) {
        assert.equal(isCheckText(NAME, `${text.slice(0, i)}~${text.slice(i)}`), false, `+${i}`);
        if (i === text.length) continue;
        assert.equal(isCheckText(NAME, `${text.slice(0, i)}~${text.slice(i + 1)}`), false, `=${i}`);
        assert.equal(isCheckText(NAME, `${text.slice(0, i)}${text.slice(i + 1)}`), false, `-${i}`);
      }
    }
    for (let i = 0; i <= CHECK.length; i += 1) {
      assert.equal(isCheckText(NAME, `${CHECK.slice(0, i)}~${CHECK.slice(i)}`), false, `+${i}`);
      if (i < CHECK.length) {
        assert.equal(
          isCheckText(NAME, `${CHECK.slice(0, i)}${CHECK.slice(i + 1)}`),
          false,
          `-${i}`,
        );
      }
    }
  });

  it("does not know a candidate's check whose repeated values differ, or have another form", () => {
    const [folder] = CHECK.match(/candidates\/[a-z-]+/);
    for (const [from, to] of [
      [folder, "candidates/other"],
      ...Object.values(BLOBS).map((id) => [id, "f".repeat(40)]),
    ]) {
      const at = CHECK.split(from);
      assert.ok(at.length > 2);
      for (let i = 1; i < at.length; i += 1) {
        const text = at.slice(0, i).join(from) + to + at.slice(i).join(from);
        assert.equal(isCheckText(NAME, text), false, `${from} ${i}`);
      }
    }
    for (const change of [
      { candidate: "../x" },
      { candidate: "a/../b" },
      { candidate: "/a" },
      { candidate: "a/" },
      { candidate: "a//b" },
      { candidate: "a b" },
      { candidate: "$(id)" },
      { manifest_sha256: "a".repeat(63) },
      { manifest_sha256: "A".repeat(64) },
      { manifest_sha256: "$x" },
      { verifier_blobs: { ...BLOBS, "scripts/candidate-manifest.mjs": "9".repeat(41) } },
    ]) {
      assert.equal(isCheckText(NAME, other(change)), false, JSON.stringify(change));
    }
  });
});

const FILE = `name: x
# before
jobs:
  a:
    steps:
      - id: one
        run: |
          echo before \t tab kept
          # generated:cli-resolver:first
          old one
          # /generated:cli-resolver:first
          echo between
          # generated:cli-resolver:second
          # /generated:cli-resolver:second
          echo after
# trailing, with no final line feed`;

describe("rewrite", () => {
  it("replaces only the lines between each region's markers", () => {
    const out = rewrite(FILE, {
      first: "          new one\n          new two\n",
      second: "          filled\n",
    });
    assert.equal(
      out,
      FILE.replace("          old one\n", "          new one\n          new two\n").replace(
        "# generated:cli-resolver:second\n",
        "# generated:cli-resolver:second\n          filled\n",
      ),
    );
    const [before, after] = [FILE.split("\n"), out.split("\n")];
    assert.deepEqual(after.slice(0, 9), before.slice(0, 9));
    assert.deepEqual(after.slice(-3), before.slice(-3));
  });

  it("leaves a region it is not given as it is, and is the same on a second run", () => {
    const once = rewrite(FILE, { first: "          new\n" });
    assert.equal(rewrite(once, { first: "          new\n" }), once);
    assert.ok(once.includes("# generated:cli-resolver:second\n          # /generated"));
  });

  it("refuses rendered text below the marker's indentation", () => {
    refusedWith("template-invalid", () => rewrite(FILE, { first: "        new\n" }));
  });
});

describe("regionsOf", () => {
  it("reads each region's name, lines, indentation and text", () => {
    const [first, second] = regionsOf("f.yml", FILE);
    assert.deepEqual(
      { ...first },
      {
        name: "first",
        file: "f.yml",
        open: 8,
        close: 10,
        indent: 10,
        closeIndent: 10,
        body: "          old one\n",
      },
    );
    assert.equal(second.body, "");
    assert.deepEqual(regionsOf("f.yml", "jobs: {}\n"), []);
  });

  const marker = (name) => `          # generated:cli-resolver:${name}`;
  const close = (name) => `          # /generated:cli-resolver:${name}`;
  const BROKEN = {
    "a mistyped marker": [marker("a"), "          #/generated:cli-resolver:a"],
    "a marker with a capital": [marker("A"), close("A")],
    "a name with a digit": [marker("a1"), close("a1")],
    "a marker after code": [`          echo x ${marker("a").trim()}`],
    "a marker with trailing text": [`${marker("a")} x`, close("a")],
    "a region opened inside another": [marker("a"), marker("b"), close("b"), close("a")],
    "a closing marker with no opening one": [close("a")],
    "an opening marker with no closing one": [marker("a")],
    "a closing marker of another name": [marker("a"), close("b")],
    "a name used twice": [marker("a"), close("a"), marker("a"), close("a")],
  };
  for (const [name, lines] of Object.entries(BROKEN)) {
    it(`refuses ${name}`, () => {
      refusedWith("region-markers", () => regionsOf("f.yml", `jobs:\n${lines.join("\n")}\n`));
    });
  }
  it("refuses a CR or a byte-order mark anywhere in a file that holds a marker", () => {
    const ok = `${marker("a")}\n${close("a")}\n`;
    refusedWith("region-markers", () => regionsOf("f.yml", `x: 1\r\n${ok}`));
    refusedWith("region-markers", () => regionsOf("f.yml", `\uFEFF${ok}`));
    assert.deepEqual(regionsOf("f.yml", "x: 1\r\n"), []);
  });
});
