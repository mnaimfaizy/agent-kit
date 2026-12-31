// The two lines that call a workflow: the Caller's own, which may move its tag
// alone, and the confidential audit's, whose version the set must have.

import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";

import {
  AUDIT,
  BASE,
  CALLER,
  CHECK,
  GONE,
  KIT,
  NONE,
  OWN,
  SKIP,
  TAKEN_IN,
  V1,
  V2,
  auditText,
  callerText,
  commit,
  each,
  makeWorld,
  passesAs,
  propose,
  refusedAs,
  under,
} from "./release-approval-compare-fixtures.mjs";

const world = SKIP ? null : makeWorld();
const test = (name, use) => nodeTest(name, { skip: SKIP }, use);
const set = (files) => under(TAKEN_IN, files);
const line = (version) => ({ [AUDIT]: auditText(`v${version}`) });
const TAG = `v${V1}`;
const NAME = "security-confidential-reusable.yml";
const CALL = `    uses: ${KIT}/.github/workflows/${NAME}@${TAG}`;

/** Texts that name the workflow otherwise than in one line of the one form. */
const near = (text, name, tag) => {
  const swap = (from, to) => {
    assert.ok(text.includes(from), from);
    return text.replace(from, to);
  };
  const call = `uses: ${KIT}/.github/workflows/${name}@${tag}`;
  return [
    ...[
      "main",
      "v",
      "v7",
      "v7.1",
      "7.1.0",
      `${tag}+x`,
      `${tag}-x`,
      "a".repeat(40),
      "",
      `V${tag.slice(1)}`,
    ].map((ref) => swap(`@${tag}`, `@${ref}`)),
    swap(call, `${call} # ${tag}`),
    swap(call, `${call} `),
    swap(call, `${call}\r`),
    swap(call, `${call}\0`),
    swap(call, `uses: "${KIT}/.github/workflows/${name}@${tag}"`),
    swap(call, `uses:  ${KIT}/.github/workflows/${name}@${tag}`),
    swap(call, `"uses": ${KIT}/.github/workflows/${name}@${tag}`),
    swap(`    ${call}`, `\t${call}`),
    swap(`    ${call}`, call),
    swap(`    ${call}`, `  - ${call}`),
    swap(KIT, "Mnaimfaizy/agent-kit"),
    swap(KIT, "someone/agent-kit"),
    swap(KIT, `${KIT}x`),
    swap(`${KIT}/.github`, "./.github"),
    swap(".github/workflows", "xgithub/workflows"),
    swap(name, name.replace(".yml", "xyml")) + `# x\n      ${name}\n`,
    swap(name, name.toUpperCase()),
    `${text}    ${call}\n`,
    `${text}    name: ${name.toUpperCase()}\n`,
    `${text}# made up\r    ${call}\n`,
    `${text}# ${name}\r\r\n`,
    `${text}\t# ${name}\n`,
    text.replaceAll("\n", "\r"),
  ];
};

test("every other form of the confidential line is refused pin", async () => {
  const start = { ...BASE, ...line(V1) };
  await each(near(auditText(TAG), NAME, TAG), (text) =>
    refusedAs(world, "pin", propose(world, start, { ...BASE, [AUDIT]: text })),
  );
  // Also where the file is as before and only the set changes.
  const held = { ...BASE, [AUDIT]: auditText("main") };
  await refusedAs(world, "pin", propose(world, held, { ...held, ...set(world.approved) }));
});

test("a call that a comment hides behind a lone carriage return is refused pin", async () => {
  const hidden = `on: x\n# made up\r${CALL}\n`;
  const how = propose(world, BASE, { ...BASE, [AUDIT]: hidden, ...set(world.approved) });
  await refusedAs(world, "pin", how);
  await refusedAs(
    world,
    "pin",
    propose(world, { ...BASE, ...line(V1) }, { ...BASE, [AUDIT]: hidden }),
  );
});

for (const [name, sign] of Object.entries({
  "U+0085": "\u0085",
  "U+2028": "\u2028",
  "U+2029": "\u2029",
})) {
  test(`a comment that names the workflow and holds ${name} is refused`, async () => {
    const texts = (call, file) => [
      `# made up${sign}${call}\n`,
      `# ${file} made up${sign}x: y\n`,
      `# ${file.toUpperCase()}${sign}\n`,
    ];
    for (const text of texts(CALL, NAME)) {
      const after = { ...BASE, [AUDIT]: `on: x\n${text}`, ...set(world.approved) };
      await refusedAs(world, "pin", propose(world, BASE, after));
      const beside = { ...BASE, [AUDIT]: `${auditText(TAG)}${text}` };
      await refusedAs(world, "pin", propose(world, BASE, beside));
    }
    const moved = callerText("v8.0.0");
    const file = "release-approval-check-reusable.yml";
    for (const text of texts(`    uses: ${KIT}/.github/workflows/${file}@v8.0.0`, file)) {
      const after = { ...BASE, [CALLER]: `${moved}${text}` };
      const before = { ...BASE, [CALLER]: `${callerText(CHECK)}${text}` };
      await refusedAs(world, "caller", propose(world, before, after));
    }
    // One that names no workflow is any other comment.
    const other = {
      ...BASE,
      [AUDIT]: `# made up${sign}x\n${auditText(TAG)}`,
      ...set(world.approved),
    };
    await passesAs(world, ["compared"], propose(world, BASE, other));
  });
}

test("a comment line may name the workflow, and is no call", async () => {
  const comments = [`# ${NAME}`, `   # ${CALL}`, `# é ${NAME.toUpperCase()}\r`, `#${NAME}`].join(
    "\n",
  );
  const held = set(world.approved);
  const both = { ...BASE, [AUDIT]: `${comments}\n${auditText(TAG)}`, ...held };
  await passesAs(world, ["compared"], propose(world, BASE, both));
  // A byte that is no UTF-8 is text too, whatever the runner's own locale is.
  const latin = Buffer.concat([
    Buffer.from("on: x\n# "),
    Buffer.from([0xff]),
    Buffer.from(` ${NAME}\n`),
  ]);
  await passesAs(world, ["no-line", "compared"], {
    ...propose(world, BASE, { ...BASE, [AUDIT]: latin, ...held }),
    env: { LC_ALL: "C.UTF-8", LANG: "C.UTF-8" },
  });
  const alone = { ...BASE, [AUDIT]: `on: x\n${comments}`, ...held };
  await passesAs(world, ["no-line", "compared"], propose(world, BASE, alone));
  const last = { ...BASE, [AUDIT]: `on: x\n${CALL}`, ...held };
  await passesAs(world, ["compared"], propose(world, BASE, last));
});

test("a file that is no text to read is refused pin, and is not read", async () => {
  const large = Buffer.concat([Buffer.from("# x\n"), Buffer.alloc(1024 * 1024 - 3, " ")]);
  const files = [
    { [AUDIT]: { link: "other.yml" } },
    { [AUDIT]: { submodule: world.main } },
    { [AUDIT]: large },
    { [`${AUDIT}/x`]: "x" },
  ];
  for (const file of files) {
    for (const start of [BASE, { ...BASE, ...line(V1) }]) {
      const run = await refusedAs(world, "pin", propose(world, start, { ...BASE, ...file }));
      assert.ok(run.calls.every((call) => !call.includes("/git/blobs/")));
    }
    const held = { ...BASE, ...file };
    await refusedAs(world, "pin", propose(world, held, { ...held, ...set(world.approved) }));
  }
});

test("a link in place of a folder above the line is refused, and is not no line", async () => {
  const held = { "app.txt": "x", ".github/workflows": { link: "../ci" } };
  // The Caller lies in the same folder, so only one that stood there already gets this far.
  await refusedAs(world, "pin", propose(world, held, { ...held, ...set(world.approved) }));
  await refusedAs(world, "caller", propose(world, { ...BASE, ...line(V1) }, held));
});

test("a line that comes or moves is judged with the set there, also an unchanged one", async () => {
  const forged = world.set(V1, { identity: (value) => (value.archive.sha256 = "f".repeat(64)) });
  const old = {
    added: {},
    moved: line(V2),
    repaired: { [AUDIT]: auditText("main") },
    linked: { [AUDIT]: { link: "other.yml" } },
    large: { [AUDIT]: `${auditText(TAG)}#${" ".repeat(1024 * 1024)}` },
    twice: { [AUDIT]: `${auditText(TAG)}${CALL}\n` },
  };
  const moves = [];
  for (const before of Object.values(old)) {
    for (const [version, files, word] of [
      [V1, world.approved, null],
      [V1, forged, "differs"],
      [GONE, world.set(GONE), "withdrawn"],
      [GONE, world.withdrawn, "withdrawn"],
      [NONE, world.set(NONE), "unpublished"],
    ]) {
      const held = set(files);
      moves.push([
        word,
        propose(world, { ...BASE, ...before, ...held }, { ...BASE, ...line(version), ...held }),
      ]);
    }
    moves.push(["no-set", propose(world, { ...BASE, ...before }, { ...BASE, ...line(V1) })]);
  }
  await each(moves, async ([word, how]) => {
    if (word === null) await passesAs(world, ["compared"], how);
    else if (word === "no-set") await passesAs(world, [word], how);
    else await refusedAs(world, word, how);
  });
});

test("the Caller may change in nothing but its tag", async () => {
  const text = callerText(CHECK);
  const name = "release-approval-check-reusable.yml";
  const moved = callerText("v8.0.0");
  const after = [
    null,
    { link: "elsewhere.yml" },
    { submodule: world.main },
    { mode: "100755", bytes: text },
    { mode: "100755", bytes: moved },
    `${text}\n`,
    `${moved}\n`,
    moved.replace("on: x", "on: y"),
    text.replace("with: {}", "if: false"),
    moved.replace("with: {}", "if: false"),
    moved.replace("    uses", "      uses"),
    Buffer.concat([Buffer.from(moved), Buffer.alloc(64 * 1024, " ")]),
    "on: x\n",
    ...near(text, name, CHECK),
  ];
  await each(after, (value) =>
    refusedAs(world, "caller", propose(world, BASE, { ...BASE, [CALLER]: value })),
  );
  // A longer tag alone can take it over the limit, on either side.
  const full = (ref, size) => `${callerText(ref)}#`.padEnd(size, " ");
  const short = { ...BASE, [CALLER]: full("v7.0.0", 64 * 1024) };
  const long = { ...BASE, [CALLER]: full("v10.0.0", 64 * 1024 + 1) };
  await refusedAs(world, "caller", propose(world, short, long));
  await refusedAs(world, "caller", propose(world, long, short));
  // Renamed, a folder above that is a link, and one that comes from a pull request.
  const renamed = { ...BASE, [CALLER]: null, ".github/workflows/other.yml": text };
  await refusedAs(world, "caller", propose(world, BASE, renamed));
  await refusedAs(world, "caller", propose(world, BASE, { ".github": { link: "x" } }));
  await refusedAs(world, "caller", propose(world, { "app.txt": "x" }, BASE));
  for (const bad of [{ link: "x" }, "on: x\n", callerText("main"), callerText("v")]) {
    await refusedAs(world, "caller", propose(world, { ...BASE, [CALLER]: bad }, BASE));
  }
});

test("a Caller that the event does not name is no Caller", async () => {
  const other = { ...BASE, ".github/workflows/other.yml": callerText("main") };
  await passesAs(world, ["same"], propose(world, BASE, other));
});

test("any other event is refused, before anything is read", async () => {
  const how = propose(world, BASE, BASE);
  const event = (base, head = how.head, branch = "main") => ({
    github: {
      event: {
        pull_request: { head: { sha: head }, base: { ref: base } },
        repository: { default_branch: branch },
      },
    },
  });
  const ref = (value) => ({ env: { GITHUB_WORKFLOW_REF: value } });
  for (const change of [
    ...["pull_request", "push", "workflow_dispatch", "merge_group", ""].map((name) => ({
      env: { GITHUB_EVENT_NAME: name },
    })),
    event("release"),
    event("main", how.head.slice(0, 39)),
    event("main", `${how.head}0`),
    event("main", "main"),
    event("main", ""),
    event("", how.head, ""),
    { ...event("", how.head, ""), ...ref(`${OWN}/${CALLER}@refs/heads/`) },
    { env: { GITHUB_SHA: "main" } },
    { env: { GITHUB_SHA: how.head.toUpperCase() } },
    ref(`${OWN}/${CALLER}@refs/heads/release`),
    ref(`${OWN}/${CALLER}@refs/tags/main`),
    ref(`${OWN}/${CALLER}`),
    ref(`other/repository/${CALLER}@refs/heads/main`),
    ref(`${CALLER}@refs/heads/main`),
    ref(`${OWN}/.github/workflows/deep/x.yml@refs/heads/main`),
    ref(`${OWN}/.github/workflows/@refs/heads/main`),
    ref(`${OWN}/.github/workflows/x.sh@refs/heads/main`),
    ref(`${OWN}/elsewhere/x.yml@refs/heads/main`),
    ref(""),
  ]) {
    const run = await refusedAs(world, "event", { ...how, ...change });
    assert.deepEqual(run.calls, []);
  }
});

test("another default branch is read as such, with signs of a pattern in its name", async () => {
  const how = propose(world, BASE, { ...BASE, "other.txt": "x" });
  for (const branch of ["trunk", "release/7", "a@b", "x*"]) {
    await passesAs(world, ["same"], {
      ...how,
      env: { GITHUB_WORKFLOW_REF: `${OWN}/${CALLER}@refs/heads/${branch}` },
      github: {
        event: {
          pull_request: { head: { sha: how.head }, base: { ref: branch } },
          repository: { default_branch: branch },
        },
      },
    });
  }
});

test("a result does not depend on when the default branch moved on", async () => {
  const base = commit(world, "own", BASE);
  const tip = commit(world, "own", { ...BASE, ...line(V2) }, [base]);
  const head = commit(world, "own", { ...BASE, ...line(V1), ...set(world.approved) }, [base]);
  const run = await passesAs(world, ["compared"], { base, tip, head });
  assert.ok(run.calls[0].endsWith(`/compare/${tip}...${head}?per_page=1&page=2`));
});
