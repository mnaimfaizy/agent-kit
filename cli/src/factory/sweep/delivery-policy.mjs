// The sweep's one question to the reporting policy, from the file at a commit.
// See ADR 0075

import { readReportingPolicy } from "../../security/reporting-policy.mjs";
import { policyFileAt } from "./policy-file.mjs";

/**
 * What the reporting policy at `commit` asks for. Anything but a missing or a
 * valid policy is `unreadable`, a failed Git command included.
 * @param {{ runner: import("../../exec.mjs").Runner, root: string, commit: string }} opts
 * @returns {"absent" | "private" | "confidential" | "unreadable"}
 */
export function deliveryAt({ runner, root, commit }) {
  try {
    const policy = policyFileAt({ runner, root, commit });
    if (policy.state === "absent") return "absent";
    if (policy.state !== "present") return "unreadable";
    const { doc } = readReportingPolicy(policy.text);
    return ["private", "confidential"].includes(doc?.delivery) ? doc.delivery : "unreadable";
  } catch {
    return "unreadable";
  }
}
