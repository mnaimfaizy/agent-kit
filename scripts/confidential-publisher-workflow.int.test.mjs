// The scripts of the confidential audit's `publish` job, run as written: which
// policies mean that nothing was executed, against the CLI's own reading; the
// Execution facts, against the publisher's own check; and the call. Real git
// and jq over made-up repositories, a stand-in for the publisher, and the real
// command once, at the stage this build has.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { executionFactsFault } from "../cli/src/security/audit-delivery.mjs";
import { readReportingPolicy } from "../cli/src/security/eligibility.mjs";
import { hasRepeatedKey } from "../cli/src/security/repeated-key.mjs";
import { keyId } from "../cli/src/security/transfer-key-set.mjs";
import { CLI_VERSION } from "../cli/src/tags.mjs";
import {
  ACTIVE_KEY,
  DESTINATION,
  OWNER,
  PRIVATE_TEXT,
  SOURCE,
  keyOf,
  policyText,
} from "./reporting-eligibility-fixtures.mjs";
import {
  SKIP as PACKAGE_SKIP,
  PIN,
  inSet,
  madeUpRelease,
  place as placeSet,
} from "./security-confidential-package-fixtures.mjs";
import {
  holdsAny,
  kept,
  parseWorkflow,
  repository,
  runStep,
  runner,
  standIn,
  stepNamed,
} from "./security-confidential-fixtures.mjs";

const WF = parseWorkflow();
const step = (name) => stepNamed(WF, "publish", name);
const FACTS = step("Write the Execution facts");
const DELIVER = step("Deliver the report");
const POLICY_PATH = ".github/agent-kit/reporting-policy.json";
const BIN = fileURLToPath(new URL("../cli/bin/agent-kit.mjs", import.meta.url));
const hex = (bytes) => randomBytes(bytes).toString("hex");

const HEAD = hex(20);
const BASE = hex(20);
const SEALED = { CIPHERTEXT_SIZE: "4096", CIPHERTEXT_SHA256: hex(32) };
const NOTHING = { CIPHERTEXT_SIZE: "", CIPHERTEXT_SHA256: "" };
const usage = (tokens) =>
  JSON.stringify({
    credential: "api-key",
    model: null,
    split: { cache_read: 0, cache_write: 0, input: 1, output: 2 },
    stopped: null,
    tokens,
  });

/** A runner whose checkout has the policy `text`, or none, at its one commit. */
function checkout(text = policyText()) {
  const at = runner();
  const repo = repository(at);
  const sha = repo.commit({ a: "1", ...(text === null ? {} : { [POLICY_PATH]: text }) });
  writeFileSync(join(at.temp, "kit-version"), `${CLI_VERSION}\n`);
  return { at, sha, ...repo };
}
const factsAt = (at) => join(at.temp, "execution-facts.json");
const write = ({ at, sha }, env = {}) =>
  runStep(at, FACTS, {
    TRUSTED_SHA: sha,
    HEAD_SHA: HEAD,
    BASE_SHA: BASE,
    HARNESS: "claude-code",
    STAGE_USAGE: usage(1200),
    ...SEALED,
    GITHUB_REPOSITORY_ID: String(SOURCE),
    GITHUB_RUN_ID: "7000000001",
    GITHUB_RUN_ATTEMPT: "1",
    ...env,
  });

describe("the Execution facts", () => {
  it("are written once, whole, in the form the publisher takes", () => {
    const place = checkout();
    const run = write(place);
    assert.equal(run.code, 0);
    assert.equal(run.log, "");
    assert.deepEqual(run.outputs, { handover: "transfer" });
    const file = factsAt(place.at);
    const facts = JSON.parse(readFileSync(file, "utf8"));
    assert.deepEqual(facts, {
      version: 1,
      execution: {
        version: 1,
        source: SOURCE,
        mode: "pr",
        head: HEAD,
        base: BASE,
        execution: `workflow:${SOURCE}:7000000001`,
      },
      destination: DESTINATION,
      key: ACTIVE_KEY.id,
      run: { id: "7000000001", attempt: 1 },
      harness: "claude-code",
      kit: CLI_VERSION,
      usage: { state: "known", tokens: 1200 },
      handover: { state: "transfer", size: 4096, sha256: SEALED.CIPHERTEXT_SHA256 },
    });
    assert.equal(executionFactsFault(facts), null);
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.ok(readdirSync(place.at.temp).every((name) => !name.endsWith(".part")));
  });

  it("never take the place of others", () => {
    for (const put of [
      (file) => writeFileSync(file, "first\n"),
      (file) => symlinkSync(join(file, "..", "nowhere"), file),
    ]) {
      const place = checkout();
      put(factsAt(place.at));
      const before = lstatSync(factsAt(place.at));
      const run = write(place);
      assert.notEqual(run.code, 0);
      assert.deepEqual(run.outputs, {});
      const now = lstatSync(factsAt(place.at));
      assert.deepEqual([now.ino, now.size], [before.ino, before.size]);
    }
    const place = checkout();
    assert.equal(write(place).code, 0);
    assert.notEqual(write(place, NOTHING).code, 0);
    assert.equal(JSON.parse(readFileSync(factsAt(place.at), "utf8")).handover.state, "transfer");
  });

  it("say `transfer` for a size and a SHA-256, and `none` without one of them", () => {
    for (const [env, state] of [
      [SEALED, "transfer"],
      [NOTHING, "none"],
      [{ ...SEALED, CIPHERTEXT_SIZE: "" }, "none"],
      [{ ...SEALED, CIPHERTEXT_SHA256: "" }, "none"],
    ]) {
      const place = checkout();
      assert.deepEqual(write(place, env).outputs, { handover: state });
      const facts = JSON.parse(readFileSync(factsAt(place.at), "utf8"));
      assert.equal(facts.handover.state, state);
      assert.equal(executionFactsFault(facts), null);
    }
  });

  it("give the token count, and `unknown` for one that is not known", () => {
    const unknown = { state: "unknown" };
    for (const [text, expected] of [
      [usage(0), { state: "known", tokens: 0 }],
      [usage(Number.MAX_SAFE_INTEGER), { state: "known", tokens: Number.MAX_SAFE_INTEGER }],
      [usage(null), unknown],
      ["", unknown],
      ["null", unknown],
      ["[]", unknown],
      ["{", unknown],
      [usage("12"), unknown],
      [usage(-1), unknown],
      [usage(1.5), unknown],
      [usage(2 ** 60), unknown],
    ]) {
      const place = checkout();
      assert.equal(write(place, { STAGE_USAGE: text }).code, 0, text);
      const facts = JSON.parse(readFileSync(factsAt(place.at), "utf8"));
      assert.deepEqual(facts.usage, expected, text);
      assert.equal(executionFactsFault(facts), null, text);
    }
  });

  it("take the policy of the trusted commit, not of the one checked out", () => {
    const place = checkout();
    place.commit({
      [POLICY_PATH]: policyText("workflow", { destination: { id: DESTINATION + 9 } }),
    });
    assert.equal(write(place).code, 0);
    assert.equal(JSON.parse(readFileSync(factsAt(place.at), "utf8")).destination, DESTINATION);
    const later = checkout(null);
    later.commit({ [POLICY_PATH]: policyText() });
    assert.deepEqual(write(later).outputs, { no_execution: "true" });
  });

  it("have the version the install step kept", { skip: PACKAGE_SKIP }, () => {
    const { archive, setWith } = madeUpRelease();
    const tree = { ...inSet(setWith()), [POLICY_PATH]: policyText() };
    const place = placeSet(null, { archive, tree });
    const installed = runStep(place.at, step("Install the CLI (pinned)"), {
      TRUSTED_SHA: place.sha,
    });
    assert.equal(installed.code, 0, installed.log);
    assert.equal(kept(join(place.at.temp, "kit-version")), `${PIN}\n`);
    assert.equal(write(place).code, 0);
    assert.equal(JSON.parse(readFileSync(factsAt(place.at), "utf8")).kit, PIN);
  });

  it("take a version alone on its line, as this tree's CLI prints it", () => {
    const own = spawnSync(process.execPath, [BIN, "--version"], { encoding: "utf8" });
    assert.equal(own.stdout, `${CLI_VERSION}\n`);
    for (const text of ["", "agent-kit 1.2.3\n", "v1.2.3\n", "1.2.3\n1.2.4\n"]) {
      const other = checkout();
      writeFileSync(join(other.at.temp, "kit-version"), text);
      const run = write(other);
      assert.equal(run.code, 1);
      assert.deepEqual(run.outputs, {});
      assert.ok(!existsSync(factsAt(other.at)));
    }
  });
});

describe("a policy that means no execution", () => {
  const refused = (place, env) => {
    const run = write(place, env);
    assert.equal(run.code, 1);
    assert.ok(!existsSync(factsAt(place.at)), "no facts");
    return run;
  };
  const NONE = "The trusted commit has no valid confidential reporting policy.";

  it("is one that is missing, private, not valid or without an active key", () => {
    const without = { version: 1, keys: [keyOf("p", "retiring", 7), keyOf("z", "revoked")] };
    for (const text of [
      null,
      "",
      "{",
      `${policyText()}${policyText()}`,
      PRIVATE_TEXT,
      policyText("other"),
      policyText("workflow", { transfer_keys: { version: 1, keys: [] } }),
      policyText("workflow", { transfer_keys: without }),
    ]) {
      const run = refused(checkout(text));
      assert.deepEqual(run.outputs, { no_execution: "true" });
      assert.ok(run.log.startsWith(`::error title=No audit::${NONE}\n`));
    }
  });

  it("is each answer that jq gives over a text that does not hold", () => {
    // Its versions differ in the code for a text that is not JSON.
    for (const code of [2, 4, 5]) {
      const place = checkout();
      standIn(place.at, "jq", `exit ${code}`);
      assert.deepEqual(refused(place).outputs, { no_execution: "true" });
    }
  });

  it("is not one that this job could not read", () => {
    const unread = (place, env) => {
      const run = refused(place, env);
      assert.deepEqual(run.outputs, {}, "nobody knows");
      assert.ok(!run.log.includes(NONE));
    };
    unread(checkout(), { TRUSTED_SHA: hex(20) });
    const tree = checkout();
    unread(tree, { TRUSTED_SHA: tree.git("rev-parse", "HEAD^{tree}") });
    // The commit is there, and the file's own object is not.
    const lost = checkout();
    const blob = lost.git("rev-parse", `HEAD:${POLICY_PATH}`);
    rmSync(join(lost.at.work, ".git/objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    unread(lost);
    const folder = checkout(null);
    const top = folder.git("rev-parse", "HEAD^{tree}");
    rmSync(join(folder.at.work, ".git/objects", top.slice(0, 2), top.slice(2)), { force: true });
    unread(folder);
    for (const code of [1, 3, 126, 127, 137]) {
      const place = checkout();
      standIn(place.at, "jq", `exit ${code}`);
      unread(place);
    }
  });
});

// The one jq program of the step that judges the policy, run as the step does.
const PROGRAM = /admitted="\$\(jq -ers '([\s\S]*?)' "\$RUNNER_TEMP\/admitted-policy\.json"/.exec(
  FACTS.run,
)[1];

/** What the step's program says of each text: true for valid, false for no execution. */
function judged(texts) {
  const at = runner();
  writeFileSync(join(at.temp, "program"), PROGRAM);
  texts.forEach((text, i) => writeFileSync(join(at.temp, `${i}.json`), text));
  const run = spawnSync(
    "bash",
    [
      "-c",
      `for ((i = 0; i < ${texts.length}; i++)); do jq -ers -f program "$i.json" > /dev/null 2>&1; echo $?; done`,
    ],
    { cwd: at.temp, encoding: "utf8", timeout: 100_000 },
  );
  const codes = run.stdout.trim().split("\n").map(Number);
  assert.equal(codes.length, texts.length);
  assert.ok(
    codes.every((c) => [0, 2, 4, 5].includes(c)),
    "each answer is one the step knows",
  );
  return codes.map((c) => c === 0);
}

const FROM = 1_767_225_600_000;
const MAX = Number.MAX_SAFE_INTEGER;
const RETIRING = keyOf("p", "retiring", 7);
const REVOKED = keyOf("z", "revoked");
const set = (...keys) => ({ transfer_keys: { version: 1, keys } });
const VALID = [
  policyText(),
  policyText("orchestrate"),
  policyText("workflow", { operators: [{ account: 7340011, from: FROM }] }),
  policyText("workflow", {
    operators: [
      { account: 7340011, from: MAX },
      { account: 7340012, from: 1 },
    ],
  }),
  policyText("workflow", set(ACTIVE_KEY, RETIRING, REVOKED)),
  policyText("workflow", set(REVOKED, keyOf("p", "retiring", MAX), ACTIVE_KEY)),
  policyText("workflow", { source: MAX, owner: 1 }),
  // Reporting eligibility refuses these later, and the reading takes them.
  policyText("workflow", { destination: { id: SOURCE } }),
  policyText("workflow", { publisher: OWNER }),
  JSON.stringify(JSON.parse(policyText("workflow", set(RETIRING, ACTIVE_KEY))), null, 2),
  policyText().replaceAll('":', '" :\t').replaceAll(",", "\r\n,"),
  policyText().replace('"version"', '"v\\u0065rsion"'),
];

const VALUES = [
  null,
  true,
  "",
  "x",
  "1",
  "active",
  "retiring",
  "revoked",
  "private",
  "workflow",
  [],
  {},
  [1],
  0,
  1,
  2,
  -1,
  1.5,
  MAX,
  2 ** 53,
  1e300,
];

/** `text`'s document with one thing changed, at each place and in each way. */
function* brokenInOnePlace(text) {
  const at = (doc, path) => path.reduce((v, k) => v[k], doc);
  const paths = [];
  const walk = (value, path) => {
    paths.push(path);
    if (typeof value === "object" && value !== null) {
      for (const k of Object.keys(value)) walk(value[k], [...path, k]);
    }
  };
  walk(JSON.parse(text), []);
  const changed = (change) => {
    const holder = { doc: JSON.parse(text) };
    change(holder);
    return JSON.stringify(holder.doc) ?? "";
  };
  for (const path of paths) {
    const last = path.at(-1);
    const parent = ["doc", ...path.slice(0, -1)];
    for (const value of VALUES) {
      yield changed((h) => {
        if (last === undefined) h.doc = value;
        else at(h, parent)[last] = value;
      });
    }
    if (last !== undefined) {
      yield changed((h) => {
        const from = at(h, parent);
        if (Array.isArray(from)) from.splice(Number(last), 1);
        else delete from[last];
      });
    }
    const here = at(JSON.parse(text), path);
    if (Array.isArray(here)) {
      yield changed((h) => at(h, ["doc", ...path]).push(structuredClone(here[0] ?? 1)));
    } else if (typeof here === "object") {
      yield changed((h) => (at(h, ["doc", ...path]).another = 1));
    } else if (typeof here === "string") {
      for (const other of [`${here}\n`, ` ${here}`, here.toUpperCase(), here.slice(0, -1)]) {
        yield changed((h) => (at(h, parent)[last] = other));
      }
    } else {
      const written = JSON.stringify(last);
      for (const form of [`${here}.0`, `${here}e0`, `0${here}`, `-${here}`]) {
        yield text.replace(`${written}:${here}`, `${written}:${form}`);
      }
      yield text.replace(`${written}:${here}`, `${written}:${here},${written}:${here}`);
    }
  }
  for (const cut of [1, Math.floor(text.length / 2), text.length - 1]) yield text.slice(0, cut);
  for (const more of ["{}", "x", "\0", "null"]) yield `${text}${more}`;
  yield `\uFEFF${text}`;
  yield `[${text}]`;
}

// What only the CLI's own reading sees: a repeated key, a positive whole number
// not written as digits, a key's id that has its form and is not its
// recipient's digest, and a leading mark.
function onlyTheCliSees(text) {
  if (text.startsWith("\uFEFF") || hasRepeatedKey(text)) return true;
  const bare = text.replace(/"(?:[^"\\]|\\.)*"/g, "").match(/[^\s{}[\]:,]+/g) ?? [];
  const odd = bare.filter((word) => !/^[1-9][0-9]*$/.test(word));
  if (odd.length) return odd.every((w) => Number.isSafeInteger(Number(w)) && Number(w) > 0);
  const { keys } = JSON.parse(text).transfer_keys;
  const distinct = (name) => new Set(keys.map((k) => k[name])).size === keys.length;
  return (
    keys.every((k) => /^sha256:[0-9a-f]{64}$/.test(k.id)) &&
    distinct("id") &&
    distinct("recipient") &&
    keys.some((k) => k.id !== keyId(k.recipient))
  );
}

describe("the step's reading of a policy", () => {
  it("is never stricter than the CLI's, but for a policy without an active key", () => {
    const texts = new Set([
      ...VALID,
      PRIVATE_TEXT,
      policyText("workflow", { transfer_keys: { version: 1, keys: [] } }),
      policyText("workflow", set(RETIRING, REVOKED)),
      policyText("workflow", { qualified: true }),
      policyText("workflow", set(ACTIVE_KEY, { ...REVOKED, id: ACTIVE_KEY.id })),
      policyText("workflow", set(ACTIVE_KEY, { ...REVOKED, recipient: ACTIVE_KEY.recipient })),
      policyText("workflow", set({ ...ACTIVE_KEY, id: REVOKED.id })),
      "",
      " ",
      "null",
    ]);
    // One of each shape: the others differ from these in one value.
    for (const base of [VALID[0], VALID[3], VALID[4]]) {
      for (const text of brokenInOnePlace(base)) texts.add(text);
    }
    const all = [...texts];
    const ours = judged(all);
    const count = { both: 0, neither: 0, inactive: 0, looser: 0 };
    all.forEach((text, i) => {
      const { doc } = readReportingPolicy(text);
      const confidential = doc?.delivery === "confidential";
      const active = confidential && doc.transfer_keys.keys.some((k) => k.state === "active");
      if (active) {
        assert.ok(ours[i], `the CLI takes this policy, and the step does not: ${text}`);
        count.both += 1;
      } else if (doc) {
        assert.ok(!ours[i], `no run is admitted under this policy: ${text}`);
        count.inactive += 1;
      } else if (ours[i]) {
        assert.ok(
          onlyTheCliSees(text),
          `the step takes this policy, and the CLI does not: ${text}`,
        );
        count.looser += 1;
      } else count.neither += 1;
    });
    for (const text of VALID) assert.ok(ours[all.indexOf(text)]);
    assert.ok(Object.values(count).every((n) => n > 3) && all.length > 1500, JSON.stringify(count));
  });

  it("is the reading the whole step goes by", () => {
    for (const text of VALID) {
      const place = checkout(text);
      assert.equal(write(place).code, 0);
      const facts = JSON.parse(readFileSync(factsAt(place.at), "utf8"));
      const { doc } = readReportingPolicy(text);
      assert.deepEqual([facts.destination, facts.key], [doc.destination.id, ACTIVE_KEY.id]);
    }
  });
});

describe("the call of the publisher", () => {
  const TOKEN = hex(20);
  const IDENTITIES = hex(20);
  // As far as the step reads a receipt: made-up values.
  const DELIVERY = hex(32);
  const RECEIPT = `${JSON.stringify({ delivery: DELIVERY, destination: 11, confirmed: 12 })}\n`;
  /** Runs the step with a stand-in that ends with `exit` and leaves `receipt`. */
  function deliver({ exit = 0, receipt = RECEIPT, env = {} } = {}) {
    const at = runner();
    const calls = join(at.root, "calls");
    const cli = standIn(
      at,
      "publisher",
      `{ printf '%s\\n' "$@"; stat -c %a "$RUNNER_TEMP/checkpoints"; } > '${calls}'
while [ $# -gt 0 ]; do [ "$1" = --receipt ] && at="$2"; shift; done
[ -z "$STANDIN_LEAVES" ] || printf '%s' "$STANDIN_RECEIPT" > "$at"
echo "security publish: a line"
exit ${exit}`,
    );
    const from = Date.now();
    const run = runStep(at, DELIVER, {
      AGENT_KIT: cli,
      AGENT_KIT_REPORTING_TOKEN: TOKEN,
      AGENT_KIT_TRANSFER_IDENTITIES: IDENTITIES,
      AGE: "/pinned/age",
      HANDOVER: "transfer",
      EXPIRES_AT: "1900000000000",
      STANDIN_RECEIPT: receipt ?? "",
      STANDIN_LEAVES: receipt === null ? "" : "1",
      ...env,
    });
    const args = kept(calls)?.trimEnd().split("\n") ?? null;
    return { at, run, args, mode: args?.pop(), from, to: Date.now() };
  }
  const given = (args, option) => args[args.indexOf(option) + 1];

  it("names the current policy, the facts, the transfer and a new folder", () => {
    const { at, run, args, mode } = deliver();
    assert.equal(run.code, 0);
    assert.deepEqual(args, [
      "security",
      "publish",
      "--policy-file",
      join(at.work, POLICY_PATH),
      "--execution-file",
      join(at.temp, "execution-facts.json"),
      "--transfer",
      join(at.temp, "sealed-transfer/transfer.age"),
      "--not-after",
      "1900000000000",
      "--tool",
      "/pinned/age",
      "--checkpoints",
      join(at.temp, "checkpoints"),
      "--receipt",
      join(at.temp, "delivery-receipt.json"),
    ]);
    assert.equal(mode, "700");
    assert.deepEqual(run.outputs, {
      receipt_delivery: DELIVERY,
      receipt_destination: "11",
      receipt_confirmed: "12",
      delivered: "true",
    });
    assert.equal(run.log, "security publish: a line\n");
  });

  it("gives no transfer when nothing was handed over, and 72 hours from now without a moment", () => {
    const { args, from, to } = deliver({ env: { HANDOVER: "none", EXPIRES_AT: "" } });
    assert.ok(!args.includes("--transfer"));
    const until = Number(given(args, "--not-after")) - 72 * 3600 * 1000;
    assert.ok(until > from - 1000 && until <= to, "this step's own time");
    assert.match(given(args, "--not-after"), /^[0-9]{13}$/);
  });

  it("is delivered for exit 0 with a receipt alone", () => {
    for (const exit of [1, 2, 3, 4, 130, 143]) {
      const { run } = deliver({ exit });
      assert.equal(run.code, exit);
      assert.deepEqual(run.outputs, {});
      assert.equal(run.log, "security publish: a line\n");
    }
    for (const receipt of [null, ""]) {
      const { run } = deliver({ receipt });
      assert.equal(run.code, 1);
      assert.deepEqual(run.outputs, {});
      assert.ok(run.log.endsWith("::error title=No receipt::The publisher left no receipt.\n"));
    }
  });

  it("shows no secret and nothing of the receipt", () => {
    const canary = hex(16);
    for (const exit of [0, 1, 3, 4]) {
      const { run, args } = deliver({ exit, receipt: canary });
      const seen = `${run.log}${run.written}${args.join("\n")}`;
      assert.ok(!holdsAny(seen, [canary, TOKEN, IDENTITIES]), "no value of them");
    }
  });

  it("is a call the real command reads, and refuses at this build's stage", () => {
    for (const env of [{}, { HANDOVER: "none", EXPIRES_AT: "" }]) {
      const at = runner();
      const cli = standIn(at, "real", `exec '${process.execPath}' '${BIN}' "$@"`);
      const run = runStep(at, DELIVER, {
        AGENT_KIT: cli,
        AGENT_KIT_REPORTING_TOKEN: TOKEN,
        AGENT_KIT_TRANSFER_IDENTITIES: IDENTITIES,
        AGE: "/pinned/age",
        HANDOVER: "transfer",
        EXPIRES_AT: "1900000000000",
        ...env,
      });
      // A usage error would be exit 2.
      assert.equal(run.code, 1);
      assert.equal(run.log, "security publish: refused dormant\n");
      assert.deepEqual(run.outputs, {});
    }
  });
});
