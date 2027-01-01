// The sweeps that a confidential reporting policy leaves as they were: every case without a
// security Claim and without a security status. Each is a digest with what that policy may
// change taken out, so that a list recorded earlier can be compared with today's.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { FIXTURES } from "./factory-sweep-routes.mjs";
import {
  ALL_COMMENTS,
  caseNames,
  digestOf,
  ROUTES,
  sweepOf,
} from "./factory-sweep-unchanged-cases.mjs";

const SECURITY = /stage=security|factory\/security/;

/** The cases with neither. A case beside the fixtures adds a security Claim, save the long one. */
export const plainCases = () =>
  caseNames().filter((label) =>
    label.endsWith(".json")
      ? !SECURITY.test(readFileSync(join(FIXTURES, label), "utf8"))
      : label === "an issue with more than 100 comments",
  );

// A security Claim written under a confidential policy has a longer time.
const withoutTime = (entry) => {
  const text = JSON.stringify(entry);
  return /stage=security|"security"/.test(text)
    ? text.replace(/(expires=|Expires |"expires":")[0-9T:.-]+Z/g, "$1<time>")
    : text;
};

/** One sweep under a confidential policy, less the time of a security Claim and the new read. */
export function confidentialSweepOf(label, route) {
  const got = sweepOf(label, route, "confidential");
  return {
    ...got,
    log: got.log.map(withoutTime).filter((entry) => !entry.includes(ALL_COMMENTS)),
  };
}

/** `{ label: { route: digest } }`. */
export const recordPlain = () =>
  Object.fromEntries(
    plainCases().map((label) => [
      label,
      Object.fromEntries(
        ROUTES.map((route) => [route, digestOf(confidentialSweepOf(label, route))]),
      ),
    ]),
  );
