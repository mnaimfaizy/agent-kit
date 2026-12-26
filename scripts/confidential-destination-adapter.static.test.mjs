// The Confidential destination's own answers over the fake GitHub API: check,
// probe, create, the report's inert text, and what its answers and errors carry.
// Static: every request goes to an in-memory fake, and nothing is started.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mock, test } from "node:test";

import { deliveryDigest } from "../cli/src/security/audit-delivery.mjs";
import { serialise } from "../cli/src/security/audit-payload.mjs";
import {
  BODY_LIMIT,
  ENTRY_MESSAGE,
  MARKER_PREFIX,
  REPORT_TITLE,
  deliveryParts,
  entryPath,
  executionEntry,
  installationRepositories,
  reportBody,
} from "../cli/src/security/confidential-destination.mjs";
import {
  FACTS,
  STOPPED,
  SUBJECT,
  TEXT,
  assertCarriesNothing,
  executionOf,
} from "./audit-delivery-fakes.mjs";
import { change, valid } from "./audit-payload-fixtures.mjs";
import {
  OTHER,
  OWNER,
  PUBLISHER,
  REPO_ID,
  addIssue,
  commitFile,
  destinationOver,
  fakeApi,
} from "./confidential-destination-fakes.mjs";

const DELIVERY = "d".repeat(64);
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const MEDIUM = SUBJECT["full-medium"];
const argsOf = (subject, part = "execution") => ({
  delivery: DELIVERY,
  part,
  digest: deliveryDigest(FACTS, subject).sha256,
  subject,
  execution: executionOf(subject),
  facts: FACTS,
});
const createOf = (api, args) => destinationOver(api).create(args);
const UNREADABLE = { message: "the Reporting destination could not be read" };
const paths = (api) => api.log.map((l) => l.replace(/\?.*$/, ""));
const REPO = "/repos/owner/reports";
const FIND = ["GET /installation/repositories", `GET ${REPO}`];
const CHECK = [
  ...FIND,
  ...["collaborators", "invitations", "keys", "hooks", "actions/permissions"].map(
    (r) => `GET ${REPO}/${r}`,
  ),
];

// Each read `check()` makes, and a change of what it reads that must answer `changed`.
const CHANGES = {
  "owner id": (api) => (api.repo.owner.id = OTHER),
  "organisation owner": (api) => (api.repo.owner.type = "Organization"),
  "public visibility": (api) => Object.assign(api.repo, { private: false, visibility: "public" }),
  "internal visibility": (api) => (api.repo.visibility = "internal"),
  "another collaborator": (api) => api.collaborators.push({ id: OTHER, login: "other" }),
  "pending invitation": (api) => api.invitations.push({ id: 1 }),
  "deploy key": (api) => api.keys.push({ id: 1 }),
  webhook: (api) => api.hooks.push({ id: 1 }),
  "actions on": (api) => (api.actions.enabled = true),
};
const READS = {
  listing: "/installation/repositories",
  repository: `${REPO}`,
  collaborators: `${REPO}/collaborators`,
  invitations: `${REPO}/invitations`,
  keys: `${REPO}/keys`,
  hooks: `${REPO}/hooks`,
  actions: `${REPO}/actions/permissions`,
};

/** Makes every GET of `path` fail, as a server error. */
function failing(api, path, answer = { status: 500, headers: {}, body: {} }) {
  api.behave.request = (req, real) =>
    req.method === "GET" && req.path.split("?")[0] === path ? answer : real();
}

async function thrown(promise) {
  const err = await promise.then(
    () => assert.fail("expected a throw"),
    (e) => e,
  );
  assert.deepEqual({ message: err.message }, UNREADABLE);
  assert.equal(err.cause, undefined);
  assertCarriesNothing({ message: err.message, stack: err.stack });
  return err;
}

test("the boundary takes three positive integer ids and names no value when it refuses", () => {
  const api = fakeApi();
  for (const bad of [0, -1, 1.5, "9001", null, Number.MAX_SAFE_INTEGER + 1]) {
    for (const key of ["destination", "owner", "publisher"]) {
      assert.throws(
        () => destinationOver(api, { [key]: bad }),
        (e) => e instanceof TypeError && !e.message.includes(String(bad)),
      );
    }
  }
  assert.throws(() => destinationOver({}), TypeError);
});

test("deliveryParts gives a report only for a payload with findings", () => {
  assert.deepEqual(deliveryParts(SUBJECT["full-clean"]), ["execution"]);
  assert.deepEqual(deliveryParts(STOPPED), ["execution"]);
  assert.deepEqual(deliveryParts(MEDIUM), ["execution", "report"]);
  assert.deepEqual(deliveryParts(SUBJECT["pr-introduced"]), ["execution", "report"]);
});

test("check approves a private personal repository read by id, in this order", async () => {
  const api = fakeApi();
  assert.deepEqual(await destinationOver(api).check(), { id: REPO_ID, boundary: "approved" });
  assert.deepEqual(paths(api), CHECK);
});

test("check finds the id on a later page of the installation's listing, and after a rename", async () => {
  const api = fakeApi();
  api.installed = Array.from({ length: 150 }, (_, i) => ({ id: i + 1, full_name: `owner/r${i}` }));
  api.oldNames.push("owner/reports");
  api.repo.name = "renamed";
  assert.deepEqual(await destinationOver(api).check(), { id: REPO_ID, boundary: "approved" });
  assert.equal(api.log.filter((l) => l.startsWith("GET /installation/")).length, 2);
  assert.ok(api.log.slice(2).every((l) => l.startsWith("GET /repos/owner/renamed")));
});

test("check passes a collaborator listing without the owner", async () => {
  const api = fakeApi();
  api.collaborators = [];
  assert.equal((await destinationOver(api).check()).boundary, "approved");
});

test("each change check reads answers changed", async () => {
  for (const [name, apply] of Object.entries(CHANGES)) {
    const api = fakeApi();
    apply(api);
    assert.deepEqual(
      await destinationOver(api).check(),
      { id: REPO_ID, boundary: "changed" },
      name,
    );
  }
});

test("a repository read whose id differs from the listing's answers changed, and reads nothing more", async () => {
  const api = fakeApi();
  api.behave.request = async (req, real) => {
    const got = await real();
    return req.path === REPO ? { ...got, body: { ...got.body, id: REPO_ID + 1 } } : got;
  };
  assert.equal((await destinationOver(api).check()).boundary, "changed");
  assert.deepEqual(paths(api), FIND);
});

test("probe and create fail when the repository read gives another id", async () => {
  const api = fakeApi();
  reportIssue(api);
  api.behave.request = async (req, real) => {
    const got = await real();
    return req.path === REPO ? { ...got, body: { ...got.body, id: REPO_ID + 1 } } : got;
  };
  for (const part of ["execution", "report"]) {
    await thrown(destinationOver(api).probe({ delivery: DELIVERY, part }));
    assert.deepEqual(await createOf(api, argsOf(MEDIUM, part)), { outcome: "refused" });
  }
  assert.deepEqual(api.writes(), []);
});

test("a change wins over a failed read, and a failed read alone throws", async () => {
  for (const [name, path] of Object.entries(READS)) {
    const api = fakeApi();
    failing(api, path);
    await thrown(destinationOver(api).check(), name);
    if (name !== "listing") assert.deepEqual(paths(api), CHECK, `${name}: every read is made`);
    if (["listing", "collaborators"].includes(name)) continue;
    api.collaborators.push({ id: OTHER, login: "other" });
    assert.equal((await destinationOver(api).check()).boundary, "changed", name);
  }
});

test("no entry with the id in a complete listing, and a redirect, are failed reads", async () => {
  const gone = fakeApi();
  gone.repo.id = REPO_ID + 1;
  await thrown(destinationOver(gone).check());
  const moved = fakeApi();
  failing(moved, REPO, { status: 301, headers: { location: "x" }, body: {} });
  await thrown(destinationOver(moved).check());
  const later = fakeApi();
  later.installed = Array.from({ length: 150 }, (_, i) => ({ id: i + 1, full_name: `o/r${i}` }));
  later.behave.request = (req, real) =>
    req.path.includes("installation") && req.path.endsWith("page=2")
      ? { status: 502, headers: {}, body: {} }
      : real();
  await thrown(destinationOver(later).check());
});

test("probe execution: none only after the repository read by id succeeds", async () => {
  const api = fakeApi();
  const dest = destinationOver(api);
  assert.deepEqual(await dest.probe({ delivery: DELIVERY, part: "execution" }), {
    found: "none",
  });
  assert.deepEqual(paths(api), [...FIND, `GET ${REPO}/contents/${entryPath(DELIVERY)}`]);
  for (const path of [READS.listing, READS.repository]) {
    const failed = fakeApi();
    failing(failed, path);
    await thrown(destinationOver(failed).probe({ delivery: DELIVERY, part: "execution" }));
    assert.ok(!failed.log.some((l) => l.includes("/contents/")));
  }
});

test("probe execution throws for a file with no commit listed, or a commit page that fails", async () => {
  const api = fakeApi();
  commitFile(api, entryPath(DELIVERY), executionEntry(argsOf(MEDIUM)));
  api.files().get(entryPath(DELIVERY)).commits = [];
  await thrown(destinationOver(api).probe({ delivery: DELIVERY, part: "execution" }));
  const paged = fakeApi();
  for (let i = 0; i < 101; i += 1) {
    commitFile(paged, entryPath(DELIVERY), executionEntry(argsOf(MEDIUM)));
  }
  paged.behave.request = (req, real) =>
    req.path.includes("/commits") && req.path.endsWith("page=2")
      ? { status: 500, headers: {}, body: [] }
      : real();
  await thrown(destinationOver(paged).probe({ delivery: DELIVERY, part: "execution" }));
});

test("probe execution: a commit linked to the publisher only by its email, or two commits, give unknown", async () => {
  const api = fakeApi();
  const path = entryPath(DELIVERY);
  const bytes = executionEntry(argsOf(MEDIUM));
  commitFile(api, path, bytes, { account: null, signed: false });
  api.files().get(path).commits[0].email = `${PUBLISHER}@users.noreply.github.com`;
  const one = await destinationOver(api).probe({ delivery: DELIVERY, part: "execution" });
  assert.equal(one.record.writer, "unknown");
  commitFile(api, path, bytes);
  const two = await destinationOver(api).probe({ delivery: DELIVERY, part: "execution" });
  assert.equal(two.record.writer, "unknown");
  assertCarriesNothing([one, two]);
});

test("probe execution: the writer is GitHub's attribution with a valid signature, and each field alone can break it", async () => {
  const path = entryPath(DELIVERY);
  const bytes = executionEntry(argsOf(MEDIUM));
  const other = { id: OTHER, login: "other", type: "User" };
  const cases = {
    publisher: [{}, "publisher"],
    "author another account": [{ author: other }, "other"],
    "committer another account": [{ committer: other }, "other"],
    "author missing": [{ author: null }, "unknown"],
    "committer missing": [{ committer: null }, "unknown"],
    "author empty": [{ author: {} }, "unknown"],
    "committer empty": [{ committer: {} }, "unknown"],
    "author id zero": [{ author: { id: 0, login: "x" } }, "unknown"],
    "committer id a string": [{ committer: { id: String(PUBLISHER), login: "x" } }, "unknown"],
    "not verified": [{ verified: false }, "unknown"],
    "verified, reason not valid": [{ reason: "unknown_key" }, "unknown"],
    "verification missing": [{ verification: null }, "unknown"],
    "the publisher's email, no valid signature": [
      { author: null, committer: null, verified: false },
      "unknown",
    ],
  };
  for (const [name, [edit, writer]] of Object.entries(cases)) {
    const api = fakeApi();
    commitFile(api, path, bytes);
    api.behave.request = async (req, real) => {
      const got = await real();
      if (!req.path.includes("/commits?")) return got;
      const [c] = got.body;
      if ("author" in edit) c.author = edit.author;
      if ("committer" in edit) c.committer = edit.committer;
      if ("verified" in edit) c.commit.verification.verified = edit.verified;
      if ("reason" in edit) c.commit.verification.reason = edit.reason;
      if ("verification" in edit) delete c.commit.verification;
      return got;
    };
    const got = await destinationOver(api).probe({ delivery: DELIVERY, part: "execution" });
    assert.equal(got.record.writer, writer, name);
  }
});

test("probe execution: bytes that no longer fit the marker give a record of another version", async () => {
  const path = entryPath(DELIVERY);
  const bytes = executionEntry(argsOf(MEDIUM));
  const file = JSON.parse(bytes.toString("utf8"));
  // Canonical bytes whose marker fits the entry, so only the rule under test fails.
  const refit = (entry) =>
    serialise({ marker: { ...file.marker, content: sha256(serialise(entry)) }, entry });
  const edits = {
    "not JSON": Buffer.from("{"),
    "not canonical": Buffer.from(JSON.stringify(file, null, 2)),
    "content differs": Buffer.from(
      JSON.stringify({ ...file, entry: { ...file.entry, head: "3".repeat(40) } }),
    ),
    "another version": Buffer.from(
      JSON.stringify({ ...file, marker: { ...file.marker, version: 2 } }),
    ),
    "part report": serialise({ ...file, marker: { ...file.marker, part: "report" } }),
    "base in full mode": refit({ ...file.entry, base: "4".repeat(40) }),
    "pr mode without base": refit({ ...file.entry, mode: "pr" }),
  };
  for (const [name, changed] of Object.entries(edits)) {
    const api = fakeApi();
    commitFile(api, path, changed);
    const got = await destinationOver(api).probe({ delivery: DELIVERY, part: "execution" });
    assert.equal(got.found, "one", name);
    assert.deepEqual(
      { version: got.record.version, digest: got.record.digest },
      { version: 0, digest: null },
      name,
    );
  }
  const api = fakeApi();
  commitFile(api, path, bytes);
  const fits = await destinationOver(api).probe({ delivery: DELIVERY, part: "execution" });
  assert.deepEqual(
    { ...fits.record, writer: undefined },
    {
      delivery: DELIVERY,
      part: "execution",
      digest: argsOf(MEDIUM).digest,
      version: 1,
      writer: undefined,
    },
  );
});

const reportIssue = (api, extra = {}) =>
  addIssue(api, { title: REPORT_TITLE, body: reportBody(argsOf(MEDIUM)), ...extra });
const probeReport = (api) => destinationOver(api).probe({ delivery: DELIVERY, part: "report" });

test("probe report: none, one by its author, and many, over every issue", async () => {
  const api = fakeApi();
  assert.deepEqual(await probeReport(api), { found: "none" });
  assert.match(api.log.at(-1), /issues\?state=all&sort=created&direction=asc&per_page=100&page=1$/);
  addIssue(api, { title: "another", body: "nothing marked" });
  addIssue(api, { title: "another", body: null });
  reportIssue(api);
  assert.deepEqual(await probeReport(api), {
    found: "one",
    record: {
      delivery: DELIVERY,
      part: "report",
      digest: argsOf(MEDIUM).digest,
      version: 1,
      writer: "publisher",
    },
  });
  reportIssue(api, { user: { id: OTHER, login: "other" } });
  assert.deepEqual(await probeReport(api), { found: "many" });
});

test("probe report: another author is other, and no author is unknown", async () => {
  for (const [user, writer] of [
    [{ id: OTHER, login: "other" }, "other"],
    [null, "unknown"],
  ]) {
    const api = fakeApi();
    reportIssue(api, { user });
    assert.equal((await probeReport(api)).record.writer, writer);
  }
});

test("probe report: a pull request with a marker is skipped, and a marker that does not parse counts", async () => {
  const api = fakeApi();
  reportIssue(api, { pull: true });
  assert.deepEqual(await probeReport(api), { found: "none" });
  addIssue(api, { title: REPORT_TITLE, body: `${MARKER_PREFIX}{"delivery":"${DELIVERY}" -->\nx` });
  const got = await probeReport(api);
  assert.deepEqual([got.found, got.record.version], ["one", 0]);
  addIssue(api, { title: REPORT_TITLE, body: `${MARKER_PREFIX}${"e".repeat(64)} -->\nx` });
  assert.equal((await probeReport(api)).found, "one");
});

test("probe report: another delivery's valid report issue is not counted", async () => {
  const api = fakeApi();
  addIssue(api, {
    title: REPORT_TITLE,
    body: reportBody({ ...argsOf(MEDIUM), delivery: "e".repeat(64) }),
  });
  assert.deepEqual(await probeReport(api), { found: "none" });
  reportIssue(api);
  const got = await probeReport(api);
  assert.deepEqual([got.found, got.record.version], ["one", 1]);
});

test("probe report: a marker that parses but is not the canonical line is another version", async () => {
  const api = fakeApi();
  const body = reportBody(argsOf(MEDIUM)).replace(`${MARKER_PREFIX}{`, `${MARKER_PREFIX}{ `);
  assert.doesNotThrow(() => JSON.parse(body.split("\n")[0].slice(MARKER_PREFIX.length, -4)));
  addIssue(api, { title: REPORT_TITLE, body });
  const got = await probeReport(api);
  assert.deepEqual([got.found, got.record.version, got.record.digest], ["one", 0, null]);
});

test("probe report: an issue listed on two pages is one issue, not many", async () => {
  const api = fakeApi();
  for (let i = 0; i < 99; i += 1) addIssue(api, { title: "filler", body: "" });
  reportIssue(api);
  addIssue(api, { title: "filler", body: "" });
  api.behave.request = async (req, real) => {
    const got = await real();
    if (!req.path.includes("/issues?") || !req.path.endsWith("page=1")) return got;
    // An issue added before page 2 is read moves the last of page 1 on to page 2.
    addIssue(api, { title: "filler", body: "" });
    api.issues.splice(99, 0, api.issues.pop());
    return got;
  };
  assert.equal((await probeReport(api)).found, "one");
});

test("probe report: a page that fails or is malformed throws, never none", async () => {
  const answers = {
    "page 2 fails": (req, real) =>
      req.path.endsWith("page=2") ? { status: 500, headers: {}, body: [] } : real(),
    "page 2 not a list": (req, real) =>
      req.path.endsWith("page=2") ? { status: 200, headers: {}, body: {} } : real(),
    "another repository": async (req, real) => {
      const got = await real();
      if (!req.path.includes("/issues?")) return got;
      got.body[0].repository_url = "https://api.github.com/repos/owner/elsewhere";
      return got;
    },
    redirect: (req, real) =>
      req.path.includes("/issues?")
        ? { status: 302, headers: { location: "x" }, body: [] }
        : real(),
  };
  for (const [name, behave] of Object.entries(answers)) {
    const api = fakeApi();
    for (let i = 0; i < 101; i += 1) addIssue(api, { title: "filler", body: "" });
    api.behave.request = behave;
    await thrown(probeReport(api), name);
  }
});

test("probe report: a changed body, marker or title gives a record of another version", async () => {
  const body = reportBody(argsOf(MEDIUM));
  const lines = body.split("\n");
  const edits = {
    body: { body: `${body}\nmore` },
    marker: {
      body: [lines[0].replace('"version":1', '"version":2'), ...lines.slice(1)].join("\n"),
    },
    title: { title: "another title", body },
    "marker only": { body: lines[0] },
  };
  for (const [name, edit] of Object.entries(edits)) {
    const api = fakeApi();
    addIssue(api, { title: REPORT_TITLE, ...edit });
    const got = await probeReport(api);
    assert.deepEqual([got.found, got.record.version, got.record.digest], ["one", 0, null], name);
  }
  const api = fakeApi();
  api.normalise = (b) => `${b.replace(/\n/g, "\r\n")}  \n`;
  reportIssue(api);
  assert.equal((await probeReport(api)).record.version, 1, "CRLF and trailing white space fit");
});

test("create writes the execution entry once, at its path, with the fixed message", async () => {
  const api = fakeApi();
  const args = argsOf(STOPPED);
  const sent = [];
  api.behave.request = (req, real) => (req.method === "PUT" && sent.push(req.body), real());
  assert.deepEqual(await createOf(api, args), { outcome: "created" });
  assert.deepEqual(paths(api), [...FIND, `PUT ${REPO}/contents/${entryPath(DELIVERY)}`]);
  assert.deepEqual(sent, [
    { message: ENTRY_MESSAGE, content: executionEntry(args).toString("base64") },
  ]);
  const file = api.files().get(entryPath(DELIVERY));
  assert.ok(file.bytes.equals(executionEntry(args)));
  assert.equal(file.commits[0].message, ENTRY_MESSAGE);
  assertCarriesNothing([file.bytes.toString("utf8"), sent[0].message, REPORT_TITLE]);
  assert.deepEqual(await createOf(api, args), { outcome: "unknown" }, "an existing path");
  assert.equal(api.files().get(entryPath(DELIVERY)).commits.length, 1);
  api.assertOnlyTwoWrites();
});

test("create sends the report issue with its title and body only", async () => {
  const api = fakeApi();
  const args = argsOf(MEDIUM, "report");
  const sent = [];
  api.behave.request = (req, real) => (req.method === "POST" && sent.push(req.body), real());
  assert.deepEqual(await createOf(api, args), { outcome: "created" });
  assert.deepEqual(sent, [{ title: REPORT_TITLE, body: reportBody(args) }]);
  assert.deepEqual(paths(api), [...FIND, `POST ${REPO}/issues`]);
  api.assertOnlyTwoWrites();
});

test("create writes under the name the listing gives after a rename", async () => {
  const api = fakeApi();
  api.oldNames.push("owner/reports");
  api.repo.name = "renamed";
  assert.deepEqual(await createOf(api, argsOf(STOPPED)), { outcome: "created" });
  assert.equal(api.writes()[0], `PUT /repos/owner/renamed/contents/${entryPath(DELIVERY)}`);
});

test("create refuses with no request: another digest, a report with no findings, a body over the limit", async () => {
  const long = valid(
    change(
      TEXT["full-medium"],
      "the synthetic handler returns",
      `the synthetic handler ${"a".repeat(BODY_LIMIT)} returns`,
    ),
  );
  assert.ok(Buffer.byteLength(reportBody(argsOf(long, "report"))) > BODY_LIMIT);
  const cases = {
    "another digest": { ...argsOf(MEDIUM), digest: "0".repeat(64) },
    "report for a clean payload": argsOf(SUBJECT["full-clean"], "report"),
    "report for an incomplete run": argsOf(STOPPED, "report"),
    "unknown part": argsOf(MEDIUM, "notes"),
    "over the limit": argsOf(long, "report"),
  };
  for (const [name, args] of Object.entries(cases)) {
    const api = fakeApi();
    assert.deepEqual(await createOf(api, args), { outcome: "refused" }, name);
    assert.deepEqual(api.log, [], name);
  }
});

test("create refuses, sending no write, when the read before it fails", async () => {
  for (const path of [READS.listing, READS.repository]) {
    const api = fakeApi();
    failing(api, path);
    assert.deepEqual(await createOf(api, argsOf(MEDIUM, "report")), { outcome: "refused" });
    assert.deepEqual(api.writes(), []);
  }
});

test("create refuses, sending no write, when its own repository read shows another owner or visibility", async () => {
  const cases = {
    "owner id": (api) => (api.repo.owner.id = OTHER),
    "private false": (api) => (api.repo.private = false),
    "visibility internal": (api) => (api.repo.visibility = "internal"),
    "visibility public": (api) => Object.assign(api.repo, { private: false, visibility: "public" }),
  };
  for (const [name, edit] of Object.entries(cases)) {
    for (const part of ["execution", "report"]) {
      const api = fakeApi();
      edit(api);
      assert.deepEqual(await createOf(api, argsOf(MEDIUM, part)), { outcome: "refused" }, name);
      assert.deepEqual(paths(api), FIND, `${name}: ${part}`);
    }
  }
});

test("create: no documented status is a refusal, and every other answer is unknown", async () => {
  const answer = (status, body = {}) => ({ status, headers: {}, body });
  const shared = {
    "documented 404": answer(404),
    "documented 409": answer(409),
    "documented 422": answer(422),
    "server error": answer(500),
    unavailable: answer(503),
    redirect: answer(307),
    throw: "throw",
    "no status": { headers: {} },
    "malformed body": answer(201, "created"),
    "200 for a create": "200",
  };
  const cases = {
    execution: {
      ...shared,
      "another path": answer(201, {
        content: {
          path: "executions/x.json",
          url: `https://api.github.com${REPO}/contents/executions/x.json`,
        },
        commit: {},
      }),
      "another repository": "elsewhere",
    },
    report: {
      ...shared,
      "documented 400": answer(400),
      "documented 403": answer(403),
      "documented 410": answer(410),
      "another issue": answer(201, {
        number: 4,
        repository_url: `https://api.github.com${REPO}`,
        body: "x",
      }),
      "another repository": "elsewhere",
    },
  };
  for (const [part, answers] of Object.entries(cases)) {
    for (const [name, given] of Object.entries(answers)) {
      const api = fakeApi();
      api.behave.request = async (req, real) => {
        if (req.method === "GET") return real();
        if (given === "throw") throw new Error(`boom ${JSON.stringify(req.body)}`);
        const got = await real();
        if (given === "200") return { ...got, status: 200 };
        if (given === "elsewhere") {
          const elsewhere = JSON.parse(
            JSON.stringify(got.body).replaceAll("owner/reports", "owner/other"),
          );
          return { ...got, body: elsewhere };
        }
        return given;
      };
      const got = await createOf(api, argsOf(MEDIUM, part));
      assert.deepEqual(got, { outcome: "unknown" }, `${part}: ${name}`);
      assert.equal(api.writes().length, 1, `${part}: ${name}`);
    }
  }
});

test("the fake API fails a test on any other write", async () => {
  const api = fakeApi();
  await api.request({ method: "DELETE", path: `${REPO}/contents/x` });
  assert.throws(() => api.assertOnlyTwoWrites(), assert.AssertionError);
});

// A report body of `bytes` UTF-8 bytes, padded with `char` inside a finding's text.
function reportOf(bytes, char) {
  const padded = (n) =>
    valid(
      change(
        TEXT["full-medium"],
        "the synthetic handler returns",
        `the synthetic handler ${char.repeat(n)} returns`,
      ),
    );
  const size = (n) => Buffer.byteLength(reportBody(argsOf(padded(n), "report")));
  const step = size(2) - size(1);
  const n = 1 + (bytes - size(1)) / step;
  assert.ok(Number.isInteger(n), "the padding reaches the size exactly");
  return padded(n);
}

test("create sends a report of exactly the limit, and refuses one over it in bytes but not characters", async () => {
  const at = argsOf(reportOf(BODY_LIMIT, "a"), "report");
  assert.equal(Buffer.byteLength(reportBody(at)), BODY_LIMIT);
  const sent = fakeApi();
  assert.deepEqual(await createOf(sent, at), { outcome: "created" });
  assert.deepEqual(paths(sent), [...FIND, `POST ${REPO}/issues`]);
  const over = argsOf(reportOf(BODY_LIMIT + 1, "\u00e9"), "report");
  const body = reportBody(over);
  assert.ok(Buffer.byteLength(body) > BODY_LIMIT && body.length <= BODY_LIMIT);
  const refused = fakeApi();
  assert.deepEqual(await createOf(refused, over), { outcome: "refused" });
  assert.deepEqual(refused.log, []);
});

test("a delivery identity that is not 64 hex digits sends no request", async () => {
  for (const delivery of ["../x", "D".repeat(64), "d".repeat(63)]) {
    const api = fakeApi();
    for (const part of ["execution", "report"]) {
      await thrown(destinationOver(api).probe({ delivery, part }));
      const args = { ...argsOf(MEDIUM, part), delivery };
      assert.deepEqual(await createOf(api, args), { outcome: "refused" }, delivery);
    }
    assert.deepEqual(api.log, [], delivery);
  }
});

// Replaces the installation listing's answer with `edit` of it.
const listing = (api, edit) => {
  api.behave.request = async (req, real) =>
    req.path.startsWith("/installation/") ? edit(await real()) : real();
};

test("the listing's entry for the id must be one, with a name, before any other request", async () => {
  const cases = {
    "a name that leaves the path": (got) => {
      got.body.repositories.at(-1).full_name = "../x";
      return got;
    },
    "two entries with the id": (got) => {
      got.body.repositories.unshift({ id: REPO_ID, full_name: "owner/elsewhere" });
      return got;
    },
    "an item that is not an object": (got) => {
      got.body.repositories.unshift(1);
      return got;
    },
    "a link header that is not a string": (got) => ({
      ...got,
      headers: { link: [`<${"https://api.github.com"}/next>; rel="next"`] },
    }),
  };
  for (const [name, edit] of Object.entries(cases)) {
    const api = fakeApi();
    listing(api, edit);
    await thrown(destinationOver(api).check(), name);
    await thrown(destinationOver(api).probe({ delivery: DELIVERY, part: "report" }), name);
    assert.deepEqual(await createOf(api, argsOf(MEDIUM, "report")), { outcome: "refused" }, name);
    assert.deepEqual(
      paths(api),
      Array(3).fill("GET /installation/repositories"),
      `${name}: no other request`,
    );
  }
});

test("probe report: an issue page whose link header is not a string throws, never none", async () => {
  const api = fakeApi();
  api.behave.request = async (req, real) => {
    const got = await real();
    return req.path.includes("/issues?") ? { ...got, headers: { link: 1 } } : got;
  };
  await thrown(probeReport(api));
});

test("probe execution: a commit page item that is not an object throws", async () => {
  const api = fakeApi();
  commitFile(api, entryPath(DELIVERY), executionEntry(argsOf(MEDIUM)));
  api.behave.request = async (req, real) => {
    const got = await real();
    return req.path.includes("/commits?") ? { ...got, body: ["x"] } : got;
  };
  await thrown(destinationOver(api).probe({ delivery: DELIVERY, part: "execution" }));
});

test("check: a collaborator with no numeric id is a failed read, and private false alone is changed", async () => {
  const api = fakeApi();
  api.collaborators.push({ login: "nobody" });
  await thrown(destinationOver(api).check());
  assert.deepEqual(paths(api), CHECK);
  const open = fakeApi();
  open.repo.private = false;
  assert.equal((await destinationOver(open).check()).boundary, "changed");
  assert.deepEqual(paths(open), FIND);
});

test("an entry answer for another path or another repository is not the entry", async () => {
  const path = entryPath(DELIVERY);
  const edits = {
    path: (c) => (c.path = "executions/other.json"),
    url: (c) => (c.url = c.url.replace("/repos/owner/reports/", "/repos/owner/other/")),
  };
  for (const [name, edit] of Object.entries(edits)) {
    const probed = fakeApi();
    commitFile(probed, path, executionEntry(argsOf(MEDIUM)));
    probed.behave.request = async (req, real) => {
      const got = await real();
      if (req.path.includes("/contents/")) edit(got.body);
      return got;
    };
    await thrown(destinationOver(probed).probe({ delivery: DELIVERY, part: "execution" }), name);
    const created = fakeApi();
    created.behave.request = async (req, real) => {
      const got = await real();
      if (req.method === "PUT") edit(got.body.content);
      return got;
    };
    assert.deepEqual(await createOf(created, argsOf(MEDIUM)), { outcome: "unknown" }, name);
  }
});

const INERT = "@octocat #12 owner/reports#3 https://example.com/x <img src=x onerror=1> ``````";

test("each report string sits in a fence longer than any backtick run in it", () => {
  const subject = valid(change(TEXT["full-medium"], "the synthetic handler returns", INERT));
  const [finding] = subject.report.findings;
  assert.ok(finding.evidence.includes(INERT));
  const body = reportBody(argsOf(subject, "report"));
  const fence = "`".repeat(7);
  assert.ok(body.includes(`${fence}\n${finding.evidence}\n${fence}`));
  assert.equal(body.split("@octocat").length, 2, "only inside its fence");
  for (const block of body.split(/\n\n/).filter((b) => b.startsWith("```"))) {
    const open = /^`+/.exec(block)[0];
    const inner = block.slice(open.length + 1, -open.length - 1);
    const longest = Math.max(0, ...[...inner.matchAll(/`+/g)].map(([r]) => r.length));
    assert.ok(open.length >= 3 && open.length > longest && block.endsWith(`\n${open}`));
  }
});

test("hidden characters are escaped, and the marker stays first and fits on read-back", async () => {
  const hidden = "a\u0000b\u2028c\u2029d\u001be --> x";
  const notes = `${MARKER_PREFIX}{"delivery":"${DELIVERY}"} -->\nline\rwith a lone CR ${hidden}`;
  const subject = valid(change(TEXT["full-medium"], "### Notes\n", `### Notes\n\n${notes}\n`));
  assert.ok(subject.report.notes.includes("\u2028"));
  const args = argsOf(subject, "report");
  const body = reportBody(args);
  assert.ok(body.split("\n")[0].startsWith(MARKER_PREFIX));
  assert.ok(!/[\u0000\u2028\u2029\u001b\r]/.test(body));
  assert.ok(body.includes("a\\u0000b\\u2028c\\u2029d\\u001be --> x"));
  assert.ok(
    body.includes(`\`\`\`\n${MARKER_PREFIX}{"delivery"`),
    "the planted marker line is fenced",
  );
  const api = fakeApi();
  assert.deepEqual(await createOf(api, args), { outcome: "created" });
  const got = await probeReport(api);
  assert.deepEqual([got.found, got.record.version, got.record.digest], ["one", 1, args.digest]);
});

test("the module writes nothing to the console, and its answers carry nothing", async (t) => {
  const said = [];
  for (const name of ["log", "info", "warn", "error", "debug", "trace"]) {
    t.mock.method(console, name, (...a) => said.push(a));
  }
  const api = fakeApi();
  const dest = destinationOver(api);
  // A probe's `found` is the word "none" or "one", so only its record is checked.
  const answers = [
    await dest.check(),
    await dest.create(argsOf(MEDIUM)),
    await dest.create(argsOf(MEDIUM, "report")),
    (await dest.probe({ delivery: DELIVERY, part: "execution" })).record,
    (await dest.probe({ delivery: DELIVERY, part: "report" })).record,
  ];
  failing(api, READS.hooks, { status: 500, headers: {}, body: { message: TEXT["full-medium"] } });
  await thrown(dest.check());
  mock.restoreAll();
  assert.deepEqual(said, []);
  assertCarriesNothing(answers);
});

test("installationRepositories lists every page, as the destination's own reads take it", async () => {
  const api = fakeApi();
  api.installed = Array.from({ length: 150 }, (_, i) => ({ id: 20_000 + i, full_name: `o/r${i}` }));
  const listed = await installationRepositories(api);
  assert.equal(listed.length, 151);
  assert.deepEqual(
    listed.map((r) => r.id),
    [...api.installed.map((r) => r.id), REPO_ID],
  );
  const own = api.log.slice();
  api.log.length = 0;
  await destinationOver(api).check();
  const firstReads = api.log.filter((l) => l.startsWith("GET /installation/repositories"));
  assert.deepEqual(own, firstReads);
});

test("installationRepositories throws a fixed error on a failed or partial read", async () => {
  for (const fail of [
    () => ({ status: 500, headers: {}, body: {} }),
    () => ({ status: 200, headers: {}, body: { repositories: "x" } }),
    () => ({ status: 200, headers: { link: 7 }, body: { repositories: [] } }),
    () => {
      throw new Error(`secret ${MARKER_PREFIX}`);
    },
  ]) {
    const api = fakeApi();
    api.behave.request = fail;
    await assert.rejects(installationRepositories(api), (error) => {
      assert.equal(error.message, "the Reporting destination could not be read");
      assert.equal(error.cause, undefined);
      return true;
    });
  }
  assert.throws(() => installationRepositories({}), TypeError);
});
