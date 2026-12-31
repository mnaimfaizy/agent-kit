// The host reader, missing evidence: no record, no package check and no receipt
// never read as a clear yes. Integration: it writes made-up hosts to the
// temporary folder.

import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { describe, it } from "node:test";

import {
  ARCHIVE,
  DESTINATION,
  makeHost,
  reading,
  assertHeld,
  receiptOf,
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

describe("no package check that names the archive", () => {
  const UNPROVEN = {
    "no result": null,
    "nothing given": undefined,
    "a result without an archive": {},
    "an archive that is null": { archive: null },
    "a digest alone": { archive: ARCHIVE },
    "a digest with its prefix": { archive: { sha256: `sha256:${ARCHIVE}` } },
    "a short digest": { archive: { sha256: ARCHIVE.slice(1) } },
    "a digest in capitals": { archive: { sha256: ARCHIVE.toUpperCase() } },
    "a digest that is no text": { archive: { sha256: 1 } },
    "one key more in the archive": { archive: { sha256: ARCHIVE, sha512: "x" } },
    "one key more": { archive: { sha256: ARCHIVE }, version: "1.2.3" },
    "the Kit's version": { version: "1.2.3" },
    "a word": "passed",
  };
  for (const [what, checked] of Object.entries(UNPROVEN)) {
    it(what, (t) => {
      const { item, ...answer } = reading(makeHost(t), { input: { checked } });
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

  it("keeps the destination where no receipt is", (t) => {
    const host = makeHost(t);
    rmSync(host.receiptPath);
    const { reason, receipt, destination } = reading(host, { input: { checked: null } });
    assert.deepEqual(
      [reason, receipt, destination],
      ["implementation-unproven", null, DESTINATION],
    );
  });

  it("holds no run that did not complete: it is found, and gives `no-pass`", (t) => {
    const record = { state: "cancelled", word: undefined, cancelled: true };
    const { state, item, result } = reading(makeHost(t, { record }), { input: { checked: null } });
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
