// The step "Deliver the report" on a receipt: three checked values become
// outputs and no log line holds one, and any other file ends the step as a
// missing receipt does. Integration: it runs the step's script.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  parseWorkflow,
  runStep,
  runner,
  standIn,
  stepNamed,
} from "./security-confidential-fixtures.mjs";

const STEP = stepNamed(parseWorkflow(), "publish", "Deliver the report");
const DIGEST = "7c".repeat(32);
const DESTINATION = 864213097;
const CONFIRMED = 1766000000000;
const GOOD = { version: 1, delivery: DIGEST, destination: DESTINATION, confirmed: CONFIRMED };
const NONE = "::error title=No receipt::The publisher left no receipt.";

/** The step over a publisher that ends with `exit` and leaves `text`, or no file for null. */
function deliver(text, exit = 0) {
  const at = runner();
  const made = join(at.root, "made");
  if (text !== null) writeFileSync(made, text);
  const cli = standIn(
    at,
    "publisher",
    `while [ $# -gt 0 ]; do [ "$1" = --receipt ] && to="$2"; shift; done
[ -e '${made}' ] && cp '${made}' "$to"
echo "security publish: a line"
exit ${exit}`,
  );
  return runStep(at, STEP, { AGENT_KIT: cli, HANDOVER: "none", EXPIRES_AT: "1", AGE: "age" });
}

const given = (change) => JSON.stringify({ ...GOOD, ...change });

describe("the receipt's three values", () => {
  it("are given for one object in the receipt's form, `delivered` last, and none is printed", () => {
    for (const [destination, confirmed] of [
      [DESTINATION, CONFIRMED],
      [1, 9007199254740991],
    ]) {
      const run = deliver(given({ destination, confirmed }));
      assert.equal(run.code, 0);
      assert.deepEqual(Object.entries(run.outputs), [
        ["receipt_delivery", DIGEST],
        ["receipt_destination", String(destination)],
        ["receipt_confirmed", String(confirmed)],
        ["delivered", "true"],
      ]);
      assert.equal(run.log.trim(), "security publish: a line");
    }
  });

  it("are not given for any other file, which ends the step as no receipt does", () => {
    const cases = {
      "no file": null,
      "an empty file": "",
      "no JSON": `${given({})}x`,
      "an empty object": "{}",
      "a list": `[${given({})}]`,
      "two objects": `${given({})}\n${given({})}`,
      "a string": JSON.stringify(given({})),
      "a short digest": given({ delivery: DIGEST.slice(1) }),
      "a long digest": given({ delivery: `${DIGEST}a` }),
      "a digest in capitals": given({ delivery: DIGEST.toUpperCase() }),
      "a digest with a line": given({ delivery: `${DIGEST}\n` }),
      "a digest that is a number": given({ delivery: 7 }),
    };
    for (const key of ["destination", "confirmed"]) {
      for (const [label, value] of Object.entries({
        missing: undefined,
        zero: 0,
        negative: -1,
        "a fraction": 1.5,
        "a string": "5",
        "too large": 9007199254740992,
      })) {
        cases[`${key} ${label}`] = given({ [key]: value });
      }
    }
    for (const [label, text] of Object.entries(cases)) {
      const run = deliver(text);
      assert.equal(run.code, 1, label);
      assert.deepEqual(run.outputs, {}, label);
      assert.deepEqual(run.log.trim().split("\n"), ["security publish: a line", NONE], label);
    }
  });

  it("are not given when the publisher ended otherwise, whatever it left", () => {
    const run = deliver(given({}), 3);
    assert.equal(run.code, 3);
    assert.deepEqual(run.outputs, {});
  });
});
