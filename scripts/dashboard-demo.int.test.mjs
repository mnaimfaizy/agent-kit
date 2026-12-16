// The dashboard demo's entry point (`npm run demo:dashboards`): it builds both demos into one
// folder, and the index links every scenario page each builder wrote, with what it shows.
// Each half's own coverage is checked in dashboard-demo-factory.int.test.mjs and
// dashboard-demo-orchestrate.int.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { OWNED, buildDemo } from "./dashboard-demo.mjs";

test("the index links every scenario page of both dashboards, and each page exists", async () => {
  const out = mkdtempSync(join(tmpdir(), "dashboard-demo-"));
  try {
    const index = await buildDemo(out);
    const html = readFileSync(index, "utf8");
    assert.match(html, /Factory dashboard/);
    assert.match(html, /Orchestrate/);
    const links = [...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(
      links.some((l) => l.startsWith("factory/")),
      "a Factory scenario is linked",
    );
    assert.ok(
      links.some((l) => l.startsWith("orchestrate/")),
      "an Orchestrate scenario is linked",
    );
    for (const link of links) assert.ok(existsSync(join(out, link)), `${link} exists`);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("two builds give the same index, byte for byte", async () => {
  const a = mkdtempSync(join(tmpdir(), "dashboard-demo-a-"));
  const b = mkdtempSync(join(tmpdir(), "dashboard-demo-b-"));
  try {
    const ia = readFileSync(await buildDemo(a), "utf8");
    const ib = readFileSync(await buildDemo(b), "utf8");
    assert.equal(ia, ib);
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test("--out replaces only the demo's own entries and leaves the rest of the folder alone", async () => {
  const out = mkdtempSync(join(tmpdir(), "dashboard-demo-keep-"));
  try {
    writeFileSync(join(out, "notes.md"), "mine");
    mkdirSync(join(out, "work"));
    writeFileSync(join(out, "work", "draft.txt"), "mine too");
    mkdirSync(join(out, "factory"));
    writeFileSync(join(out, "factory", "stale.html"), "old demo page");
    await buildDemo(out);
    assert.equal(readFileSync(join(out, "notes.md"), "utf8"), "mine");
    assert.equal(readFileSync(join(out, "work", "draft.txt"), "utf8"), "mine too");
    assert.ok(!existsSync(join(out, "factory", "stale.html")), "an old demo page is replaced");
    for (const entry of OWNED) assert.ok(existsSync(join(out, entry)), entry);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
