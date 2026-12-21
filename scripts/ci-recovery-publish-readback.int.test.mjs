// The person's approval is read back from the comment before every publication, for a pull
// request and for a branch alike. The reader is injected: here it is a fake, and the git
// remote is a real temporary one, so a refusal is shown to leave the branch alone.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { claimKey, publishCorrection } from "../cli/src/ci-recovery/publish.mjs";
import {
  BRANCH_TARGET,
  PULL_REQUEST,
  makeScenario,
  makeWorld,
} from "./fixtures/ci-recovery/publish/harness.mjs";

const worlds = [];
const world = () => {
  const w = makeWorld();
  worlds.push(w);
  return w;
};
afterEach(() => {
  for (const w of worlds.splice(0)) w.cleanup();
});

const publish = (s, overrides = {}) => publishCorrection({ ...s.input(), ...overrides });
const edit = (s, change) => s.comments.set(11, { ...s.comments.get(11), ...change });
const author = (s, change) => edit(s, { author: { ...s.comments.get(11).author, ...change } });

for (const [name, target] of [
  ["a pull request", PULL_REQUEST],
  ["a branch with no pull request", BRANCH_TARGET],
]) {
  describe(`approval read back, for ${name}`, () => {
    it("publishes when the stored comment is the person's approval", async () => {
      const w = world();
      const s = await makeScenario(w, { target });
      const out = await publish(s);
      assert.equal(out.status, "published");
      assert.equal(s.readCalls, 2, "read before the claim and again after it");
    });

    const final = {
      "a comment on another issue or pull request": [
        (s) => edit(s, { issue: s.comments.get(11).issue + 1 }),
        "approval-wrong-thread",
      ],
      "a comment by a bot account": [(s) => author(s, { type: "Bot" }), "approval-by-bot"],
      "a comment by a login that ends in [bot]": [
        (s) => author(s, { login: "ci[bot]" }),
        "approval-by-bot",
      ],
      "a comment by an account with another numeric id": [
        (s) => author(s, { id: 4242 }),
        "approval-wrong-author",
      ],
      "a comment that says something else": [
        (s) => edit(s, { body: "looks good to me" }),
        "approval-not-command",
      ],
      "a comment that rejects": [
        (s) => edit(s, { body: "/agent reject-ci prop-1" }),
        "approval-not-command",
      ],
      "a comment that approves another proposal": [
        (s) => edit(s, { body: "/agent approve-ci prop-2" }),
        "approval-not-command",
      ],
      "a comment edited after it was written": [
        (s) => edit(s, { updatedAt: "2026-12-19T00:05:00Z" }),
        "approval-edited",
      ],
      "a comment that cannot show it was not edited": [
        (s) => edit(s, { updatedAt: undefined }),
        "approval-edited",
      ],
    };
    for (const [what, [arm, code]] of Object.entries(final)) {
      it(`publishes nothing for ${what}, and ends the proposal`, async () => {
        const w = world();
        const s = await makeScenario(w, { target });
        const before = w.tip();
        arm(s);
        const out = await publish(s);
        assert.deepEqual([out.status, out.code], ["refused", code]);
        assert.equal(w.tip(), before);
        assert.equal(s.pushes.length, 0);
        assert.equal(s.storage.map.has(claimKey("prop-1")), false);
        assert.equal(s.storage.map.get("prop-1").state, "invalidated");
        // Putting the comment back does not bring it back: a person approves a new proposal.
        s.comments.clear();
        assert.equal((await publish(s)).status, "refused");
        assert.equal(w.tip(), before);
      });
    }

    for (const [what, arm] of [
      ["no comment behind the stored id", (s) => s.comments.delete(11)],
      ["a comment with another id", (s) => edit(s, { id: 12 })],
    ])
      it(`publishes nothing for ${what}, and keeps the proposal for a retry`, async () => {
        const w = world();
        const s = await makeScenario(w, { target });
        const before = w.tip();
        const saved = structuredClone(s.comments.get(11));
        arm(s);
        const out = await publish(s);
        assert.deepEqual([out.status, out.code], ["refused", "approval-missing"]);
        assert.equal(w.tip(), before);
        assert.equal(s.pushes.length, 0);
        assert.equal(s.storage.map.get("prop-1").state, "approved");
        s.comments.set(11, saved);
        assert.equal((await publish(s)).status, "published");
      });

    it("publishes nothing when the approval comment cannot be read, and keeps the proposal", async () => {
      const w = world();
      const s = await makeScenario(w, { target });
      let down = true;
      const reader = s.input().readComment;
      const out = await publish(s, {
        readComment: async (id) => {
          if (down) throw new Error("GitHub is down");
          return reader(id);
        },
      });
      assert.deepEqual([out.status, out.code], ["refused", "approval-unreadable"]);
      assert.equal(s.pushes.length, 0);
      assert.equal(s.storage.map.get("prop-1").state, "approved");
      down = false;
      assert.equal((await publish(s)).status, "published");
    });

    it("looks up permission for the account that wrote the comment now, not the stored login", async () => {
      const w = world();
      const s = await makeScenario(w, { target });
      author(s, { login: "alice-renamed" });
      s.permissionOf["alice-renamed"] = "write";
      s.permissionOf.alice = "none";
      assert.equal((await publish(s)).status, "published");
    });

    it("refuses when the person who approved no longer has write permission", async () => {
      const w = world();
      const s = await makeScenario(w, { target });
      s.permissionOf.alice = "read";
      const out = await publish(s);
      assert.equal(out.code, "authority-revoked");
      assert.equal(s.pushes.length, 0);
    });

    it("refuses a permission lookup that fails, and keeps the proposal", async () => {
      const w = world();
      const s = await makeScenario(w, { target });
      const out = await publish(s, {
        permission: async () => {
          throw new Error("GitHub is down");
        },
      });
      assert.equal(out.code, "approval-unreadable");
      assert.equal(s.storage.map.get("prop-1").state, "approved");
    });

    it("reads the approval back again after the claim, so a comment edited in between stops the push", async () => {
      const w = world();
      const s = await makeScenario(w, { target });
      s.onLive = async (n) => {
        if (n === 2) edit(s, { updatedAt: "2026-12-19T00:09:00Z" });
      };
      const out = await publish(s);
      assert.equal(out.code, "approval-edited");
      assert.equal(s.pushes.length, 0);
      assert.equal(s.storage.map.get(claimKey("prop-1")).state, "released");
    });

    it("does not let a stored approval stand in for the comment: a forged record by a writer is refused", async () => {
      const w = world();
      const s = await makeScenario(w, { target });
      const stored = s.storage.map.get("prop-1");
      s.storage.map.set("prop-1", {
        ...stored,
        decision: { ...stored.decision, approver: "mia", approverId: 2002, comment: 99 },
      });
      s.permissionOf.mia = "admin";
      const out = await publish(s);
      assert.equal(out.code, "approval-missing");
      assert.equal(s.pushes.length, 0);
    });

    it("refuses an approval stored before the approver's id was kept: it cannot be read back", async () => {
      const w = world();
      const s = await makeScenario(w, { target });
      const stored = s.storage.map.get("prop-1");
      const { approverId: _id, ...decision } = stored.decision;
      s.storage.map.set("prop-1", { ...stored, decision });
      const out = await publish(s);
      assert.equal(out.code, "approver-unidentified");
      assert.equal(s.pushes.length, 0);
    });
  });
}
