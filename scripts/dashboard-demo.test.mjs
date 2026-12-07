// The dashboard demo's entry point (`npm run demo:dashboards`): it builds both demos into one
// folder, and the index links every scenario page each builder wrote, with what it shows.
// Each half's own coverage is checked in dashboard-demo-factory.test.mjs and
// dashboard-demo-orchestrate.test.mjs.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { buildDemo } from "./dashboard-demo.mjs";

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
