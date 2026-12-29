// The archive reader and comparison of row 15, on crafted archives npm pack
// cannot produce, and the text readers of the inventory.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { gzipSync } from "node:zlib";

import { serialise as payloadSerialise } from "../cli/src/security/audit-payload.mjs";
import {
  Refusal,
  compareArchive,
  manifestProblem,
  nodeUse,
  readArchive,
  serialise,
} from "./candidate-manifest.mjs";
import { sampleManifest } from "./candidate-manifest-fixtures.mjs";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function header({ name, size = 0, mode = 0o644, type = "0", prefix = "", ustar = true, sum }) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100, "utf8");
  h.write(`${mode.toString(8).padStart(7, "0")}\0`, 100, "latin1");
  h.write("0000000\0", 108, "latin1");
  h.write("0000000\0", 116, "latin1");
  h.write(`${size.toString(8).padStart(11, "0")}\0`, 124, "latin1");
  h.write("00000000000\0", 136, "latin1");
  h.write(type, 156, "latin1");
  if (ustar) {
    h.write("ustar\0", 257, "latin1");
    h.write("00", 263, "latin1");
    h.write(prefix, 345, 155, "utf8");
  }
  h.fill(0x20, 148, 156);
  const total = h.reduce((a, b) => a + b, 0);
  h.write(`${(sum ?? total).toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  return h;
}

function resum(h) {
  h.fill(0x20, 148, 156);
  h.write(
    `${h
      .reduce((a, b) => a + b, 0)
      .toString(8)
      .padStart(6, "0")}\0 `,
    148,
    "latin1",
  );
  return h;
}

function entry(name, data = "", options = {}) {
  const bytes = Buffer.from(data);
  const padded = Buffer.alloc(Math.ceil(bytes.length / 512) * 512);
  bytes.copy(padded);
  return Buffer.concat([header({ name, size: bytes.length, ...options }), padded]);
}

const pax = (records, options = {}) => {
  const body = Object.entries(records)
    .map(([k, v]) => {
      const text = ` ${k}=${v}\n`;
      let length = text.length + 1;
      while (`${length}${text}`.length !== length) length++;
      return `${length}${text}`;
    })
    .join("");
  return entry("PaxHeader", body, { type: "x", ...options });
};

const END = Buffer.alloc(1024);
const archive = (...parts) => gzipSync(Buffer.concat([...parts, END]));

const FILES = {
  "package/package.json": ["{}\n", "0644"],
  "package/bin/x.mjs": ["#!/usr/bin/env node\n", "0644"],
  "package/tool.sh": ["#!/bin/sh\n", "0755"],
};
const EXPECTED = Object.entries(FILES).map(([path, [data, mode]]) => ({
  path,
  type: "file",
  mode,
  sha256: sha(Buffer.from(data)),
  size: Buffer.byteLength(data),
}));
const BIN = [{ path: "package/bin/x.mjs", transformation: "bin-may-be-executable" }];

const good = (overrides = {}) =>
  Object.entries(FILES).map(([path, [data, mode]]) => {
    const own = overrides[path] ?? {};
    return entry(own.name ?? path, own.data ?? data, {
      mode: own.mode ?? parseInt(mode, 8),
      ...own.options,
    });
  });

const differs = (bytes, transformations = BIN) =>
  assert.throws(
    () => compareArchive(bytes, EXPECTED, transformations),
    (e) => e instanceof Refusal && e.reason === "archive-content-differs",
  );

test("an archive that holds exactly the expected files passes, with no mode change", () => {
  assert.deepEqual(compareArchive(archive(...good()), EXPECTED, BIN), []);
});

test("a bin may gain all three execute bits, and the new mode is reported", () => {
  const bytes = archive(...good({ "package/bin/x.mjs": { mode: 0o755 } }));
  assert.deepEqual(compareArchive(bytes, EXPECTED, BIN), [
    { path: "package/bin/x.mjs", mode: "0755" },
  ]);
});

test("any other mode difference refuses", () => {
  differs(archive(...good({ "package/bin/x.mjs": { mode: 0o744 } })));
  differs(archive(...good({ "package/bin/x.mjs": { mode: 0o755 } })), []);
  differs(archive(...good({ "package/package.json": { mode: 0o755 } })));
  differs(archive(...good({ "package/package.json": { mode: 0o600 } })));
  differs(archive(...good({ "package/tool.sh": { mode: 0o644 } })));
  differs(archive(...good({ "package/tool.sh": { mode: 0o4755 } })));
});

test("a file added, left out or rewritten refuses", () => {
  differs(archive(...good(), entry("package/extra.txt", "x")));
  differs(archive(...good().slice(1)));
  differs(archive(...good({ "package/package.json": { data: "[]\n" } })));
  differs(archive(...good({ "package/package.json": { data: "{ }\n" } })));
});

test("a folder entry passes only where it holds an expected file", () => {
  const dir = (name) => entry(name, "", { type: "5", mode: 0o755 });
  assert.deepEqual(
    compareArchive(archive(dir("package/"), dir("package/bin/"), ...good()), EXPECTED, BIN),
    [],
  );
  differs(archive(dir("package/other/"), ...good()));
  differs(archive(dir("package/bin/x.mjs/"), ...good()));
});

test("an entry that is neither a regular file nor a folder refuses", () => {
  for (const type of ["1", "2", "3", "4", "6", "7", "g", "K", "S"]) {
    differs(archive(...good(), entry("package/link", "", { type })));
  }
});

test("a link or hard link at an expected path refuses, even with the expected bytes", () => {
  for (const type of ["1", "2"]) {
    differs(archive(...good({ "package/package.json": { options: { type } } })));
  }
});

test("a path outside package/, with .., or repeated refuses", () => {
  for (const name of [
    "other/x",
    "package/../x",
    "/package/x",
    "./package/x",
    "package//x",
    "package/./x",
    "package",
  ]) {
    differs(archive(...good(), entry(name, "x")));
  }
  differs(archive(...good(), ...good().slice(0, 1)));
  differs(
    archive(...good(), pax({ path: "package/package.json" }), entry("package/unique", "{}\n")),
  );
});

test("pax and long-name headers belong to the entry that follows", () => {
  const long = `package/${"d".repeat(120)}/f.txt`;
  const expected = [
    ...EXPECTED,
    { path: long, type: "file", mode: "0644", sha256: sha(Buffer.from("x")), size: 1 },
  ];
  const viaPax = archive(...good(), pax({ path: long, mtime: "1" }), entry("short", "x"));
  assert.deepEqual(compareArchive(viaPax, expected, BIN), []);
  const viaLong = archive(
    ...good(),
    entry("././@LongLink", `${long}\0`, { type: "L" }),
    entry("short", "x"),
  );
  assert.deepEqual(compareArchive(viaLong, expected, BIN), []);
  const viaPrefix = archive(
    ...good(),
    entry("f.txt", "x", { prefix: long.slice(0, -"/f.txt".length) }),
  );
  assert.deepEqual(compareArchive(viaPrefix, expected, BIN), []);
  assert.equal(readArchive(viaPax).length, 4);
  const sized = archive(
    ...good(),
    pax({ path: long, size: "1" }),
    header({ name: "short", size: 0 }),
    Buffer.from("x".padEnd(512, "\0")),
  );
  assert.deepEqual(compareArchive(sized, expected, BIN), []);
});

test("a malformed or truncated archive refuses", () => {
  const tar = Buffer.concat([...good(), END]);
  differs(Buffer.from("not gzip"));
  differs(gzipSync(tar.subarray(0, 700)));
  differs(gzipSync(tar.subarray(0, tar.length - 1024 - 100)));
  differs(gzipSync(Buffer.concat(good())));
  differs(archive(entry("package/package.json", "{}\n", { sum: 1 }), ...good().slice(1)));
  differs(archive(...good(), pax({ path: "package/x" })));
  differs(archive(...good(), entry("@LongLink", "package/x\0", { type: "L" })));
  differs(
    archive(...good(), pax({ path: "package/a" }), pax({ path: "package/b" }), entry("x", "x")),
  );
  differs(archive(...good(), entry("PaxHeader", "5 a=b\n", { type: "x" }), entry("x", "x")));
  differs(archive(...good(), pax({ size: "12x" }), entry("x", "x")));
  differs(archive(...good(), pax({ size: "99999" }), entry("x", "x")));
  const base256 = header({ name: "package/x", size: 0 });
  base256[124] = 0x80;
  differs(archive(...good(), resum(base256)));
  const latin = header({ name: "package/x", size: 0 });
  latin[9] = 0xff;
  differs(archive(...good(), resum(latin)));
  differs(Buffer.alloc(64 * 1024 * 1024 + 1));
});

test("a layout npm's tar reader reads otherwise refuses", () => {
  const hidden = entry("package/hidden.js", "x");
  differs(gzipSync(Buffer.concat([...good(), Buffer.alloc(512), hidden, END])));
  differs(gzipSync(Buffer.concat([...good(), Buffer.alloc(512)])));
  differs(gzipSync(Buffer.concat([...good(), END, Buffer.from("x")])));
  for (const magic of ["ustar  \0", "ustar\x0001", "\0\0\0\0\0\0\0\0"]) {
    const h = header({ name: "package.json", prefix: "package", size: 3 });
    h.write(magic, 257, "latin1");
    const data = Buffer.from("{}\n".padEnd(512, "\0"));
    differs(archive(resum(h), data, ...good().slice(1)));
  }
  const raw = (body) => entry("PaxHeader", body, { type: "x" });
  const record = (prefix, rest) => {
    let length = 1;
    while (Buffer.byteLength(`${prefix(length)} ${rest}`) !== length) length++;
    return `${prefix(length)} ${rest}`;
  };
  for (const prefix of [(n) => `+${n}`, (n) => `0${n}`, (n) => `0x${n.toString(16)}`]) {
    const pax = raw(record(prefix, "path=package/package.json\n"));
    differs(archive(pax, entry("package/evil.js", "{}\n"), ...good().slice(1)));
  }
  const split = raw(record(String, "path=package/a\npath=package/package.json\n"));
  assert.throws(
    () => readArchive(archive(split, entry("package/evil.js", "{}\n"))),
    (e) => e instanceof Refusal && e.detail === "pax header",
  );
});

test("a decompression bomb stops at the size bound", () => {
  const member = gzipSync(Buffer.alloc(16 * 1024 * 1024));
  assert.deepEqual(readArchive(member), []);
  assert.throws(
    () => readArchive(Buffer.concat(Array(17).fill(member))),
    (e) => e instanceof Refusal && e.reason === "archive-content-differs" && e.detail === "archive",
  );
});

test("nodeUse reads each job's Node as written, and runner-default where node runs first", () => {
  const text = `name: x
jobs:
  a:
    steps:
      - run: node a.mjs
  b:
    steps:
      - run: |
          x=$(node -p 1)
      - uses: actions/setup-node@v4
        with:
          node-version: "22" # pinned
  c:
    steps:
      - run: |
          true && node x
  d:
    steps:
      - run: false || node x
  e:
    steps:
      - run: echo; node x
  f:
    steps:
      - run: echo x | node
  g:
    steps:
      - run: nodejs x
      - run: echo node x
      # - run: node x
      - name: node-version
        uses: "actions/setup-node@v4"
        with:
          node-version-file: .nvmrc
      - run: node after.mjs
  h:
    steps:
      - run: |
          if ! node --check x; then exit 1; fi
on:
  push:
    node: x
`;
  assert.deepEqual(nodeUse(text), [
    { job: "a", node: ["runner-default"] },
    { job: "b", node: ["runner-default", '"22"'] },
    { job: "c", node: ["runner-default"] },
    { job: "d", node: ["runner-default"] },
    { job: "e", node: ["runner-default"] },
    { job: "f", node: ["runner-default"] },
    { job: "g", node: [".nvmrc"] },
    { job: "h", node: ["runner-default"] },
  ]);
});

test("serialise gives the bytes of the audit payload's serialise", () => {
  const value = { b: [1, "é", { z: null, a: true }], a: "x", é: 1, "\u{1F600}": 2, "\uFFFF": 3 };
  assert.ok(serialise(value).equals(payloadSerialise(value)));
});

test("manifestProblem names where a manifest breaks its schema", () => {
  assert.equal(manifestProblem(sampleManifest()), null);
  const broken = (change) => {
    const m = sampleManifest();
    change(m);
    return manifestProblem(m);
  };
  assert.equal(
    broken((m) => (m.version = 2)),
    "manifest.version",
  );
  assert.equal(
    broken((m) => (m.approval = {})),
    "manifest.approval",
  );
  assert.equal(
    broken((m) => (m.subject.cli.extra = 1)),
    "manifest.subject.cli.extra",
  );
  assert.equal(
    broken((m) => (m.build.archive.size = 0.5)),
    "manifest.build.archive.size",
  );
  assert.equal(
    broken((m) => (m.subject.cli.files[0].size = -1)),
    "manifest.subject.cli.files[0].size",
  );
  assert.equal(
    broken((m) => delete m.subject.images),
    "manifest.subject.images",
  );
});

test("a name that starts with U+FEFF is not the expected one", () => {
  const name = "package/package.json";
  const [data] = FILES[name];
  const rest = good().slice(1);
  differs(archive(entry(`\uFEFF${name}`, data), ...rest));
  differs(archive(entry("\uFEFFpackage.json", data, { prefix: "package" }), ...rest));
  differs(
    archive(entry("././@LongLink", `\uFEFF${name}\0`, { type: "L" }), entry("x", data), ...rest),
  );
});
