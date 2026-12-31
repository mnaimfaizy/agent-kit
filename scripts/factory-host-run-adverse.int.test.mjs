// The host reader, adverse evidence: a record of another run, a sandbox that
// may be left, a receipt that is not safe, is another run's or says nothing
// good, each wrong alone; the first row in order gives the reason. Integration:
// it writes made-up hosts to the temporary folder.

import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { readHostRun } from "../cli/src/factory/security/host-run.mjs";
import { NEW_HEAD, OTHER_HEAD, OTHER_ID, OTHER_NONCE } from "./execution-authority-fixtures.mjs";
import {
  assertHeld,
  DESTINATION,
  ISSUE,
  makeHost,
  ME,
  PUBLISHER,
  reading,
  receiptOf,
  SOURCE,
} from "./host-run-fixtures.mjs";

describe("a run that is not the one asked for", () => {
  const FOREIGN = {
    "another issue": { issue: ISSUE + 1 },
    "another source": { source: OTHER_ID },
    "another head": { head: NEW_HEAD },
    "another base": { base: OTHER_HEAD },
  };
  for (const [what, { head, base, ...input }] of Object.entries(FOREIGN)) {
    it(`${what} is foreign`, (t) => {
      const host = makeHost(t);
      const { revision } = host.input;
      const asked = { ...revision, ...(head && { head }), ...(base && { base }) };
      assertHeld(reading(host, { input: { ...input, revision: asked } }), "record-foreign");
    });
  }

  it("a record under another Claim's name is no record of it", (t) => {
    const host = makeHost(t);
    renameSync(
      host.at("state", "confidential", host.input.claim.claim),
      host.at("state", "confidential", OTHER_NONCE),
    );
    const claim = { ...host.input.claim, claim: OTHER_NONCE };
    assertHeld(reading(host, { input: { claim } }), "record-missing");
  });

  it("a record that is cancelled and has a clean word is none", (t) => {
    const record = { state: "cancelled", word: "clean", cancelled: true };
    assertHeld(reading(makeHost(t, { record })), "record-missing");
  });

  it("a record of another account is none", (t) => {
    assertHeld(reading(makeHost(t), { uid: ME + 1 }), "record-missing");
  });
});

describe("a sandbox that may be left", () => {
  const LEFT = {
    "the teardown is not confirmed": { teardown: "unconfirmed" },
    "nobody asked": { teardown: undefined },
    "plaintext is left": { plaintext_gone: false },
    "the run has no end": {
      ended_at: undefined,
      state: undefined,
      word: undefined,
      plaintext_gone: undefined,
      handed_over: undefined,
    },
  };
  for (const [what, record] of Object.entries(LEFT)) {
    it(what, (t) => assertHeld(reading(makeHost(t, { record })), "teardown"));
  }
});

describe("a receipt that is not safe", () => {
  const link = (h) => {
    renameSync(h.receiptPath, h.at("elsewhere"));
    symlinkSync(h.at("elsewhere"), h.receiptPath);
  };
  /** Each is wrong in one point alone. */
  const UNSAFE = {
    "of the engine's account": (h) => ({ [h.receiptPath]: { uid: ME } }),
    "with another mode": (h) => chmodSync(h.receiptPath, 0o644),
    "that is a link": link,
    "that is a link to nothing": (h) => {
      rmSync(h.receiptPath);
      symlinkSync("nothing", h.receiptPath);
    },
    "that is a folder": (h) => {
      rmSync(h.receiptPath);
      mkdirSync(h.receiptPath);
      return { [h.receiptPath]: { mode: 0o40640 } };
    },
    "that is no JSON": (h) => h.receipt("{"),
    "that is too large": (h) => appendFileSync(h.receiptPath, " ".repeat(64 * 1024)),
    "with one field more": (h) => h.receipt(receiptOf({}, { more: 1 })),
    "with a time that is none": (h) => h.receipt(receiptOf({}, { confirmed: 1.5 })),
    "in a folder of the engine's account": (h) => ({ [h.at("receipts")]: { uid: ME } }),
    "in a folder of another mode": (h) => chmodSync(h.at("receipts"), 0o2755),
    "in a folder of another group": (h) => ({
      [h.at("receipts")]: { gid: h.input.host.group + 1 },
    }),
    "in a folder that is a link": (h) => {
      renameSync(h.at("receipts"), h.at("elsewhere"));
      symlinkSync(h.at("elsewhere"), h.at("receipts"));
    },
    "in a folder that cannot be looked into": (h) => {
      chmodSync(h.at("receipts"), 0o600);
      return { [h.at("receipts")]: { mode: 0o42750 } };
    },
  };
  for (const [what, change] of Object.entries(UNSAFE)) {
    it(what, (t) => {
      const host = makeHost(t);
      const look = change(host) ?? {};
      assertHeld(reading(host, { look }), "receipt-unsafe");
    });
  }

  it("a folder that breaks the table is not safe without a receipt either", (t) => {
    const host = makeHost(t);
    rmSync(host.receiptPath);
    chmodSync(host.at("receipts"), 0o2755);
    assertHeld(reading(host), "receipt-unsafe");
  });
});

describe("a receipt that says nothing for this run", () => {
  const FOREIGN = {
    "of another Claim": receiptOf({ execution: `orchestrate:${SOURCE}:${OTHER_NONCE}` }),
    "of another head": receiptOf({ head: NEW_HEAD }),
    "of another base": receiptOf({ base: OTHER_HEAD }),
    "of another source": receiptOf({ source: OTHER_ID }),
    "for another destination": receiptOf({}, { destination: OTHER_ID }),
    "with another delivery": receiptOf({}, { delivery: "0".repeat(64) }),
  };
  for (const [what, receipt] of Object.entries(FOREIGN)) {
    it(`${what} is given back as it is, with \`no-pass\``, (t) => {
      const host = makeHost(t);
      host.receipt(receipt);
      const answer = reading(host);
      assert.deepEqual(answer.receipt, receipt);
      assert.deepEqual([answer.state, answer.result], ["found", "no-pass"]);
      assert.equal(answer.item.completed, true);
    });
  }

  it("the destination is the record's own", (t) => {
    const host = makeHost(t, { record: { destination: OTHER_ID } });
    assert.equal(reading(host).result, "no-pass");
    host.receipt(receiptOf({}, { destination: OTHER_ID }));
    assert.equal(reading(host).result, "pass");
    assert.notEqual(DESTINATION, OTHER_ID);
  });
});

describe("a delivered run with the word held", () => {
  it("is completed, and gives `held`", (t) => {
    const { item, result } = reading(makeHost(t, { word: "held" }));
    assert.deepEqual([item.completed, result], [true, "held"]);
  });

  it("gives `no-pass` without its receipt", (t) => {
    const host = makeHost(t, { word: "held" });
    rmSync(host.receiptPath);
    assert.equal(reading(host).result, "no-pass");
  });

  it("gives `no-pass` with a receipt for another destination", (t) => {
    const host = makeHost(t, { word: "held" });
    host.receipt(receiptOf({}, { destination: OTHER_ID }));
    assert.equal(reading(host).result, "no-pass");
  });
});

describe("a delivered run with a word that is neither clean nor held", () => {
  for (const word of ["incomplete"]) {
    it(`with the word ${word} is completed, and gives \`no-pass\``, (t) => {
      const { item, result, receipt } = reading(makeHost(t, { word }));
      assert.deepEqual([item.completed, result], [true, "no-pass"]);
      assert.deepEqual(receipt, receiptOf());
    });
  }

  const NOT_COMPLETED = {
    "that left no hand-over file": { left: (at) => rmSync(join(at, "handover.json")) },
    "that left a malformed one": { left: (at) => writeFileSync(join(at, "handover.json"), "{}") },
    "whose ciphertext does not fit it": {
      left: (at) => appendFileSync(join(at, "transfer.age"), "x"),
    },
    "that was cancelled": { record: { state: "cancelled", word: undefined, cancelled: true } },
  };
  for (const [what, given] of Object.entries(NOT_COMPLETED)) {
    it(`${what} is not completed, and gives \`no-pass\``, (t) => {
      const { item, result } = reading(makeHost(t, given));
      assert.deepEqual([item.completed, result], [false, "no-pass"]);
    });
  }
});

it("two rows that fail give the earlier reason", (t) => {
  const breaks = [
    ["record-missing", (h) => h.record("{")],
    ["record-foreign", () => ({ input: { issue: ISSUE + 1 } })],
    ["teardown", null],
    ["receipt-unsafe", (h) => h.receipt("{")],
    ["implementation-unproven", (h) => h.note("{")],
  ];
  for (let first = 0; first < breaks.length; first += 1) {
    for (let second = first + 1; second < breaks.length; second += 1) {
      const both = [breaks[first], breaks[second]];
      const isLeft = both.some(([reason]) => reason === "teardown");
      const host = makeHost(t, { record: isLeft ? { teardown: "unconfirmed" } : {} });
      const input = Object.assign({}, ...both.map(([, change]) => change?.(host)?.input));
      assertHeld(reading(host, { input }), breaks[first][0]);
    }
  }
});

describe("an input out of its form", () => {
  const over = (part, change) => (input) => ({ ...input, [part]: { ...input[part], ...change } });
  const FORMS = {
    "no input": () => undefined,
    "one key more": (input) => ({ ...input, more: 1 }),
    "one key less": ({ stateDir: _, ...input }) => input,
    "the result of a package check": (input) => ({ ...input, checked: null }),
    "a Claim of the other engine": over("claim", { engine: "workflow" }),
    "a Claim of another Stage": over("claim", { stage: "review" }),
    "a Claim that is a path": over("claim", { claim: "../other" }),
    "an issue as text": (input) => ({ ...input, issue: String(ISSUE) }),
    "a source of 0": (input) => ({ ...input, source: 0 }),
    "a revision of a full audit": over("revision", { mode: "full" }),
    "a short head": over("revision", { head: "a1b2c3d" }),
    "a base that is none": over("revision", { base: null }),
    "one key more in the revision": over("revision", { more: 1 }),
    "a state folder that is not absolute": (input) => ({ ...input, stateDir: "state" }),
    "no host settings": (input) => ({ ...input, host: null }),
    "receipts that are not absolute": over("host", { receipts: "receipts" }),
    "no publisher": over("host", { publisher: 0 }),
    "no group": over("host", { group: undefined }),
  };
  for (const [what, change] of Object.entries(FORMS)) {
    it(`${what}: it throws before it reads anything`, (t) => {
      const host = makeHost(t);
      const looked = [];
      const look = (path, info) => looked.push(path) && { ...info, uid: PUBLISHER };
      assert.throws(() => readHostRun(change(host.input), { look }), {
        name: "TypeError",
        message: "readHostRun: the input is not in its form",
      });
      assert.deepEqual(looked, []);
    });
  }
});
