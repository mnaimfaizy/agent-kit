// The sweeps that a confidential reporting policy leaves as they were: every case whose
// sweep reads no security Claim and no security status. Each is a digest of everything the
// sweep did, and its number of reads of all comments, so that a list recorded earlier can be
// compared with today's.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { gitHolding, loadBundle, sweepFixture } from "./factory-bundle-driver.mjs";
import { FIXTURES, fixtureOf } from "./factory-sweep-routes.mjs";
import {
  ALL_COMMENTS,
  allComments,
  caseNames,
  digestOf,
  EXTRA,
  ROUTES,
  sweepOf,
} from "./factory-sweep-unchanged-cases.mjs";
import { policyText } from "./reporting-eligibility-fixtures.mjs";

const SECURITY = /stage=security|factory\/security/;

/**
 * The cases whose sweep reads neither. What a fixture expects of its sweep is not searched. A
 * case beside the fixtures adds a security Claim, save the long one.
 */
export const plainCases = () =>
  caseNames().filter((label) =>
    label.endsWith(".json")
      ? !SECURITY.test(JSON.stringify(JSON.parse(readFileSync(join(FIXTURES, label), "utf8")).read))
      : label === "an issue with more than 100 comments",
  );

/** The Dispatcher's sweep of a Caller that declares Start records. */
export const DECLARED = "dispatcher with Start records";
export const ALL_ROUTES = Object.freeze([...ROUTES, DECLARED]);

const CALLER = ".github/workflows/factory-security.yml";
const CALLER_TEXT =
  "on:\n  workflow_dispatch:\n    inputs:\n      issue:\n        required: true\n      head:\n        required: true\n      base:\n        required: true\n";
/** Git for a checkout whose commit holds the policy and the security Caller. */
function gitWithCaller(policy) {
  const held = gitHolding(policy);
  return (command, args, options) => {
    if (args[2] === "cat-file" && args.at(-1).endsWith(`:${CALLER}`)) {
      return { status: 0, stdout: Buffer.from(CALLER_TEXT), stderr: "" };
    }
    return held(command, args, options);
  };
}

function declaredSweepOf(label) {
  const { name = label, edit } = EXTRA[label] ?? {};
  const fixture = fixtureOf(name, "dispatcher");
  edit?.("dispatcher")(fixture);
  const home = mkdtempSync(join(tmpdir(), "declared-"));
  const output = join(home, "output");
  const log = [];
  try {
    const got = sweepFixture(loadBundle(bundleText()), fixture, {
      git: gitWithCaller(policyText()),
      env: {
        GITHUB_EVENT_NAME: "schedule",
        GITHUB_RUN_ATTEMPT: "1",
        GITHUB_REF: "refs/heads/main",
        GITHUB_WORKFLOW_REF: "o/r/.github/workflows/factory-dispatcher.yml@refs/heads/main",
        GITHUB_OUTPUT: output,
        AGENT_KIT_START_RECORDS: "1",
      },
      onCall: (call) => {
        if (String(call.fields?.query).includes(ALL_COMMENTS)) {
          return allComments(fixture.read.issues[0]?.comments ?? []);
        }
        return undefined;
      },
      log: (entry) => log.push(entry),
    });
    let written = "";
    try {
      written = readFileSync(output, "utf8");
    } catch {}
    log.push(["output", written]);
    return { log, exit: got.exit ?? null, unknown: got.unknown };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const bundleText = () =>
  readFileSync(new URL("../.github/agent-factory/sweep.mjs", import.meta.url), "utf8");

/** One sweep under a confidential policy, with everything it did. */
export const wholeSweepOf = (label, route) =>
  route === DECLARED ? declaredSweepOf(label) : sweepOf(label, route, "confidential");

const readsAllComments = (entry) => JSON.stringify(entry).includes(ALL_COMMENTS);

// A security Claim written under a confidential policy has a longer time.
const withoutTime = (entry) => {
  const text = JSON.stringify(entry);
  return /stage=security|"security"/.test(text)
    ? text.replace(/(expires=|Expires |"expires":")[0-9T:.-]+Z/g, "$1<time>")
    : text;
};
// The fixtures' task in `checking`, whose comments the base never reads whole.
const readsTheTask = (entry) =>
  readsAllComments(entry) && JSON.stringify(entry).includes("number=7");

/**
 * `{ digest, rest, reads }` of one sweep: everything it did, then the same less a security
 * Claim's time and the read of all comments of the checked task, and the number of such reads.
 */
export function comparedOf(label, route) {
  const got = wholeSweepOf(label, route);
  const rest = got.log.filter((entry) => !readsTheTask(entry)).map(withoutTime);
  return {
    digest: digestOf(got),
    rest: digestOf({ ...got, log: rest }),
    reads: got.log.filter(readsAllComments).length,
  };
}

/** `{ label: { route: { digest, rest, reads } } }`. */
export const recordPlain = () =>
  Object.fromEntries(
    plainCases().map((label) => [
      label,
      Object.fromEntries(ALL_ROUTES.map((route) => [route, comparedOf(label, route)])),
    ]),
  );
