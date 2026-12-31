// The watch for a starter that is gone: nothing without the variable, one call
// once the parent is another process, and no timer that keeps a process alive.

import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { watchStarter } from "../cli/src/host-starter.mjs";

// The parent of this process, as the module reads it.
function asChildOf(pid, use) {
  const held = Object.getOwnPropertyDescriptor(process, "ppid");
  let parent = pid;
  Object.defineProperty(process, "ppid", { configurable: true, get: () => parent });
  mock.timers.enable({ apis: ["setInterval"] });
  try {
    use((next) => (parent = next));
  } finally {
    mock.timers.reset();
    Object.defineProperty(process, "ppid", held);
  }
}

const watch = (value) => {
  let calls = 0;
  const env = value === undefined ? {} : { AGENT_KIT_HOST_PACKAGE: value };
  const end = watchStarter(env, () => calls++);
  return { calls: () => calls, end };
};

test("without the variable it starts no timer and calls nothing", (t) => {
  const made = t.mock.method(globalThis, "setInterval");
  asChildOf(100, (now) => {
    const { calls, end } = watch(undefined);
    now(1);
    mock.timers.tick(60_000);
    end();
    assert.equal(calls(), 0);
  });
  assert.equal(made.mock.callCount(), 0);
});

test("a parent that changes is told once, within two seconds", () => {
  asChildOf(100, (now) => {
    const { calls } = watch("100");
    mock.timers.tick(10_000);
    assert.equal(calls(), 0);
    now(1);
    mock.timers.tick(1_999);
    assert.equal(calls(), 0);
    mock.timers.tick(1);
    assert.equal(calls(), 1);
    mock.timers.tick(60_000);
    assert.equal(calls(), 1);
  });
});

test("a value that is not the parent's id in its own form counts as different at once", () => {
  for (const value of ["101", "0100", " 100", "100 ", "1e2", "0x64", "+100", "", "yes"]) {
    asChildOf(100, () => {
      const { calls } = watch(value);
      assert.equal(calls(), 1, JSON.stringify(value));
      mock.timers.tick(60_000);
      assert.equal(calls(), 1);
    });
  }
});

test("its end stops the watch", () => {
  asChildOf(100, (now) => {
    const { calls, end } = watch("100");
    end();
    now(1);
    mock.timers.tick(60_000);
    assert.equal(calls(), 0);
  });
});

test("its timer keeps no process alive", () => {
  const timers = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
  const before = timers();
  const end = watchStarter({ AGENT_KIT_HOST_PACKAGE: String(process.ppid) }, () => {});
  assert.equal(timers(), before);
  end();
});
