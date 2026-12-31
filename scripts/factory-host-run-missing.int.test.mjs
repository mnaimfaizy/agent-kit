// The host reader, missing evidence: no record, no package check and no receipt
// never read as a clear yes. Integration: it writes made-up hosts to the
// temporary folder.

import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { describe, it } from "node:test";

import { packageProof } from "../cli/src/factory/security/host-package-proof.mjs";
import {
  ARCHIVE,
  DESTINATION,
  makeHost,
  reading,
  assertHeld,
  receiptOf,
  SPOILS,
} from "./host-run-fixtures.mjs";

describe("no record", () => {
  const folder = (h) => h.at("state", "confidential", h.input.claim.claim);
  const NONE = {
    "the state folder is gone": (h) => rmSync(h.at("state"), { recursive: true }),
    "the Claim's folder is gone": (h) => rmSync(folder(h), { recursive: true }),
    "the file is gone": (h) => rmSync(h.recordPath),
    "the file is empty": (h) => h.record(""),
    "the file is no JSON": (h) => h.record("{"),
    "the file has another form": (h) => h.record("{}"),
    "the file is a link": (h) => {
      renameSync(h.recordPath, h.at("elsewhere"));
      symlinkSync(h.at("elsewhere"), h.recordPath);
    },
    "the file is a folder": (h) => {
      rmSync(h.recordPath);
      mkdirSync(h.recordPath);
    },
  };
  for (const [what, change] of Object.entries(NONE)) {
    it(what, (t) => {
      const host = makeHost(t);
      change(host);
      assertHeld(reading(host), "record-missing");
    });
  }
});

const UNPROVEN = { state: "cancelled", word: undefined, cancelled: true };

describe("no package check that names the archive", () => {
  for (const [what, spoil] of Object.entries(SPOILS)) {
    it(what, (t) => {
      const host = makeHost(t);
      spoil(host);
      const { item, ...answer } = reading(host);
      assert.deepEqual(answer, {
        state: "held",
        reason: "implementation-unproven",
        receipt: receiptOf(),
        destination: DESTINATION,
      });
      assert.deepEqual([item.implementation, item.completed], ["unproven", true]);
      assert.ok(Object.isFrozen(item));
    });
  }

  it("answers null, and never throws, when even the look at the note fails", (t) => {
    const host = makeHost(t);
    const look = () => {
      throw new Error("made up");
    };
    const asked = (record) => packageProof(record, receiptOf(), host.input.host, look);
    assert.equal(asked(host.stored), null);
    for (const record of [null, {}, { package: { after: "passed" } }]) {
      assert.equal(asked(record), null);
    }
  });

  it("a note of another account", (t) => {
    const host = makeHost(t);
    const look = { [host.notePath]: { uid: process.getuid() } };
    assert.equal(reading(host, { look }).reason, "implementation-unproven");
  });

  it("needs no note where no receipt is: the record decides, and nothing passes", (t) => {
    const host = makeHost(t);
    rmSync(host.receiptPath);
    rmSync(host.notePath);
    const { state, item, result } = reading(host);
    assert.deepEqual(
      [state, item.implementation, result],
      ["found", `sha256:${ARCHIVE}`, "no-pass"],
    );
  });

  it("keeps the destination where no receipt is", (t) => {
    const host = makeHost(t);
    rmSync(host.receiptPath);
    SPOILS["a record without the check"](host);
    const { reason, receipt, destination } = reading(host);
    assert.deepEqual(
      [reason, receipt, destination],
      ["implementation-unproven", null, DESTINATION],
    );
  });

  it("holds no run that did not complete: it is found, and gives `no-pass`", (t) => {
    const host = makeHost(t, { record: { ...UNPROVEN, package: undefined } });
    const { state, item, result } = reading(host);
    assert.deepEqual(
      [state, item.implementation, item.completed, result],
      ["found", "unproven", false, "no-pass"],
    );
  });
});

describe("no receipt", () => {
  it("is `null`, and a clean run gives `no-pass`", (t) => {
    const host = makeHost(t);
    rmSync(host.receiptPath);
    const { state, item, receipt, result } = reading(host);
    assert.deepEqual([state, receipt, result], ["found", null, "no-pass"]);
    assert.equal(item.completed, true);
  });

  it("is not made up for by the note `done`, or by a dot name", (t) => {
    const host = makeHost(t);
    const name = host.receiptPath.split("/").at(-1);
    renameSync(host.receiptPath, host.at("receipts", `.${name}`));
    symlinkSync(`.${name}`, host.at("receipts", `${name}.done`));
    const { receipt, result } = reading(host);
    assert.deepEqual([receipt, result], [null, "no-pass"]);
  });

  it("cannot be told when the receipts folder is gone", (t) => {
    const host = makeHost(t);
    renameSync(host.at("receipts"), host.at("away"));
    try {
      assertHeld(reading(host), "receipt-unsafe");
    } finally {
      renameSync(host.at("away"), host.at("receipts"));
    }
  });
});
