// Which requests `security publish-local` tries: what a receipt and the note
// `done` say, the notes of earlier calls, each way in which a request is not
// valid, and the copies a call works on. Integration: it writes made-up
// computers to the temporary folder.

import assert from "node:assert/strict";
import fs, {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { describe, it } from "node:test";

import { TRANSFER_OUTPUT_CAP } from "../cli/src/exec.mjs";
import {
  addRequest,
  call,
  checked,
  deskOf,
  executionOf,
  json,
  makeHost,
  ME,
  MINUTE,
  modeOf,
  nameOf,
  noteOf,
  NOW,
  putNote,
  putReceipt,
  receiptOf,
  recorded,
  sha256,
  treeOf,
  withFault,
} from "./local-publisher-fixtures.mjs";
import { OTHER, policyText, SOURCE } from "./reporting-eligibility-fixtures.mjs";

const said = (text, claim) => `security publish-local: ${text} ${nameOf(claim).slice(0, 8)}`;
const pending = (claim) => `security publish: pending ${nameOf(claim).slice(0, 8)}`;
const notesOf = (...claims) => claims.map((claim) => `${nameOf(claim)}.json`).sort();
const MISMATCH = "security publish-local: refused policy-mismatch";
const noteAt = (host, claim) => host.at("working", `${nameOf(claim)}.json`);
const doneAt = (host, claim) => host.at("receipts", `${nameOf(claim)}.done`);
/** A receipt whose source is a number that JSON can hold and no digest can be taken of. */
const endless = (claim) =>
  JSON.stringify(receiptOf(claim)).replace(`"source":${SOURCE}`, '"source":1e999');
const triedNames = ({ tried }) => tried.map(({ name }) => name).sort();

describe("a request with a receipt", () => {
  it("and `done` is skipped, whatever its files hold", async (t) => {
    const host = makeHost(t);
    const name = addRequest(host, "claim-1");
    writeFileSync(host.at("spool", name, "facts.json"), "changed");
    putReceipt(host, name, receiptOf("claim-1"));
    putReceipt(host, `${name}.done`, "");
    putReceipt(host, `${name}.package`, "");
    rmSync(host.at("spool", "policy.json"));
    const before = treeOf(host);
    for (const request of [undefined, name]) {
      const { exit, lines, tried } = await call(host, { request });
      assert.deepEqual([exit, lines, tried], [0, [], []]);
    }
    assert.deepEqual(treeOf(host), before);
  });

  it("and no `done` is finished at once, without a policy and whatever the note says", async (t) => {
    for (const note of [undefined, noteOf({ calls: 5, last: NOW, waiting: true }), "{"]) {
      for (const isAsked of [false, true]) {
        const host = makeHost(t);
        const name = addRequest(host, "claim-1");
        const path = putReceipt(host, name, receiptOf("claim-1"));
        const receipt = readFileSync(path);
        if (note !== undefined) putNote(host, name, note);
        rmSync(host.at("spool", "policy.json"));
        const old = process.umask(0o077);
        let answer;
        try {
          answer = await call(host, isAsked ? { request: name } : {});
        } finally {
          process.umask(old);
        }
        assert.deepEqual([answer.exit, answer.lines, answer.tried], [0, [], []]);
        assert.equal(modeOf(doneAt(host, "claim-1")), "640");
        assert.ok(receipt.equals(readFileSync(path)));
        const stored = [name, `${name}.done`, `${name}.package`];
        assert.deepEqual(readdirSync(host.at("receipts")).sort(), stored);
        assert.deepEqual(readdirSync(host.at("working")), [], "the note goes too");
      }
    }
  });

  it("gets its `done` over a half made one that a kill left", async (t) => {
    const host = makeHost(t);
    const name = addRequest(host, "claim-1");
    putReceipt(host, name, receiptOf("claim-1"));
    writeFileSync(host.at("receipts", `.${name}.done`), "half");
    assert.equal((await call(host)).exit, 0);
    const stored = [name, `${name}.done`, `${name}.package`];
    assert.deepEqual(readdirSync(host.at("receipts")).sort(), stored);
  });

  it("loses the dot names that a kill left beside whole files, and no other file goes", async (t) => {
    const host = makeHost(t);
    const name = addRequest(host, "claim-1");
    putReceipt(host, name, receiptOf("claim-1"));
    putReceipt(host, `${name}.done`, "");
    const gone = nameOf("claim-2");
    for (const left of [
      `.${name}`,
      `.${name}.done`,
      `.${gone}.done`,
      `.${name}.package`,
      `.${gone}.package`,
      ".another",
      `.${name}.more`,
    ]) {
      writeFileSync(host.at("receipts", left), "");
    }
    assert.equal((await call(host)).exit, 0);
    assert.deepEqual(
      readdirSync(host.at("receipts")).sort(),
      [".another", `.${name}.more`, name, `${name}.done`, `${name}.package`].sort(),
    );
  });

  it("stays open when `done` did not get its group or mode, or its name is taken", async (t) => {
    for (const change of [{ gid: process.getgid() + 1 }, { mode: 0o100600 }]) {
      const host = makeHost(t);
      const name = addRequest(host, "claim-1");
      putReceipt(host, name, receiptOf("claim-1"));
      const look = { [host.at("receipts", `.${name}.done`)]: change };
      const { exit, lines } = await call(host, { look });
      assert.deepEqual([exit, lines], [3, [said("not-started", "claim-1")]]);
      assert.deepEqual(readdirSync(host.at("receipts")), [name, `${name}.package`]);
    }
    const host = makeHost(t);
    const name = addRequest(host, "claim-1");
    putReceipt(host, name, receiptOf("claim-1"));
    putReceipt(host, `${name}.done`, "a person's", 0o600);
    assert.equal((await call(host)).exit, 3);
    assert.equal(readFileSync(doneAt(host, "claim-1"), "utf8"), "a person's");
  });

  const WRONG = {
    "of another run": (h, name) => putReceipt(h, name, receiptOf("claim-2")),
    "with another delivery": (h, name) =>
      putReceipt(h, name, receiptOf("claim-1", { delivery: "0".repeat(64) })),
    "for another destination": (h, name) =>
      putReceipt(h, name, receiptOf("claim-1", { destination: OTHER })),
    "for another source": (h, name) =>
      putReceipt(
        h,
        name,
        receiptOf("claim-1", { execution: executionOf("claim-1", { source: OTHER }) }),
      ),
    "with a time that is none": (h, name) =>
      putReceipt(h, name, receiptOf("claim-1", { confirmed: 1.5 })),
    "with one field more": (h, name) => putReceipt(h, name, receiptOf("claim-1", { more: 1 })),
    "with a source without an end": (h, name) => putReceipt(h, name, endless("claim-1")),
    "that is no JSON": (h, name) => putReceipt(h, name, "{"),
    "with another mode": (h, name) => putReceipt(h, name, receiptOf("claim-1"), 0o644),
    "that is a link": (h, name) => {
      putReceipt(h, "elsewhere", receiptOf("claim-1"));
      symlinkSync("elsewhere", h.at("receipts", name));
    },
    "that is a link to nothing": (h, name) => symlinkSync("nothing", h.at("receipts", name)),
    "of another account": (h, name) => ({
      look: { [putReceipt(h, name, receiptOf("claim-1"))]: { uid: ME + 1 } },
    }),
  };
  for (const [what, put] of Object.entries(WRONG)) {
    it(`${what} waits for a person, and the receipt is not touched`, async (t) => {
      const host = makeHost(t);
      const name = addRequest(host, "claim-1");
      const over = put(host, name) ?? {};
      const options = over.look === undefined ? {} : over;
      for (const request of [undefined, undefined, name]) {
        const { exit, lines, tried } = await call(host, { ...options, request });
        assert.deepEqual([exit, lines, tried], [3, [said("waiting", "claim-1")], []]);
        assert.deepEqual(json(noteAt(host, "claim-1")), noteOf({ waiting: true }));
      }
      assert.ok(!existsSync(doneAt(host, "claim-1")));
      if (!what.includes("link")) assert.ok(existsSync(host.at("receipts", name)));
    });
  }

  it("with a source that only its ids share is not its own", async (t) => {
    const host = makeHost(t);
    host.settings({ source: OTHER });
    const name = addRequest(host, "claim-1");
    putReceipt(host, name, receiptOf("claim-1"));
    const { exit, lines } = await call(host);
    assert.deepEqual([exit, lines], [3, [said("waiting", "claim-1")]]);
  });
});

describe("what may be tried now", () => {
  /** Each note, whether a call by itself tries the request, and the line it prints if not. */
  const NOTES = {
    "no note": [undefined, true],
    "a last call 15 minutes ago": [noteOf({ calls: 1, last: NOW - 15 * MINUTE }), true],
    "a last call just under 15 minutes ago": [
      noteOf({ calls: 1, last: NOW - 15 * MINUTE + 1 }),
      false,
    ],
    "a last call right now": [noteOf({ calls: 1, last: NOW }), false],
    "a last call in the future": [noteOf({ calls: 4, last: NOW + MINUTE }), true],
    "five calls, the last in the future": [
      noteOf({ calls: 5, last: NOW + MINUTE }),
      false,
      "waiting",
    ],
    "five calls without a word": [noteOf({ calls: 5, last: 1 }), false, "waiting"],
    "a note that it waits": [noteOf({ calls: 1, last: 1, waiting: true }), false, "waiting"],
    "a note that is no JSON": ["{", false, "waiting"],
    "a note with another form": [noteOf({ calls: -1 }), false, "waiting"],
    "a note with one field more": [noteOf({ more: 1 }), false, "waiting"],
  };
  for (const [what, [note, isTried, line]] of Object.entries(NOTES)) {
    it(`${what}: ${isTried ? "tried" : (line ?? "not due, and no line")}`, async (t) => {
      const host = makeHost(t);
      const name = addRequest(host, "claim-1");
      if (note !== undefined) putNote(host, name, note);
      const own = await call(host);
      assert.equal(own.exit, 3);
      assert.equal(own.tried.length, isTried ? 1 : 0);
      if (!isTried) assert.deepEqual(own.lines, line ? [said(line, "claim-1")] : []);
      const asked = await call(host, { request: name });
      assert.equal(asked.tried.length, 1, "a person's call tries it all the same");
    });
  }

  it("without a request there is nothing to do, and no policy is needed", async (t) => {
    const host = makeHost(t);
    rmSync(host.at("spool", "policy.json"));
    mkdirSync(host.at("spool", `.${nameOf("claim-1")}`));
    mkdirSync(host.at("spool", "another"));
    const { exit, lines } = await call(host);
    assert.deepEqual([exit, lines], [0, []]);
  });

  it("the policy is not looked at while none may be tried", async (t) => {
    const host = makeHost(t);
    putNote(host, addRequest(host, "claim-1"), noteOf({ calls: 1, last: NOW }));
    rmSync(host.at("spool", "policy.json"));
    const early = await call(host);
    assert.deepEqual([early.exit, early.lines], [3, []]);
    putNote(host, addRequest(host, "claim-2"), noteOf({ waiting: true }));
    const waits = await call(host);
    assert.deepEqual([waits.exit, waits.lines], [3, [said("waiting", "claim-2")]]);
    addRequest(host, "claim-3");
    const open = await call(host);
    assert.deepEqual([open.exit, open.lines.at(-1)], [1, MISMATCH]);
  });

  it("only a delivered request and no other gives exit 0", async (t) => {
    const host = makeHost(t);
    const name = addRequest(host, "claim-1");
    putReceipt(host, name, receiptOf("claim-1"));
    assert.equal((await call(host)).exit, 0);
    putNote(host, addRequest(host, "claim-2"), noteOf({ calls: 1, last: NOW }));
    assert.equal((await call(host)).exit, 3);
  });

  it("one that a person asks for is handled alone", async (t) => {
    const host = makeHost(t);
    const name = addRequest(host, "claim-1");
    addRequest(host, "claim-2");
    assert.deepEqual(triedNames(await call(host, { request: name })), [name]);
  });

  it("one that is not in the spool is done, or refused without a note", async (t) => {
    const host = makeHost(t);
    const name = nameOf("claim-1");
    const invalid = [3, [said("refused request-invalid", "claim-1")]];
    const asks = async () => {
      const { exit, lines } = await call(host, { request: name });
      return [exit, lines];
    };
    assert.deepEqual(await asks(), invalid);
    putReceipt(host, name, receiptOf("claim-1"));
    assert.deepEqual(await asks(), invalid, "without `done`");
    putReceipt(host, `${name}.done`, "");
    assert.deepEqual(await asks(), [0, []]);
    putReceipt(host, name, receiptOf("claim-2"));
    assert.deepEqual(await asks(), invalid, "with a receipt of another run");
    assert.deepEqual(readdirSync(host.at("working")), []);
  });

  it("the note of a delivered request goes, also once the engine removed the request", async (t) => {
    const host = makeHost(t);
    for (const claim of ["claim-1", "claim-2", "claim-3"]) putNote(host, nameOf(claim), noteOf());
    for (const claim of ["claim-1", "claim-2"]) {
      putReceipt(host, nameOf(claim), receiptOf(claim));
    }
    putReceipt(host, `${nameOf("claim-1")}.done`, "");
    assert.equal((await call(host)).exit, 0);
    assert.deepEqual(
      readdirSync(host.at("working")).sort(),
      [nameOf("claim-2"), nameOf("claim-3")].map((name) => `${name}.json`).sort(),
    );
  });
});

describe("an old note", () => {
  const withOld = (t, receipt) => {
    const host = makeHost(t);
    addRequest(host, "claim-1");
    putNote(host, nameOf("claim-2"), noteOf());
    putReceipt(host, nameOf("claim-2"), receipt);
    putReceipt(host, `${nameOf("claim-2")}.done`, "");
    return host;
  };

  it("whose receipt is wrong stays, and the requests go on", async (t) => {
    const host = withOld(t, endless("claim-2"));
    const { exit, lines } = await call(host);
    assert.deepEqual([exit, lines], [3, [pending("claim-1")]]);
    assert.deepEqual(readdirSync(host.at("working")).sort(), notesOf("claim-1", "claim-2"));
  });

  it("whose receipt cannot be read stays until it can, and the requests go on", async (t) => {
    const host = withOld(t, receiptOf("claim-2"));
    const fault = { fn: "openSync", end: `/${nameOf("claim-2")}`, code: "EIO" };
    const { exit, lines } = await withFault(fault, () => call(host));
    assert.deepEqual([exit, lines], [3, [pending("claim-1")]]);
    assert.deepEqual(readdirSync(host.at("working")).sort(), notesOf("claim-1", "claim-2"));
    await call(host);
    assert.deepEqual(readdirSync(host.at("working")), notesOf("claim-1"));
  });

  it("that fails while another call takes the lock does not keep this call going", async (t) => {
    const host = withOld(t, receiptOf("claim-2"));
    const onFault = () => writeFileSync(host.at("working", "lock"), "{}");
    const fault = { fn: "openSync", end: `/${nameOf("claim-2")}`, code: "EIO", onFault };
    const { exit, lines, tried } = await withFault(fault, () => call(host));
    assert.deepEqual([exit, lines, tried], [1, ["security publish-local: refused busy"], []]);
    assert.ok(!existsSync(noteAt(host, "claim-1")));
  });
});

describe("what could not be read", () => {
  const name = nameOf("claim-1");
  const FAULTS = [
    ...["EIO", "EMFILE", "ENOMEM"].flatMap((code) =>
      ["", "/request.json", "/facts.json", "/transfer.age"].map((file) => [
        "openSync",
        `spool/${name}${file}`,
        code,
      ]),
    ),
    ...["request.json", "facts.json", "transfer.age"].map((file) => [
      "readFileSync",
      `spool/${name}/${file}`,
      "EIO",
    ]),
  ];
  for (const [fn, end, code] of FAULTS) {
    const what = end.replace(name, "<name>");
    it(`${what}, with ${code} from ${fn}, leaves the request open, and the next call tries it`, async (t) => {
      const host = makeHost(t);
      addRequest(host, "claim-1");
      const { exit, lines, tried } = await withFault({ fn, end, code }, () => call(host));
      assert.deepEqual([exit, lines, tried], [3, [said("not-started", "claim-1")], []]);
      assert.deepEqual(
        json(noteAt(host, "claim-1")),
        noteOf({ calls: 1, last: NOW, package: checked() }),
      );
      const next = await call(host, { now: () => NOW + 15 * MINUTE });
      assert.deepEqual(next.lines, [pending("claim-1")]);
    });
  }

  it("since this account may not open it, or since it is a socket, is not valid", async (t) => {
    for (const code of ["EACCES", "ENXIO"]) {
      const host = makeHost(t);
      addRequest(host, "claim-1");
      const fault = { fn: "openSync", end: `spool/${name}/request.json`, code };
      const { exit, lines } = await withFault(fault, () => call(host));
      assert.deepEqual([exit, lines], [3, [said("refused request-invalid", "claim-1")]]);
      assert.equal(json(noteAt(host, "claim-1")).waiting, true);
    }
  });

  it("of the receipt or the note neither starts a call nor makes the request wait", async (t) => {
    for (const [end, put] of [
      [`receipts/${name}`, (h) => putReceipt(h, name, receiptOf("claim-1"))],
      [`working/${name}.json`, (h) => putNote(h, name, noteOf())],
    ]) {
      const host = makeHost(t);
      addRequest(host, "claim-1");
      put(host);
      const before = treeOf(host);
      const fault = { fn: "openSync", end, code: "EIO" };
      for (const request of [undefined, name]) {
        const { exit, lines, tried } = await withFault(fault, () => call(host, { request }));
        assert.deepEqual([exit, lines, tried], [3, [said("not-started", "claim-1")], []]);
        assert.deepEqual(treeOf(host), before);
      }
    }
  });

  it("of a receipt whose request is gone stays with the call that a person made", async (t) => {
    const host = makeHost(t);
    putReceipt(host, name, receiptOf("claim-1"));
    const fault = { fn: "openSync", end: `receipts/${name}`, code: "EIO" };
    const { exit, lines } = await withFault(fault, () => call(host, { request: name }));
    assert.deepEqual([exit, lines], [3, [said("not-started", "claim-1")]]);
  });
});

describe("a request that is not valid", () => {
  const facts = (over) => (h) => addRequest(h, "claim-1", { facts: over });
  const file = (h, name) => h.at("spool", nameOf("claim-1"), name);
  const after = (change) => (h) => {
    addRequest(h, "claim-1");
    return change(h);
  };
  const large = "x".repeat(TRANSFER_OUTPUT_CAP + 1);
  /** Each is wrong in one point alone. */
  const INVALID = {
    "its folder is another account's": after((h) => ({
      look: { [h.at("spool", nameOf("claim-1"))]: { uid: ME } },
    })),
    ...Object.fromEntries(
      ["request.json", "facts.json", "transfer.age"].flatMap((name) => [
        [
          `its ${name} is another account's`,
          after((h) => ({ look: { [file(h, name)]: { uid: ME } } })),
        ],
        [`its ${name} is gone`, after((h) => rmSync(file(h, name)))],
        [
          `its ${name} is a link`,
          after((h) => {
            renameSync(file(h, name), h.at("elsewhere"));
            symlinkSync(h.at("elsewhere"), file(h, name));
          }),
        ],
        [
          `its ${name} is a folder`,
          after((h) => {
            rmSync(file(h, name));
            mkdirSync(file(h, name));
          }),
        ],
      ]),
    ),
    "it is a file": (h) => writeFileSync(h.at("spool", nameOf("claim-1")), ""),
    "it is a link": (h) => {
      renameSync(h.at("spool", addRequest(h, "claim-1")), h.at("spool", "elsewhere"));
      symlinkSync("elsewhere", h.at("spool", nameOf("claim-1")));
    },
    "it holds one file more": after((h) => writeFileSync(file(h, "more"), "")),
    "it holds a hidden file more": after((h) => writeFileSync(file(h, ".more"), "")),
    "its request is no JSON": after((h) => writeFileSync(file(h, "request.json"), "{")),
    "its request breaks the schema": (h) => addRequest(h, "claim-1", { request: { more: 1 } }),
    "its end is no whole number": (h) => addRequest(h, "claim-1", { request: { not_after: 1.5 } }),
    "its end is 0": (h) => addRequest(h, "claim-1", { request: { not_after: 0 } }),
    "its request is too large": after((h) =>
      writeFileSync(
        file(h, "request.json"),
        readFileSync(file(h, "request.json"), "utf8").padEnd(64 * 1024 + 1),
      ),
    ),
    "its facts changed": after((h) =>
      writeFileSync(file(h, "facts.json"), `${readFileSync(file(h, "facts.json"), "utf8")} `),
    ),
    "its ciphertext changed": after((h) =>
      writeFileSync(file(h, "transfer.age"), "sealed claim-2"),
    ),
    "its ciphertext is too large": (h) => addRequest(h, "claim-1", { sealed: large }),
    "its facts break their form": facts({ more: 1 }),
    "its facts name another source": facts({
      execution: executionOf("claim-1", { source: OTHER }),
    }),
    "its facts name another destination": facts({ destination: OTHER }),
    "its facts name another run": facts({ execution: executionOf("claim-2") }),
    "its facts say that nothing was sealed": facts({ handover: { state: "none" } }),
    "its facts name another ciphertext": facts({
      handover: { state: "transfer", size: "sealed claim-1".length, sha256: "0".repeat(64) },
    }),
    "its facts give another size": facts({
      handover: { state: "transfer", size: 1, sha256: sha256("sealed claim-1") },
    }),
    "it has no ciphertext, though its facts name one": (h) =>
      addRequest(h, "claim-1", {
        sealed: null,
        facts: { handover: { state: "transfer", size: 1, sha256: sha256("x") } },
      }),
  };
  for (const [what, make] of Object.entries(INVALID)) {
    it(`${what}: it waits for a person, and the next one goes on`, async (t) => {
      const host = makeHost(t);
      const made = make(host);
      const options = made?.look === undefined ? {} : made;
      const other = addRequest(host, "claim-9");
      const before = treeOf(host).filter((line) => line.startsWith("spool"));
      const first = await call(host, options);
      assert.equal(first.exit, 3);
      assert.deepEqual(triedNames(first), [other]);
      assert.deepEqual(
        first.lines.toSorted(),
        [said("refused request-invalid", "claim-1"), pending("claim-9")].toSorted(),
      );
      assert.deepEqual(
        json(noteAt(host, "claim-1")),
        noteOf({ calls: 1, last: NOW, waiting: true, package: checked() }),
      );
      assert.deepEqual(readdirSync(host.at("working")).sort(), notesOf("claim-1", "claim-9"));
      assert.deepEqual(
        treeOf(host).filter((line) => line.startsWith("spool")),
        before,
      );

      const second = await call(host, options);
      assert.ok(second.lines.includes(said("waiting", "claim-1")));
      const desk = deskOf(host).length;
      const { answer: asked, calls } = await recorded(host.root, () =>
        call(host, { ...options, request: nameOf("claim-1") }),
      );
      assert.deepEqual(
        [asked.exit, asked.lines],
        [3, [said("refused request-invalid", "claim-1")]],
      );
      const secrets = calls.filter((one) => /(?:app-key|identities)$/.test(one));
      assert.deepEqual(secrets, ["lstatSync app-key", "lstatSync identities"], "only looked at");
      assert.equal(deskOf(host).length, desk, "nothing is sent");
    });
  }
});

describe("the copies", () => {
  it("hold the checked bytes for this account alone, and are gone afterwards", async (t) => {
    const host = makeHost(t);
    const name = addRequest(host, "claim-1");
    const spool = (file) => readFileSync(host.at("spool", name, file));
    let seen;
    const { tried } = await call(host, {
      deliver(copy) {
        const folder = join(copy.facts, "..");
        assert.deepEqual(readdirSync(folder).sort(), ["facts.json", "receipt", "transfer.age"]);
        assert.ok(readFileSync(copy.facts).equals(spool("facts.json")));
        assert.ok(readFileSync(copy.transfer).equals(spool("transfer.age")));
        assert.equal(readFileSync(copy.policy, "utf8"), policyText("orchestrate"));
        for (const path of [copy.facts, copy.transfer, copy.policy]) {
          assert.ok(path.startsWith(host.at("working")));
          assert.equal(modeOf(path), "600");
        }
        assert.equal(modeOf(folder), "700");
        seen = folder;
      },
    });
    assert.deepEqual([tried[0].name, tried[0].notAfter], [name, NOW + 60 * MINUTE]);
    assert.ok(!existsSync(seen));
    assert.deepEqual(readdirSync(host.at("working")), notesOf("claim-1"));
  });

  it("of one request are gone before the next is tried", async (t) => {
    const host = makeHost(t);
    for (const claim of ["claim-1", "claim-2"]) addRequest(host, claim);
    const seen = [];
    await call(host, {
      deliver({ facts }) {
        assert.deepEqual(seen.filter(existsSync), []);
        seen.push(join(facts, ".."));
      },
    });
    assert.equal(seen.length, 2);
  });

  it("name no ciphertext when there is none", async (t) => {
    const host = makeHost(t);
    addRequest(host, "claim-1", { sealed: null });
    const { tried } = await call(host);
    assert.equal(tried.length, 1);
    assert.ok(!Object.hasOwn(tried[0], "transfer"));
  });

  it("do not follow a policy that is replaced or removed during the call", async (t) => {
    const host = makeHost(t);
    for (const claim of ["claim-1", "claim-2", "claim-3"]) addRequest(host, claim);
    const changes = [
      () => writeFileSync(host.at("spool", "policy.json"), "{}"),
      () => rmSync(host.at("spool", "policy.json")),
      () => {},
    ];
    const { tried } = await call(host, {
      deliver(copy) {
        assert.equal(readFileSync(copy.policy, "utf8"), policyText("orchestrate"));
        changes.shift()();
      },
    });
    assert.equal(tried.length, 3);
  });

  it("are gone after an error, which stays with its request and shows no text", async (t) => {
    const host = makeHost(t);
    for (const claim of ["claim-1", "claim-2"]) addRequest(host, claim);
    const { exit, lines, tried } = await call(host, {
      deliver() {
        throw new Error(host.canaries[0]);
      },
    });
    assert.equal(tried.length, 2);
    assert.equal(exit, 3);
    assert.deepEqual(
      lines.toSorted(),
      [said("not-started", "claim-1"), said("not-started", "claim-2")].toSorted(),
    );
    assert.deepEqual(readdirSync(host.at("working")).sort(), notesOf("claim-1", "claim-2"));
  });

  it("on a full disk a request stays open, the others go on, and no `done` is half made", async (t) => {
    const full = (what, run) => {
      const { writeFileSync: write } = fs;
      const left = [what];
      fs.writeFileSync = (to, ...rest) => {
        const path = typeof to === "number" ? readlinkSync(`/proc/self/fd/${to}`) : to;
        if (path.includes(left[0])) {
          left[0] = "\0";
          throw Object.assign(new Error("no space"), { code: "ENOSPC" });
        }
        return write(to, ...rest);
      };
      syncBuiltinESMExports();
      return run().finally(() => {
        fs.writeFileSync = write;
        syncBuiltinESMExports();
      });
    };
    const host = makeHost(t);
    const names = ["claim-1", "claim-2"].map((claim) => addRequest(host, claim)).sort();
    let time = NOW;
    const now = () => time;
    for (const file of ["facts.json", "transfer.age"]) {
      time += 15 * MINUTE;
      const { exit, lines, tried } = await full(`${names[0]}/${file}`, () => call(host, { now }));
      assert.deepEqual([exit, lines.length], [3, 2]);
      assert.deepEqual(
        tried.map(({ name }) => name),
        [names[1]],
      );
      assert.deepEqual(readdirSync(host.at("working")).sort(), notesOf("claim-1", "claim-2"));
    }
    time += 15 * MINUTE;
    for (const what of [".lock-", "policy.json"]) {
      const { exit, lines } = await full(what, () => call(host, { now }));
      assert.deepEqual([exit, lines], [1, ["security publish-local: refused internal"]]);
      assert.deepEqual(readdirSync(host.at("working")).sort(), notesOf("claim-1", "claim-2"));
    }
    putReceipt(host, nameOf("claim-1"), receiptOf("claim-1"));
    const { exit } = await full(".done", () => call(host));
    assert.equal(exit, 3);
    const left = [nameOf("claim-1"), `${nameOf("claim-1")}.package`];
    assert.deepEqual(readdirSync(host.at("receipts")), left);
    await call(host);
    assert.ok(existsSync(doneAt(host, "claim-1")));
  });

  it("an error outside a request ends the call as `internal`, and frees the lock", async (t) => {
    const host = makeHost(t);
    addRequest(host, "claim-1");
    const { exit, lines } = await call(host, {
      now() {
        throw new Error(host.canaries[0]);
      },
    });
    assert.deepEqual(
      [exit, lines],
      [3, [said("not-started", "claim-1")]],
      "within one it does not",
    );
    chmodSync(host.at("spool"), 0o2350);
    const look = { [host.at("spool")]: { mode: 0o42750 } };
    const broken = await call(host, { look });
    chmodSync(host.at("spool"), 0o2750);
    assert.deepEqual(
      [broken.exit, broken.lines],
      [1, ["security publish-local: refused internal"]],
    );
    assert.deepEqual(readdirSync(host.at("working")), []);
  });
});
