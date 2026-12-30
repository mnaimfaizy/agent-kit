// The delivery schemas, the execution and delivery identities, the subject's
// digest, the incomplete-run subject and the receipt's bytes.
// Static: it reads tracked files and starts nothing.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { problems } from "../cli/src/harness/custom/schema.mjs";
import {
  DELIVERY_LEASE_MS,
  checkpointKey,
  deliveryIdentity,
  deliveryPublisher,
  executionFault,
  incompleteRunSubject,
  noResultSubject,
  subjectDigest,
} from "../cli/src/security/audit-delivery.mjs";
import { auditEnvelope, serialise } from "../cli/src/security/audit-payload.mjs";
import {
  FACTS,
  DESTINATION,
  START,
  STOPPED,
  SUBJECT,
  executionOf,
  fakeDestination,
  fakeStore,
  fakeTime,
} from "./audit-delivery-fakes.mjs";
import { ROOT, envelopeFields } from "./audit-payload-fixtures.mjs";

const NAMES = [
  "delivery-execution",
  "delivery-incomplete-run",
  "delivery-no-result",
  "delivery-execution-facts",
  "delivery-checkpoint",
  "delivery-receipt",
];
const schema = (name) => JSON.parse(readFileSync(join(ROOT, `cli/${name}.schema.json`), "utf8"));
const body = ({ $schema, title, description, ...rest }) => rest;

async function verified(subject = SUBJECT["full-medium"], parts = ["execution", "report"]) {
  const store = fakeStore();
  const pub = deliveryPublisher({ store, destination: fakeDestination().adapter, ...fakeTime() });
  const answer = await pub.deliver({
    execution: executionOf(subject),
    destination: DESTINATION,
    subject,
    facts: FACTS,
    parts,
  });
  assert.equal(answer.status, "delivered");
  return { answer, checkpoint: store.only() };
}

test("each of the six schemas is at version 1 and refuses any other version", async () => {
  const { answer, checkpoint } = await verified();
  const docs = {
    "delivery-execution": executionOf(SUBJECT["pr-introduced"]),
    "delivery-incomplete-run": structuredClone(STOPPED),
    "delivery-no-result": structuredClone(noResultSubject("transfer-refused")),
    "delivery-execution-facts": {
      version: 1,
      execution: executionOf(SUBJECT["pr-introduced"]),
      destination: DESTINATION,
      key: `sha256:${"a".repeat(64)}`,
      ...structuredClone(FACTS),
      handover: { state: "none" },
    },
    "delivery-checkpoint": checkpoint,
    "delivery-receipt": answer.receipt,
  };
  for (const name of NAMES) {
    const s = schema(name);
    const doc = structuredClone(docs[name]);
    assert.deepEqual(s.properties.version, { enum: [1] }, name);
    assert.deepEqual(problems(s, doc), [], name);
    for (const version of [0, 2, "1", null]) {
      assert.notDeepEqual(problems(s, { ...doc, version }), [], `${name} at ${version}`);
    }
    const { version, ...none } = doc;
    assert.notDeepEqual(problems(s, none), [], `${name} without a version`);
  }
});

test("each schema's repeated part is the schema it repeats", () => {
  const execution = body(schema("delivery-execution"));
  assert.deepEqual(
    schema("delivery-incomplete-run").properties.envelope,
    body(schema("audit-envelope")),
  );
  assert.deepEqual(schema("delivery-receipt").properties.execution, execution);
  assert.deepEqual(schema("delivery-checkpoint").properties.execution, execution);
  assert.deepEqual(
    schema("delivery-checkpoint").properties.receipt,
    body(schema("delivery-receipt")),
  );
});

test("each schema ships in the CLI package and the release snapshot", () => {
  const files = JSON.parse(readFileSync(join(ROOT, "cli/package.json"), "utf8")).files;
  const manifest = readFileSync(join(ROOT, "scripts/release-snapshot-manifest.txt"), "utf8").split(
    "\n",
  );
  const contract = readFileSync(join(ROOT, "scripts/cli-package-contract.test.py"), "utf8");
  for (const name of NAMES) {
    assert.ok(files.includes(`${name}.schema.json`), name);
    assert.ok(manifest.includes(`cli/${name}.schema.json`), name);
    assert.ok(contract.includes(`"${name}.schema.json"`), name);
  }
});

test("the digest is the SHA-256 of serialise(subject), with its length", () => {
  for (const subject of [...Object.values(SUBJECT), STOPPED]) {
    const bytes = serialise(subject);
    assert.deepEqual(subjectDigest(subject), {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    });
  }
});

test("the delivery identity binds the execution and the destination, and not the digest", () => {
  const execution = executionOf(SUBJECT["full-medium"]);
  const expected = createHash("sha256")
    .update(serialise({ version: 1, execution, destination: DESTINATION }))
    .digest("hex");
  assert.equal(deliveryIdentity(execution, DESTINATION), expected);
  assert.equal(deliveryIdentity(executionOf(SUBJECT["full-clean"]), DESTINATION), expected);
  assert.notEqual(deliveryIdentity(execution, DESTINATION + 1), expected);
  assert.notEqual(deliveryIdentity({ ...execution, execution: "run-2" }, DESTINATION), expected);
  assert.equal(checkpointKey(expected), `audit-delivery-${expected}`);
  assert.equal(DELIVERY_LEASE_MS, 600_000);
});

test("the incomplete-run subject needs an accepted envelope whose run did not complete", () => {
  assert.deepEqual(STOPPED.refusal, { part: "run", reason: "run-not-completed" });
  assert.ok(Object.isFrozen(STOPPED.envelope));
  const bytes = Buffer.from("x");
  for (const completion of [
    { state: "no-report" },
    { state: "failed", exit_code: 2 },
    { state: "stopped", limit: "wall clock" },
  ]) {
    const { input, ...fields } = envelopeFields(bytes, { completion });
    const envelope = completion.state === "no-report" ? fields : { ...fields, input };
    assert.equal(incompleteRunSubject(auditEnvelope(envelope)).version, 1);
  }
  assert.throws(() => incompleteRunSubject(auditEnvelope(envelopeFields(bytes))), TypeError);
  assert.throws(() => incompleteRunSubject({ version: 2 }), TypeError);
});

test("a receipt holds only the host's identity, the destination and the time, whatever the subject", async () => {
  const medium = await verified(SUBJECT["full-medium"]);
  const clean = await verified(SUBJECT["full-clean"]);
  assert.deepEqual(Object.keys(medium.answer.receipt).sort(), [
    "confirmed",
    "delivery",
    "destination",
    "execution",
    "version",
  ]);
  assert.equal(medium.answer.receipt.confirmed, START);
  assert.ok(serialise(medium.answer).equals(serialise(clean.answer)));
  assert.notDeepEqual(medium.checkpoint.digest, clean.checkpoint.digest);
});

test("the publisher refuses to start without each adapter", () => {
  const full = { store: fakeStore(), destination: fakeDestination().adapter, ...fakeTime() };
  for (const key of ["store", "destination", "clock", "holder"]) {
    assert.throws(() => deliveryPublisher({ ...full, [key]: undefined }), TypeError, key);
  }
  assert.throws(() => deliveryPublisher({ ...full, leaseMs: 0 }), TypeError);
});

test("executionFault gives the reason deliver refuses an execution identity with", async () => {
  const good = executionOf(SUBJECT["full-clean"]);
  const { version, ...noVersion } = good;
  const cases = [
    good,
    { ...good, version: 2 },
    noVersion,
    { ...good, source: 0 },
    { ...good, base: good.head },
    { ...good, execution: "" },
    { ...good, extra: true },
    null,
    [],
  ];
  for (const execution of cases) {
    const fault = executionFault(execution);
    const publisher = deliveryPublisher({
      store: fakeStore(),
      destination: fakeDestination().adapter,
      ...fakeTime(),
    });
    const got = await publisher.deliver({
      execution,
      destination: DESTINATION,
      subject: SUBJECT["full-clean"],
      facts: FACTS,
      parts: ["execution"],
    });
    if (fault === null) assert.equal(got.status, "delivered", JSON.stringify(execution));
    else assert.deepEqual(got, { status: "refused", reason: fault }, JSON.stringify(execution));
  }
  assert.equal(executionFault(good), null);
  assert.equal(executionFault({ ...good, version: 2 }), "version-unsupported");
  assert.equal(executionFault(noVersion), "input-invalid");
});

test("nothing in the CLI imports the module but the Confidential destination, Execution authority, the sealed run, the engine's hand-over, what it shares with the local publisher, and the two dormant publishers", () => {
  const src = join(ROOT, "cli/src");
  const own = [
    join("security", "audit-delivery.mjs"),
    join("security", "confidential-destination.mjs"),
    join("factory", "security", "attribution.mjs"),
    join("security", "publisher.mjs"),
    join("security", "sealed-run.mjs"),
    join("factory", "run", "confidential-handover.mjs"),
    join("security", "local-publisher.mjs"),
    join("security", "local-request.mjs"),
  ];
  const users = readdirSync(src, { recursive: true })
    .filter((f) => f.endsWith(".mjs") && !own.includes(f))
    .filter((f) => readFileSync(join(src, f), "utf8").includes("audit-delivery"));
  assert.deepEqual(users, []);
});

test("the hand-over and the local publisher take the check of the facts from it, what they share the delivery's identity, and nothing else", () => {
  const taken = {
    "factory/run/confidential-handover.mjs":
      'import { executionFactsFault } from "../../security/audit-delivery.mjs";',
    "security/local-publisher.mjs": 'import { executionFactsFault } from "./audit-delivery.mjs";',
    "security/local-request.mjs": 'import { deliveryIdentity } from "./audit-delivery.mjs";',
  };
  for (const [path, line] of Object.entries(taken)) {
    const text = readFileSync(join(ROOT, "cli/src", path), "utf8");
    assert.equal(text.split(line).length, 2, path);
    assert.equal(text.split("audit-delivery.mjs").length, 2, path);
  }
});
