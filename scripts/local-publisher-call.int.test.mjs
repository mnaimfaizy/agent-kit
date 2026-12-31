// What `security publish-local` makes of its publisher: the answers it takes,
// the receipt and the note `done`, the count, a stop, the time limit and a lock
// that another call took. Integration: it writes made-up computers to the
// temporary folder, and starts and ends a few processes of its own.

import assert from "node:assert/strict";
import fs, { existsSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "../cli/src/cli.mjs";
import { startLocalPublisher } from "../cli/src/exec.mjs";
import { identityOf } from "../cli/src/factory/run/confidential-record.mjs";
import { deliveryIdentity } from "../cli/src/security/audit-delivery.mjs";
import {
  addRequest,
  call,
  checked,
  deskOf,
  endProcess,
  executionOf,
  json,
  makeHost,
  MINUTE,
  modeOf,
  nameOf,
  noteOf,
  NOW,
  putNote,
  putReceipt,
  receiptOf,
  tokensOf,
  until,
  withFault,
} from "./local-publisher-fixtures.mjs";

const CHILD = fileURLToPath(new URL("local-publisher-child.mjs", import.meta.url));
const short = (claim) => nameOf(claim).slice(0, 8);
const said = (text, claim) => `security publish-local: ${text} ${short(claim)}`;
const answered = (text, claim) => `security publish: ${text} ${short(claim)}`;
const noteAt = (host, claim) => host.at("working", `${nameOf(claim)}.json`);
const DELIVERED = { text: "security publish: delivered\n", exit: 0 };
const PENDING = { text: "security publish: pending\n", exit: 3 };

function hostWith(t, ...claims) {
  const host = makeHost(t);
  for (const claim of claims) addRequest(host, claim);
  return host;
}
/** A publisher that delivers, and writes `receipt` where it is told to. */
const delivers =
  (claim, receipt = receiptOf(claim)) =>
  (given) => {
    if (receipt !== null) {
      const text = typeof receipt === "string" ? receipt : JSON.stringify(receipt);
      writeFileSync(given.receipt, text, { mode: 0o600, flag: "wx" });
    }
    return DELIVERED;
  };
const isEnded = (host) =>
  assert.deepEqual(
    deskOf(host).flatMap(({ revoked }) => revoked ?? []),
    tokensOf(host),
    "every token was ended, once",
  );

/** Fails the first write to a path that holds `what`, as a full disk does. */
async function withFullDisk(what, run) {
  const { writeFileSync: write } = fs;
  let isFull = true;
  fs.writeFileSync = (to, ...rest) => {
    const path = typeof to === "number" ? readlinkSync(`/proc/self/fd/${to}`) : to;
    if (isFull && path.includes(what)) {
      isFull = false;
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    }
    return write(to, ...rest);
  };
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    fs.writeFileSync = write;
    syncBuiltinESMExports();
    assert.ok(!isFull, `${what} was written`);
  }
}

describe("the publisher's answer", () => {
  /** What it writes and its exit; the words that are printed, or null for no valid line; whether it waits. */
  const ANSWERS = {
    pending: ["security publish: pending\n", 3, "pending", false],
    "in progress": ["security publish: in-progress\n", 3, "in-progress", false],
    "pending with two words": ["security publish: pending a-b cd\n", 3, "pending a-b cd", false],
    refused: ["security publish: refused policy-invalid\n", 1, "refused policy-invalid", true],
    "refused as a wrong use": ["security publish: refused usage\n", 2, "refused usage", true],
    suspended: [
      "security publish: suspended content-changed\n",
      4,
      "suspended content-changed",
      true,
    ],
    "at the size limit": [
      `security publish: pending ${"a".repeat(174)}\n`,
      3,
      `pending ${"a".repeat(174)}`,
      false,
    ],
    "over the size limit": [`security publish: pending ${"a".repeat(175)}\n`, 3, null],
    "with three words": ["security publish: pending a b c\n", 3, null],
    "with a digit": ["security publish: pending a1\n", 3, null],
    "of an unknown status": ["security publish: done\n", 0, null],
    "with a name every object has": ["security publish: constructor\n", 0, null],
    "with another exit": ["security publish: pending\n", 1, null],
    "delivered, with another exit": ["security publish: delivered\n", 3, null],
    "a wrong use with a refusal's exit": ["security publish: refused usage\n", 1, null],
    "a refusal with a wrong use's exit": ["security publish: refused changed\n", 2, null],
    "ended by a signal": ["security publish: delivered\n", null, null],
    "in parts": [["security pub", "lish: pending", "\n"], 3, "pending", false],
    "with more after a line at the size limit": [
      [`security publish: pending ${"a".repeat(174)}\n`, "more"],
      3,
      null,
    ],
    "without its line's end": ["security publish: pending", 3, null],
    "without an end that a word lost": ["security publish: refused changed", 1, null],
    "with a line more": ["security publish: pending\nmore\n", 3, null],
    "with an empty line more": ["security publish: pending\n\n", 3, null],
    "with a line before": ["\nsecurity publish: pending\n", 3, null],
    "with a carriage return": ["security publish: pending\r\n", 3, null],
    "of another command": ["security publish-local: pending\n", 3, null],
    nothing: ["", 0, null],
  };
  for (const [what, [text, exit, words, waits = false]] of Object.entries(ANSWERS)) {
    it(`${what}: ${words === null ? "no valid line" : waits ? "waits" : "stays open"}`, async (t) => {
      const host = hostWith(t, "claim-1");
      const run = await call(host, { deliver: () => ({ text, exit }) });
      const line = words === null ? said("no-answer", "claim-1") : answered(words, "claim-1");
      assert.deepEqual([run.exit, run.lines], [3, [line]]);
      assert.deepEqual(
        json(noteAt(host, "claim-1")),
        noteOf({ calls: 1, last: NOW, waiting: waits, package: checked() }),
      );
      assert.deepEqual(readdirSync(host.at("receipts")), []);
      isEnded(host);
    });
  }
});

describe("a delivery", () => {
  it("leaves the receipt, `done`, and nothing else", async (t) => {
    const host = hostWith(t, "claim-1");
    const name = nameOf("claim-1");
    const { exit, lines } = await call(host, { deliver: delivers("claim-1") });
    assert.deepEqual([exit, lines], [0, [answered("delivered", "claim-1")]]);
    assert.deepEqual(json(host.at("receipts", name)), receiptOf("claim-1"));
    const stored = [name, `${name}.done`, `${name}.package`];
    assert.deepEqual(readdirSync(host.at("receipts")).sort(), stored);
    for (const file of stored) {
      assert.equal(modeOf(host.at("receipts", file)), "640");
    }
    assert.deepEqual(readdirSync(host.at("working")), []);
    isEnded(host);
    const again = await call(host);
    assert.deepEqual([again.exit, again.lines, again.tried], [0, [], []]);
  });

  it("gives the publisher its own copies, the settings' tool and Checkpoints, and a new receipt", async (t) => {
    const host = hostWith(t, "claim-1");
    await call(host, {
      deliver(given) {
        assert.equal(given.tool, host.at("age"));
        assert.equal(given.checkpoints, host.at("checkpoints"));
        assert.equal(given.notAfter, NOW + 60 * MINUTE);
        assert.ok(given.receipt.startsWith(host.at("working")));
        assert.deepEqual(readdirSync(join(given.receipt, "..")), []);
      },
    });
  });

  const WRONG = {
    missing: null,
    "no JSON": "{",
    "of another run": receiptOf("claim-2"),
    "with another delivery": receiptOf("claim-1", { delivery: "0".repeat(64) }),
    "of another commit": receiptOf("claim-1", {
      execution: { ...receiptOf("claim-1").execution, head: "c".repeat(40) },
    }),
    "with one field more": receiptOf("claim-1", { more: 1 }),
  };
  for (const [what, receipt] of Object.entries(WRONG)) {
    it(`whose receipt is ${what} waits for a person, and is not stored`, async (t) => {
      const host = hostWith(t, "claim-1");
      const { exit, lines } = await call(host, { deliver: delivers("claim-1", receipt) });
      assert.deepEqual([exit, lines], [3, [said("waiting", "claim-1")]]);
      assert.equal(json(noteAt(host, "claim-1")).waiting, true);
      assert.deepEqual(readdirSync(host.at("receipts")), []);
      isEnded(host);
    });
  }

  it("whose receipt cannot be written stays open, and the next call stores it", async (t) => {
    const host = hostWith(t, "claim-1");
    const { exit, lines } = await withFullDisk(`.${nameOf("claim-1")}`, () =>
      call(host, { deliver: delivers("claim-1") }),
    );
    assert.deepEqual([exit, lines], [3, [said("not-stored", "claim-1")]]);
    assert.deepEqual(
      json(noteAt(host, "claim-1")),
      noteOf({ calls: 1, last: NOW, package: checked() }),
    );
    assert.deepEqual(readdirSync(host.at("receipts")), []);
    isEnded(host);
    const now = () => NOW + 15 * MINUTE;
    assert.equal((await call(host, { now, deliver: delivers("claim-1") })).exit, 0);
  });

  it("whose `done` cannot be written stays open, and the next call only finishes it", async (t) => {
    const host = hostWith(t, "claim-1");
    const { exit, lines } = await withFullDisk(".done", () =>
      call(host, { deliver: delivers("claim-1") }),
    );
    // An empty file is written too, so a full disk shows here.
    assert.deepEqual([exit, lines], [3, [said("no-answer", "claim-1")]]);
    const left = [nameOf("claim-1"), `${nameOf("claim-1")}.package`];
    assert.deepEqual(readdirSync(host.at("receipts")), left);
    const next = await call(host);
    assert.deepEqual([next.exit, next.lines, next.tried], [0, [], []]);
  });

  it("is stored over a half made file that is there under its dot name", async (t) => {
    const host = hostWith(t, "claim-1");
    const { exit } = await call(host, {
      deliver(given) {
        writeFileSync(host.at("receipts", `.${given.name}`), "half");
        return delivers("claim-1")(given);
      },
    });
    assert.equal(exit, 0);
    assert.deepEqual(json(host.at("receipts", nameOf("claim-1"))), receiptOf("claim-1"));
  });

  it("finds the receipt of another call there: its own is as good, a wrong one stays", async (t) => {
    const host = hostWith(t, "claim-1");
    const name = nameOf("claim-1");
    const earlier = receiptOf("claim-1", { confirmed: NOW - 1 });
    const same = await call(host, {
      deliver(given) {
        putReceipt(host, name, earlier);
        return delivers("claim-1")(given);
      },
    });
    assert.deepEqual([same.exit, same.lines], [0, [answered("delivered", "claim-1")]]);
    assert.deepEqual(json(host.at("receipts", name)), earlier);

    const other = hostWith(t, "claim-1");
    const wrong = await call(other, {
      deliver(given) {
        putReceipt(other, name, "a person's");
        return delivers("claim-1")(given);
      },
    });
    assert.deepEqual([wrong.exit, wrong.lines], [3, [said("not-stored", "claim-1")]]);
    assert.equal(readFileSync(other.at("receipts", name), "utf8"), "a person's");
  });

  it("finds the receipt of another commit there: it stays, and gets no `done`", async (t) => {
    const name = nameOf("claim-1");
    const { execution } = receiptOf("claim-1");
    const other = executionOf("claim-1", { head: "c".repeat(40) });
    const earlier = receiptOf("claim-1", {
      execution: other,
      delivery: deliveryIdentity(other, receiptOf("claim-1").destination),
    });
    assert.equal(execution.execution, other.execution, "the same run's key");
    for (const isDone of [false, true]) {
      const host = hostWith(t, "claim-1");
      const { exit, lines } = await call(host, {
        deliver(given) {
          putReceipt(host, name, earlier);
          if (isDone) putReceipt(host, `${name}.done`, "");
          return delivers("claim-1")(given);
        },
      });
      assert.deepEqual([exit, lines], [3, [said("not-stored", "claim-1")]]);
      assert.deepEqual(json(host.at("receipts", name)), earlier);
      assert.equal(existsSync(host.at("receipts", `${name}.done`)), isDone);
      assert.deepEqual(
        json(noteAt(host, "claim-1")),
        noteOf({ calls: 1, last: NOW, package: checked() }),
      );
      isEnded(host);
    }
  });

  it("whose receipt cannot be read stays open, and the next call stores it", async (t) => {
    for (const [fn, code] of [
      ["openSync", "EMFILE"],
      ["readFileSync", "EIO"],
    ]) {
      const host = hostWith(t, "claim-1");
      const fault = { fn, end: "/receipt/receipt.json", code };
      const { exit, lines } = await withFault(fault, () =>
        call(host, { deliver: delivers("claim-1") }),
      );
      assert.deepEqual([exit, lines], [3, [said("no-answer", "claim-1")]]);
      assert.deepEqual(
        json(noteAt(host, "claim-1")),
        noteOf({ calls: 1, last: NOW, package: checked() }),
      );
      assert.deepEqual(readdirSync(host.at("receipts")), []);
      isEnded(host);
      const now = () => NOW + 15 * MINUTE;
      assert.equal((await call(host, { now, deliver: delivers("claim-1") })).exit, 0);
    }
  });

  it("of every request gives exit 0, and of all but one exit 3", async (t) => {
    const host = hostWith(t, "claim-1", "claim-2");
    const claims = { [nameOf("claim-1")]: "claim-1", [nameOf("claim-2")]: "claim-2" };
    const first = await call(host, {
      deliver: (given) => (given.name === nameOf("claim-1") ? delivers("claim-1")(given) : PENDING),
    });
    assert.equal(first.exit, 3);
    const now = () => NOW + 15 * MINUTE;
    const second = await call(host, {
      now,
      deliver: (given) => delivers(claims[given.name])(given),
    });
    assert.deepEqual([second.exit, second.tried.length], [0, 1]);
  });
});

describe("the count", () => {
  it("is on the disk before the token is asked for and before the copy is made", async (t) => {
    const host = hostWith(t, "claim-1");
    const seen = [];
    const look = () => seen.push(json(noteAt(host, "claim-1")));
    await call(host, { onSend: (asked) => asked.startsWith("POST") && look() });
    assert.deepEqual(seen, [noteOf({ calls: 1, last: NOW, package: checked("open") })]);
  });

  it("stops at five calls that end open, whatever ended them", async (t) => {
    const host = hostWith(t, "claim-1");
    const noDisk = `${nameOf("claim-1")}/facts.json`;
    let time = NOW;
    const now = () => time;
    const calls = [
      [() => call(host, { now }), answered("pending", "claim-1")],
      [() => withFullDisk(noDisk, () => call(host, { now })), said("not-started", "claim-1")],
      [
        () => call(host, { now, behave: () => new Response(null, { status: 500 }) }),
        said("no-token", "claim-1"),
      ],
      [
        () => call(host, { now, deliver: () => ({ text: "", exit: 1 }) }),
        said("no-answer", "claim-1"),
      ],
      [() => withFullDisk(noDisk, () => call(host, { now })), said("not-started", "claim-1")],
    ];
    for (const [i, [run, line]] of calls.entries()) {
      const { exit, lines } = await run();
      assert.deepEqual([exit, lines], [3, [line]]);
      assert.deepEqual(
        json(noteAt(host, "claim-1")),
        noteOf({ calls: i + 1, last: time, waiting: i === 4, package: checked() }),
      );
      time += 15 * MINUTE;
    }
    const sixth = await call(host, { now });
    assert.deepEqual([sixth.lines, sixth.tried], [[said("waiting", "claim-1")], []]);

    const request = nameOf("claim-1");
    const asked = await call(host, { now, request });
    assert.deepEqual(asked.lines, [answered("pending", "claim-1")]);
    assert.deepEqual(
      json(noteAt(host, "claim-1")),
      noteOf({ calls: 6, last: time, waiting: true, package: checked() }),
      "a person's call is counted, and does not end the wait",
    );
    assert.equal((await call(host, { now, request, deliver: delivers("claim-1") })).exit, 0);
    assert.ok(!existsSync(noteAt(host, "claim-1")));
  });

  it("that cannot be written starts nothing, and the others go on", async (t) => {
    const host = hostWith(t, "claim-1", "claim-2");
    const { exit, lines, tried } = await withFullDisk(".note-", () => call(host));
    assert.equal(exit, 3);
    assert.deepEqual([lines.length, tried.length], [2, 1]);
    assert.match(lines[0], /^security publish-local: not-started /);
    assert.match(lines[1], /^security publish: pending /);
    assert.equal(tokensOf(host).length, 1);
    assert.equal(readdirSync(host.at("working")).length, 1);
  });

  it("of a note that waits is kept when a person's call ends open", async (t) => {
    const host = hostWith(t, "claim-1");
    for (const [note, calls, after] of [
      ["{", 6, "missing"],
      [noteOf({ calls: 1, last: 1, waiting: true }), 2, "passed"],
    ]) {
      putNote(host, nameOf("claim-1"), note);
      await call(host, { request: nameOf("claim-1") });
      assert.deepEqual(
        json(noteAt(host, "claim-1")),
        noteOf({ calls, last: NOW, waiting: true, package: checked(after) }),
      );
    }
  });
});

describe("a lock that another call took while the publisher ran", () => {
  const taken = '{"pid":1,"start":"1","boot":"00000000-0000-4000-8000-000000000000"}\n';
  it("still gets its receipt stored and its token ended, and nothing else", async (t) => {
    const host = hostWith(t, "claim-1", "claim-2");
    let count;
    const { exit, lines, tried } = await call(host, {
      deliver(given) {
        writeFileSync(host.at("working", "lock"), taken);
        count = readFileSync(host.at("working", `${given.name}.json`), "utf8");
        return delivers(given.name === nameOf("claim-1") ? "claim-1" : "claim-2")(given);
      },
    });
    const [{ name }] = tried;
    assert.equal(tried.length, 1);
    assert.equal(exit, 1);
    assert.match(
      lines.join("\n"),
      /^security publish: delivered \w{8}\nsecurity publish-local: refused busy$/,
    );
    assert.deepEqual(readdirSync(host.at("receipts")), [name], "and no `done`");
    assert.equal(readFileSync(host.at("working", `${name}.json`), "utf8"), count);
    assert.equal(readFileSync(host.at("working", "lock"), "utf8"), taken);
    isEnded(host);
  });

  it("writes no wait, neither for a refusal nor for a fifth call", async (t) => {
    for (const [answer, calls] of [
      [{ text: "security publish: refused changed\n", exit: 1 }, 0],
      [PENDING, 4],
      [PENDING, 0],
    ]) {
      const host = hostWith(t, "claim-1");
      putNote(host, nameOf("claim-1"), noteOf({ calls, last: calls === 0 ? null : 1 }));
      const { exit, lines } = await call(host, {
        deliver() {
          writeFileSync(host.at("working", "lock"), taken);
          return answer;
        },
      });
      assert.deepEqual([exit, lines.at(-1)], [1, "security publish-local: refused busy"]);
      assert.deepEqual(
        json(noteAt(host, "claim-1")),
        noteOf({ calls: calls + 1, last: NOW, package: checked("open") }),
      );
      isEnded(host);
    }
  });
});

describe("a lock that another call took before a request", () => {
  it("lets this one neither count nor try", async (t) => {
    const host = hostWith(t, "claim-1");
    const { exit, lines, tried } = await call(host, {
      now() {
        writeFileSync(host.at("working", "lock"), "{}");
        return NOW;
      },
    });
    assert.deepEqual([exit, lines, tried], [1, ["security publish-local: refused busy"], []]);
    assert.ok(!existsSync(noteAt(host, "claim-1")));
    assert.deepEqual(deskOf(host), []);
  });
});

describe("a stop", () => {
  const stopAt = async (t, over) => {
    const host = hostWith(t, "claim-1", "claim-2");
    const names = ["claim-1", "claim-2"].map(nameOf);
    const claimOf = (name) => (name === names[0] ? "claim-1" : "claim-2");
    const delivered = [];
    const deliver = (given) => {
      delivered.push(given.name);
      return delivers(claimOf(given.name))(given);
    };
    const stop = new AbortController();
    const run = await call(host, { signal: stop.signal, deliver, ...over(stop, host, deliver) });
    isEnded(host);
    assert.ok(!existsSync(host.at("working", "lock")));
    const [receipts, working] = ["receipts", "working"].map((name) => readdirSync(host.at(name)));

    const now = () => NOW + 15 * MINUTE;
    const next = await call(host, { now, deliver });
    assert.equal(next.exit, 0);
    assert.deepEqual(delivered.toSorted(), names.toSorted(), "each is delivered once");
    assert.deepEqual(
      readdirSync(host.at("receipts")).sort(),
      names.flatMap((name) => [name, `${name}.done`, `${name}.package`]).sort(),
    );
    for (const name of names) {
      assert.deepEqual(json(host.at("receipts", name)), receiptOf(claimOf(name)));
    }
    assert.deepEqual(readdirSync(host.at("working")), []);
    isEnded(host);
    return { ...run, receipts: receipts.sort(), working };
  };

  it("before the first request starts nothing and counts nothing", async (t) => {
    let sent = 0;
    const { exit, lines, tried, working } = await stopAt(t, (stop) => {
      stop.abort();
      return { onSend: () => (sent += 1) };
    });
    assert.deepEqual([exit, lines, tried, working, sent], [3, [], [], [], 0]);
  });

  it("before the token is asked for asks for none", async (t) => {
    let sent = 0;
    const { exit, lines, tried, working } = await stopAt(t, (stop, { at }) => ({
      onSend: () => (sent += 1),
      look: {
        get [at("app-key")]() {
          // Its last look, at the open file, is right before the use.
          if (existsSync(at("working", "lock"))) stop.abort();
          return {};
        },
      },
    }));
    assert.deepEqual([exit, tried, sent, working.length], [3, [], 0, 1]);
    assert.match(lines.join(), /^security publish-local: not-started \w{8}$/);
  });

  it("while the token is asked for ends it, and starts no publisher", async (t) => {
    const sent = [];
    const { exit, lines, tried } = await stopAt(t, (stop) => ({
      onSend(asked) {
        sent.push(asked.split(" ")[0]);
        stop.abort();
      },
    }));
    assert.deepEqual([exit, tried, sent], [3, [], ["POST", "DELETE"]]);
    assert.match(lines.join(), /^security publish-local: not-started \w{8}$/);
  });

  /** Each lets its publisher end, handles it in full, and starts no other. */
  const DURING = {
    "while a publisher runs": (stop, _, deliver) => ({
      deliver(given) {
        stop.abort();
        return deliver(given);
      },
    }),
    "while the token is ended": (stop) => ({
      onSend: (asked) => asked.startsWith("DELETE") && stop.abort(),
    }),
    "between the receipt and `done`": (stop, { at }) => ({
      look: Object.defineProperties(
        {},
        Object.fromEntries(
          ["claim-1", "claim-2"].map((claim) => [
            at("receipts", `.${nameOf(claim)}.done`),
            {
              get() {
                assert.ok(existsSync(at("receipts", nameOf(claim))), "the receipt is there");
                stop.abort();
                return {};
              },
            },
          ]),
        ),
      ),
    }),
  };
  for (const [when, over] of Object.entries(DURING)) {
    it(`${when} still ends with the receipt and \`done\`, and starts no other`, async (t) => {
      let stopped;
      const { exit, lines, tried, receipts, working } = await stopAt(t, (stop, ...rest) => {
        stopped = stop.signal;
        return over(stop, ...rest);
      });
      assert.ok(stopped.aborted);
      assert.equal(exit, 3, "the other one is still open");
      assert.equal(tried.length, 1);
      assert.match(lines.join(), /^security publish: delivered \w{8}$/);
      const [{ name }] = tried;
      assert.deepEqual([receipts, working], [[name, `${name}.done`, `${name}.package`], []]);
    });
  }

  it("comes from three signals, which the CLI listens to for this command alone", async () => {
    const log = [];
    const signals = {
      on: (name, run) => log.push(["on", name, run]),
      off: (name, run) => log.push(["off", name, run]),
    };
    const names = ["SIGTERM", "SIGINT", "SIGHUP"];
    const io = { env: {}, stdout: () => {}, stderr: () => {}, signals };
    await main(["security", "publish-local"], io);
    assert.deepEqual(
      log.map(([what, name]) => `${what} ${name}`),
      [...names.map((name) => `on ${name}`), ...names.map((name) => `off ${name}`)],
    );
    assert.equal(new Set(log.map(([, , run]) => run)).size, 1);
    log.length = 0;
    await main(["security", "publish"], io);
    assert.deepEqual(log, []);
  });
});

describe("an unexpected error once a publisher runs", () => {
  it("is no answer, and the token is ended", async (t) => {
    const host = hostWith(t, "claim-1");
    const stdout = {
      destroy() {},
      on() {
        throw new Error("no stream");
      },
    };
    const start = () => ({ pid: 2 ** 30, stdout, on() {} });
    const { exit, lines } = await call(host, { limit: 1, start });
    assert.deepEqual([exit, lines], [3, [said("no-answer", "claim-1")]]);
    isEnded(host);
  });
});

describe("a real process", () => {
  // A process that does not end fails its own test.
  const LIMITED = { timeout: 30_000 };
  const isGone = (pid) => {
    try {
      return /\) [ZX] /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
    } catch {
      return true;
    }
  };
  const nap = new Int32Array(new SharedArrayBuffer(4));
  /** One call whose publisher is a process that does as `script` says. */
  async function callReal(t, script, over = {}) {
    const host = hostWith(t, "claim-1");
    writeFileSync(host.at("script.json"), JSON.stringify(script));
    const started = [];
    host.atEnd(async () => {
      if (existsSync(host.at("seen.json"))) started.push(json(host.at("seen.json")).helperIdentity);
      for (const identity of started) if (identity !== undefined) await endProcess(identity);
    });
    const run = await call(host, {
      start(given) {
        const child = startLocalPublisher(given, CHILD);
        started.push(identityOf(child.pid));
        // The time limit counts from here on: what the process does before is not under test.
        const end = Date.now() + 20_000;
        while (!existsSync(host.at("seen.json"))) {
          assert.ok(Date.now() < end, "the process notes what it was started with");
          Atomics.wait(nap, 0, 0, 5);
        }
        return child;
      },
      ...over,
    });
    isEnded(host);
    const seen = existsSync(host.at("seen.json")) ? json(host.at("seen.json")) : null;
    return { ...run, host, seen };
  }

  it(
    "gets the options, exactly two variables, its own group, and no other stream",
    LIMITED,
    async (t) => {
      const { exit, lines, seen, host } = await callReal(t, PENDING);
      assert.deepEqual([exit, lines], [3, [answered("pending", "claim-1")]]);
      assert.deepEqual(seen.args.slice(0, 2), ["security", "publish"]);
      assert.deepEqual(
        seen.args.slice(2).filter((_, i) => i % 2 === 0),
        [
          "--policy-file",
          "--execution-file",
          "--transfer",
          "--not-after",
          "--tool",
          "--checkpoints",
          "--receipt",
        ],
      );
      assert.deepEqual(Object.keys(seen.env).sort(), [
        "AGENT_KIT_REPORTING_TOKEN",
        "AGENT_KIT_TRANSFER_IDENTITIES",
      ]);
      assert.ok(
        !host.canaries.concat(tokensOf(host)).some((text) => seen.args.join().includes(text)),
      );
      assert.equal(seen.group, seen.pid);
      assert.deepEqual(seen.streams, ["/dev/null", "/dev/null"]);
    },
  );

  it(
    "that ended leaves no timer behind that would hold the call for 30 minutes",
    LIMITED,
    async (t) => {
      const timers = () => process.getActiveResourcesInfo().filter((name) => name === "Timeout");
      const before = timers().length;
      await callReal(t, PENDING, { limit: 5000 });
      assert.equal(timers().length, before);
    },
  );

  it("that a signal ended gave no answer, whatever it wrote", LIMITED, async (t) => {
    const { exit, lines } = await callReal(t, { ...DELIVERED, signal: "SIGKILL" });
    assert.deepEqual([exit, lines], [3, [said("no-answer", "claim-1")]]);
  });

  it(
    "over the time limit is ended with all that it started, and gave no answer",
    LIMITED,
    async (t) => {
      // `and stay` does not end itself, `yes` leaves a helper that holds its stdout.
      for (const helper of ["and stay", "yes"]) {
        const { exit, lines, seen } = await callReal(t, { ...PENDING, helper }, { limit: 1500 });
        assert.deepEqual([exit, lines], [3, [said("no-answer", "claim-1")]]);
        assert.ok(seen.helper > 0);
        await until(() => isGone(seen.pid) && isGone(seen.helper), "both are gone");
      }
    },
  );

  it(
    "over the time limit whose helper left its group holds the call no longer",
    LIMITED,
    async (t) => {
      const script = { ...PENDING, helper: "and leave the group" };
      const { lines, seen } = await callReal(t, script, { limit: 1500 });
      assert.deepEqual(lines, [said("no-answer", "claim-1")]);
      assert.ok(!isGone(seen.helper), "it runs for a minute, and the call did not wait for it");
    },
  );

  it("that cannot be started leaves its request open, and its token ended", LIMITED, async (t) => {
    const { exit, lines, seen, host } = await callReal(t, PENDING, {
      start: (given) => startLocalPublisher({ ...given, cwd: join(given.cwd, "none") }, CHILD),
    });
    assert.deepEqual([exit, lines, seen], [3, [said("not-started", "claim-1")], null]);
    assert.equal(tokensOf(host).length, 1);
    assert.deepEqual(
      json(noteAt(host, "claim-1")),
      noteOf({ calls: 1, last: NOW, package: checked() }),
    );
  });
});

describe("the key, the identities and the token", () => {
  it("stand in no line, no name and no file, while a publisher runs and at every end", async (t) => {
    const ENDS = [
      () => PENDING,
      (given) => delivers("claim-1")(given),
      () => ({ text: "", exit: 0 }),
      () => {
        throw new Error("no process");
      },
    ];
    for (const end of ENDS) {
      const host = hostWith(t, "claim-1");
      const search = (lines) => {
        const secrets = [...host.canaries, ...tokensOf(host)];
        assert.ok(secrets.length > 3);
        const isIn = (text) => secrets.some((secret) => text.includes(secret));
        assert.ok(!isIn(lines.join("\n")), "a line");
        for (const folder of ["working", "receipts", "checkpoints", "spool"]) {
          for (const entry of readdirSync(host.at(folder), {
            recursive: true,
            withFileTypes: true,
          })) {
            const path = join(entry.parentPath, entry.name);
            assert.ok(!isIn(path), "a name");
            if (entry.isFile()) assert.ok(!isIn(readFileSync(path, "utf8")), entry.name);
          }
        }
      };
      const { lines } = await call(host, {
        deliver(given) {
          assert.equal(tokensOf(host).length, 1);
          search([]);
          return end(given);
        },
      });
      search(lines);
    }
  });
});
